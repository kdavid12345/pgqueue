import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "../../src/migrate.js";
import { migrations } from "../../src/migrations.js";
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

  it("creates a partial unique index for deduplication", async () => {
    await migrate(db.pool);
    const { rows } = await db.pool.query<{ indexdef: string }>(
      "SELECT indexdef FROM pg_indexes WHERE schemaname = 'pgqueue' AND indexname = 'jobs_unique_key_idx'",
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]?.indexdef).toMatch(/CREATE UNIQUE INDEX/);
    expect(rows[0]?.indexdef).toMatch(/\(queue, unique_key\)/);
    expect(rows[0]?.indexdef).toMatch(/WHERE .*'pending'.*'running'/);
  });

  it("is safe to run twice", async () => {
    await migrate(db.pool);
    await migrate(db.pool);
    const { rows } = await db.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pgqueue.migrations",
    );
    expect(rows[0]?.n).toBe(migrations.length);
  });

  it("is safe to run from several processes at once", async () => {
    const fresh = await createTestDatabase();
    try {
      await Promise.all([migrate(fresh.pool), migrate(fresh.pool), migrate(fresh.pool)]);
      const { rows } = await fresh.pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pgqueue.migrations",
      );
      expect(rows[0]?.n).toBe(migrations.length);
    } finally {
      await fresh.drop();
    }
  });
});
