import { describe, expect, it } from "vitest";
import { NonRetryableError } from "../../src/index.js";

describe("NonRetryableError", () => {
  it("takes a message", () => {
    const error = new NonRetryableError("Order 12 does not exist");

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("NonRetryableError");
    expect(error.message).toBe("Order 12 does not exist");
  });

  it("keeps the cause given with a message", () => {
    const cause = new Error("row not found");

    const error = new NonRetryableError("Order 12 does not exist", { cause });

    expect(error.message).toBe("Order 12 does not exist");
    expect(error.cause).toBe(cause);
  });

  it("wraps an error, keeping it as the cause and its message as the message", () => {
    const original = new TypeError("payload.email is missing");

    const error = new NonRetryableError(original);

    expect(error.cause).toBe(original);
    expect(error.message).toBe("payload.email is missing");
  });

  it("works with instanceof, including for subclasses", () => {
    class InvalidPayloadError extends NonRetryableError {}

    const error = new InvalidPayloadError("bad payload");

    expect(error).toBeInstanceOf(InvalidPayloadError);
    expect(error).toBeInstanceOf(NonRetryableError);
    expect(error).toBeInstanceOf(Error);
    expect(new Error("plain")).not.toBeInstanceOf(NonRetryableError);
  });

  it.each([undefined, null, 42, {}])("rejects %j as the message", (value) => {
    expect(() => new NonRetryableError(value as never)).toThrow(/needs a message or an Error/);
  });
});
