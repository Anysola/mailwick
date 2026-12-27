import "server-only";
import { Worker } from "node:worker_threads";
import type { Job, JobResult } from "./mail-jobs";
import { shared } from "./shared";
import { WorkerPool } from "./worker-pool";

// Mail is written by strangers. Its parsing and cleaning runs in worker threads with a time and a memory
// limit, so one message can cost its reader an error but can't hold up everybody else.
const pool = shared(
  "engine",
  () =>
    new WorkerPool({
      create: () =>
        new Worker(new URL("./mail-worker.ts", import.meta.url), {
          env: { NODE_ENV: process.env.NODE_ENV },
          resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
        }),
      size: 2,
      timeoutMs: 10_000,
      idleMs: 60_000,
      maxQueue: 200,
    }),
);

export function mailJob<K extends Job["kind"]>(job: Extract<Job, { kind: K }>, transfer?: ArrayBuffer[]): Promise<JobResult[K]> {
  return pool.run<JobResult[K]>(job, transfer);
}
