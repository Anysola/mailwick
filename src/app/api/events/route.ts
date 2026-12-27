import type { NextRequest } from "next/server";
import { allowedCaller } from "@/lib/api";
import { newClient } from "@/lib/imap";
import { isAuthFailure } from "@/lib/login-gate";
import { endSession, getSession } from "@/lib/session";
import { streams } from "@/lib/streams";

// Watches the open folder with IDLE and sends a "change" event to the browser.
export async function GET(req: NextRequest) {
  const s = await getSession();
  if (!s) return new Response("Unauthorized", { status: 401 });
  if (!allowedCaller(req, "api")) return new Response("Forbidden", { status: 403 });
  const folder = (req.nextUrl.searchParams.get("folder") || "INBOX").slice(0, 500);

  const client = newClient(s.email, s.password, { idle: true });
  const enc = new TextEncoder();
  let stop = () => {};

  const stream = new ReadableStream<Uint8Array>({
    async start(ctrl) {
      let closed = false;
      let timer: NodeJS.Timeout | undefined;
      let debounce: NodeJS.Timeout | undefined;
      let leave: (() => void) | null = null;
      const send = (chunk: string) => {
        if (closed) return;
        try {
          ctrl.enqueue(enc.encode(chunk));
        } catch {
          stop();
        }
      };
      stop = () => {
        if (closed) return;
        closed = true;
        clearInterval(timer);
        clearTimeout(debounce);
        leave?.();
        client.logout().catch(() => {});
        try {
          ctrl.close();
        } catch {}
      };
      const changed = (kind: string) => () => {
        clearTimeout(debounce);
        debounce = setTimeout(() => send(`event: change\ndata: ${JSON.stringify({ kind, folder })}\n\n`), 400);
      };
      const giveUp = () => {
        send(`event: fail\ndata: {}\n\n`);
        stop();
      };
      req.signal.addEventListener("abort", stop);
      client.on("exists", changed("exists"));
      client.on("expunge", changed("expunge"));
      client.on("flags", changed("flags"));
      client.on("close", () => stop());
      client.on("error", () => stop());
      leave = streams.add(s.id, s.email, () => {
        // "replaced" tells the page to wait until it is used again; reconnecting now would only push out the next one
        send(`event: replaced\ndata: {}\n\n`);
        stop();
      });
      if (!leave || req.signal.aborted) return giveUp();
      try {
        await client.connect();
        await client.mailboxOpen(folder, { readOnly: true });
        if (closed) return;
        send(`retry: 5000\nevent: ready\ndata: {}\n\n`);
        timer = setInterval(() => send(`: ping\n\n`), 25_000);
      } catch (e) {
        if (isAuthFailure(e)) await endSession(s.id);
        giveUp();
      }
    },
    cancel() {
      stop();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
