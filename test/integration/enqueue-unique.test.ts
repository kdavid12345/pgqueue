import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createQueue, type Job, type Queue } from "../../src/index.js";
import { toJob, type JobRow } from "../../src/mapper.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";

describe("enqueue with a uniqueKey", () => {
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

  async function countJobs(): Promise<number | undefined> {
    const { rows } = await db.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pgqueue.jobs",
    );
    return rows[0]?.n;
  }

  async function findJob(id: string): Promise<Job> {
    const { rows } = await db.pool.query<JobRow>("SELECT * FROM pgqueue.jobs WHERE id = $1", [id]);
    const [row] = rows;
    if (!row) throw new Error(`No job with id ${id}`);
    return toJob(row);
  }

  it("returns the same id for the same key in the same queue, and creates one job", async () => {
    const first = await queue.enqueue("emails", { n: 1 }, { uniqueKey: "welcome-42" });
    const second = await queue.enqueue("emails", { n: 2 }, { uniqueKey: "welcome-42" });

    expect(second).toBe(first);
    expect(await countJobs()).toBe(1);
  });

  it("keeps the first job as it was, ignoring the later payload", async () => {
    const id = await queue.enqueue("emails", { n: 1 }, { uniqueKey: "welcome-42" });
    await queue.enqueue("emails", { n: 2 }, { uniqueKey: "welcome-42", maxAttempts: 9 });

    expect(await findJob(id)).toMatchObject({
      payload: { n: 1 },
      maxAttempts: 5,
      uniqueKey: "welcome-42",
    });
  });

  it("gives the same key in another queue its own job", async () => {
    const email = await queue.enqueue("emails", {}, { uniqueKey: "welcome-42" });
    const sms = await queue.enqueue("sms", {}, { uniqueKey: "welcome-42" });

    expect(sms).not.toBe(email);
    expect(await countJobs()).toBe(2);
  });

  it("treats different keys as different jobs", async () => {
    const a = await queue.enqueue("emails", {}, { uniqueKey: "a" });
    const b = await queue.enqueue("emails", {}, { uniqueKey: "b" });

    expect(b).not.toBe(a);
  });

  it("leaves jobs without a key alone", async () => {
    await queue.enqueue("emails", {});
    await queue.enqueue("emails", {});
    await queue.enqueue("emails", {}, { uniqueKey: "only-one-with-a-key" });

    expect(await countJobs()).toBe(3);
  });

  it("still deduplicates while the job is running", async () => {
    const id = await queue.enqueue("emails", {}, { uniqueKey: "welcome-42" });
    await queue.claim("emails", { limit: 1, leaseMs: 30_000 });

    expect(await queue.enqueue("emails", {}, { uniqueKey: "welcome-42" })).toBe(id);
    expect(await countJobs()).toBe(1);
  });

  it.each(["succeeded", "dead"])("allows the key again once the job is %s", async (status) => {
    const first = await queue.enqueue("emails", {}, { uniqueKey: "welcome-42" });
    await db.pool.query("UPDATE pgqueue.jobs SET status = $1 WHERE id = $2", [status, first]);

    const second = await queue.enqueue("emails", {}, { uniqueKey: "welcome-42" });

    expect(second).not.toBe(first);
    expect(await countJobs()).toBe(2);
  });

  it("creates exactly one job when many enqueues with the same key run at once", async () => {
    const ids = await Promise.all(
      Array.from({ length: 30 }, (_, n) => queue.enqueue("emails", { n }, { uniqueKey: "burst" })),
    );

    expect(new Set(ids).size).toBe(1);
    expect(await countJobs()).toBe(1);
  });

  it("frees the key when the caller's transaction rolls back", async () => {
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      await queue.enqueue("emails", {}, { uniqueKey: "welcome-42", client });
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }

    const id = await queue.enqueue("emails", {}, { uniqueKey: "welcome-42" });

    expect(await countJobs()).toBe(1);
    expect(await findJob(id)).toMatchObject({ uniqueKey: "welcome-42" });
  });
});
