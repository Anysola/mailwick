import type { NextRequest } from "next/server";
import { json, jsonError, sameOrigin } from "@/lib/api";
import { dropClient } from "@/lib/imap";
import { destroySession } from "@/lib/session";
import { streams } from "@/lib/streams";

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return jsonError(403, "errors.badOrigin");
  const id = await destroySession();
  if (id) {
    dropClient(id);
    streams.drop(id);
  }
  return json({ ok: true });
}
