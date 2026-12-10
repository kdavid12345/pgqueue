import type { Pool } from "pg";
import { assertOptions, assertPositiveInteger } from "./validate.js";

const SWEEP_BATCH_SIZE = 100;

export const RECOVER_EXPIRED_SQL = `
  WITH expired AS MATERIALIZED (
    SELECT id FROM pgqueue.jobs
    WHERE status = 'running' AND locked_until < now()
    ORDER BY locked_until
    LIMIT $1
    FOR UPDATE SKIP LOCKED
  )
  UPDATE pgqueue.jobs AS job
  SET status = CASE WHEN job.attempts < job.max_attempts THEN 'pending' ELSE 'dead' END,
      run_at = CASE WHEN job.attempts < job.max_attempts THEN now() ELSE job.run_at END,
      finished_at = CASE WHEN job.attempts < job.max_attempts THEN NULL ELSE now() END,
      last_error = 'Lease expired: the worker did not report back in time',
      locked_until = NULL
  FROM expired
  WHERE job.id = expired.id
  RETURNING job.id`;

/**
 * Resolves up to `limit` running jobs whose lease has expired, in any queue. Returns
 * how many it recovered.
 */
export async function recoverExpired(pool: Pool, options: { limit: number }): Promise<number> {
  assertOptions(options);
  const { limit } = options;
  assertPositiveInteger("limit", limit);

  const { rows } = await pool.query(RECOVER_EXPIRED_SQL, [limit]);
  return rows.length;
}

/** Recovers every expired job, one batch at a time. Returns how many there were. */
export async function sweep(pool: Pool): Promise<number> {
  let total = 0;
  let recovered: number;
  do {
    recovered = await recoverExpired(pool, { limit: SWEEP_BATCH_SIZE });
    total += recovered;
  } while (recovered === SWEEP_BATCH_SIZE);
  return total;
}
