import { setMaxListeners } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import type { Pool } from "pg";
import { claim } from "./claim.js";
import { LeaseLostError, ShutdownError, TimeoutError } from "./errors.js";
import { markDead, markRetry, markSucceeded, release } from "./finish.js";
import { startHeartbeat } from "./heartbeat.js";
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
export const DEFAULT_LEASE_MS = 30_000;
export const DEFAULT_STOP_TIMEOUT_MS = 30_000;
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
    leaseMs = DEFAULT_LEASE_MS,
    onError = warnAboutError,
    timeoutMs,
  } = options;
  assertPositiveInteger("concurrency", concurrency);
  assertPositiveInteger("pollIntervalMs", pollIntervalMs);
  assertPositiveInteger("sweepIntervalMs", sweepIntervalMs);
  assertPositiveInteger("leaseMs", leaseMs);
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
  // Aborted when `stop()` runs out of time. Every running job listens to it, so the
  // usual limit on listeners does not apply.
  const shutdown = new AbortController();
  setMaxListeners(0, shutdown.signal);
  let stopDeadline: NodeJS.Timeout | undefined;

  function start(job: Job<P>): void {
    // `runJob` only rejects if the outcome could not be saved. The job then stays
    // `running`.
    const run: Promise<unknown> = runJob(pool, job, handler, {
      backoff: retryBackoff,
      random,
      leaseMs,
      onError: report,
      shutdownSignal: shutdown.signal,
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
        const jobs = await claim(pool, name, { limit: free, leaseMs });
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
  const finished = Promise.resolve()
    .then(async () => {
      await Promise.all([loop(), sweepLoop()]);
    })
    .finally(() => {
      clearTimeout(stopDeadline);
    });

  return {
    stop(options = {}) {
      assertOptions(options);
      const { timeoutMs: deadlineMs = DEFAULT_STOP_TIMEOUT_MS } = options;
      assertPositiveInteger("timeoutMs", deadlineMs);

      // Only the first call sets the deadline.
      if (!stopping) {
        stopping = true;
        wake();
        sweeperTimer.abort();
        stopDeadline = setTimeout(() => {
          shutdown.abort(new ShutdownError("The worker is shutting down"));
        }, deadlineMs);
      }
      return finished;
    },
  };
}

interface RunOptions extends Partial<DecideOptions> {
  timeoutMs?: number;
  /** The lease the job was claimed with. Without it, there is no heartbeat. */
  leaseMs?: number;
  /** Called when a heartbeat fails. */
  onError?: (error: unknown) => void;
  /** Aborted when the job must be given up because the worker is shutting down. */
  shutdownSignal?: AbortSignal;
}

/**
 * Runs a claimed job through the handler and records the outcome. When the handler
 * throws, `decideOutcome` chooses between a retry and giving up, and this function
 * only carries that out.
 *
 * The lease is extended while the handler runs. If it turns out to be lost, the
 * handler's signal is aborted and nothing is recorded: the job is no longer ours.
 * If `shutdownSignal` is aborted first, the job is released.
 */
export async function runJob<P>(
  pool: Pool,
  job: Job<P>,
  handler: Handler<P>,
  { timeoutMs, leaseMs, onError = () => undefined, shutdownSignal, ...retry }: RunOptions = {},
): Promise<void> {
  // A claim can return after the deadline. The handler is then never started.
  if (shutdownSignal?.aborted) {
    await release(pool, job.id, job.attempts);
    return;
  }

  const controller = new AbortController();
  const shutDown = () => {
    controller.abort(shutdownSignal?.reason);
  };
  shutdownSignal?.addEventListener("abort", shutDown);
  const stopHeartbeat =
    leaseMs === undefined
      ? undefined
      : startHeartbeat(pool, job, leaseMs, {
          onLost: () => {
            controller.abort(new LeaseLostError(`Lost the lease on job ${job.id}`));
          },
          onError,
        });

  let failure: { error: unknown } | undefined;
  try {
    await callHandler(job, handler, controller, timeoutMs);
  } catch (error) {
    failure = { error };
  } finally {
    // Once the handler is done, a shutdown must not undo its result.
    shutdownSignal?.removeEventListener("abort", shutDown);
    await stopHeartbeat?.();
  }
  if (controller.signal.reason instanceof LeaseLostError) return;
  if (controller.signal.reason instanceof ShutdownError) {
    await release(pool, job.id, job.attempts);
    return;
  }

  // A database error from here on is not the job's fault.
  if (!failure) {
    await markSucceeded(pool, job.id, job.attempts);
    return;
  }
  const message = errorMessage(failure.error);
  const outcome = decideOutcome(job, failure.error, { backoff: DEFAULT_BACKOFF, ...retry });
  if (outcome.kind === "retry") {
    await markRetry(pool, job.id, job.attempts, message, outcome.delayMs);
  } else {
    await markDead(pool, job.id, job.attempts, message);
  }
}

// Runs the handler, giving up on it when `controller` is aborted, which happens here
// after `timeoutMs`, or in `runJob` on a lost lease or a shutdown. An abandoned handler
// keeps running in the background, and its result is ignored.
async function callHandler<P>(
  job: Job<P>,
  handler: Handler<P>,
  controller: AbortController,
  timeoutMs: number | undefined,
): Promise<void> {
  const aborted = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener("abort", () => {
      reject(controller.signal.reason as Error);
    });
  });
  const timer =
    timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          controller.abort(new TimeoutError(`Handler timed out after ${String(timeoutMs)} ms`));
        }, timeoutMs);
  try {
    // `race` also keeps a late rejection from the abandoned handler from going
    // unhandled.
    await Promise.race([Promise.resolve(handler(job, controller.signal)), aborted]);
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
