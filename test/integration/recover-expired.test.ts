import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createQueue, type Job, type Queue } from "../../src/index.js";
import { toJob, type JobRow } from "../../src/mapper.js";
import { recoverExpired } from "../../src/sweeper.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";

describe("recoverExpired", () => {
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

  async function findJob(id: string): Promise<Job> {
    const { rows } = await db.pool.query<JobRow>("SELECT * FROM pgqueue.jobs WHERE id = $1", [id]);
    const [row] = rows;
    if (!row) throw new Error(`No job with id ${id}`);
    return toJob(row);
  }

  async function runningJob(maxAttempts = 5): Promise<string> {
    const id = await queue.enqueue("emails", {}, { maxAttempts });
    await queue.claim("emails", { limit: 1, leaseMs: 30_000 });
    return id;
  }

  // Moves the lease into the past, as if the worker had died long enough ago.
  async function expire(id: string): Promise<void> {
    await db.pool.query(
      "UPDATE pgqueue.jobs SET locked_until = now() - interval '1 second' WHERE id = $1",
      [id],
    );
  }

  it("puts an expired job with attempts left back to pending, ready now", async () => {
    const id = await runningJob();
    await expire(id);

    await recoverExpired(db.pool, { limit: 10 });

    const job = await findJob(id);
    expect(job).toMatchObject({ status: "pending", attempts: 1, lockedUntil: null });
    expect(job.lastError).toMatch(/lease expired/i);
    expect(job.finishedAt).toBeNull();
    const [claimed] = await queue.claim("emails", { limit: 1, leaseMs: 30_000 });
    expect(claimed).toMatchObject({ id, attempts: 2 });
  });

  it("marks an expired job with no attempts left dead", async () => {
    const id = await runningJob(1);
    await expire(id);

    await recoverExpired(db.pool, { limit: 10 });

    const job = await findJob(id);
    expect(job).toMatchObject({ status: "dead", attempts: 1, lockedUntil: null });
    expect(job.lastError).toMatch(/lease expired/i);
    expect(job.finishedAt).toBeInstanceOf(Date);
  });

  it("leaves a running job with a valid lease alone", async () => {
    const id = await runningJob();
    const before = await findJob(id);

    expect(await recoverExpired(db.pool, { limit: 10 })).toBe(0);

    expect(await findJob(id)).toEqual(before);
  });

  it.each(["pending", "succeeded", "dead"])("leaves a %s job alone", async (status) => {
    const id = await queue.enqueue("emails", {});
    // An old lock time must not matter for a job that is not running.
    await db.pool.query(
      "UPDATE pgqueue.jobs SET status = $2, locked_until = now() - interval '1 hour' WHERE id = $1",
      [id, status],
    );
    const before = await findJob(id);

    expect(await recoverExpired(db.pool, { limit: 10 })).toBe(0);

    expect(await findJob(id)).toEqual(before);
  });

  it("returns how many jobs it recovered, retried and dead together", async () => {
    await expire(await runningJob());
    await expire(await runningJob(1));
    await runningJob(); // still leased

    expect(await recoverExpired(db.pool, { limit: 10 })).toBe(2);
    expect(await recoverExpired(db.pool, { limit: 10 })).toBe(0);
  });

  it("recovers at most `limit` jobs in one call", async () => {
    for (let i = 0; i < 3; i++) await expire(await runningJob());

    expect(await recoverExpired(db.pool, { limit: 2 })).toBe(2);
    expect(await recoverExpired(db.pool, { limit: 2 })).toBe(1);
  });

  it.each([0, -1, 1.5, Number.NaN, "10", undefined])("rejects limit %j", async (limit) => {
    await expect(recoverExpired(db.pool, { limit: limit as never })).rejects.toThrow(
      /limit must be an integer/i,
    );
  });
});
