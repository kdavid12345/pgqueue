/** Lifecycle state of a job. */
export type JobStatus = "pending" | "running" | "succeeded" | "dead";

/** A job as stored in the queue. `P` is the type of its payload. */
export interface Job<P = unknown> {
  /** Database identifier. A string because it is a `bigint` column. */
  id: string;
  queue: string;
  /** The key given when the job was enqueued, if any. */
  uniqueKey: string | null;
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

/**
 * Processes one job. Returning (or resolving) marks the job succeeded. Throwing
 * (or rejecting) stores the error message in `lastError`, then either schedules a
 * retry with growing delays, or, once `maxAttempts` attempts have failed, marks the
 * job dead. Throw `NonRetryableError` to skip the retries.
 *
 * Delivery is at least once: a job can run more than once, for example when a handler
 * finishes its work but then fails or times out. Write handlers so that running one
 * twice has the same effect as running it once.
 *
 * With the worker's `timeoutMs` set, `signal` is aborted when the handler runs too
 * long, and the job fails with a `TimeoutError`. JavaScript cannot kill a running
 * function, so the handler keeps running unless it watches `signal` and stops itself.
 * Meanwhile the job may be tried again, so two runs can overlap.
 *
 * `signal` is also aborted, with a `LeaseLostError`, if the worker loses its lease on
 * the job. Nothing is then recorded for this run.
 *
 * And it is aborted, with a `ShutdownError`, when `stop()` reaches its deadline. The
 * job is then released for another worker, whatever the handler does next.
 */
export type Handler<P = unknown> = (job: Job<P>, signal: AbortSignal) => void | Promise<void>;

/**
 * How long a failed job waits before it is tried again. The wait before the next
 * attempt is a random time up to `baseMs`, doubling with each failure and never more
 * than `maxMs`. Spreading the waits randomly keeps many failing jobs from retrying
 * at the same moment.
 */
export interface BackoffOptions {
  /** The longest wait after the first failure, in milliseconds. Defaults to 1000. */
  baseMs?: number;
  /** The longest wait after any failure, in milliseconds. Defaults to 60000. */
  maxMs?: number;
}

/** Settings for a worker. */
export interface WorkerOptions {
  /**
   * The most jobs to run at the same time. A free slot is refilled as soon as a job
   * ends. An integer from 1. Defaults to 1.
   */
  concurrency?: number;
  /**
   * How long, in milliseconds, an idle worker waits before looking for jobs again.
   * A busy worker does not wait. An integer from 1. Defaults to 1000.
   */
  pollIntervalMs?: number;
  /**
   * How often, in milliseconds, the worker looks for jobs whose lease has expired
   * because their worker died, in every queue, and recovers them. Several workers
   * doing this at once is safe. A crashed worker's job is therefore recovered within
   * about `leaseMs` plus this interval. An integer from 1. Defaults to 10000.
   */
  sweepIntervalMs?: number;
  /**
   * How long, in milliseconds, a claimed job stays locked without a sign of life. The
   * worker extends the lease every third of this while the handler runs, so jobs may
   * run far longer. A shorter lease means a crashed worker's jobs are recovered
   * sooner. Too short, and a slow database, or a handler that blocks the event loop,
   * can lose the lease of a healthy job. An integer from 1. Defaults to 30000.
   */
  leaseMs?: number;
  /**
   * How long a failed job waits before its next attempt. Both values are integers of
   * at least 1, and `maxMs` must not be smaller than `baseMs`. Whatever is left out
   * keeps its default, so setting only one of them can conflict with the other's
   * default.
   */
  backoff?: BackoffOptions;
  /**
   * The longest a handler may run, in milliseconds, an integer from 1. When it takes
   * longer, the job fails with a `TimeoutError`, follows the retry rules, and the
   * worker's slot is free again. Without it, a handler can run for ever, though
   * `stop()` still gives up on it at its deadline. The handler's `signal` is aborted,
   * but see `Handler` for why that does not stop it by itself.
   */
  timeoutMs?: number;
  /**
   * Called with database and network errors. The worker keeps going, waiting longer
   * after each failed claim. Failed sweeps and heartbeats are reported here too.
   * Errors thrown by a handler are not passed here: they are stored on the job.
   * Defaults to emitting a Node.js process warning.
   */
  onError?: (error: unknown) => void | Promise<void>;
}

/** A running worker, as returned by `queue.work()`. */
export interface Worker {
  /**
   * Stops claiming jobs, and resolves once the running jobs have finished and
   * been marked. Jobs that were not claimed stay pending.
   *
   * A job still running after `timeoutMs` is given up on: its `signal` is aborted
   * and it goes back to pending without using up an attempt, so deploying does not
   * burn retries. A handler that ignores the signal keeps running until the process
   * exits, while another worker may already be running the same job.
   *
   * Safe to call again: every call returns the same promise, and the first call's
   * deadline applies.
   *
   * @throws `InvalidJobError` if the input is invalid.
   */
  stop(options?: StopOptions): Promise<void>;
}

/** Settings for stopping a worker. */
export interface StopOptions {
  /**
   * How long, in milliseconds, to wait for running jobs before releasing them. An
   * integer from 1. Defaults to 30000.
   */
  timeoutMs?: number;
}

/** Anything that can run a query, such as a `Pool` or a `PoolClient` from `pg`. */
export interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

/** Optional settings for a new job. */
export interface EnqueueOptions {
  /** Earliest time the job may run. Defaults to now. */
  runAt?: Date;
  /** Maximum number of attempts. Defaults to 5. */
  maxAttempts?: number;
  /**
   * Makes the job unique within its queue while it is pending or running. Enqueueing
   * the same key again then creates no new job, and returns the id of the existing
   * one, which is kept exactly as it was: the new payload and options are ignored.
   * Once that job has succeeded or died, the key can be used again. Up to 255
   * characters.
   */
  uniqueKey?: string;
  /**
   * Run the insert on this connection instead of the queue's pool. Pass the client
   * holding your open transaction, and the job exists only if that transaction commits.
   */
  client?: Queryable;
}

/** Settings for claiming jobs. */
export interface ClaimOptions {
  /** Maximum number of jobs to take. */
  limit: number;
  /** How long the claimed jobs stay locked, in milliseconds. */
  leaseMs: number;
}
