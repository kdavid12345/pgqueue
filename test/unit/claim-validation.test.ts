import type { Pool } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createQueue, InvalidJobError, type ClaimOptions } from "../../src/index.js";

describe("claim input validation", () => {
  const query = vi.fn();
  const queue = createQueue({ pool: { query, connect: vi.fn() } as unknown as Pool });
  const valid = { limit: 1, leaseMs: 1_000 };

  beforeEach(() => {
    query.mockReset().mockResolvedValue({ rows: [] });
  });

  // `unknown` because JavaScript callers can pass anything.
  async function expectRejected(message: RegExp, name: unknown, options: unknown): Promise<void> {
    const result = queue.claim(name as string, options as ClaimOptions);

    await expect(result).rejects.toBeInstanceOf(InvalidJobError);
    await expect(result).rejects.toThrow(message);
    expect(query).not.toHaveBeenCalled();
  }

  it.each([
    ["", /queue name must not be empty/i],
    ["   ", /queue name must not be empty/i],
    ["a".repeat(256), /at most 255 characters/i],
    ["a\0b", /queue name must not contain/i],
    [42, /queue name must be a string/i],
    [undefined, /queue name must be a string/i],
  ])("rejects the queue name %j", async (name, message) => {
    await expectRejected(message, name, valid);
  });

  it.each([undefined, null, 5])("rejects the options %s", async (options) => {
    await expectRejected(/options must be an object/i, "emails", options);
  });

  it.each([0, -1, 1.5, Number.NaN, 2 ** 31, "5", undefined])("rejects limit %j", async (limit) => {
    await expectRejected(/limit must be an integer/i, "emails", { ...valid, limit });
  });

  it.each([0, -1, 1.5, Number.NaN, 2 ** 31, "5", undefined])(
    "rejects leaseMs %j",
    async (leaseMs) => {
      await expectRejected(/leaseMs must be an integer/i, "emails", { ...valid, leaseMs });
    },
  );

  it("accepts values on the limits", async () => {
    await queue.claim("a".repeat(255), { limit: 1, leaseMs: 2_147_483_647 });

    expect(query).toHaveBeenCalledOnce();
  });
});
