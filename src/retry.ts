import { InvalidJobError, NonRetryableError } from "./errors.js";
import type { BackoffOptions, Job } from "./types.js";
import { assertPositiveInteger } from "./validate.js";

/** A backoff with every value filled in. */
export interface Backoff {
  baseMs: number;
  maxMs: number;
}

/**
 * The retry delays used when a worker has no `backoff` option. The first retry waits
 * up to 1 second, each later one up to twice as long, and none more than 60 seconds.
 * The actual delay is a random value up to that limit.
 */
export const DEFAULT_BACKOFF: Backoff = { baseMs: 1_000, maxMs: 60_000 };

/** Fills in the defaults for a worker's `backoff` option, and rejects bad values. */
export function resolveBackoff(input: unknown): Backoff {
  if (input === undefined) return DEFAULT_BACKOFF;
  if (typeof input !== "object" || input === null) {
    throw new InvalidJobError("backoff must be an object, such as { baseMs: 1000, maxMs: 60000 }");
  }

  const { baseMs, maxMs } = input as BackoffOptions;
  const backoff = {
    baseMs: baseMs ?? DEFAULT_BACKOFF.baseMs,
    maxMs: maxMs ?? DEFAULT_BACKOFF.maxMs,
  };
  assertPositiveInteger("backoff.baseMs", backoff.baseMs);
  assertPositiveInteger("backoff.maxMs", backoff.maxMs);

  if (backoff.maxMs < backoff.baseMs) {
    const fromDefault = [
      baseMs === undefined
        ? `backoff.baseMs is the default, ${String(DEFAULT_BACKOFF.baseMs)}`
        : "",
      maxMs === undefined ? `backoff.maxMs is the default, ${String(DEFAULT_BACKOFF.maxMs)}` : "",
    ].find(Boolean);
    throw new InvalidJobError(
      `backoff.maxMs (${String(backoff.maxMs)}) must not be smaller than backoff.baseMs (${String(backoff.baseMs)})` +
        (fromDefault ? `. Here ${fromDefault}: set both values` : ""),
    );
  }
  return backoff;
}

export type Outcome = { kind: "retry"; delayMs: number } | { kind: "dead" };

export interface DecideOptions {
  backoff: Backoff;
  random?: () => number;
}

/**
 * Decides what happens to a job whose handler has just failed. `job.attempts` counts
 * the attempt that failed, because `claim` counts an attempt when it hands a job out.
 */
export function decideOutcome(
  job: Pick<Job, "attempts" | "maxAttempts">,
  error: unknown,
  { backoff, random }: DecideOptions,
): Outcome {
  if (error instanceof NonRetryableError) return { kind: "dead" };
  if (job.attempts >= job.maxAttempts) return { kind: "dead" };
  return { kind: "retry", delayMs: computeBackoff(job.attempts, backoff, random) };
}

/** Exponential backoff with full jitter. `attempt` starts at 1. */
export function computeBackoff(
  attempt: number,
  { baseMs, maxMs }: Backoff,
  random: () => number = Math.random,
): number {
  const ceiling = Math.min(maxMs, baseMs * 2 ** (attempt - 1));
  return Math.floor(random() * ceiling);
}
