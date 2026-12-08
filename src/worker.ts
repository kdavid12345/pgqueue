import type { Pool } from "pg";
import { markDead, markSucceeded } from "./finish.js";
import type { Handler, Job } from "./types.js";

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
