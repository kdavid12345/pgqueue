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
  const { runAt, maxAttempts = DEFAULT_MAX_ATTEMPTS, client = pool } = options;
  assertQueryable(client);
  // The payload is sent as a JSON string because `pg` would send a JS array as a
  // PostgreSQL array and a string as raw text, neither of which is valid jsonb.
  const json = validateJob({ name, payload, maxAttempts, runAt });

  // The default run_at comes from the database clock, not from this process.
  const { rows } = await client.query(
    `INSERT INTO pgqueue.jobs (queue, payload, max_attempts, run_at)
     VALUES ($1, $2, $3, COALESCE($4, now()))
     RETURNING id`,
    [name, json, maxAttempts, runAt ?? null],
  );

  const [row] = rows as { id: string }[];
  if (!row) throw new Error("INSERT into pgqueue.jobs returned no row");
  return row.id;
}
