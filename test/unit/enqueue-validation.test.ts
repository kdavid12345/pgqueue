import type { Pool } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createQueue, InvalidJobError, type EnqueueOptions } from "../../src/index.js";

describe("enqueue input validation", () => {
  const query = vi.fn();
  const queue = createQueue({ pool: { query, connect: vi.fn() } as unknown as Pool });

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

  it.each([42, null, undefined])("rejects the non-string queue name %s", async (name) => {
    await expectRejected(/queue name must be a string/i, name as unknown as string, {});
  });

  it.each(["a\0b", "a\uD800b"])("rejects the unstorable queue name %j", async (name) => {
    await expectRejected(/queue name must not contain/i, name, {});
  });

  it.each([null, 5, "now"])("rejects the options %j", async (options) => {
    await expectRejected(/options must be an object/i, "emails", {}, options as EnqueueOptions);
  });

  it.each([
    ["", /uniqueKey must not be empty/i],
    ["   ", /uniqueKey must not be empty/i],
    ["k".repeat(256), /uniqueKey must be at most 255 characters, got 256/i],
    ["a\0b", /uniqueKey must not contain/i],
    ["a\uD800b", /uniqueKey must not contain/i],
    [42, /uniqueKey must be a string/i],
    [null, /uniqueKey must be a string/i],
  ])("rejects the uniqueKey %j", async (uniqueKey, message) => {
    const options = { uniqueKey } as unknown as EnqueueOptions;

    await expectRejected(message, "emails", {}, options);
  });

  it("accepts a uniqueKey on the limits", async () => {
    await queue.enqueue("emails", {}, { uniqueKey: "k".repeat(255) });

    expect(query).toHaveBeenCalledOnce();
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

  it("rejects a runAt that is not a Date", async () => {
    const options = { runAt: "2030-01-01" } as unknown as EnqueueOptions;

    await expectRejected(/runAt must be a valid Date/i, "emails", {}, options);
  });

  it.each([null, {}])("rejects the client %j", async (client) => {
    const options = { client } as unknown as EnqueueOptions;

    await expectRejected(/client must have a query method/i, "emails", {}, options);
  });

  it.each([
    ["a circular object", circular],
    ["a BigInt", { total: 1n }],
    ["undefined", undefined],
    ["a function", () => 1],
  ])("rejects a payload that is %s", async (_label, payload) => {
    await expectRejected(/payload cannot be serialized to JSON/i, "emails", payload);
  });

  it.each([
    ["a null character in a value", { a: ["x\0"] }],
    ["a null character in a key", { "x\0": 1 }],
    ["an unpaired surrogate", { a: "\uD800" }],
    ["NaN", { total: Number.NaN }],
    ["Infinity", [Number.POSITIVE_INFINITY]],
  ])("rejects a payload containing %s", async (_label, payload) => {
    await expectRejected(/payload cannot be stored/i, "emails", payload);
  });

  it("accepts emoji and a literal backslash sequence", async () => {
    await queue.enqueue("emails 📧", { text: "📧 \\u0000" });

    expect(query).toHaveBeenCalledOnce();
  });

  it("accepts values on the limits", async () => {
    await queue.enqueue("a".repeat(255), null, { maxAttempts: 1 });

    expect(query).toHaveBeenCalledOnce();
  });
});
