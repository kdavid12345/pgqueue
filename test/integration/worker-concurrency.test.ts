import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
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

describe("worker concurrency", () => {
  let db: TestDatabase;
  let queue: Queue;
  const workers: Worker[] = [];

  // Long enough that a test relying on the next poll would time out.
  const pollIntervalMs = 3_000;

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
  });

  function work(handler: Handler<Numbered>, options: WorkerOptions = {}): void {
    workers.push(queue.work("numbers", handler, { pollIntervalMs, ...options }));
  }

  async function enqueueMany(count: number): Promise<void> {
    for (let n = 0; n < count; n++) await queue.enqueue("numbers", { n });
  }

  // Runs ten jobs of 100 ms each and reports what happened.
  async function runTenJobs(options: WorkerOptions): Promise<{ peak: number; elapsedMs: number }> {
    await enqueueMany(10);
    let running = 0;
    let peak = 0;
    let done = 0;
    const startedAt = performance.now();

    work(async () => {
      peak = Math.max(peak, ++running);
      await sleep(100);
      running--;
      done++;
    }, options);

    await waitFor(() => done === 10);
    return { peak, elapsedMs: performance.now() - startedAt };
  }

  it("runs exactly `concurrency` jobs at once, in about four batches of three", async () => {
    const { peak, elapsedMs } = await runTenJobs({ concurrency: 3 });

    expect(peak).toBe(3);
    // Four batches take 400 ms. One at a time would take at least 1000 ms.
    expect(elapsedMs).toBeLessThan(800);
  });

  it("runs one job at a time by default", async () => {
    const { peak } = await runTenJobs({});

    expect(peak).toBe(1);
  });

  it("refills a free slot while another job is still running", async () => {
    await enqueueMany(4);
    let openGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    const finished: number[] = [];

    work(
      async (job) => {
        if (job.payload.n === 0) await gate;
        finished.push(job.payload.n);
      },
      { concurrency: 2 },
    );

    // Jobs 1 to 3 pass through the second slot while job 0 occupies the first.
    try {
      await waitFor(() => finished.length === 3, 1_000);
      expect(finished).toEqual([1, 2, 3]);
    } finally {
      openGate();
    }
  });
});
