import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createQueue, type Queue, type Worker } from "../../src/index.js";
import { RECOVER_EXPIRED_SQL } from "../../src/sweeper.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";
import { waitFor } from "../support/wait-for.js";

describe("sweeping expired jobs", () => {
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

  // Jobs left behind by a worker that died: running, with a lease in the past.
  async function abandonJobs(count: number, name = "emails"): Promise<void> {
    await db.pool.query(
      `INSERT INTO pgqueue.jobs (queue, payload, status, attempts, locked_until)
       SELECT $1, '{}', 'running', 1, now() - interval '1 second'
       FROM generate_series(1, $2)`,
      [name, count],
    );
  }

  async function countByStatus(status: string): Promise<number> {
    const { rows } = await db.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pgqueue.jobs WHERE status = $1",
      [status],
    );
    return rows[0]?.n ?? 0;
  }

  it("a worker recovers an expired job and runs it, with no manual call", async () => {
    await abandonJobs(1);
    const attempts: number[] = [];

    worker = queue.work(
      "emails",
      (job) => {
        attempts.push(job.attempts);
      },
      { pollIntervalMs: 10, sweepIntervalMs: 20 },
    );

    await waitFor(async () => (await countByStatus("succeeded")) === 1);
    expect(attempts).toEqual([2]);
  });

  it("queue.sweep() recovers every expired job, however many, and says how many", async () => {
    await abandonJobs(250);

    expect(await queue.sweep()).toBe(250);
    expect(await countByStatus("pending")).toBe(250);
  });

  it("two sweeps at the same moment recover each job exactly once", async () => {
    await abandonJobs(500);

    const [first, second] = await Promise.all([queue.sweep(), queue.sweep()]);

    expect(first + second).toBe(500);
    expect(await countByStatus("pending")).toBe(500);
  });

  it("reports a failing sweep through onError, and keeps working and sweeping", async () => {
    const outage = new Error("sweep failed");
    let failuresLeft = 2;
    const flaky = {
      query: (sql: string, values?: unknown[]) => {
        if (sql === RECOVER_EXPIRED_SQL && failuresLeft > 0) {
          failuresLeft--;
          return Promise.reject(outage);
        }
        return db.pool.query(sql, values);
      },
      connect: () => db.pool.connect(),
    } as unknown as Pool;
    await abandonJobs(1);
    const errors: unknown[] = [];

    worker = createQueue({ pool: flaky }).work("emails", () => undefined, {
      pollIntervalMs: 10,
      sweepIntervalMs: 20,
      onError: (error) => {
        errors.push(error);
      },
    });

    await waitFor(async () => (await countByStatus("succeeded")) === 1);
    expect(errors).toEqual([outage, outage]);
  });
});
