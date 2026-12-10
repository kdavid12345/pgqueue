import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueue } from "../../src/index.js";

describe("worker.stop() without a timeout", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives a stuck handler 30 seconds, then resolves and leaves no timer", async () => {
    let claimed = false;
    const query = vi.fn((sql: string) => {
      const isClaim = sql.includes("attempts = job.attempts + 1");
      const rows = isClaim && claimed ? [] : [{ id: "1", attempts: 1 }];
      if (isClaim) claimed = true;
      return Promise.resolve({ rows });
    });
    const handler = vi.fn(() => new Promise<void>(() => undefined));
    const worker = createQueue({ pool: { query, connect: vi.fn() } as unknown as Pool }).work(
      "emails",
      handler,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(handler).toHaveBeenCalledOnce();

    let stopped = false;
    void worker.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(stopped).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
