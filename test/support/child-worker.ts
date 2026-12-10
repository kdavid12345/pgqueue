import { fork } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const FIXTURE = fileURLToPath(new URL("../fixtures/crash-worker.ts", import.meta.url));

export interface ChildWorker {
  pid: number | undefined;
  /** Resolves with the job id once the child's handler is running. */
  started: Promise<string>;
  /** Kills the process with no chance to clean up, and waits until it is gone. */
  kill(): Promise<void>;
}

export function startChildWorker(databaseUrl: string): ChildWorker {
  const child = fork(FIXTURE, {
    env: { ...process.env, DATABASE_URL: databaseUrl },
    execArgv: [],
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const exited = once(child, "exit");

  const started = new Promise<string>((resolve, reject) => {
    child.once("message", (message) => {
      resolve(message as string);
    });
    child.once("exit", () => {
      reject(new Error(`The child worker exited before starting a job:\n${stderr}`));
    });
  });
  // A test that kills the child without waiting for `started` must not fail later.
  started.catch(() => undefined);

  return {
    pid: child.pid,
    started,
    async kill() {
      child.kill("SIGKILL");
      await exited;
    },
  };
}
