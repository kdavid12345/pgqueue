import { afterAll, beforeAll, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { markDead, MAX_ERROR_LENGTH } from "../../src/finish.js";
import { createQueue, type Handler, type Job, type Queue } from "../../src/index.js";
import { toJob, type JobRow } from "../../src/mapper.js";
import { runJob } from "../../src/worker.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";

interface Email {
  to: string;
}

describe("runJob", () => {
  let db: TestDatabase;
  let queue: Queue;

  beforeAll(async () => {
    db = await createTestDatabase();
    queue = createQueue({ pool: db.pool });
    await queue.migrate();
  });

  afterAll(async () => {
    await db.drop();
  });

  beforeEach(async () => {
    await db.pool.query("TRUNCATE pgqueue.jobs");
  });

  // With one attempt allowed, the first failure is final. Retries are tested in run-job-retry.
  async function claimOne(): Promise<Job<Email>> {
    await queue.enqueue("emails", { to: "a@example.com" }, { maxAttempts: 1 });
    const [job] = await queue.claim("emails", { limit: 1, leaseMs: 30_000 });
    if (!job) throw new Error("Nothing to claim");
    return job as Job<Email>;
  }

  async function findJob(id: string): Promise<Job> {
    const { rows } = await db.pool.query<JobRow>("SELECT * FROM pgqueue.jobs WHERE id = $1", [id]);
    const [row] = rows;
    if (!row) throw new Error(`No job with id ${id}`);
    return toJob(row);
  }

  // Runs a new job with a handler that throws `thrown`, and returns the stored job.
  async function runFailing(thrown: unknown): Promise<Job> {
    const job = await claimOne();
    await runJob(db.pool, job, () => {
      throw thrown;
    });
    return findJob(job.id);
  }

  it("marks the job succeeded when the handler returns", async () => {
    const job = await claimOne();

    await runJob(db.pool, job, async () => {
      await Promise.resolve();
    });

    expect(await findJob(job.id)).toMatchObject({ status: "succeeded", lastError: null });
  });

  it("marks the job dead and stores the message when the handler throws", async () => {
    const stored = await runFailing(new Error("SMTP is down"));

    expect(stored).toMatchObject({
      status: "dead",
      lastError: "SMTP is down",
      lockedUntil: null,
    });
    expect(stored.finishedAt).toBeInstanceOf(Date);
  });

  it.each([
    ["a string", "plain failure", "plain failure"],
    ["undefined", undefined, "undefined"],
    ["an object without a prototype", Object.create(null) as unknown, "Unknown error"],
  ])("handles a thrown %s", async (_label, thrown, expected) => {
    expect(await runFailing(thrown)).toMatchObject({ status: "dead", lastError: expected });
  });

  it("passes the typed payload, id and attempt number to the handler", async () => {
    const job = await claimOne();
    const handler = vi.fn<Handler<Email>>((received) => {
      expectTypeOf(received.payload).toEqualTypeOf<Email>();
    });

    await runJob(db.pool, job, handler);

    expect(handler).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: job.id, attempts: 1, payload: { to: "a@example.com" } }),
      expect.any(AbortSignal),
    );
  });

  it("truncates a very long error message", async () => {
    const stored = await runFailing(new Error("x".repeat(MAX_ERROR_LENGTH + 100)));

    expect(stored.lastError).toHaveLength(MAX_ERROR_LENGTH);
  });

  it("replaces null characters, which PostgreSQL cannot store", async () => {
    const stored = await runFailing(new Error("bad\0byte"));

    expect(stored.lastError).toBe("bad\uFFFDbyte");
  });

  it("does not let markDead change a job that is not running", async () => {
    const job = await claimOne();
    await runJob(db.pool, job, () => undefined);

    expect(await markDead(db.pool, job.id, job.attempts, "too late")).toBe(false);
    expect(await findJob(job.id)).toMatchObject({ status: "succeeded", lastError: null });
  });
});
