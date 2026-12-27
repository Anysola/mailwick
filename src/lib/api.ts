import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { BodyTooLarge, readJson } from "./body";
import { dropClient } from "./imap";
import { isAuthFailure } from "./login-gate";
import { destroySession, getSession, type Session } from "./session";
import { shared } from "./shared";
import { Slots } from "./slots";
import { getT } from "@/i18n/server";
import type { MessageKey, Vars } from "@/i18n/format";

/** An error with a translatable message; route() renders it in the request's language. */
export class HttpError extends Error {
  constructor(public status: number, public key: MessageKey, public vars?: Vars) {
    super(key);
  }
}

/** JSON error response in the request's language. */
export async function jsonError(status: number, key: MessageKey, vars?: Vars, extra?: Record<string, unknown>) {
  const { t } = await getT();
  return json({ error: t(key, vars), ...extra }, status);
}

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

/** Same-origin check for state-changing requests (CSRF). */
export function sameOrigin(req: NextRequest) {
  if (req.method === "GET" || req.method === "HEAD") return true;
  const origin = req.headers.get("origin");
  if (!origin) return false;
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * Who may call a GET route. Browsers say what a request is for (Fetch Metadata), so the API can answer
 * only our own page's scripts, and files only our own page.
 */
export function allowedCaller(req: NextRequest, use: "api" | "file") {
  const site = req.headers.get("sec-fetch-site");
  const dest = req.headers.get("sec-fetch-dest");
  if (site && site !== "same-origin" && !(use === "file" && site === "none")) return false;
  return use === "file" || !dest || dest === "empty";
}

/** Hostnames this request says we answer on. */
export function ownHosts(req: NextRequest): string[] {
  const hosts = [req.headers.get("x-forwarded-host"), req.headers.get("host")];
  return hosts.flatMap((h) => {
    try {
      return h ? [new URL(`http://${h}`).hostname] : [];
    } catch {
      return [];
    }
  });
}

type Handler = (req: NextRequest, s: Session) => Promise<Response>;
type RouteOptions = {
  /** Reads whole messages or uploads: a mailbox gets a few of these at once, the rest wait for their turn. */
  heavy?: boolean;
  /** "file": also reachable as a picture, a download or a link of our own page. */
  use?: "api" | "file";
};

const HEAVY_PER_MAILBOX = 3;
const HEAVY_WAIT = 30_000;
const heavySlots = shared("heavy", () => new Slots(HEAVY_PER_MAILBOX));

export async function withHeavySlot<T>(s: Session, fn: () => Promise<T>): Promise<T> {
  const release = await heavySlots.take(s.email, HEAVY_WAIT);
  if (!release) throw new HttpError(429, "errors.tooManyAttempts", { count: 1 });
  try {
    return await fn();
  } finally {
    release();
  }
}

export function route(fn: Handler, { heavy = false, use = "api" }: RouteOptions = {}) {
  return async (req: NextRequest) => {
    if (!sameOrigin(req) || !allowedCaller(req, use)) return jsonError(403, "errors.badOrigin");
    const s = await getSession();
    if (!s) return jsonError(401, "errors.notSignedIn");
    try {
      return heavy ? await withHeavySlot(s, () => fn(req, s)) : await fn(req, s);
    } catch (e) {
      if (e instanceof HttpError) return jsonError(e.status, e.key, e.vars);
      if (e instanceof BodyTooLarge) return jsonError(413, "errors.fieldTooLong");
      if (isAuthFailure(e)) {
        // The stored password no longer works. Keeping the session would repeat the failed login on every request.
        dropClient(s.id);
        await destroySession();
        return jsonError(401, "errors.passwordChanged");
      }
      const err = e as { code?: string; message?: string };
      // reconnect on the next request after a dropped connection
      if (err.code === "NoConnection" || err.code === "ETIMEDOUT" || err.code === "ETIMEOUT" || err.code === "ECONNRESET") dropClient(s.id);
      console.error("[mail]", req.method, req.nextUrl.pathname, err.code || "", err.message);
      return jsonError(502, "errors.server");
    }
  };
}

const MAX_JSON = 1024 * 1024;

/** The request's JSON object. */
export async function jsonBody(req: NextRequest): Promise<Record<string, unknown>> {
  const b = await readJson(req, MAX_JSON).catch((e) => {
    if (e instanceof BodyTooLarge) throw e;
    throw new HttpError(400, "errors.missingData");
  });
  if (typeof b !== "object" || b === null) throw new HttpError(400, "errors.missingData");
  return b as Record<string, unknown>;
}

export function str(v: unknown, max = 1000): string {
  if (typeof v !== "string") throw new HttpError(400, "errors.missingField");
  if (v.length > max) throw new HttpError(400, "errors.fieldTooLong");
  return v;
}

/** A UID list or "all" (every message in the folder). */
export type UidSel = number[] | "all";

export function uidSel(v: unknown): UidSel {
  return v === "all" ? "all" : uidList(v);
}

export function uidList(v: unknown): number[] {
  if (!Array.isArray(v) || !v.length || v.length > 1000) throw new HttpError(400, "errors.badSelection");
  const out = v.map(Number);
  if (out.some((n) => !Number.isInteger(n) || n <= 0)) throw new HttpError(400, "errors.badSelection");
  return out;
}
