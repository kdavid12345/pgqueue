import type { Pool } from "pg";

export const MAX_ERROR_LENGTH = 2_000;

/** Marks a running job as succeeded. Returns `false` if the job is not running. */
export async function markSucceeded(pool: Pool, id: string): Promise<boolean> {
  // `status = 'running'` makes this safe against stale workers: a job that has
  // already been finished is left as it is.
  const { rows } = await pool.query(
    `UPDATE pgqueue.jobs
     SET status = 'succeeded', finished_at = now(), locked_until = NULL
     WHERE id = $1 AND status = 'running'
     RETURNING id`,
    [id],
  );
  return rows.length > 0;
}

/** Marks a running job as dead and stores why. Returns `false` if the job is not running. */
export async function markDead(pool: Pool, id: string, errorMessage: string): Promise<boolean> {
  // PostgreSQL text cannot hold a null character, and a failed UPDATE would leave
  // the job running.
  const lastError = errorMessage.replaceAll("\0", "\uFFFD").slice(0, MAX_ERROR_LENGTH);
  const { rows } = await pool.query(
    `UPDATE pgqueue.jobs
     SET status = 'dead', last_error = $2, finished_at = now(), locked_until = NULL
     WHERE id = $1 AND status = 'running'
     RETURNING id`,
    [id, lastError],
  );
  return rows.length > 0;
}
