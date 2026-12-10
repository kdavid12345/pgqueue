import { setTimeout as sleep } from "node:timers/promises";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createQueue, type Queue, type Worker } from "../../src/index.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";
import { waitFor } from "../support/wait-for.js";

const HANDLER_MS = 200;

describe("a worker on a pool of two connections", () => {
  let db: TestDatabase;
  let queue: Queue;
  let worker: Worker | undefined;

  beforeAll(async () => {
    // The timeout turns a deadlock into a failure instead of a hung test.
    db = await createTestDatabase({ max: 2, connectionTimeoutMillis: 2_000 });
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

  async function enqueue(count: number): Promise<void> {
    for (let n = 0; n < count; n++) await queue.enqueue("emails", { n });
  }

  async function countSucceeded(): Promise<number> {
    const { rows } = await db.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pgqueue.jobs WHERE status = 'succeeded'",
    );
    return rows[0]?.n ?? 0;
  }

  it("runs ten slow jobs at once, without any query waiting for a connection", async () => {
    await enqueue(30);
    // Time spent waiting for a connection counts towards a query's duration.
    const durations: number[] = [];
    const timed = {
      query: async (sql: string, values?: unknown[]) => {
        const startedAt = performance.now();
        try {
          return await db.pool.query(sql, values);
        } finally {
          durations.push(performance.now() - startedAt);
        }
      },
      connect: () => db.pool.connect(),
    } as unknown as Pool;
    let running = 0;
    let mostRunning = 0;
    let done = 0;

    worker = createQueue({ pool: timed }).work(
      "emails",
      async () => {
        mostRunning = Math.max(mostRunning, ++running);
        await sleep(HANDLER_MS);
        running--;
        done++;
      },
      { concurrency: 10, pollIntervalMs: 10 },
    );

    await waitFor(() => done === 30);
    await waitFor(async () => (await countSucceeded()) === 30);
    expect(mostRunning).toBe(10);
    // A query that had to wait for a handler would take about HANDLER_MS.
    expect(Math.max(...durations)).toBeLessThan(HANDLER_MS * 0.75);
  });

  it("does not deadlock when handlers use the same pool", async () => {
    await enqueue(20);

    worker = queue.work(
      "emails",
      async () => {
        const client = await db.pool.connect();
        try {
          await client.query("BEGIN");
          await client.query("SELECT pg_sleep(0.01)");
          await client.query("COMMIT");
        } finally {
          client.release();
        }
      },
      { concurrency: 10, pollIntervalMs: 10 },
    );

    await waitFor(async () => (await countSucceeded()) === 20);
  });

  it("leaves every connection to a handler that wants them all", async () => {
    await enqueue(1);

    worker = queue.work(
      "emails",
      async () => {
        const first = await db.pool.connect();
        try {
          const second = await db.pool.connect();
          second.release();
        } finally {
          first.release();
        }
      },
      { pollIntervalMs: 60_000 },
    );

    await waitFor(async () => (await countSucceeded()) === 1);
  });
});
