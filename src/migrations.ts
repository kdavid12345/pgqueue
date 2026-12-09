export interface Migration {
  readonly version: string;
  readonly sql: string;
}

export const migrations: readonly Migration[] = [
  {
    version: "001_create_jobs",
    sql: `
      CREATE TABLE pgqueue.jobs (
        id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        queue         text        NOT NULL,
        payload       jsonb       NOT NULL,
        status        text        NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'running', 'succeeded', 'dead')),
        attempts      integer     NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        max_attempts  integer     NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
        run_at        timestamptz NOT NULL DEFAULT now(),
        locked_until  timestamptz,
        last_error    text,
        created_at    timestamptz NOT NULL DEFAULT now(),
        finished_at   timestamptz
      );

      CREATE INDEX jobs_claim_idx
        ON pgqueue.jobs (queue, run_at, id) WHERE status = 'pending';

      CREATE INDEX jobs_running_idx
        ON pgqueue.jobs (locked_until) WHERE status = 'running';
    `,
  },
  {
    version: "002_add_unique_key",
    sql: `
      ALTER TABLE pgqueue.jobs ADD COLUMN unique_key text;

      CREATE UNIQUE INDEX jobs_unique_key_idx
        ON pgqueue.jobs (queue, unique_key)
        WHERE unique_key IS NOT NULL AND status IN ('pending', 'running');
    `,
  },
];
