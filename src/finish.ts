import type { Pool } from "pg";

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
