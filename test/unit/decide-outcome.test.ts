import { describe, expect, it, vi } from "vitest";
import { NonRetryableError } from "../../src/index.js";
import { computeBackoff, decideOutcome } from "../../src/retry.js";

describe("decideOutcome", () => {
  const backoff = { baseMs: 1_000, maxMs: 30_000 };
  const error = new Error("boom");
  const random = () => 0.5;

  function decide(attempts: number, maxAttempts: number, rng = random) {
    return decideOutcome({ attempts, maxAttempts }, error, { backoff, random: rng });
  }

  it("gives up on the first failure when only one attempt is allowed", () => {
    expect(decide(1, 1)).toEqual({ kind: "dead" });
  });

  it("retries until the last allowed attempt has failed", () => {
    expect(decide(1, 3).kind).toBe("retry");
    expect(decide(2, 3).kind).toBe("retry");
    expect(decide(3, 3)).toEqual({ kind: "dead" });
  });

  it("gives up when attempts is already beyond the maximum", () => {
    expect(decide(6, 5)).toEqual({ kind: "dead" });
  });

  it("waits as long as computeBackoff says for that attempt", () => {
    for (const attempts of [1, 2, 3, 4]) {
      expect(decide(attempts, 5)).toEqual({
        kind: "retry",
        delayMs: computeBackoff(attempts, backoff, random),
      });
    }
    expect(decide(1, 5)).toEqual({ kind: "retry", delayMs: 500 });
    expect(decide(3, 5)).toEqual({ kind: "retry", delayMs: 2_000 });
  });

  it("never waits longer than maxMs", () => {
    const longest = () => 0.999999;

    expect(decide(50, 100, longest)).toEqual({ kind: "retry", delayMs: 29_999 });
  });

  describe("for an error that should not retry", () => {
    class InvalidPayloadError extends NonRetryableError {}

    it.each<[string, Error]>([
      ["a NonRetryableError", new NonRetryableError("bad payload")],
      ["a subclass of it", new InvalidPayloadError("bad payload")],
    ])("gives up at the first failure for %s, whatever maxAttempts is", (_label, thrown) => {
      const outcome = decideOutcome({ attempts: 1, maxAttempts: 5 }, thrown, { backoff, random });

      expect(outcome).toEqual({ kind: "dead" });
    });

    it.each([
      ["an ordinary Error", new Error("boom")],
      ["a TypeError", new TypeError("boom")],
      ["a string", "boom"],
      ["undefined", undefined],
    ])("still retries after %s", (_label, thrown) => {
      const outcome = decideOutcome({ attempts: 1, maxAttempts: 5 }, thrown, { backoff, random });

      expect(outcome.kind).toBe("retry");
    });
  });

  it("does not draw a random number when giving up", () => {
    const spy = vi.fn(() => 0.5);

    decide(3, 3, spy);

    expect(spy).not.toHaveBeenCalled();
  });
});
