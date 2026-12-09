import type { Pool } from "pg";
import { claim } from "./claim.js";
import { enqueue } from "./enqueue.js";
import { migrate } from "./migrate.js";
import type { ClaimOptions, EnqueueOptions, Handler, Job, Worker, WorkerOptions } from "./types.js";
import { startWorker } from "./worker.js";

/** Options for {@link createQueue}. */
export interface QueueOptions {
  /** Connection pool owned by the caller. The queue never closes it. */
  pool: Pool;
}

/** A job queue backed by PostgreSQL. */
export interface Queue {
  /** Creates or upgrades the `pgqueue` schema. Safe to call repeatedly. */
  migrate(): Promise<void>;
  /**
   * Adds one pending job to the queue called `name` and returns its id.
   * The payload is stored as JSON.
   *
   * @throws `InvalidJobError` if the input is invalid.
   */
  enqueue(name: string, payload: unknown, options?: EnqueueOptions): Promise<string>;
  /**
   * Atomically takes up to `limit` ready jobs from the queue called `name` and marks
   * them running. Each job goes to only one of any concurrent callers.
   * Jobs are returned ordered by `runAt`, then id.
   *
   * @throws `InvalidJobError` if the input is invalid.
   */
  claim(name: string, options: ClaimOptions): Promise<Job[]>;
  /**
   * Starts a worker that claims jobs from the queue called `name` and runs the
   * handler on each. `P` is the expected payload type. It is not checked at runtime.
   *
   * Call `stop()` on the returned worker, and wait for it, before closing the pool.
   *
   * @throws `InvalidJobError` if the input is invalid.
   */
  work<P = unknown>(name: string, handler: Handler<P>, options?: WorkerOptions): Worker;
}

function assertPool(options: unknown): void {
  const pool = (options as { pool?: { query?: unknown; connect?: unknown } } | null | undefined)
    ?.pool;
  if (typeof pool?.query !== "function" || typeof pool.connect !== "function") {
    throw new TypeError("createQueue needs a pg Pool: createQueue({ pool })");
  }
}

/**
 * Creates a queue that uses the given connection pool.
 *
 * @throws `TypeError` if `pool` is not a connection pool.
 */
export function createQueue(options: QueueOptions): Queue {
  assertPool(options);
  const { pool } = options;

  return {
    migrate: () => migrate(pool),
    enqueue: (name, payload, options) => enqueue(pool, name, payload, options),
    claim: (name, options) => claim(pool, name, options),
    work: (name, handler, options) => startWorker(pool, name, handler, options),
  };
}
