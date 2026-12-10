import type { Pool } from "pg";
import { extendLease } from "./finish.js";
import type { Job } from "./types.js";

interface HeartbeatEvents {
  /** The job is no longer this run's. No more heartbeats follow. */
  onLost: () => void;
  /** The lease could not be extended this time. The next heartbeat tries again. */
  onError: (error: unknown) => void;
}

/**
 * Extends the job's lease every third of `leaseMs`, so two heartbeats in a row can
 * fail before it expires. Returns a function that stops the heartbeat and resolves
 * once none is in progress.
 */
export function startHeartbeat(
  pool: Pool,
  job: Pick<Job, "id" | "attempts">,
  leaseMs: number,
  { onLost, onError }: HeartbeatEvents,
): () => Promise<void> {
  const intervalMs = Math.max(1, Math.floor(leaseMs / 3));
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let inProgress = Promise.resolve();

  async function beat(): Promise<void> {
    try {
      const held = await extendLease(pool, job.id, job.attempts, leaseMs);
      if (stopped) return;
      if (!held) {
        onLost();
        return;
      }
    } catch (error) {
      onError(error);
    }
    if (!stopped) schedule();
  }

  // One timer at a time, so a slow heartbeat never overlaps the next one.
  function schedule(): void {
    timer = setTimeout(() => {
      inProgress = beat();
    }, intervalMs);
  }

  schedule();

  return () => {
    stopped = true;
    clearTimeout(timer);
    return inProgress;
  };
}
