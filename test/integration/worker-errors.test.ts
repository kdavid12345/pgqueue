import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createQueue,
  type Handler,
  type Queue,
  type Worker,
  type WorkerOptions,
} from "../../src/index.js";
import { createTestDatabase, type TestDatabase } from "../support/db.js";
import { waitFor } from "../support/wait-for.js";

describe("worker infrastructure errors", () => {
  let db: TestDatabase;
  let queue: Queue;
  let worker: Worker | undefined;

  const outage = new Error("connection refused");

  // Stands in for `pool.query`. Its callers are async, so the throw reaches them as
  // a rejected promise.
  function fail(): never {
    throw outage;
  }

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

  afterEach(async () => {
    await worker?.stop();
    vi.restoreAllMocks();
  });

  function work(handler: Handler, options: WorkerOptions = {}): Worker {
    worker = queue.work("emails", handler, { pollIntervalMs: 20, ...options });
    return worker;
  }

  async function statusOf(id: string): Promise<string | undefined> {
    const { rows } = await db.pool.query<{ status: string }>(
      "SELECT status FROM pgqueue.jobs WHERE id = $1",
      [id],
    );
    return rows[0]?.status;
  }

  // Makes the next two queries fail, which are the worker's first two claims. A test
  // must not query the database itself until both have happened.
  function failTwoClaims(): void {
    vi.spyOn(db.pool, "query").mockImplementationOnce(fail).mockImplementationOnce(fail);
  }

  it("reports claim errors to onError, then processes jobs again", async () => {
    const id = await queue.enqueue("emails", {});
    const onError = vi.fn();
    failTwoClaims();

    work(() => undefined, { onError });

    await waitFor(() => onError.mock.calls.length === 2);
    await waitFor(async () => (await statusOf(id)) === "succeeded");
    expect(onError.mock.calls).toEqual([[outage], [outage]]);
  });

  it.each([
    [
      "throws",
      () => {
        throw new Error("broken onError");
      },
    ],
    ["rejects", () => Promise.reject(new Error("broken onError"))],
  ])("keeps working when onError %s", async (_label, broken) => {
    const id = await queue.enqueue("emails", {});
    const onError = vi.fn(broken);
    failTwoClaims();

    work(() => undefined, { onError });

    await waitFor(() => onError.mock.calls.length === 2);
    await waitFor(async () => (await statusOf(id)) === "succeeded");
  });

  it("emits a process warning when there is no onError", async () => {
    const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    failTwoClaims();

    work(() => undefined);

    await waitFor(() => warning.mock.calls.length === 2);
    expect(String(warning.mock.calls[0]?.[0])).toContain("connection refused");
  });

  it("reports a failure to record an outcome, and carries on with the next job", async () => {
    const first = await queue.enqueue("emails", {});
    const second = await queue.enqueue("emails", {});
    const onError = vi.fn();
    const handler = vi.fn<Handler>(() => {
      // The next query after the first handler is the one marking it succeeded.
      if (handler.mock.calls.length === 1) {
        vi.spyOn(db.pool, "query").mockImplementationOnce(fail);
      }
    });

    work(handler, { onError });

    await waitFor(() => onError.mock.calls.length === 1);
    await waitFor(async () => (await statusOf(second)) === "succeeded");
    expect(onError).toHaveBeenCalledExactlyOnceWith(outage);
    expect(await statusOf(first)).toBe("running");
  });

  it("does not report errors thrown by the handler", async () => {
    const id = await queue.enqueue("emails", {}, { maxAttempts: 1 });
    const onError = vi.fn();

    work(
      () => {
        throw new Error("bad job");
      },
      { onError },
    );

    await waitFor(async () => (await statusOf(id)) === "dead");
    expect(onError).not.toHaveBeenCalled();
  });

  it("can be stopped at once while it waits after an error", async () => {
    // Always the longest delay, so the worker is certainly waiting.
    vi.spyOn(Math, "random").mockReturnValue(0.999);
    const onError = vi.fn();
    vi.spyOn(db.pool, "query").mockImplementationOnce(fail);
    const running = work(() => undefined, { pollIntervalMs: 3_000, onError });
    await waitFor(() => onError.mock.calls.length === 1);
    await sleep(50);

    const startedAt = performance.now();
    await running.stop();

    expect(performance.now() - startedAt).toBeLessThan(500);
  });
});
