import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { markSucceeded } from "../../src/finish.js";
import { createQueue, type Job, type Queue } from "../../src/index.js";
import { toJob, type JobRow } from "../../src/mapper.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";

describe("markSucceeded", () => {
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

  it("marks a running job succeeded, with finishedAt and no lease", async () => {
    const id = await claimOne();

    const before = await databaseNow();
    await markSucceeded(db.pool, id, 1);
    const after = await databaseNow();

    const job = await findJob(id);
    expect(job).toMatchObject({ status: "succeeded", lockedUntil: null });
    expect(job.finishedAt?.getTime()).toBeGreaterThanOrEqual(before);
    expect(job.finishedAt?.getTime()).toBeLessThanOrEqual(after);
  });

  it("returns true when it changed a row", async () => {
    const id = await claimOne();

    expect(await markSucceeded(db.pool, id, 1)).toBe(true);
  });

  it("returns false and changes nothing for a job that is not running", async () => {
    const finished = await claimOne();
    await markSucceeded(db.pool, finished, 1);
    const neverClaimed = await queue.enqueue("emails", {});

    for (const id of [finished, neverClaimed]) {
      const unchanged = await findJob(id);

      expect(await markSucceeded(db.pool, id, 1)).toBe(false);
      expect(await findJob(id)).toStrictEqual(unchanged);
    }
  });
});
