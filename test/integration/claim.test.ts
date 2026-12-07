import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createQueue, type Queue } from "../../src/index.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";

describe("claim", () => {
  let db: TestDatabase;
  let queue: Queue;

  const options = { limit: 10, leaseMs: 30_000 };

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

  async function claimIds(name: string, limit = options.limit): Promise<string[]> {
    const jobs = await queue.claim(name, { ...options, limit });
    return jobs.map((job) => job.id);
  }

  async function databaseNow(): Promise<number> {
    const { rows } = await db.pool.query<{ now: Date }>("SELECT now() AS now");
    const [row] = rows;
    if (!row) throw new Error("SELECT now() returned no row");
    return row.now.getTime();
  }

  it("returns only pending jobs whose runAt is not in the future", async () => {
    const ready = await queue.enqueue("emails", {});
    await queue.enqueue("emails", {}, { runAt: new Date(Date.now() + 60_000) });
    for (const status of ["running", "succeeded", "dead"]) {
      const id = await queue.enqueue("emails", {});
      await db.pool.query("UPDATE pgqueue.jobs SET status = $1 WHERE id = $2", [status, id]);
    }

    expect(await claimIds("emails")).toEqual([ready]);
  });

  it("respects the limit", async () => {
    for (let i = 0; i < 5; i++) await queue.enqueue("emails", {});

    expect(await claimIds("emails", 3)).toHaveLength(3);
    expect(await claimIds("emails", 3)).toHaveLength(2);
  });

  it("takes and returns jobs ordered by runAt, then id", async () => {
    const early = new Date("2020-01-01T00:00:00Z");
    const middle = new Date("2021-01-01T00:00:00Z");
    const late = new Date("2022-01-01T00:00:00Z");

    const a = await queue.enqueue("emails", {}, { runAt: late });
    const b = await queue.enqueue("emails", {}, { runAt: early });
    const c = await queue.enqueue("emails", {}, { runAt: middle });
    const d = await queue.enqueue("emails", {}, { runAt: early });

    expect(await claimIds("emails", 3)).toEqual([b, d, c]);
    expect(await claimIds("emails", 3)).toEqual([a]);
  });

  it("marks jobs running, counts the attempt and sets the lease", async () => {
    await queue.enqueue("emails", { n: 1 });

    const before = await databaseNow();
    const [job] = await queue.claim("emails", options);
    const after = await databaseNow();

    expect(job).toMatchObject({ status: "running", attempts: 1, payload: { n: 1 } });
    const claimedAt = (job?.lockedUntil?.getTime() ?? 0) - options.leaseMs;
    expect(claimedAt).toBeGreaterThanOrEqual(before);
    expect(claimedAt).toBeLessThanOrEqual(after);
  });

  it("returns an empty array when nothing is ready", async () => {
    expect(await queue.claim("emails", options)).toEqual([]);
  });

  it("never returns a job from another queue", async () => {
    const email = await queue.enqueue("emails", {});
    const report = await queue.enqueue("reports", {});

    expect(await claimIds("emails")).toEqual([email]);
    expect(await claimIds("reports")).toEqual([report]);
  });
});
