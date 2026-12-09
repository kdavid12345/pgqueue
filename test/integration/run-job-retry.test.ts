import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createQueue, NonRetryableError, type Job, type Queue } from "../../src/index.js";
import { toJob, type JobRow } from "../../src/mapper.js";
import { runJob } from "../../src/worker.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";

describe("runJob retries", () => {
  let db: TestDatabase;
  let queue: Queue;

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

  // Always a delay of zero, so the next attempt can be claimed straight away.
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

  async function databaseNow(): Promise<number> {
    const { rows } = await db.pool.query<{ now: Date }>("SELECT now() AS now");
    const [row] = rows;
    if (!row) throw new Error("SELECT now() returned no row");
    return row.now.getTime();
  }

  function failWith(message: string) {
    return () => {
      throw new Error(message);
    };
  }

  it("retries until maxAttempts is used up, then marks the job dead", async () => {
    const id = await queue.enqueue("emails", {}, { maxAttempts: 3 });

    await runJob(db.pool, await claimNext(), failWith("first"), retry);
    expect(await findJob(id)).toMatchObject({ status: "pending", attempts: 1, lastError: "first" });

    await runJob(db.pool, await claimNext(), failWith("second"), retry);
    expect(await findJob(id)).toMatchObject({
      status: "pending",
      attempts: 2,
      lastError: "second",
    });

    await runJob(db.pool, await claimNext(), failWith("third"), retry);
    const job = await findJob(id);
    expect(job).toMatchObject({ status: "dead", attempts: 3, lastError: "third" });
    expect(job.finishedAt).toBeInstanceOf(Date);
  });

  it("makes the job dead at the first failure when maxAttempts is 1", async () => {
    const id = await queue.enqueue("emails", {}, { maxAttempts: 1 });

    await runJob(db.pool, await claimNext(), failWith("only chance"), retry);

    expect(await findJob(id)).toMatchObject({ status: "dead", attempts: 1 });
  });

  it("schedules each retry after the backoff for that attempt", async () => {
    const id = await queue.enqueue("emails", {}, { maxAttempts: 5 });
    const half = { backoff: { baseMs: 1_000, maxMs: 30_000 }, random: () => 0.5 };

    for (const expectedDelay of [500, 1_000]) {
      const job = await claimNext();
      const before = await databaseNow();
      await runJob(db.pool, job, failWith("again"), half);
      const after = await databaseNow();

      const { runAt } = await findJob(id);
      expect(runAt.getTime()).toBeGreaterThanOrEqual(before + expectedDelay);
      expect(runAt.getTime()).toBeLessThanOrEqual(after + expectedDelay);
      // Make the job ready now, so the next loop can claim it without waiting.
      await db.pool.query("UPDATE pgqueue.jobs SET run_at = now() WHERE id = $1", [id]);
    }
  });

  it("makes the job dead at the first failure after a NonRetryableError, whatever maxAttempts is", async () => {
    const id = await queue.enqueue("emails", {}, { maxAttempts: 5 });

    await runJob(
      db.pool,
      await claimNext(),
      () => {
        throw new NonRetryableError(new TypeError("payload.to is missing"));
      },
      retry,
    );

    expect(await findJob(id)).toMatchObject({
      status: "dead",
      attempts: 1,
      lastError: "payload.to is missing",
    });
  });

  it("still retries after an ordinary error", async () => {
    const id = await queue.enqueue("emails", {}, { maxAttempts: 5 });

    await runJob(db.pool, await claimNext(), failWith("timeout"), retry);

    expect(await findJob(id)).toMatchObject({ status: "pending", attempts: 1 });
  });

  it("ends succeeded, with attempts equal to the number of tries", async () => {
    const id = await queue.enqueue("emails", {}, { maxAttempts: 5 });

    await runJob(db.pool, await claimNext(), failWith("flaky"), retry);
    await runJob(db.pool, await claimNext(), () => undefined, retry);

    const job = await findJob(id);
    expect(job).toMatchObject({ status: "succeeded", attempts: 2, lastError: "flaky" });
  });
});
