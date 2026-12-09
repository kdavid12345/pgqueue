# PGQueue

A PostgreSQL-backed job queue built as a learning project to explore concurrency, transactional guarantees, and distributed systems patterns.

This is early development: workers can process jobs, but retries are not implemented yet, so a job whose handler throws is marked dead.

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

## Running a worker

A worker claims jobs from one queue and runs your handler on each. Save this as `worker.mjs` in the project folder, next to `quickstart.mjs`:

```js
import pg from "pg";
import { createQueue } from "pgqueue";

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? "postgres://pgqueue:pgqueue@localhost:5433/pgqueue",
});
// Without a listener, a dropped idle connection would crash the process.
pool.on("error", (error) => {
  console.error("Idle database connection failed:", error.message);
});

const queue = createQueue({ pool });
await queue.migrate();
await queue.enqueue("emails", { to: "user@example.com" });

const worker = queue.work(
  "emails",
  async (job) => {
    console.log(`Job ${job.id}: sending an email to ${job.payload.to}`);
  },
  { concurrency: 2 },
);

// On Ctrl+C, finish the running jobs, then close the pool.
process.once("SIGINT", async () => {
  console.log("Finishing running jobs...");
  await worker.stop();
  await pool.end();
});

console.log("Waiting for jobs. Press Ctrl+C to stop.");
```

Run it with `node worker.mjs`. In TypeScript, name the payload type with `queue.work<Email>(...)` and `job.payload` has that type inside the handler. The type is not checked at runtime.

A handler that returns marks its job succeeded. A handler that throws marks it dead and stores the error message in `last_error`. Retries are not implemented yet.

### Options

| Option           | Default                 | Description                                                                                                                                                 |
| ---------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `concurrency`    | `1`                     | The most jobs to run at the same time. A free slot is refilled as soon as a job ends.                                                                       |
| `pollIntervalMs` | `1000`                  | How long an idle worker waits before looking for jobs again. A busy worker does not wait.                                                                   |
| `onError`        | emits a Node.js warning | Called with database and network errors. The worker keeps going, waiting longer after each failed attempt. Errors thrown by a handler are not passed to it. |

### Stopping

`worker.stop()` takes no new jobs, waits for the running ones to finish, and returns the same promise if called again. Wait for it before closing the pool.

### Other examples

The `examples/` folder has a producer and a worker you can run in two terminals. Build once, then start each in its own terminal:

```sh
pnpm build
pnpm example:worker
pnpm example:producer
```
