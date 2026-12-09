import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "../../src/index.js";
import { runJob } from "../../src/worker.js";

describe("the handler timeout timer", () => {
  const query = vi.fn();
  const pool = { query } as unknown as Pool;
  const job: Job = {
    id: "1",
    queue: "emails",
    uniqueKey: null,
    payload: {},
    status: "running",
    attempts: 1,
    maxAttempts: 1,
    runAt: new Date(0),
    lockedUntil: null,
    lastError: null,
    createdAt: new Date(0),
    finishedAt: null,
  };

  beforeEach(() => {
    vi.useFakeTimers();
    query.mockResolvedValue({ rows: [{ id: "1" }] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["returns", () => undefined],
    ["resolves", () => Promise.resolve()],
    [
      "throws",
      () => {
        throw new Error("boom");
      },
    ],
    ["rejects", () => Promise.reject(new Error("boom"))],
  ])("is cleared when the handler %s, so the process can exit", async (_label, handler) => {
    await runJob(pool, job, handler, { timeoutMs: 60_000 });

    expect(vi.getTimerCount()).toBe(0);
  });

  it("is cleared after it fires", async () => {
    const run = runJob(pool, job, () => new Promise<void>(() => undefined), { timeoutMs: 60_000 });

    await vi.advanceTimersByTimeAsync(60_000);
    await run;

    expect(vi.getTimerCount()).toBe(0);
  });

  it("is not started when there is no timeout", async () => {
    await runJob(pool, job, () => undefined);

    expect(vi.getTimerCount()).toBe(0);
  });
});
