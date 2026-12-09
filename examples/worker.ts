// Processes "greetings" jobs. Stop it with Ctrl+C: it finishes the jobs it is running first.
import { setTimeout as sleep } from "node:timers/promises";
import { createQueue } from "pgqueue";
import { createPool } from "./database.ts";

interface Greeting {
  name: string;
}

const pool = createPool();
const queue = createQueue({ pool });
await queue.migrate();

const worker = queue.work<Greeting>(
  "greetings",
  async (job) => {
    console.log(`Job ${job.id}: saying hello to ${job.payload.name}...`);
    await sleep(500); // Pretend this takes a while.
    console.log(`Job ${job.id}: done`);
  },
  {
    concurrency: 2,
    onError: (error) => {
      console.error("Worker error:", error);
    },
  },
);

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) {
    console.log("Stopping immediately.");
    process.exit(1);
  }
  stopping = true;
  console.log("Finishing running jobs... (press Ctrl+C again to stop immediately)");
  await worker.stop();
  await pool.end();
  console.log("Stopped.");
}
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => void shutdown());
}

console.log("Waiting for jobs. Press Ctrl+C to stop.");
