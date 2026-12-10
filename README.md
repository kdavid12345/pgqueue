# PGQueue

A PostgreSQL-backed job queue built as a learning project to explore concurrency, transactional guarantees, and distributed systems patterns.

This is early development: workers process jobs, retry the ones that fail, and recover the ones left behind by a worker that crashed.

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

A handler that returns marks its job succeeded. A handler that throws stores the error message in `last_error`, and the job is tried again after a delay that grows with each failure, until it has used up its `maxAttempts` (5 by default). After that the job is marked dead. Throw `NonRetryableError` from a handler to mark a job dead at once.

### Options

| Option            | Default                          | Description                                                                                                                                                                                                                           |
| ----------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `concurrency`     | `1`                              | The most jobs to run at the same time. A free slot is refilled as soon as a job ends.                                                                                                                                                 |
| `pollIntervalMs`  | `1000`                           | How long an idle worker waits before looking for jobs again. A busy worker does not wait.                                                                                                                                             |
| `backoff`         | `{ baseMs: 1000, maxMs: 60000 }` | How long a failed job waits before its next attempt: a random time up to `baseMs`, doubling with each failure, never more than `maxMs`.                                                                                               |
| `timeoutMs`       | none                             | The longest a handler may run. After that the job fails with a `TimeoutError` and the worker's slot is free. The handler's second argument, an `AbortSignal`, is aborted, but the handler keeps running unless it watches the signal. |
| `leaseMs`         | `30000`                          | How long a job stays locked without a heartbeat. The worker extends it while the handler runs, so jobs may run longer than this.                                                                                                      |
| `sweepIntervalMs` | `10000`                          | How often the worker recovers jobs whose worker died.                                                                                                                                                                                 |
| `onError`         | emits a Node.js warning          | Called with database and network errors. The worker keeps going, waiting longer after each failed attempt. Errors thrown by a handler are not passed to it.                                                                           |

### Stopping

`worker.stop()` takes no new jobs, waits for the running ones to finish, and returns the same promise if called again. Wait for it before closing the pool.

It does not wait for ever. A job still running after the deadline, 30 seconds unless you pass `worker.stop({ timeoutMs })`, has its signal aborted with a `ShutdownError` and goes back to `pending` without using up an attempt, so another worker can take it over. If your platform kills processes after its own grace period, set `timeoutMs` below that.

### Other examples

The `examples/` folder has a producer and a worker you can run in two terminals. Build once, then start each in its own terminal:

```sh
pnpm build
pnpm example:worker
pnpm example:producer
```

## Retries and dead jobs

When a handler throws (or rejects, or times out), the error message is stored in `last_error` and one of two things happens:

- The job has attempts left: it goes back to `pending` and is tried again after a delay. The delay is a random time up to `baseMs`, doubling with every failure and never more than `maxMs` (see the `backoff` option). The randomness keeps many failing jobs from retrying at the same moment.
- The job has used up its `maxAttempts` (5 by default, set per job in `enqueue`): it is marked `dead`, keeps its last error, and is never run again.

Some failures are not worth retrying, like a payload that refers to a user who does not exist. Throw `NonRetryableError` and the job is marked dead after that one attempt, whatever `maxAttempts` says:

```js
import { NonRetryableError } from "pgqueue";

queue.work("emails", async (job) => {
  const user = await findUser(job.payload.userId);
  if (!user) throw new NonRetryableError(`User ${job.payload.userId} does not exist`);
  await sendEmail(user.email);
});
```

A failing job never holds up the others: it waits for its retry while the worker carries on with the rest of the queue.

### Timeouts

With `timeoutMs` set, a handler that runs too long fails with a `TimeoutError` and follows the rules above. The handler gets an `AbortSignal` as its second argument, which is aborted at the timeout:

```js
queue.work(
  "reports",
  async (job, signal) => {
    const response = await fetch(job.payload.url, { signal });
    // ...
  },
  { timeoutMs: 30_000 },
);
```

JavaScript cannot kill a running function. A handler that ignores the signal keeps running in the background after the timeout, while its job is retried, so two runs of the same job can overlap. Pass the signal to whatever supports it (`fetch`, timers, database drivers) or check `signal.aborted` yourself.

### Avoiding duplicate jobs

Give `enqueue` a `uniqueKey` and enqueueing the same key again, in the same queue, creates no new job while the first is pending or running. You get the existing job's id back, and the existing job is kept as it was, so the new payload is ignored. Once the job has succeeded or died, the key can be used again.

```js
await queue.enqueue("emails", { to: email }, { uniqueKey: `welcome-${userId}` });
```

## Delivery guarantees

**Jobs are delivered at least once.** A job is never lost once `enqueue` has committed, but it can run more than once. This is true of every queue that retries, and it follows from how failure works: a handler can do all of its work and then fail before the result is saved, or time out while still running. The queue cannot tell that from a handler that did nothing, so it tries again.

So **handlers must be idempotent**: running one twice must have the same effect as running it once. A small example, for a handler that charges a customer:

```js
queue.work("charges", async (job, signal) => {
  const { orderId, amountCents } = job.payload;

  // Safe to repeat: the provider returns the first charge for a key it has seen.
  await payments.charge({ amountCents, idempotencyKey: `order-${orderId}` });

  // Also safe to repeat: setting a value, not adding to it.
  await db.query("UPDATE orders SET status = 'paid' WHERE id = $1", [orderId]);
});
```

The two lines above are idempotent. These are not: `UPDATE accounts SET balance = balance - 10`, appending a row without a unique constraint, and sending an email without remembering that it was sent. Give such work an idempotency key, a unique constraint, or a check for what has already been done.

A few more things to know:

- A crashed worker's job is run again. See [How reliability works](#how-reliability-works).
- `uniqueKey` prevents duplicate _jobs_. It does not make a job run only once.
- Failures are recorded in `last_error` only. Earlier errors of a job are overwritten by later ones.

## How reliability works

**What happens if my worker crashes?** The job it was running is not lost: another worker runs it again. While a worker runs a job it holds a _lease_ on it, a lock with an expiry time, and keeps pushing that time forward. A crashed worker stops doing so, the lease expires (after 30 seconds by default), and the next check by any running worker (every 10 seconds) puts the job back in the queue. The lost run counts as an attempt, so a job that crashes its worker every time ends up `dead` instead of looping for ever.

Four mechanisms make this work:

- **Leases.** Claiming a job marks it `running` and sets `locked_until`, `leaseMs` from now. A `running` job whose `locked_until` has passed is considered abandoned.
- **Heartbeats.** While the handler runs, the worker extends the lease every third of `leaseMs`, so a job can run much longer than its lease. If the worker finds that the job is no longer its own, it aborts the handler's signal with a `LeaseLostError`.
- **The sweeper.** Every `sweepIntervalMs`, each worker looks for expired leases, in every queue, and moves those jobs back to `pending`, or to `dead` if they have no attempts left. Several workers can do this at once. If no worker is running, call `queue.sweep()`.
- **Fencing.** A worker that was only cut off or frozen, not dead, may come back after its job has been given to someone else. Each claim has its own attempt number, and a result is saved only if the number still matches, so the old run cannot overwrite the new one.

Fencing protects the queue's records, not the outside world: the old run may already have sent that email. This is why [handlers must be idempotent](#delivery-guarantees).

A shorter `leaseMs` gets a crashed worker's jobs running again sooner. If it is too short, a slow database, or a handler that blocks the event loop with long synchronous work, can cost a healthy worker its lease.
