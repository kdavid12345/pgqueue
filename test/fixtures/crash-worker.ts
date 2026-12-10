// A worker in its own process, for a test to kill. It takes one job, tells the parent
// that the handler has started, and then hangs.
import { registerHooks } from "node:module";
import pg from "pg";

// The source imports its own files as `.js`, which only exist after a build.
const source = new URL("../../src/", import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    const isSource = context.parentURL?.startsWith(source) && specifier.startsWith("./");
    return nextResolve(isSource ? specifier.replace(/\.js$/, ".ts") : specifier, context);
  },
});
const { createQueue } = await import("../../src/index.ts");

// If the test run dies, this process must not be left behind.
process.on("disconnect", () => process.exit(1));

const pool = new pg.Pool({ connectionString: process.env["DATABASE_URL"] });

createQueue({ pool }).work(
  "emails",
  async (job) => {
    process.send?.(job.id);
    await new Promise<never>(() => undefined);
  },
  { leaseMs: 300, pollIntervalMs: 50 },
);
