import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createQueue, type Queue } from "../../src/index.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";

describe("claim under concurrency", () => {
  const jobCount = 200;
  const claimerCount = 10;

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

  // Claims batches until nothing is left, like a worker would.
  async function drain(): Promise<string[]> {
    const ids: string[] = [];
    for (;;) {
      const jobs = await queue.claim("emails", { limit: 5, leaseMs: 60_000 });
      if (jobs.length === 0) return ids;
      ids.push(...jobs.map((job) => job.id));
    }
  }

  it("gives every job to exactly one claimer", async () => {
    const enqueued = await Promise.all(
      Array.from({ length: jobCount }, (_, n) => queue.enqueue("emails", { n })),
    );

    const claimed = (await Promise.all(Array.from({ length: claimerCount }, drain))).flat();

    expect(claimed).toHaveLength(jobCount); // no job claimed twice
    expect(new Set(claimed)).toEqual(new Set(enqueued)); // no job missed
  });
});
