import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createQueue, type Job, type Queue, type Worker } from "../../src/index.js";
import { toJob, type JobRow } from "../../src/mapper.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";
import { waitFor } from "../support/wait-for.js";

describe("worker backoff option", () => {
  let db: TestDatabase;
  let queue: Queue;
  let worker: Worker | undefined;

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

  afterEach(async () => {
    await worker?.stop();
  });

  async function findJob(id: string): Promise<Job> {
    const { rows } = await db.pool.query<JobRow>("SELECT * FROM pgqueue.jobs WHERE id = $1", [id]);
    const [row] = rows;
    if (!row) throw new Error(`No job with id ${id}`);
    return toJob(row);
  }

  it("runs a three-attempt failure sequence in well under a second with a small baseMs", async () => {
    const id = await queue.enqueue("emails", {}, { maxAttempts: 3 });
    const startedAt = performance.now();

    worker = queue.work(
      "emails",
      () => {
        throw new Error("always fails");
      },
      { pollIntervalMs: 10, backoff: { baseMs: 10, maxMs: 20 } },
    );

    await waitFor(async () => (await findJob(id)).status === "dead", 5_000);
    expect(performance.now() - startedAt).toBeLessThan(1_000);
    expect(await findJob(id)).toMatchObject({ attempts: 3, lastError: "always fails" });
  });
});
