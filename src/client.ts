import type { Pool } from "pg";
import { migrate } from "./migrate.js";

/** Options for {@link createQueue}. */
export interface QueueOptions {
  /** Connection pool owned by the caller. The queue never closes it. */
  pool: Pool;
}

/** A job queue backed by PostgreSQL. */
export interface Queue {
  /** Creates or upgrades the `pgqueue` schema. Safe to call repeatedly. */
  migrate(): Promise<void>;
}

/** Creates a queue that uses the given connection pool. */
export function createQueue({ pool }: QueueOptions): Queue {
  return {
    migrate: () => migrate(pool),
  };
}
