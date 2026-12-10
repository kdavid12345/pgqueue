import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { extendLease } from "../../src/finish.js";
import { createQueue, LeaseLostError, type Job, type Queue, type Worker } from "../../src/index.js";
import { toJob, type JobRow } from "../../src/mapper.js";
import { runJob } from "../../src/worker.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";
import { waitFor } from "../support/wait-for.js";

describe("lease heartbeats", () => {
  let db: TestDatabase;
  let queue: Queue;
  let worker: Worker | undefined;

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
    await worker?.stop();
  });

  async function claimNext(): Promise<Job> {
    const [job] = await queue.claim("emails", { limit: 1, leaseMs: 300 });
    if (!job) throw new Error("Nothing to claim");
    return job;
  }

  async function findJob(id: string): Promise<Job> {
    const { rows } = await db.pool.query<JobRow>("SELECT * FROM pgqueue.jobs WHERE id = $1", [id]);
    const [row] = rows;
    if (!row) throw new Error(`No job with id ${id}`);
    return toJob(row);
  }

  it("keeps a job that runs far longer than its lease from being recovered", async () => {
    const id = await queue.enqueue("emails", {});
    let calls = 0;

    worker = queue.work(
      "emails",
      async () => {
        calls++;
        await sleep(1_000);
      },
      { leaseMs: 300, sweepIntervalMs: 50, pollIntervalMs: 10, concurrency: 2 },
    );

    await waitFor(async () => (await findJob(id)).status === "succeeded");
    expect(calls).toBe(1);
    expect(await findJob(id)).toMatchObject({ attempts: 1, lastError: null });
  });

  it("moves locked_until forward while the handler runs", async () => {
    const id = await queue.enqueue("emails", {});
    const job = await claimNext();
    let later: Date | null = null;

    await runJob(
      db.pool,
      job,
      async () => {
        await sleep(500);
        later = (await findJob(id)).lockedUntil;
      },
      { leaseMs: 300 },
    );

    expect(later).not.toBeNull();
    expect(Number(later)).toBeGreaterThan(Number(job.lockedUntil));
  });

  it.each([
    ["claimed by someone else", "UPDATE pgqueue.jobs SET attempts = attempts + 1 WHERE id = $1"],
    [
      "put back to pending",
      "UPDATE pgqueue.jobs SET status = 'pending', locked_until = NULL WHERE id = $1",
    ],
  ])("aborts the signal when the job has been %s, and records nothing", async (_label, steal) => {
    const id = await queue.enqueue("emails", {});
    let reason: unknown;
    let stolen: Job | undefined;

    await runJob(
      db.pool,
      await claimNext(),
      async (_job, signal) => {
        const aborted = new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => {
            resolve();
          });
        });
        await db.pool.query(steal, [id]);
        stolen = await findJob(id);
        await aborted;
        reason = signal.reason;
      },
      { leaseMs: 300 },
    );

    await waitFor(() => reason !== undefined);
    expect(reason).toBeInstanceOf(LeaseLostError);
    expect(await findJob(id)).toEqual(stolen);
  });

  it("stops waiting for a handler that ignores the signal of a lost lease", async () => {
    const id = await queue.enqueue("emails", {});

    await runJob(
      db.pool,
      await claimNext(),
      async () => {
        await db.pool.query("UPDATE pgqueue.jobs SET attempts = attempts + 1 WHERE id = $1", [id]);
        await new Promise<void>(() => undefined);
      },
      { leaseMs: 300 },
    );

    expect(await findJob(id)).toMatchObject({ status: "running", attempts: 2, lastError: null });
  });

  it("extends only the running attempt it was given", async () => {
    const id = await queue.enqueue("emails", {});
    const job = await claimNext();

    expect(await extendLease(db.pool, id, job.attempts + 1, 60_000)).toBe(false);
    expect(await findJob(id)).toEqual(job);
    expect(await extendLease(db.pool, id, job.attempts, 60_000)).toBe(true);
    expect(Number((await findJob(id)).lockedUntil)).toBeGreaterThan(Number(job.lockedUntil));
  });
});
