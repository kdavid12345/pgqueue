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

// PostgreSQL text cannot hold a null character, and a failed UPDATE would leave
// the job running.
function storableError(errorMessage: string): string {
  return errorMessage.replaceAll("\0", "\uFFFD").slice(0, MAX_ERROR_LENGTH);
}

/** Marks a running job as dead and stores why. Returns `false` if the job is not running. */
export async function markDead(pool: Pool, id: string, errorMessage: string): Promise<boolean> {
  const { rows } = await pool.query(
    `UPDATE pgqueue.jobs
     SET status = 'dead', last_error = $2, finished_at = now(), locked_until = NULL
     WHERE id = $1 AND status = 'running'
     RETURNING id`,
    [id, storableError(errorMessage)],
  );
  return rows.length > 0;
}

/**
 * Puts a running job back to pending, to run again after `delayMs`, and stores why.
 * Returns `false` if the job is not running. `attempts` is left as it is: `claim`
 * counts the next attempt.
 */
export async function markRetry(
  pool: Pool,
  id: string,
  errorMessage: string,
  delayMs: number,
): Promise<boolean> {
  // The delay is worked out in Node, but "now" is the database's, like every other
  // time in this table.
  const { rows } = await pool.query(
    `UPDATE pgqueue.jobs
     SET status = 'pending',
         run_at = now() + make_interval(secs => $3::double precision / 1000.0),
         last_error = $2,
         locked_until = NULL
     WHERE id = $1 AND status = 'running'
     RETURNING id`,
    [id, storableError(errorMessage), delayMs],
  );
  return rows.length > 0;
}
