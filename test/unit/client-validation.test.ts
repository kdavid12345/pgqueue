import { describe, expect, it } from "vitest";
import { createQueue, type QueueOptions } from "../../src/index.js";

describe("createQueue input validation", () => {
  it.each([undefined, null, {}, { pool: null }, { pool: "postgres://localhost" }, { pool: {} }])(
    "rejects %j",
    (options) => {
      expect(() => createQueue(options as unknown as QueueOptions)).toThrow(
        /createQueue needs a pg Pool/,
      );
    },
  );
});
