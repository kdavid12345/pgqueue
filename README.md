# PGQueue

A PostgreSQL-backed job queue built as a learning project to explore concurrency, transactional guarantees, and distributed systems patterns.

This is early development: jobs can be enqueued and claimed, but completing and retrying them is not implemented yet.

## Quick start

You need Node.js 24 or newer, pnpm and Docker.

```sh
git clone https://github.com/kdavid12345/pgqueue.git
cd pgqueue
pnpm install
pnpm db:up
pnpm build
```

Save this as `quickstart.mjs` in the project folder:

```js
import pg from "pg";
import { createQueue } from "pgqueue";

// The database started by `pnpm db:up`.
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? "postgres://pgqueue:pgqueue@localhost:5433/pgqueue",
});
const queue = createQueue({ pool });

await queue.migrate();
const id = await queue.enqueue("emails", { to: "user@example.com" });
console.log(`Enqueued job ${id}`);

await pool.end();
```

Run it, then look at the stored job:

```sh
node quickstart.mjs
pnpm db:psql -c "SELECT id, queue, status, payload FROM pgqueue.jobs"
```

## Transactional enqueue

Pass the client that holds your open transaction, and the job is committed or rolled back together with your own changes. This is the main reason to use a database-backed queue: you never get a job for a change that did not happen, or a committed change whose job was lost.

```js
const client = await pool.connect();
try {
  await client.query("BEGIN");
  await client.query("INSERT INTO users (email) VALUES ($1)", [email]); // your own table
  await queue.enqueue("emails", { to: email }, { client });
  await client.query("COMMIT");
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  client.release();
}
```
