// Enqueues one job per second. Stop it with Ctrl+C.
import { createQueue } from "pgqueue";
import { createPool } from "./database.ts";

const pool = createPool();
const queue = createQueue({ pool });
await queue.migrate();

let count = 0;
const timer = setInterval(() => {
  count++;
  queue.enqueue("greetings", { name: `user-${String(count)}` }).then(
    (id) => {
      console.log(`Enqueued job ${id} for user-${String(count)}`);
    },
    (error: unknown) => {
      console.error("Could not enqueue:", error);
    },
  );
}, 1_000);

function shutdown(): void {
  clearInterval(timer);
  console.log("Stopping the producer.");
  void pool.end();
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

console.log("Producing a job every second. Press Ctrl+C to stop.");
