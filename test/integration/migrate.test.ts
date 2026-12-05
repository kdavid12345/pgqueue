import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "../../src/migrate.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";

describe("migrate", () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase();
  });

  afterAll(async () => {
    await db.drop();
  });

  it("creates the jobs table", async () => {
    await migrate(db.pool);
    const { rows } = await db.pool.query<{ exists: boolean }>(
      "SELECT to_regclass('pgqueue.jobs') IS NOT NULL AS exists",
    );
    expect(rows[0]?.exists).toBe(true);
  });

  it("is safe to run twice", async () => {
    await migrate(db.pool);
    await migrate(db.pool);
    const { rows } = await db.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pgqueue.migrations",
    );
    expect(rows[0]?.n).toBe(1);
  });

  it("is safe to run from several processes at once", async () => {
    const fresh = await createTestDatabase();
    try {
      await Promise.all([migrate(fresh.pool), migrate(fresh.pool), migrate(fresh.pool)]);
      const { rows } = await fresh.pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pgqueue.migrations",
      );
      expect(rows[0]?.n).toBe(1);
    } finally {
      await fresh.drop();
    }
  });
});
