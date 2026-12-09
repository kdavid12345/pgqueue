import type { Pool } from "pg";
import type { EnqueueOptions } from "./types.js";
import { assertOptions, assertQueryable, validateJob } from "./validate.js";

export const DEFAULT_MAX_ATTEMPTS = 5;

export async function enqueue(
  pool: Pool,
  name: string,
  payload: unknown,
  options: EnqueueOptions = {},
): Promise<string> {
  assertOptions(options);
  const { runAt, maxAttempts = DEFAULT_MAX_ATTEMPTS, uniqueKey, client = pool } = options;
  assertQueryable(client);
  // The payload is sent as a JSON string because `pg` would send a JS array as a
  // PostgreSQL array and a string as raw text, neither of which is valid jsonb.
  const json = validateJob({ name, payload, maxAttempts, runAt, uniqueKey });

  // The default run_at comes from the database clock, not from this process.
  //
  // ON CONFLICT names the partial unique index from migration 002, so it only
  // applies to jobs with a key that are still pending or running. For a duplicate,
  // DO UPDATE changes nothing but returns the existing row, whereas DO NOTHING would
  // return no row and need a second query. That query could miss a job committed by
  // a concurrent enqueue, or one that has just finished. The cost is that every
  // duplicate writes a new version of the existing row.
  const { rows } = await client.query(
    `INSERT INTO pgqueue.jobs (queue, payload, max_attempts, run_at, unique_key)
     VALUES ($1, $2, $3, COALESCE($4, now()), $5)
     ON CONFLICT (queue, unique_key)
       WHERE unique_key IS NOT NULL AND status IN ('pending', 'running')
     DO UPDATE SET unique_key = EXCLUDED.unique_key
     RETURNING id`,
    [name, json, maxAttempts, runAt ?? null, uniqueKey ?? null],
  );

  const [row] = rows as { id: string }[];
  if (!row) throw new Error("INSERT into pgqueue.jobs returned no row");
  return row.id;
}
