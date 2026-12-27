// Worker thread entry: parses and cleans mail away from the server's main thread (see mail-engine.ts).
import { parentPort } from "node:worker_threads";
import { runJob, transferables, type Job } from "./mail-jobs.ts";

parentPort?.on("message", async (job: Job) => {
  try {
    const value = await runJob(job);
    parentPort!.postMessage({ ok: true, value }, transferables(value));
  } catch (e) {
    parentPort!.postMessage({ ok: false, message: (e as Error).message });
  }
});
