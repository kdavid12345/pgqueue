import { setTimeout as sleep } from "node:timers/promises";

/** Resolves as soon as `condition` is true, and rejects if that takes too long. */
export async function waitFor(
  condition: () => boolean | Promise<boolean>,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() >= deadline) {
      throw new Error(`Condition not met within ${String(timeoutMs)} ms`);
    }
    await sleep(10);
  }
}
