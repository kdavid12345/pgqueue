import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createQueue,
  NonRetryableError,
  type Handler,
  type Job,
  type Queue,
  type Worker,
} from "../../src/index.js";
import { toJob, type JobRow } from "../../src/mapper.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";
import { waitFor } from "../support/wait-for.js";

// What happens to a job when its handler fails, told from the outside: enqueue a job,
// run a worker, and look at what the database says in the end.
describe("failure scenarios", () => {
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

  // Tiny delays keep the suite fast: a retry waits at most 20 ms.
  function startWorker(handler: Handler, options: { timeoutMs?: number } = {}): void {
    worker = queue.work("emails", handler, {
      pollIntervalMs: 10,
      backoff: { baseMs: 5, maxMs: 20 },
      ...options,
    });
  }

  async function findJob(id: string): Promise<Job> {
    const { rows } = await db.pool.query<JobRow>("SELECT * FROM pgqueue.jobs WHERE id = $1", [id]);
    const [row] = rows;
    if (!row) throw new Error(`No job with id ${id}`);
    return toJob(row);
  }

  async function untilFinished(id: string): Promise<Job> {
    await waitFor(async () => {
      const { status } = await findJob(id);
      return status === "succeeded" || status === "dead";
    });
    return findJob(id);
  }

  it("a handler that fails twice succeeds on the third attempt", async () => {
    const id = await queue.enqueue("emails", {}, { maxAttempts: 5 });
    let calls = 0;

    startWorker(() => {
      calls++;
      if (calls <= 2) throw new Error(`flaky, failure ${String(calls)}`);
    });

    const job = await untilFinished(id);
    expect(job.status).toBe("succeeded");
    expect(job.attempts).toBe(3);
    expect(calls).toBe(3);
    expect(job.lastError).toBe("flaky, failure 2"); // the last failure stays on record
  });

  it("a handler that always fails ends dead after maxAttempts, with its last error", async () => {
    const id = await queue.enqueue("emails", {}, { maxAttempts: 3 });
    let calls = 0;

    startWorker(() => {
      calls++;
      throw new Error(`database unreachable (try ${String(calls)})`);
    });

    const job = await untilFinished(id);
    expect(job.status).toBe("dead");
    expect(job.attempts).toBe(3);
    expect(calls).toBe(3);
    expect(job.lastError).toBe("database unreachable (try 3)");
    expect(job.finishedAt).toBeInstanceOf(Date);
  });

  it("a NonRetryableError ends the job after one attempt, whatever maxAttempts says", async () => {
    const id = await queue.enqueue("emails", {}, { maxAttempts: 5 });
    let calls = 0;

    startWorker(() => {
      calls++;
      throw new NonRetryableError("user 42 does not exist");
    });

    const job = await untilFinished(id);
    expect(job.status).toBe("dead");
    expect(job.attempts).toBe(1);
    expect(calls).toBe(1);
    expect(job.lastError).toBe("user 42 does not exist");
  });

  it("a handler that times out is tried again, and succeeds the second time", async () => {
    const id = await queue.enqueue("emails", {}, { maxAttempts: 3 });
    let calls = 0;

    startWorker(
      async (_job, signal) => {
        calls++;
        if (calls === 1) {
          // Hangs until the worker gives up and aborts the signal.
          await new Promise<void>((resolve) => {
            signal.addEventListener("abort", () => {
              resolve();
            });
          });
        }
      },
      { timeoutMs: 50 },
    );

    const job = await untilFinished(id);
    expect(job.status).toBe("succeeded");
    expect(job.attempts).toBe(2);
    expect(job.lastError).toBe("Handler timed out after 50 ms");
  });

  it("a failing job does not hold up the other jobs in its queue", async () => {
    // One slot, and the bad job is first in line and keeps being retried.
    const bad = await queue.enqueue("emails", { bad: true }, { maxAttempts: 4 });
    const good = await Promise.all(
      [1, 2, 3].map((n) => queue.enqueue("emails", { n }, { maxAttempts: 4 })),
    );
    const processed: number[] = [];

    startWorker((job) => {
      const payload = job.payload as { bad?: true; n?: number };
      if (payload.bad) throw new Error("this one never works");
      processed.push(payload.n ?? 0);
    });

    for (const id of good) expect((await untilFinished(id)).status).toBe("succeeded");
    expect([...processed].sort()).toEqual([1, 2, 3]);
    expect((await untilFinished(bad)).status).toBe("dead");
  });
});
