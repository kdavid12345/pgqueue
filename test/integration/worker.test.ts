import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createQueue,
  type Handler,
  type Queue,
  type Worker,
  type WorkerOptions,
} from "../../src/index.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";
import { waitFor } from "../support/wait-for.js";

interface Numbered {
  n: number;
}

describe("worker", () => {
  let db: TestDatabase;
  let queue: Queue;
  const workers: Worker[] = [];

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
    await Promise.all(workers.splice(0).map((worker) => worker.stop()));
    vi.restoreAllMocks();
  });

  function work(handler: Handler<Numbered>, options: WorkerOptions): void {
    workers.push(queue.work("numbers", handler, options));
  }

  async function countSucceeded(): Promise<number | undefined> {
    const { rows } = await db.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pgqueue.jobs WHERE status = 'succeeded'",
    );
    return rows[0]?.n;
  }

  it("processes jobs enqueued before it starts", async () => {
    for (let n = 0; n < 3; n++) await queue.enqueue("numbers", { n });

    work(() => undefined, { pollIntervalMs: 100 });

    await waitFor(async () => (await countSucceeded()) === 3);
  });

  it("picks up a job enqueued while it is idle within about one poll interval", async () => {
    const poolQuery = vi.spyOn(db.pool, "query");
    const handler = vi.fn<Handler<Numbered>>();
    work(handler, { pollIntervalMs: 200 });
    await waitFor(() => poolQuery.mock.calls.length > 0);

    await queue.enqueue("numbers", { n: 1 });

    await waitFor(() => handler.mock.calls.length === 1, 600);
  });

  it("does not claim again immediately when there is nothing to do", async () => {
    const poolQuery = vi.spyOn(db.pool, "query");

    work(() => undefined, { pollIntervalMs: 100 });
    // A fixed wait on purpose: the test counts what happens in a period of time.
    await sleep(500);

    // About 5 polls. A spinning loop would make hundreds.
    expect(poolQuery.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(poolQuery.mock.calls.length).toBeLessThanOrEqual(6);
  });

  it("claims the next job without waiting after running one", async () => {
    for (let n = 0; n < 5; n++) await queue.enqueue("numbers", { n });
    const handler = vi.fn<Handler<Numbered>>();

    work(handler, { pollIntervalMs: 2_000 });

    await waitFor(() => handler.mock.calls.length === 5, 1_000);
  });

  it("runs jobs in runAt order", async () => {
    for (const n of [3, 1, 2]) {
      await queue.enqueue("numbers", { n }, { runAt: new Date(Date.UTC(2020, 0, n)) });
    }
    const seen: number[] = [];

    work(
      (job) => {
        seen.push(job.payload.n);
      },
      { pollIntervalMs: 100 },
    );

    await waitFor(() => seen.length === 3);
    expect(seen).toEqual([1, 2, 3]);
  });
});
