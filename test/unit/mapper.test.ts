import { describe, expect, it } from "vitest";
import { toJob, type JobRow } from "../../src/mapper.js";

describe("toJob", () => {
  const row: JobRow = {
    id: "9007199254740993",
    queue: "emails",
    unique_key: "welcome-7",
    payload: { user_id: 7, tags: ["a"] },
    status: "running",
    attempts: 2,
    max_attempts: 5,
    run_at: new Date("2026-01-01T10:00:00Z"),
    locked_until: new Date("2026-01-01T10:01:00Z"),
    last_error: "boom",
    created_at: new Date("2026-01-01T09:00:00Z"),
    finished_at: new Date("2026-01-01T11:00:00Z"),
  };

  it("maps snake_case columns to camelCase fields", () => {
    expect(toJob(row)).toStrictEqual({
      id: "9007199254740993",
      queue: "emails",
      uniqueKey: "welcome-7",
      payload: { user_id: 7, tags: ["a"] },
      status: "running",
      attempts: 2,
      maxAttempts: 5,
      runAt: new Date("2026-01-01T10:00:00Z"),
      lockedUntil: new Date("2026-01-01T10:01:00Z"),
      lastError: "boom",
      createdAt: new Date("2026-01-01T09:00:00Z"),
      finishedAt: new Date("2026-01-01T11:00:00Z"),
    });
  });

  it("keeps nullable columns as null", () => {
    const job = toJob({
      ...row,
      unique_key: null,
      locked_until: null,
      last_error: null,
      finished_at: null,
    });

    expect(job.uniqueKey).toBeNull();
    expect(job.lockedUntil).toBeNull();
    expect(job.lastError).toBeNull();
    expect(job.finishedAt).toBeNull();
  });

  it("does not parse a string payload that looks like JSON", () => {
    expect(toJob({ ...row, payload: '{"a":1}' }).payload).toBe('{"a":1}');
  });
});
