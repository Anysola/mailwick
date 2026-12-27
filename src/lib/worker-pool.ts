// A few reusable worker threads with a deadline per job. A job that overruns loses its worker, nobody else's.
import type { Worker } from "node:worker_threads";

export type JobFailure = "timeout" | "crash" | "error" | "busy";

export class JobError extends Error {
  reason: JobFailure;
  constructor(reason: JobFailure, message: string = reason) {
    super(message);
    this.reason = reason;
  }
}

type Task = { job: unknown; transfer: ArrayBuffer[]; resolve: (v: unknown) => void; reject: (e: JobError) => void };
type Slot = { worker: Worker; task: Task | null; timer?: NodeJS.Timeout };
type Reply = { ok: true; value: unknown } | { ok: false; message: string };

export type PoolOptions = { create: () => Worker; size: number; timeoutMs: number; idleMs: number; maxQueue: number };

export class WorkerPool {
  private opts: PoolOptions;
  private slots = new Set<Slot>();
  private queue: Task[] = [];

  constructor(opts: PoolOptions) {
    this.opts = opts;
  }

  run<T>(job: unknown, transfer: ArrayBuffer[] = []): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.queue.length >= this.opts.maxQueue) return reject(new JobError("busy"));
      this.queue.push({ job, transfer, resolve: resolve as (v: unknown) => void, reject });
      this.pump();
    });
  }

  private pump() {
    while (this.queue.length) {
      const slot = [...this.slots].find((s) => !s.task) ?? (this.slots.size < this.opts.size ? this.spawn() : null);
      if (!slot) return;
      this.start(slot, this.queue.shift()!);
    }
  }

  private spawn(): Slot {
    const slot: Slot = { worker: this.opts.create(), task: null };
    this.slots.add(slot);
    slot.worker.on("message", (r: Reply) => {
      const task = slot.task;
      if (!task) return;
      slot.task = null;
      clearTimeout(slot.timer);
      slot.worker.unref();
      slot.timer = setTimeout(() => this.drop(slot), this.opts.idleMs);
      slot.timer.unref();
      if (r.ok) task.resolve(r.value);
      else task.reject(new JobError("error", r.message));
      this.pump();
    });
    // out of memory, or the thread died some other way
    slot.worker.on("error", (e: Error) => this.drop(slot, new JobError("crash", e.message)));
    slot.worker.on("exit", () => this.drop(slot, new JobError("crash")));
    return slot;
  }

  private start(slot: Slot, task: Task) {
    clearTimeout(slot.timer);
    slot.task = task;
    slot.worker.ref();
    slot.timer = setTimeout(() => this.drop(slot, new JobError("timeout")), this.opts.timeoutMs);
    try {
      slot.worker.postMessage(task.job, task.transfer);
    } catch (e) {
      this.drop(slot, new JobError("error", (e as Error).message));
    }
  }

  private drop(slot: Slot, error?: JobError) {
    if (!this.slots.delete(slot)) return;
    clearTimeout(slot.timer);
    void slot.worker.terminate();
    slot.task?.reject(error ?? new JobError("crash"));
    slot.task = null;
    this.pump();
  }
}
