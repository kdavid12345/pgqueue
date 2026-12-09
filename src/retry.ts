import type { Job } from "./types.js";

export interface BackoffOptions {
  baseMs: number;
  maxMs: number;
}

export const DEFAULT_BACKOFF: BackoffOptions = { baseMs: 1_000, maxMs: 60_000 };

export type Outcome = { kind: "retry"; delayMs: number } | { kind: "dead" };

export interface DecideOptions {
  backoff: BackoffOptions;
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
  if (job.attempts >= job.maxAttempts) return { kind: "dead" };
  return { kind: "retry", delayMs: computeBackoff(job.attempts, backoff, random) };
}

/** Exponential backoff with full jitter. `attempt` starts at 1. */
export function computeBackoff(
  attempt: number,
  { baseMs, maxMs }: BackoffOptions,
  random: () => number = Math.random,
): number {
  const ceiling = Math.min(maxMs, baseMs * 2 ** (attempt - 1));
  return Math.floor(random() * ceiling);
}
