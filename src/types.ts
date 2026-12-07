/** Lifecycle state of a job. */
export type JobStatus = "pending" | "running" | "succeeded" | "dead";

/** A job as stored in the queue. `P` is the type of its payload. */
export interface Job<P = unknown> {
  /** Database identifier. A string because it is a `bigint` column. */
  id: string;
  queue: string;
  payload: P;
  status: JobStatus;
  /** How many times the job has been claimed. */
  attempts: number;
  maxAttempts: number;
  /** The job is not eligible to run before this time. */
  runAt: Date;
  /** End of the current lease, or `null` if the job has none. */
  lockedUntil: Date | null;
  lastError: string | null;
  createdAt: Date;
  finishedAt: Date | null;
}

/** Optional settings for a new job. */
export interface EnqueueOptions {
  /** Earliest time the job may run. Defaults to now. */
  runAt?: Date;
  /** Maximum number of attempts. Defaults to 5. */
  maxAttempts?: number;
}
