import type { Pool } from "pg";

export const MAX_ERROR_LENGTH = 2_000;

/**
 * Marks a running job as succeeded. Returns `false`, changing nothing, if the job is
 * not running its attempt number `attempt`.
 */
export async function markSucceeded(pool: Pool, id: string, attempt: number): Promise<boolean> {
  const { rows } = await pool.query(
    `UPDATE pgqueue.jobs
     SET status = 'succeeded', finished_at = now(), locked_until = NULL
     WHERE id = $1 AND status = 'running' AND attempts = $2
     RETURNING id`,
    [id, attempt],
  );
  return rows.length > 0;
}

// PostgreSQL text cannot hold a null character, and a failed UPDATE would leave
// the job running.
function storableError(errorMessage: string): string {
  return errorMessage.replaceAll("\0", "\uFFFD").slice(0, MAX_ERROR_LENGTH);
}

/**
 * Marks a running job as dead and stores why. Returns `false`, changing nothing, if
 * the job is not running its attempt number `attempt`.
 */
export async function markDead(
  pool: Pool,
  id: string,
  attempt: number,
  errorMessage: string,
): Promise<boolean> {
  const { rows } = await pool.query(
    `UPDATE pgqueue.jobs
     SET status = 'dead', last_error = $2, finished_at = now(), locked_until = NULL
     WHERE id = $1 AND status = 'running' AND attempts = $3
     RETURNING id`,
    [id, storableError(errorMessage), attempt],
  );
  return rows.length > 0;
}

/**
 * Puts a running job back to pending, to run again after `delayMs`, and stores why.
 * Returns `false`, changing nothing, if the job is not running its attempt number
 * `attempt`. `attempts` is left as it is: `claim` counts the next attempt.
 */
export async function markRetry(
  pool: Pool,
  id: string,
  attempt: number,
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
     WHERE id = $1 AND status = 'running' AND attempts = $4
     RETURNING id`,
    [id, storableError(errorMessage), delayMs, attempt],
  );
  return rows.length > 0;
}

/**
 * Moves the lease of a running job to `leaseMs` from now. Returns `false`, changing
 * nothing, if the job is not running its attempt number `attempt`.
 */
export async function extendLease(
  pool: Pool,
  id: string,
  attempt: number,
  leaseMs: number,
): Promise<boolean> {
  const { rows } = await pool.query(
    `UPDATE pgqueue.jobs
     SET locked_until = now() + make_interval(secs => $3::double precision / 1000.0)
     WHERE id = $1 AND status = 'running' AND attempts = $2
     RETURNING id`,
    [id, attempt, leaseMs],
  );
  return rows.length > 0;
}

/**
 * Puts a running job back to pending as if it had never been claimed, so the attempt
 * is not used up. Returns `false`, changing nothing, if the job is not running its
 * attempt number `attempt`.
 *
 * The next claim gets the same attempt number again, so fencing cannot tell the two
 * runs apart: the released run must not record anything afterwards.
 */
export async function release(pool: Pool, id: string, attempt: number): Promise<boolean> {
  const { rows } = await pool.query(
    `UPDATE pgqueue.jobs
     SET status = 'pending', attempts = attempts - 1, locked_until = NULL
     WHERE id = $1 AND status = 'running' AND attempts = $2
     RETURNING id`,
    [id, attempt],
  );
  return rows.length > 0;
}
