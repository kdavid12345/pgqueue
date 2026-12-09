import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createQueue, TimeoutError, type Job, type Queue, type Worker } from "../../src/index.js";
import { toJob, type JobRow } from "../../src/mapper.js";
import { runJob } from "../../src/worker.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";
import { waitFor } from "../support/wait-for.js";

describe("handler timeouts", () => {
  let db: TestDatabase;
  let queue: Queue;
  let worker: Worker | undefined;
  const releasers: (() => void)[] = [];

  beforeAll(async () => {
    db = await createTestDatabase();
    queue = createQueue({ pool: db.pool });
    await queue.migrate();
  });

  afterAll(async () => {
    await db.drop();
  });

  beforeEach(async () => {
    await db.pool.query("TRUNCATE pgqueue.jobs");
  });

  afterEach(async () => {
    for (const release of releasers.splice(0)) release();
    await worker?.stop();
  });

  // Zero delay between attempts, so a retried job can be claimed straight away.
  const retry = { backoff: { baseMs: 1_000, maxMs: 30_000 }, random: () => 0 };

  async function claimNext(): Promise<Job> {
    const [job] = await queue.claim("emails", { limit: 1, leaseMs: 30_000 });
    if (!job) throw new Error("Nothing to claim");
    return job;
  }

  async function findJob(id: string): Promise<Job> {
    const { rows } = await db.pool.query<JobRow>("SELECT * FROM pgqueue.jobs WHERE id = $1", [id]);
    const [row] = rows;
    if (!row) throw new Error(`No job with id ${id}`);
    return toJob(row);
  }

  // A handler that ignores its signal and never finishes, until the test releases it.
  function stuckHandler(): { handler: () => Promise<void>; finished: () => boolean } {
    let done = false;
    const handler = () =>
      new Promise<void>((resolve) => {
        releasers.push(() => {
          done = true;
          resolve();
        });
      });
    return { handler, finished: () => done };
  }

  it("treats a handler that never finishes as failed, and applies the retry rules", async () => {
    const id = await queue.enqueue("emails", {}, { maxAttempts: 2 });
    const { handler } = stuckHandler();

    await runJob(db.pool, await claimNext(), handler, { ...retry, timeoutMs: 20 });
    expect(await findJob(id)).toMatchObject({
      status: "pending",
      attempts: 1,
      lastError: "Handler timed out after 20 ms",
    });

    await runJob(db.pool, await claimNext(), handler, { ...retry, timeoutMs: 20 });
    expect(await findJob(id)).toMatchObject({ status: "dead", attempts: 2 });
  });

  it("aborts the signal at the timeout, with a TimeoutError as the reason", async () => {
    await queue.enqueue("emails", {});
    let seen: AbortSignal | undefined;

    await runJob(
      db.pool,
      await claimNext(),
      (_job, signal) => {
        seen = signal;
        return new Promise<void>(() => undefined);
      },
      { ...retry, timeoutMs: 20 },
    );

    expect(seen?.aborted).toBe(true);
    expect(seen?.reason).toBeInstanceOf(TimeoutError);
  });

  it("lets a handler that watches the signal stop its own work", async () => {
    await queue.enqueue("emails", {});
    let stopped = false;

    await runJob(
      db.pool,
      await claimNext(),
      async (_job, signal) => {
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => {
            resolve();
          });
        });
        stopped = true;
      },
      { ...retry, timeoutMs: 20 },
    );

    await waitFor(() => stopped);
  });

  it("never aborts the signal of a handler that finishes in time", async () => {
    const id = await queue.enqueue("emails", {});
    let seen: AbortSignal | undefined;

    await runJob(
      db.pool,
      await claimNext(),
      (_job, signal) => {
        seen = signal;
      },
      { ...retry, timeoutMs: 50 },
    );
    // Wait past the timeout: the timer must have been cleared.
    await sleep(100);

    expect(seen?.aborted).toBe(false);
    expect(await findJob(id)).toMatchObject({ status: "succeeded" });
  });

  it("frees the worker's slot at the timeout, although the stuck handler is still running", async () => {
    const stuckId = await queue.enqueue("emails", {}, { maxAttempts: 1 });
    await queue.enqueue("emails", {});
    const stuck = stuckHandler();
    const processed: string[] = [];

    worker = queue.work(
      "emails",
      async (job) => {
        if (job.id === stuckId) await stuck.handler();
        else processed.push(job.id);
      },
      { concurrency: 1, timeoutMs: 100, pollIntervalMs: 10 },
    );

    await waitFor(() => processed.length === 1);
    expect(stuck.finished()).toBe(false);
    expect(await findJob(stuckId)).toMatchObject({ status: "dead" });
  });
});
