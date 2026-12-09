import type { Job, JobStatus } from "./types.js";

/** A `pgqueue.jobs` row as returned by `pg`. */
export interface JobRow<P = unknown> {
  id: string;
  queue: string;
  unique_key: string | null;
  payload: P;
  status: JobStatus;
  attempts: number;
  max_attempts: number;
  run_at: Date;
  locked_until: Date | null;
  last_error: string | null;
  created_at: Date;
  finished_at: Date | null;
}

// `pg` has already parsed jsonb and timestamptz values, so this only renames.
export function toJob<P>(row: JobRow<P>): Job<P> {
  return {
    id: row.id,
    queue: row.queue,
    uniqueKey: row.unique_key,
    payload: row.payload,
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    runAt: row.run_at,
    lockedUntil: row.locked_until,
    lastError: row.last_error,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  };
}
