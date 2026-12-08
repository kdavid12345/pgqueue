import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueue, type Handler, type Queue, type Worker } from "../../src/index.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";
import { waitFor } from "../support/wait-for.js";

describe("worker.stop", () => {
  let db: TestDatabase;
  let queue: Queue;
  let worker: Worker | undefined;
  let openGate: () => void;
  let gate: Promise<void>;

  // Long enough that waiting out a poll would be obvious.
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
    gate = new Promise((resolve) => {
      openGate = resolve;
    });
  });

  afterEach(async () => {
    openGate();
    await worker?.stop();
    vi.restoreAllMocks();
  });

  function work(handler: Handler): Worker {
    worker = queue.work("emails", handler, { pollIntervalMs });
    return worker;
  }

  function spyOnClaims(): () => number {
    const query = vi.spyOn(db.pool, "query");
    return () =>
      query.mock.calls.filter(([sql]) => typeof sql === "string" && sql.includes("SKIP LOCKED"))
        .length;
  }

  async function statuses(): Promise<string[]> {
    const { rows } = await db.pool.query<{ status: string }>(
      "SELECT status FROM pgqueue.jobs ORDER BY id",
    );
    return rows.map((row) => row.status);
  }

  it("resolves only after the running job is finished and marked, and takes nothing new", async () => {
    for (let n = 0; n < 3; n++) await queue.enqueue("emails", {});
    const claims = spyOnClaims();
    const handler = vi.fn<Handler>(() => gate);
    const running = work(handler);
    await waitFor(() => handler.mock.calls.length === 1);

    let stopped = false;
    const stopping = running.stop().then(() => {
      stopped = true;
    });
    // A fixed wait on purpose: it shows that something does not happen.
    await sleep(100);
    expect(stopped).toBe(false);

    openGate();
    await stopping;

    expect(await statuses()).toEqual(["succeeded", "pending", "pending"]);
    expect(claims()).toBe(1);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("returns the same promise when called twice", async () => {
    const running = work(() => undefined);

    const first = running.stop();

    expect(running.stop()).toBe(first);
    await first;
  });

  it("claims nothing when stopped before it has started", async () => {
    await queue.enqueue("emails", {});
    const claims = spyOnClaims();

    await work(() => undefined).stop();

    expect(claims()).toBe(0);
    expect(await statuses()).toEqual(["pending"]);
  });

  it.each([
    ["while it is claiming", 0],
    ["while it is sleeping", 100],
  ])("stops an idle worker at once %s", async (_label, delayMs) => {
    const claims = spyOnClaims();
    const running = work(() => undefined);
    await waitFor(() => claims() === 1);
    if (delayMs > 0) await sleep(delayMs);

    const startedAt = performance.now();
    await running.stop();

    expect(performance.now() - startedAt).toBeLessThan(500);
    expect(claims()).toBe(1);
  });
});
