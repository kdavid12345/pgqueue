import { setTimeout as sleep } from "node:timers/promises";
import type { Pool } from "pg";
import { claim } from "./claim.js";
import { markDead, markSucceeded } from "./finish.js";
import type { Handler, Job, Worker, WorkerOptions } from "./types.js";
import {
  assertFunction,
  assertOptions,
  assertPositiveInteger,
  assertQueueName,
} from "./validate.js";

export const DEFAULT_POLL_INTERVAL_MS = 1_000;
const LEASE_MS = 30_000;

/** Starts a loop that claims jobs from one queue and runs them, one at a time. */
export function startWorker<P>(
  pool: Pool,
  name: string,
  handler: Handler<P>,
  options: WorkerOptions = {},
): Worker {
  assertQueueName(name);
  assertFunction("handler", handler);
  assertOptions(options);
  const { pollIntervalMs = DEFAULT_POLL_INTERVAL_MS } = options;
  assertPositiveInteger("pollIntervalMs", pollIntervalMs);

  let stopping = false;

  async function loop(): Promise<void> {
    while (!stopping) {
      const [job] = await claim(pool, name, { limit: 1, leaseMs: LEASE_MS });
      // After a job, look for the next one at once. Wait only when there was none.
      if (job) await runJob(pool, job as Job<P>, handler);
      else await sleep(pollIntervalMs);
    }
  }

  const finished = loop();

  return {
    stop() {
      stopping = true;
      return finished;
    },
  };
}

/** Runs a claimed job through the handler and records the outcome. */
export async function runJob<P>(pool: Pool, job: Job<P>, handler: Handler<P>): Promise<void> {
  try {
    await handler(job);
  } catch (error) {
    // TEMPORARY (milestone 2): a failed job is dead at once, whatever maxAttempts
    // says. This logic will be replaced later with retries.
    await markDead(pool, job.id, errorMessage(error));
    return;
  }
  // A database error here is not the job's fault.
  await markSucceeded(pool, job.id);
}

// A handler can throw anything, including values that cannot be turned into a string.
function errorMessage(error: unknown): string {
  try {
    return String(error instanceof Error ? error.message : error);
  } catch {
    return "Unknown error";
  }
}
