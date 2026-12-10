import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { markDead, markRetry, markSucceeded } from "../../src/finish.js";
import { createQueue, type Job, type Queue } from "../../src/index.js";
import { toJob, type JobRow } from "../../src/mapper.js";
import { runJob } from "../../src/worker.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";

type Finish = (pool: Pool, id: string, attempt: number) => Promise<boolean>;

const finishers: [string, Finish, string][] = [
  ["markSucceeded", (pool, id, attempt) => markSucceeded(pool, id, attempt), "succeeded"],
  ["markRetry", (pool, id, attempt) => markRetry(pool, id, attempt, "failed", 0), "pending"],
  ["markDead", (pool, id, attempt) => markDead(pool, id, attempt, "failed"), "dead"],
];

describe("fencing by attempt number", () => {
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

  async function claimNext(): Promise<Job> {
    const [job] = await queue.claim("emails", { limit: 1, leaseMs: 30_000 });
    if (!job) throw new Error("Nothing to claim");
    return job;
  }

  async function findJob(id: string): Promise<Job> {
    const { rows } = await db.pool.query<JobRow>("SELECT * FROM pgqueue.jobs WHERE id = $1", [id]);
    const [row] = rows;
    if (!row) throw new Error(`No job with id ${id}`);
    return toJob(row);
  }

  // The first worker claims the job, loses it, and a second worker claims it again.
  async function claimTwice(): Promise<{ stale: Job; current: Job }> {
    const id = await queue.enqueue("emails", {});
    const stale = await claimNext();
    await db.pool.query(
      "UPDATE pgqueue.jobs SET status = 'pending', locked_until = NULL WHERE id = $1",
      [id],
    );
    const current = await claimNext();
    return { stale, current };
  }

  it.each(finishers)("%s from a stale attempt changes nothing", async (_name, finish) => {
    const { stale } = await claimTwice();
    const before = await findJob(stale.id);

    expect(await finish(db.pool, stale.id, stale.attempts)).toBe(false);

    expect(await findJob(stale.id)).toEqual(before);
  });

  it.each(finishers)("%s from the current attempt works", async (_name, finish, status) => {
    const { current } = await claimTwice();

    expect(await finish(db.pool, current.id, current.attempts)).toBe(true);

    expect(await findJob(current.id)).toMatchObject({ status });
  });

  it.each([
    ["succeeds", () => undefined],
    [
      "fails",
      () => {
        throw new Error("too late");
      },
    ],
  ])("a stale run that %s leaves the newer run alone", async (_label, handler) => {
    const { stale } = await claimTwice();
    const before = await findJob(stale.id);

    await runJob(db.pool, stale, handler);

    expect(await findJob(stale.id)).toEqual(before);
  });
});
