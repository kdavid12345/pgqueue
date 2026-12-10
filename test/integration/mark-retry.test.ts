import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MAX_ERROR_LENGTH, markRetry } from "../../src/finish.js";
import { createQueue, type Job, type Queue } from "../../src/index.js";
import { toJob, type JobRow } from "../../src/mapper.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";
import { waitFor } from "../support/wait-for.js";

describe("markRetry", () => {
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

  async function claimOne(): Promise<string> {
    await queue.enqueue("emails", {});
    const [job] = await queue.claim("emails", { limit: 1, leaseMs: 30_000 });
    if (!job) throw new Error("Nothing to claim");
    return job.id;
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

  it("puts the job back to pending, to run after the delay by the database clock", async () => {
    const id = await claimOne();

    const before = await databaseNow();
    const changed = await markRetry(db.pool, id, 1, "SMTP is down", 60_000);
    const after = await databaseNow();

    expect(changed).toBe(true);
    const job = await findJob(id);
    expect(job).toMatchObject({
      status: "pending",
      lastError: "SMTP is down",
      lockedUntil: null,
      finishedAt: null,
      attempts: 1,
    });
    expect(job.runAt.getTime()).toBeGreaterThanOrEqual(before + 60_000);
    expect(job.runAt.getTime()).toBeLessThanOrEqual(after + 60_000);
  });

  it("keeps fractions of a second", async () => {
    const id = await claimOne();

    const before = await databaseNow();
    await markRetry(db.pool, id, 1, "again", 1_500);

    expect((await findJob(id)).runAt.getTime()).toBeGreaterThanOrEqual(before + 1_500);
  });

  it("returns false and changes nothing for a job that is not running", async () => {
    const pending = await queue.enqueue("emails", {});
    const running = await claimOne();
    await markRetry(db.pool, running, 1, "first failure", 0);
    await db.pool.query("UPDATE pgqueue.jobs SET status = 'dead' WHERE id = $1", [running]);

    for (const id of [pending, running]) {
      const unchanged = await findJob(id);

      expect(await markRetry(db.pool, id, 1, "too late", 1_000)).toBe(false);
      expect(await findJob(id)).toStrictEqual(unchanged);
    }
  });

  it("is not claimed again until its runAt has passed", async () => {
    const id = await claimOne();
    const startedAt = performance.now();
    await markRetry(db.pool, id, 1, "later", 300);

    expect(await queue.claim("emails", { limit: 1, leaseMs: 30_000 })).toEqual([]);

    let claimed: Job[] = [];
    await waitFor(async () => {
      claimed = await queue.claim("emails", { limit: 1, leaseMs: 30_000 });
      return claimed.length > 0;
    });
    // A little slack, because timers and clocks can differ by a few milliseconds.
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(280);
    expect(claimed[0]).toMatchObject({ id, attempts: 2 });
  });

  it("truncates long messages and replaces null characters", async () => {
    // Both are claimed before either is retried, or the first would be claimed again.
    await queue.enqueue("emails", {});
    await queue.enqueue("emails", {});
    const [long, bad] = (await queue.claim("emails", { limit: 2, leaseMs: 30_000 })).map(
      (job) => job.id,
    ) as [string, string];
    await markRetry(db.pool, long, 1, "x".repeat(MAX_ERROR_LENGTH + 100), 0);
    await markRetry(db.pool, bad, 1, "bad\0byte", 0);

    expect((await findJob(long)).lastError).toHaveLength(MAX_ERROR_LENGTH);
    expect((await findJob(bad)).lastError).toBe("bad\uFFFDbyte");
  });
});
