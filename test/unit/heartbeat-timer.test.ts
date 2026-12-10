import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startHeartbeat } from "../../src/heartbeat.js";

describe("the heartbeat timer", () => {
  const query = vi.fn();
  const pool = { query } as unknown as Pool;
  const job = { id: "1", attempts: 1 };
  const onLost = vi.fn();
  const onError = vi.fn();

  const start = () => startHeartbeat(pool, job, 300, { onLost, onError });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    query.mockResolvedValue({ rows: [{ id: "1" }] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("extends the lease every third of it", async () => {
    const stop = start();

    await vi.advanceTimersByTimeAsync(99);
    expect(query).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(query).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(query).toHaveBeenCalledTimes(3);

    await stop();
  });

  it("stops for good when told to", async () => {
    const stop = start();
    await vi.advanceTimersByTimeAsync(100);

    await stop();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(query).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports a lost lease once, and gives up", async () => {
    query.mockResolvedValue({ rows: [] });
    const stop = start();

    await vi.advanceTimersByTimeAsync(10_000);

    expect(onLost).toHaveBeenCalledOnce();
    expect(query).toHaveBeenCalledOnce();
    await stop();
  });

  it("reports a database error and tries again, without calling the lease lost", async () => {
    const outage = new Error("connection refused");
    query.mockRejectedValueOnce(outage);
    const stop = start();

    await vi.advanceTimersByTimeAsync(200);

    expect(onError).toHaveBeenCalledExactlyOnceWith(outage);
    expect(onLost).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(2);
    await stop();
  });
});
