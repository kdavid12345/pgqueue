import type { PoolClient } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueue, type Queue } from "../../src/index.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";

describe("enqueue inside a caller's transaction", () => {
  let db: TestDatabase;
  let queue: Queue;
  let client: PoolClient;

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
    client = await db.pool.connect();
    await client.query("BEGIN");
  });

  afterEach(() => {
    // Destroy the connection, so a failed test cannot leave a transaction open.
    client.release(true);
    vi.restoreAllMocks();
  });

  // Counts through the pool, so it only sees committed jobs.
  async function countJobs(): Promise<number | undefined> {
    const { rows } = await db.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pgqueue.jobs",
    );
    return rows[0]?.n;
  }

  it("leaves no job after ROLLBACK", async () => {
    await queue.enqueue("emails", {}, { client });
    await client.query("ROLLBACK");

    expect(await countJobs()).toBe(0);
  });

  it("creates exactly one job on COMMIT, invisible to others until then", async () => {
    await queue.enqueue("emails", {}, { client });
    expect(await countJobs()).toBe(0);

    await client.query("COMMIT");

    expect(await countJobs()).toBe(1);
  });

  it("uses the pool when no client is given", async () => {
    const poolQuery = vi.spyOn(db.pool, "query");

    await queue.enqueue("emails", {});

    expect(poolQuery).toHaveBeenCalledOnce();
    await client.query("ROLLBACK");
    expect(await countJobs()).toBe(1);
  });
});
