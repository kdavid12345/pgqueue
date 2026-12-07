import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createQueue } from "../../src/index.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";

describe("createQueue", () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase();
  });

  afterAll(async () => {
    await db.drop();
  });

  it("migrates the schema, and can do it twice", async () => {
    const queue = createQueue({ pool: db.pool });

    await queue.migrate();
    await queue.migrate();

    const { rows } = await db.pool.query<{ exists: boolean }>(
      "SELECT to_regclass('pgqueue.jobs') IS NOT NULL AS exists",
    );
    expect(rows[0]?.exists).toBe(true);
  });
});
