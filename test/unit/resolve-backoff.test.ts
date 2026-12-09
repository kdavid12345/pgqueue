import { describe, expect, it } from "vitest";
import { InvalidJobError } from "../../src/index.js";
import { computeBackoff, DEFAULT_BACKOFF, resolveBackoff } from "../../src/retry.js";

describe("resolveBackoff", () => {
  it("uses the defaults when the option is omitted", () => {
    expect(resolveBackoff(undefined)).toEqual(DEFAULT_BACKOFF);
    expect(resolveBackoff({})).toEqual(DEFAULT_BACKOFF);
  });

  it("accepts baseMs and maxMs, and fills in what is missing", () => {
    expect(resolveBackoff({ baseMs: 10, maxMs: 200 })).toEqual({ baseMs: 10, maxMs: 200 });
    expect(resolveBackoff({ baseMs: 10 })).toEqual({ baseMs: 10, maxMs: DEFAULT_BACKOFF.maxMs });
    expect(resolveBackoff({ maxMs: 5_000 })).toEqual({
      baseMs: DEFAULT_BACKOFF.baseMs,
      maxMs: 5_000,
    });
  });

  it("accepts maxMs equal to baseMs, which makes the delay constant", () => {
    expect(resolveBackoff({ baseMs: 50, maxMs: 50 })).toEqual({ baseMs: 50, maxMs: 50 });
  });

  it.each([null, 5, "fast"])("rejects %j as the option", (value) => {
    expect(() => resolveBackoff(value)).toThrow(/backoff must be an object/i);
  });

  it.each([0, -1, 1.5, Number.NaN, 2 ** 31, "10"])("rejects baseMs %j", (baseMs) => {
    expect(() => resolveBackoff({ baseMs })).toThrow(/backoff\.baseMs must be an integer/i);
  });

  it.each([0, -1, 1.5, Number.NaN, 2 ** 31, "10"])("rejects maxMs %j", (maxMs) => {
    expect(() => resolveBackoff({ maxMs })).toThrow(/backoff\.maxMs must be an integer/i);
  });

  it("rejects a maxMs smaller than baseMs", () => {
    const resolve = () => resolveBackoff({ baseMs: 100, maxMs: 50 });

    expect(resolve).toThrow(InvalidJobError);
    expect(resolve).toThrow(
      /backoff\.maxMs \(50\) must not be smaller than backoff\.baseMs \(100\)/,
    );
  });

  it("explains a conflict with a default", () => {
    expect(() => resolveBackoff({ baseMs: 120_000 })).toThrow(/default/i);
    expect(() => resolveBackoff({ maxMs: 500 })).toThrow(/default/i);
  });
});

describe("delays", () => {
  it("never exceed maxMs, however many attempts have failed", () => {
    const backoff = { baseMs: 10, maxMs: 200 };
    const longest = () => 0.999999;

    for (const attempt of [1, 2, 5, 30, 1_100, 2 ** 31]) {
      expect(computeBackoff(attempt, backoff, longest)).toBeLessThanOrEqual(backoff.maxMs);
    }
  });
});
