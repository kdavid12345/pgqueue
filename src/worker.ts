import { setTimeout as sleep } from "node:timers/promises";
import type { Pool } from "pg";
import { claim } from "./claim.js";
import { TimeoutError } from "./errors.js";
import { markDead, markRetry, markSucceeded } from "./finish.js";
import {
  computeBackoff,
  decideOutcome,
  DEFAULT_BACKOFF,
  resolveBackoff,
  type DecideOptions,
} from "./retry.js";
import { sweep } from "./sweeper.js";
import type { Handler, Job, Worker, WorkerOptions } from "./types.js";
import {
  assertFunction,
  assertOptions,
  assertPositiveInteger,
  assertQueueName,
} from "./validate.js";

export const DEFAULT_POLL_INTERVAL_MS = 1_000;
export const DEFAULT_SWEEP_INTERVAL_MS = 10_000;
const LEASE_MS = 30_000;
const MAX_ERROR_DELAY_MS = 30_000;

// Not part of the public API. Tests use it to make the backoff predictable.
interface Internals {
  random?: () => number;
  maxErrorDelayMs?: number;
}

// The default `onError`. It is declared with the option's own type, so TypeScript
// does not have to choose between two function types for the default value.
const warnAboutError: NonNullable<WorkerOptions["onError"]> = (error) => {
  process.emitWarning(`pgqueue worker error: ${errorMessage(error)}`);
};

/**
 * Starts a loop that claims jobs from one queue and runs up to `concurrency` at once,
 * and a second loop that recovers expired jobs.
 */
export function startWorker<P>(
  pool: Pool,
  name: string,
  handler: Handler<P>,
  options: WorkerOptions = {},
  { random = Math.random, maxErrorDelayMs = MAX_ERROR_DELAY_MS }: Internals = {},
): Worker {
  assertQueueName(name);
  assertFunction("handler", handler);
  assertOptions(options);
  const {
    concurrency = 1,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    sweepIntervalMs = DEFAULT_SWEEP_INTERVAL_MS,
    onError = warnAboutError,
    timeoutMs,
  } = options;
  assertPositiveInteger("concurrency", concurrency);
  assertPositiveInteger("pollIntervalMs", pollIntervalMs);
  assertPositiveInteger("sweepIntervalMs", sweepIntervalMs);
  assertFunction("onError", onError);
  if (timeoutMs !== undefined) assertPositiveInteger("timeoutMs", timeoutMs);
  const retryBackoff = resolveBackoff(options.backoff);

  // Passes a database or network error to `onError`. Handler errors never come
  // here: `runJob` records those on the job.
  function report(error: unknown): void {
    // Running `onError` inside an async function turns both a throw and a rejected
    // promise into a rejection, which is then ignored.
    void (async () => {
      await onError(error);
    })().catch(() => undefined);
  }

  let stopping = false;
  // The jobs in flight. Each removes itself when it ends, which frees its slot.
  const running = new Set<Promise<unknown>>();

  function start(job: Job<P>): void {
    // `runJob` only rejects if the outcome could not be saved. The job then stays
    // `running`.
    const run: Promise<unknown> = runJob(pool, job, handler, {
      backoff: retryBackoff,
      random,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    })
      .catch(report)
      .finally(() => running.delete(run));
    running.add(run);
  }

  // Ends the current wait for work early. Does nothing when the loop is not waiting.
  let wake: () => void = () => undefined;

  // Waits `ms`, but no longer than it takes one of `endEarly` to settle or `stop()`
  // to be called.
  async function pause(ms: number, endEarly: Iterable<Promise<unknown>> = []): Promise<void> {
    // `stop()` may have been called during the claim, when there was nothing to wake.
    if (stopping) return;

    const timer = new AbortController();
    wake = () => {
      timer.abort();
    };
    // The sleep can only reject by being aborted, which just means "wake up".
    const timeUp = sleep(ms, undefined, { signal: timer.signal }).catch(() => undefined);
    await Promise.race([timeUp, ...endEarly]).finally(wake);
  }

  async function loop(): Promise<void> {
    // Claim errors in a row, which sets how long to back off.
    let failures = 0;
    const backoff = { baseMs: pollIntervalMs, maxMs: Math.max(pollIntervalMs, maxErrorDelayMs) };

    while (!stopping) {
      try {
        const free = concurrency - running.size;
        const jobs = await claim(pool, name, { limit: free, leaseMs: LEASE_MS });
        failures = 0;
        for (const job of jobs) start(job as Job<P>);

        // With every slot taken, wait for one. With fewer jobs than asked for, the
        // queue is empty, so wait. Otherwise claim again at once.
        if (running.size === concurrency) await Promise.race(running);
        else if (jobs.length < free) await pause(pollIntervalMs, running);
      } catch (error) {
        report(error);
        failures++;
        await pause(computeBackoff(failures, backoff, random));
      }
    }
    await Promise.all(running);
  }

  const sweeperTimer = new AbortController();

  // A loop rather than `setInterval`, so a slow sweep never overlaps the next one.
  async function sweepLoop(): Promise<void> {
    while (!stopping) {
      try {
        await sleep(sweepIntervalMs, undefined, { signal: sweeperTimer.signal });
      } catch {
        return; // Aborted by `stop()`.
      }
      await sweep(pool).catch(report);
    }
  }

  // The loops start after `work()` returns, so an immediate `stop()` claims nothing.
  const finished = Promise.resolve().then(async () => {
    await Promise.all([loop(), sweepLoop()]);
  });

  return {
    stop() {
      stopping = true;
      wake();
      sweeperTimer.abort();
      return finished;
    },
  };
}

/**
 * Runs a claimed job through the handler and records the outcome. When the handler
 * throws, `decideOutcome` chooses between a retry and giving up, and this function
 * only carries that out.
 */
export async function runJob<P>(
  pool: Pool,
  job: Job<P>,
  handler: Handler<P>,
  { timeoutMs, ...retry }: Partial<DecideOptions> & { timeoutMs?: number } = {},
): Promise<void> {
  try {
    await callHandler(job, handler, timeoutMs);
  } catch (error) {
    const message = errorMessage(error);
    const outcome = decideOutcome(job, error, { backoff: DEFAULT_BACKOFF, ...retry });
    if (outcome.kind === "retry")
      await markRetry(pool, job.id, job.attempts, message, outcome.delayMs);
    else await markDead(pool, job.id, job.attempts, message);
    return;
  }
  // A database error here is not the job's fault.
  await markSucceeded(pool, job.id, job.attempts);
}

// Runs the handler, giving up on it after `timeoutMs`. A handler that has timed out
// keeps running in the background, and its result is ignored.
async function callHandler<P>(
  job: Job<P>,
  handler: Handler<P>,
  timeoutMs: number | undefined,
): Promise<void> {
  const controller = new AbortController();
  if (timeoutMs === undefined) {
    await handler(job, controller.signal);
    return;
  }

  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new TimeoutError(`Handler timed out after ${String(timeoutMs)} ms`);
      controller.abort(error);
      reject(error);
    }, timeoutMs);
  });
  try {
    // `race` also keeps a late rejection from the abandoned handler from going
    // unhandled.
    await Promise.race([Promise.resolve(handler(job, controller.signal)), timedOut]);
  } finally {
    // Otherwise the timer would keep the process alive until it fired.
    clearTimeout(timer);
  }
}

// A handler can throw anything, including values that cannot be turned into a string.
function errorMessage(error: unknown): string {
  try {
    return String(error instanceof Error ? error.message : error);
  } catch {
    return "Unknown error";
  }
}
