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

/** Starts a loop that claims jobs from one queue and runs up to `concurrency` at once. */
export function startWorker<P>(
  pool: Pool,
  name: string,
  handler: Handler<P>,
  options: WorkerOptions = {},
): Worker {
  assertQueueName(name);
  assertFunction("handler", handler);
  assertOptions(options);
  const { concurrency = 1, pollIntervalMs = DEFAULT_POLL_INTERVAL_MS } = options;
  assertPositiveInteger("concurrency", concurrency);
  assertPositiveInteger("pollIntervalMs", pollIntervalMs);

  let stopping = false;
  // The jobs in flight. Each removes itself when it ends, which frees its slot.
  const running = new Set<Promise<unknown>>();

  function start(job: Job<P>): void {
    const run: Promise<unknown> = runJob(pool, job, handler).finally(() => running.delete(run));
    running.add(run);
  }

  // Waits for the next poll, but no longer than it takes a running job to end.
  async function waitForWork(): Promise<void> {
    const timer = new AbortController();
    try {
      await Promise.race([sleep(pollIntervalMs, undefined, { signal: timer.signal }), ...running]);
    } finally {
      timer.abort();
    }
  }

  async function loop(): Promise<void> {
    while (!stopping) {
      const free = concurrency - running.size;
      const jobs = await claim(pool, name, { limit: free, leaseMs: LEASE_MS });
      for (const job of jobs) start(job as Job<P>);

      // With every slot taken, wait for one. With fewer jobs than asked for, the
      // queue is empty, so wait. Otherwise claim again at once.
      if (running.size === concurrency) await Promise.race(running);
      else if (jobs.length < free) await waitForWork();
    }
    await Promise.all(running);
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
