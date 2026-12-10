import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { release } from "../../src/finish.js";
import {
  createQueue,
  InvalidJobError,
  ShutdownError,
  type Handler,
  type Job,
  type Queue,
  type Worker,
} from "../../src/index.js";
import { toJob, type JobRow } from "../../src/mapper.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";
import { waitFor } from "../support/wait-for.js";

describe("stopping with a deadline", () => {
  let db: TestDatabase;
  let queue: Queue;
  const workers: Worker[] = [];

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
    await Promise.all(workers.splice(0).map((worker) => worker.stop({ timeoutMs: 10 })));
  });

  function work(handler: Handler, concurrency = 1): Worker {
    const worker = queue.work("emails", handler, { pollIntervalMs: 10, concurrency });
    workers.push(worker);
    return worker;
  }

  async function findJob(id: string): Promise<Job> {
    const { rows } = await db.pool.query<JobRow>("SELECT * FROM pgqueue.jobs WHERE id = $1", [id]);
    const [row] = rows;
    if (!row) throw new Error(`No job with id ${id}`);
    return toJob(row);
  }

  const never = () => new Promise<never>(() => undefined);

  it("lets a handler that finishes within the deadline finish normally", async () => {
    const id = await queue.enqueue("emails", {});
    let signal: AbortSignal | undefined;
    const worker = work(async (_job, given) => {
      signal = given;
      await sleep(100);
    });
    await waitFor(() => signal !== undefined);

    await worker.stop({ timeoutMs: 5_000 });

    expect(signal?.aborted).toBe(false);
    expect(await findJob(id)).toMatchObject({ status: "succeeded", attempts: 1 });
  });

  it("resolves soon after the deadline when a handler is stuck, and releases its job", async () => {
    const id = await queue.enqueue("emails", {});
    let signal: AbortSignal | undefined;
    const worker = work((_job, given) => {
      signal = given;
      return never();
    });
    await waitFor(() => signal !== undefined);

    const startedAt = performance.now();
    await worker.stop({ timeoutMs: 200 });
    const took = performance.now() - startedAt;

    expect(took).toBeGreaterThanOrEqual(190);
    expect(took).toBeLessThan(700);
    expect(signal?.reason).toBeInstanceOf(ShutdownError);
    expect(await findJob(id)).toMatchObject({
      status: "pending",
      attempts: 0,
      lockedUntil: null,
      lastError: null,
    });
  });

  it("gives the released job to another worker, without having used up a retry", async () => {
    // Only one attempt: if shutting down consumed it, the job could never run again.
    const id = await queue.enqueue("emails", {}, { maxAttempts: 1 });
    let started = false;
    const first = work(() => {
      started = true;
      return never();
    });
    await waitFor(() => started);
    await first.stop({ timeoutMs: 50 });

    work(() => undefined);

    await waitFor(async () => (await findJob(id)).status === "succeeded");
    expect(await findJob(id)).toMatchObject({ attempts: 1 });
  });

  it.each([
    ["returns", () => undefined],
    [
      "throws",
      () => {
        throw new Error("aborted");
      },
    ],
  ])("releases the job even if the handler %s when aborted", async (_label, finish) => {
    const id = await queue.enqueue("emails", {});
    let started = false;
    const worker = work(async (_job, signal) => {
      started = true;
      await new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => {
          resolve();
        });
      });
      finish();
    });
    await waitFor(() => started);

    await worker.stop({ timeoutMs: 50 });

    expect(await findJob(id)).toMatchObject({ status: "pending", attempts: 0, lastError: null });
  });

  it("releases only the jobs that are still running at the deadline", async () => {
    const quick = await queue.enqueue("emails", { stuck: false });
    const stuck = await Promise.all(
      Array.from({ length: 12 }, () => queue.enqueue("emails", { stuck: true })),
    );
    let started = 0;
    const worker = work(async (job) => {
      started++;
      if ((job.payload as { stuck: boolean }).stuck) await never();
      else await sleep(50);
    }, 13);
    await waitFor(() => started === 13);

    await worker.stop({ timeoutMs: 300 });

    expect(await findJob(quick)).toMatchObject({ status: "succeeded" });
    for (const id of stuck) {
      expect(await findJob(id)).toMatchObject({ status: "pending", attempts: 0 });
    }
  });

  it.each([0, -1, 1.5, Number.NaN, 2 ** 31, "100", null])(
    "rejects timeoutMs %j, and keeps running",
    async (timeoutMs) => {
      const worker = work(() => undefined);

      expect(() => worker.stop({ timeoutMs: timeoutMs as never })).toThrow(InvalidJobError);

      const id = await queue.enqueue("emails", {});
      await waitFor(async () => (await findJob(id)).status === "succeeded");
    },
  );

  it("releases only the running attempt it was given", async () => {
    const id = await queue.enqueue("emails", {});
    await queue.claim("emails", { limit: 1, leaseMs: 30_000 });
    const before = await findJob(id);

    expect(await release(db.pool, id, 2)).toBe(false);
    expect(await findJob(id)).toEqual(before);
    expect(await release(db.pool, id, 1)).toBe(true);
    expect(await release(db.pool, id, 1)).toBe(false);
    expect(await findJob(id)).toMatchObject({ status: "pending", attempts: 0 });
  });
});
