import "server-only";
import { HttpError, withHeavySlot } from "./api";
import type { Session } from "./session";
import { shared } from "./shared";
import { Slots } from "./slots";

// A download stays in memory until its last byte is sent, and the client decides how fast that goes.
// So a person gets a few large ones at a time; the next one starts when one of them is done.
const LARGE = 1024 * 1024;
const PIECE = 64 * 1024;
const WAIT = 90_000;
const STALLED = 2 * 60_000;
const bySession = shared("downloads", () => new Slots(3));
const byAccount = shared("downloads:account", () => new Slots(6));

async function takeSlots(s: Session): Promise<() => void> {
  const one = await bySession.take(s.id, WAIT);
  const two = one && (await byAccount.take(s.email, WAIT));
  if (one && two) return () => (one(), two());
  one?.();
  throw new HttpError(429, "errors.tooManyAttempts", { count: 1 });
}

/** The content in pieces; `done` runs once, when it is sent, given up or stuck. */
function pieces(content: Buffer, done: () => void): ReadableStream<Uint8Array> {
  let at = 0;
  let timer: NodeJS.Timeout | undefined;
  const finish = () => {
    clearTimeout(timer);
    done();
  };
  const watch = (ctrl: ReadableStreamDefaultController<Uint8Array>) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      ctrl.error(new Error("download stalled"));
      finish();
    }, STALLED);
    timer.unref();
  };
  return new ReadableStream<Uint8Array>(
    {
      start: watch,
      pull(ctrl) {
        if (at >= content.length) {
          finish();
          return ctrl.close();
        }
        ctrl.enqueue(new Uint8Array(content.subarray(at, (at += PIECE))));
        watch(ctrl);
      },
      cancel: finish,
    },
    { highWaterMark: 0 },
  );
}

/** Loads a file out of a message of `messageSize` bytes and sends it. */
export async function sendFile<T extends { content: Buffer }>(s: Session, messageSize: number, load: () => Promise<T>, headers: (file: T) => Record<string, string>): Promise<Response> {
  const release = messageSize > LARGE ? await takeSlots(s) : () => {};
  let streaming = false;
  try {
    const file = await withHeavySlot(s, load);
    streaming = file.content.length > LARGE;
    return new Response(streaming ? pieces(file.content, release) : new Uint8Array(file.content), {
      headers: { "X-Content-Type-Options": "nosniff", ...headers(file) },
    });
  } finally {
    if (!streaming) release();
  }
}
