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

  // Ends the current wait for work early. Does nothing when the loop is not waiting.
  let wake: () => void = () => undefined;

  // Waits for the next poll, but no longer than it takes a running job to end
  // or `stop()` to be called.
  async function waitForWork(): Promise<void> {
    // `stop()` may have been called during the claim, when there was nothing to wake.
    if (stopping) return;

    const timer = new AbortController();
    wake = () => {
      timer.abort();
    };
    // The sleep can only reject by being aborted, which just means "wake up".
    const nextPoll = sleep(pollIntervalMs, undefined, { signal: timer.signal }).catch(
      () => undefined,
    );
    await Promise.race([nextPoll, ...running]).finally(wake);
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

  // The loop starts after `work()` returns, so an immediate `stop()` claims nothing.
  const finished = Promise.resolve().then(loop);

  return {
    stop() {
      stopping = true;
      wake();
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
