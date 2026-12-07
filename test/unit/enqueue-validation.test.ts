import type { Pool } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createQueue, InvalidJobError, type EnqueueOptions } from "../../src/index.js";

describe("enqueue input validation", () => {
  const query = vi.fn();
  const queue = createQueue({ pool: { query } as unknown as Pool });

  const circular: Record<string, unknown> = {};
  circular["self"] = circular;

  beforeEach(() => {
    query.mockReset().mockResolvedValue({ rows: [{ id: "1" }] });
  });

  async function expectRejected(
    message: RegExp,
    name: string,
    payload: unknown,
    options?: EnqueueOptions,
  ): Promise<void> {
    const result = queue.enqueue(name, payload, options);

    await expect(result).rejects.toBeInstanceOf(InvalidJobError);
    await expect(result).rejects.toThrow(message);
    expect(query).not.toHaveBeenCalled();
  }

  it.each(["", "   ", "\t\n"])("rejects the blank queue name %j", async (name) => {
    await expectRejected(/queue name must not be empty/i, name, {});
  });

  it("rejects a queue name longer than 255 characters", async () => {
    await expectRejected(/at most 255 characters, got 256/i, "a".repeat(256), {});
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31])(
    "rejects maxAttempts %s",
    async (maxAttempts) => {
      await expectRejected(/maxAttempts must be an integer/i, "emails", {}, { maxAttempts });
    },
  );

  it("rejects an invalid runAt date", async () => {
    await expectRejected(/runAt must be a valid Date/i, "emails", {}, { runAt: new Date("nope") });
  });

  it.each([
    ["a circular object", circular],
    ["a BigInt", { total: 1n }],
    ["undefined", undefined],
    ["a function", () => 1],
  ])("rejects a payload that is %s", async (_label, payload) => {
    await expectRejected(/payload cannot be serialized to JSON/i, "emails", payload);
  });

  it("accepts values on the limits", async () => {
    await queue.enqueue("a".repeat(255), null, { maxAttempts: 1 });

    expect(query).toHaveBeenCalledOnce();
  });
});
