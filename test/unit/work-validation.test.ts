import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { createQueue, InvalidJobError, type Handler, type WorkerOptions } from "../../src/index.js";

describe("work input validation", () => {
  const query = vi.fn();
  const queue = createQueue({ pool: { query, connect: vi.fn() } as unknown as Pool });
  const handler = () => undefined;

  // `unknown` because JavaScript callers can pass anything.
  function expectRejected(
    message: RegExp,
    name: unknown,
    jobHandler: unknown,
    options?: unknown,
  ): void {
    const start = () => queue.work(name as string, jobHandler as Handler, options as WorkerOptions);

    expect(start).toThrow(InvalidJobError);
    expect(start).toThrow(message);
    expect(query).not.toHaveBeenCalled();
  }

  it.each(["", "   ", "a".repeat(256), 42])("rejects the queue name %j", (name) => {
    expectRejected(/queue name/i, name, handler);
  });

  it.each([undefined, null, "send"])("rejects the handler %j", (jobHandler) => {
    expectRejected(/handler must be a function/i, "emails", jobHandler);
  });

  it.each([null, 5])("rejects the options %j", (options) => {
    expectRejected(/options must be an object/i, "emails", handler, options);
  });

  it.each([0, -1, 1.5, Number.NaN, 2 ** 31, "3"])("rejects concurrency %j", (value) => {
    expectRejected(/concurrency must be an integer/i, "emails", handler, { concurrency: value });
  });

  it.each([null, "log"])("rejects onError %j", (value) => {
    expectRejected(/onError must be a function/i, "emails", handler, { onError: value });
  });

  it.each([0, -1, 1.5, Number.NaN, 2 ** 31, "100", null])("rejects timeoutMs %j", (value) => {
    expectRejected(/timeoutMs must be an integer/i, "emails", handler, { timeoutMs: value });
  });

  it.each([0, -1, 1.5, Number.NaN, 2 ** 31, "100", null])("rejects sweepIntervalMs %j", (value) => {
    expectRejected(/sweepIntervalMs must be an integer/i, "emails", handler, {
      sweepIntervalMs: value,
    });
  });

  it.each([0, -1, 1.5, Number.NaN, 2 ** 31, "100", null])("rejects leaseMs %j", (value) => {
    expectRejected(/leaseMs must be an integer/i, "emails", handler, { leaseMs: value });
  });

  it.each([null, 5, "fast"])("rejects backoff %j", (value) => {
    expectRejected(/backoff must be an object/i, "emails", handler, { backoff: value });
  });

  it.each([
    [{ baseMs: -1 }, /backoff\.baseMs must be an integer/i],
    [{ maxMs: 0 }, /backoff\.maxMs must be an integer/i],
    [{ baseMs: 100, maxMs: 50 }, /must not be smaller than backoff\.baseMs/i],
  ])("rejects backoff %j at work() time", (backoff, message) => {
    expectRejected(message, "emails", handler, { backoff });
  });

  it.each([0, -1, 1.5, Number.NaN, 2 ** 31, "100"])("rejects pollIntervalMs %j", (value) => {
    expectRejected(/pollIntervalMs must be an integer/i, "emails", handler, {
      pollIntervalMs: value,
    });
  });
});
