import type { Pool } from "pg";
import { toJob, type JobRow } from "./mapper.js";
import type { ClaimOptions, Job } from "./types.js";
import { assertOptions, assertPositiveInteger, assertQueueName } from "./validate.js";

export async function claim(pool: Pool, name: string, options: ClaimOptions): Promise<Job[]> {
  assertQueueName(name);
  assertOptions(options);
  const { limit, leaseMs } = options;
  assertPositiveInteger("limit", limit);
  assertPositiveInteger("leaseMs", leaseMs);

  // SKIP LOCKED: rows another claimer has locked are passed over instead of waited for.
  // MATERIALIZED makes the locking SELECT run exactly once. Otherwise the planner may
  // run it again and claim more than `limit` jobs.
  //
  // Index: the SELECT relies on jobs_claim_idx, on (queue, run_at, id) WHERE status = 'pending'.
  // It holds only pending jobs, already in claim order, so the scan stops after `limit`
  // rows without sorting, however many finished jobs the table has.
  const { rows } = await pool.query<JobRow>(
    `WITH ready AS MATERIALIZED (
       SELECT id FROM pgqueue.jobs
       WHERE queue = $1 AND status = 'pending' AND run_at <= now()
       ORDER BY run_at, id
       LIMIT $2
       FOR UPDATE SKIP LOCKED
     ), claimed AS (
       UPDATE pgqueue.jobs AS job
       SET status = 'running',
           attempts = job.attempts + 1,
           locked_until = now() + $3 * interval '1 millisecond'
       FROM ready
       WHERE job.id = ready.id
       RETURNING job.*
     )
     SELECT * FROM claimed ORDER BY run_at, id`,
    [name, limit, leaseMs],
  );

  return rows.map((row) => toJob(row));
}
