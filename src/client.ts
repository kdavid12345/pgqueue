import type { Pool } from "pg";
import { enqueue } from "./enqueue.js";
import { migrate } from "./migrate.js";
import type { EnqueueOptions } from "./types.js";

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
}

/** Creates a queue that uses the given connection pool. */
export function createQueue({ pool }: QueueOptions): Queue {
  return {
    migrate: () => migrate(pool),
    enqueue: (name, payload, options) => enqueue(pool, name, payload, options),
  };
}
