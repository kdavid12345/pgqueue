import { setImmediate as nextTurn, setTimeout as sleep } from "node:timers/promises";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { createQueue } from "../../src/index.js";
import { RECOVER_EXPIRED_SQL } from "../../src/sweeper.js";

// A pool with an empty database behind it. It opens no sockets, so the only timers
// in the process are the worker's and the test runner's.
function fakePool(sweep: () => Promise<{ rows: unknown[] }> = () => Promise.resolve({ rows: [] })) {
  const query = vi.fn((sql: string) =>
    sql === RECOVER_EXPIRED_SQL ? sweep() : Promise.resolve({ rows: [] }),
  );
  const sweeps = () => query.mock.calls.filter(([sql]) => sql === RECOVER_EXPIRED_SQL).length;
  return { pool: { query, connect: vi.fn() } as unknown as Pool, sweeps };
}

const activeTimers = () =>
  process.getActiveResourcesInfo().filter((resource) => resource === "Timeout").length;

describe("stopping a worker's sweeper", () => {
  it("leaves no timer behind", async () => {
    const before = activeTimers();
    const worker = createQueue({ pool: fakePool().pool }).work("emails", () => undefined, {
      pollIntervalMs: 60_000,
      sweepIntervalMs: 60_000,
    });
    await nextTurn();
    expect(activeTimers()).toBeGreaterThan(before);

    await worker.stop();
    await nextTurn();

    expect(activeTimers()).toBe(before);
  });

  it("sweeps no more after stop()", async () => {
    const { pool, sweeps } = fakePool();
    const worker = createQueue({ pool }).work("emails", () => undefined, { sweepIntervalMs: 5 });
    await vi.waitFor(() => {
      expect(sweeps()).toBeGreaterThan(1);
    });

    await worker.stop();
    const atStop = sweeps();
    await sleep(50);

    expect(sweeps()).toBe(atStop);
  });

  it("waits for a sweep that is in progress", async () => {
    let finishSweep: () => void = () => undefined;
    const { pool, sweeps } = fakePool(
      () =>
        new Promise((resolve) => {
          finishSweep = () => {
            resolve({ rows: [] });
          };
        }),
    );
    const worker = createQueue({ pool }).work("emails", () => undefined, { sweepIntervalMs: 5 });
    await vi.waitFor(() => {
      expect(sweeps()).toBe(1);
    });

    let stopped = false;
    const stopping = worker.stop().then(() => {
      stopped = true;
    });
    await sleep(30);
    expect(stopped).toBe(false);

    finishSweep();
    await stopping;
    expect(stopped).toBe(true);
  });
});
