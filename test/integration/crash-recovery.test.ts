import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createQueue, type Job, type Queue, type Worker } from "../../src/index.js";
import { toJob, type JobRow } from "../../src/mapper.js";
import { startChildWorker, type ChildWorker } from "../support/child-worker.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";
import { waitFor } from "../support/wait-for.js";

describe("recovery after a worker process is killed", () => {
  let db: TestDatabase;
  let queue: Queue;
  let child: ChildWorker | undefined;
  let worker: Worker | undefined;

  beforeAll(async () => {
    db = await createTestDatabase();
    queue = createQueue({ pool: db.pool });
    await queue.migrate();
  });

  afterAll(async () => {
    await db.drop();
  });

  afterEach(async () => {
    await child?.kill();
    await worker?.stop();
  });

  async function findJob(id: string): Promise<Job> {
    const { rows } = await db.pool.query<JobRow>("SELECT * FROM pgqueue.jobs WHERE id = $1", [id]);
    const [row] = rows;
    if (!row) throw new Error(`No job with id ${id}`);
    return toJob(row);
  }

  it("a second worker finishes the job the killed one was running", async () => {
    const id = await queue.enqueue("emails", {});
    child = startChildWorker(db.url);
    expect(await child.started).toBe(id);

    await child.kill();
    // The dead process could not report anything, so the job still looks busy.
    expect(await findJob(id)).toMatchObject({ status: "running", attempts: 1 });

    worker = queue.work("emails", () => undefined, {
      leaseMs: 300,
      sweepIntervalMs: 100,
      pollIntervalMs: 50,
    });

    await waitFor(async () => (await findJob(id)).status === "succeeded");
    const job = await findJob(id);
    expect(job.attempts).toBe(2);
    expect(job.lastError).toMatch(/lease expired/i);
  });
});
