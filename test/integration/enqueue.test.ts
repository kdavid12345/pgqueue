import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createQueue, type Job, type Queue } from "../../src/index.js";
import { toJob, type JobRow } from "../../src/mapper.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";

describe("enqueue", () => {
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

  async function findJob(id: string): Promise<Job> {
    const { rows } = await db.pool.query<JobRow>("SELECT * FROM pgqueue.jobs WHERE id = $1", [id]);
    const [row] = rows;
    if (!row) throw new Error(`No job with id ${id}`);
    return toJob(row);
  }

  it("returns the id of the inserted job", async () => {
    const id = await queue.enqueue("emails", { to: "a@example.com" });

    const job = await findJob(id);
    expect(job.id).toBe(id);
    expect(job.queue).toBe("emails");
  });

  it("applies the defaults", async () => {
    const id = await queue.enqueue("emails", {});

    const job = await findJob(id);
    expect(job).toMatchObject({ status: "pending", attempts: 0, maxAttempts: 5 });

    // Compared inside the database, so host and container clocks cannot disagree.
    const { rows } = await db.pool.query<{ near: boolean }>(
      "SELECT run_at BETWEEN now() - interval '5 seconds' AND now() AS near FROM pgqueue.jobs WHERE id = $1",
      [id],
    );
    expect(rows[0]?.near).toBe(true);
  });

  it("stores a custom runAt and maxAttempts", async () => {
    const runAt = new Date("2030-05-01T12:30:00.123Z");

    const id = await queue.enqueue("emails", {}, { runAt, maxAttempts: 2 });

    expect(await findJob(id)).toMatchObject({ runAt, maxAttempts: 2 });
  });

  it.each([
    ["a nested object", { user: { id: 7, tags: ["a", "b"] }, items: [{ qty: 1 }], note: null }],
    ["a top-level array", [1, [2, 3], { four: 4 }]],
    ["a string", "hello"],
  ])("round-trips %s as JSON", async (_label, payload) => {
    const id = await queue.enqueue("emails", payload);

    expect((await findJob(id)).payload).toStrictEqual(payload);
  });
});
