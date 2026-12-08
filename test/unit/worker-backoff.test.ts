import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { startWorker } from "../../src/worker.js";
import { waitFor } from "../support/wait-for.js";

describe("worker backoff after errors", () => {
  it("waits longer after each failure, up to a cap", async () => {
    const calledAt: number[] = [];
    const query = vi.fn(() => {
      calledAt.push(performance.now());
      return Promise.reject(new Error("down"));
    });

    const worker = startWorker(
      { query } as unknown as Pool,
      "emails",
      () => undefined,
      { pollIntervalMs: 20, onError: () => undefined },
      { random: () => 1, maxErrorDelayMs: 80 },
    );
    await waitFor(() => calledAt.length >= 6);
    await worker.stop();

    const gaps = calledAt.slice(1, 6).map((time, i) => time - (calledAt[i] ?? 0));
    // A few milliseconds of slack, because timers can fire slightly early.
    [20, 40, 80, 80, 80].forEach((expected, i) => {
      expect(gaps[i]).toBeGreaterThanOrEqual(expected - 5);
    });
    // Without the cap, the fifth wait would be 320 ms.
    expect(gaps[4]).toBeLessThan(250);
  });
});
