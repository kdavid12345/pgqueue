import { describe, expect, it } from "vitest";
import { computeBackoff } from "../../src/retry.js";

describe("computeBackoff", () => {
  const options = { baseMs: 1_000, maxMs: 30_000 };
  const alwaysMax = () => 1;

  it("doubles the ceiling on every attempt", () => {
    expect(computeBackoff(1, options, alwaysMax)).toBe(1_000);
    expect(computeBackoff(2, options, alwaysMax)).toBe(2_000);
    expect(computeBackoff(3, options, alwaysMax)).toBe(4_000);
  });

  it("never exceeds maxMs", () => {
    expect(computeBackoff(20, options, alwaysMax)).toBe(30_000);
  });

  it("picks a random delay between zero and the ceiling", () => {
    expect(computeBackoff(3, options, () => 0)).toBe(0);
    expect(computeBackoff(3, options, () => 0.5)).toBe(2_000);
  });
});
