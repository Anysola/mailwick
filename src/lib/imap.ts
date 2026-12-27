import "server-only";
import { ImapFlow, type ListResponse } from "imapflow";
import { env } from "./env";
import { isAuthFailure } from "./login-gate";
import type { Session } from "./session";
import { shared } from "./shared";

export function newClient(email: string, password: string, opts: { idle?: boolean } = {}) {
  return new ImapFlow({
    host: env.imapHost,
    port: env.imapPort,
    secure: env.imapSecure,
    doSTARTTLS: env.imapSecure ? undefined : true,
    tls: { rejectUnauthorized: !env.tlsInsecure },
    auth: { user: email, pass: password },
    logger: false,
    disableAutoIdle: !opts.idle,
    clientInfo: { name: "Mailwick" },
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 5 * 60_000,
  });
}

export type LoginResult = { ok: true } | { ok: false; reason: "password" | "mfa" };

/** Login check: connect, authenticate, log out. */
export async function verifyLogin(email: string, password: string): Promise<LoginResult> {
  const c = newClient(email, password);
  c.on("error", () => {}); // a connection dropped while logging out is of no interest
  try {
    await c.connect();
    return { ok: true };
  } catch (e) {
    const err = e as { authenticationFailed?: boolean; responseText?: string };
    // e.g. Stalwart: accounts with two-step verification can only use IMAP with an app password
    if (err.authenticationFailed && /multi-factor|app password|two-factor|2fa|totp/i.test(err.responseText || "")) return { ok: false, reason: "mfa" };
    if (isAuthFailure(e)) return { ok: false, reason: "password" };
    throw e;
  } finally {
    c.logout().catch(() => {});
  }
}

const folderCache = shared("folders", () => new Map<string, { at: number; list: ListResponse[] }>());

// --- One pooled connection per session (single process; run one instance) ---
type Entry = { client: ImapFlow; ready: Promise<ImapFlow>; used: number };
const pool = shared("imap", () => {
  const entries = new Map<string, Entry>();
  setInterval(() => {
    const now = Date.now();
    for (const [k, e] of entries) {
      if (now - e.used > 10 * 60_000) {
        entries.delete(k);
        e.client.logout().catch(() => {});
      }
    }
    for (const [k, e] of folderCache) if (now - e.at > 5 * 60_000) folderCache.delete(k);
  }, 60_000).unref();
  return entries;
});

export async function getClient(s: Session): Promise<ImapFlow> {
  const cur = pool.get(s.id);
  if (cur) {
    cur.used = Date.now();
    const c = await cur.ready.catch((e) => {
      if (isAuthFailure(e)) throw e; // asking again with the same password only adds failed logins
      return null;
    });
    if (c && c.usable) return c;
    if (pool.get(s.id) === cur) pool.delete(s.id);
    cur.client.close();
    const other = pool.get(s.id); // a parallel request may have reconnected already
    if (other) return other.ready;
  }
  const client = newClient(s.email, s.password);
  const entry: Entry = {
    client,
    used: Date.now(),
    ready: client.connect().then(() => client),
  };
  client.on("close", () => {
    if (pool.get(s.id) === entry) pool.delete(s.id);
  });
  client.on("error", () => {
    if (pool.get(s.id) === entry) pool.delete(s.id);
  });
  pool.set(s.id, entry);
  try {
    return await entry.ready;
  } catch (e) {
    if (pool.get(s.id) === entry) pool.delete(s.id);
    throw e;
  }
}

export function dropClient(id: string) {
  const e = pool.get(id);
  if (e) {
    pool.delete(id);
    e.client.logout().catch(() => {});
  }
}

/** Runs fn with the mailbox locked; the lock is always released. */
export async function withMailbox<T>(s: Session, path: string, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  const c = await getClient(s);
  const lock = await c.getMailboxLock(path, { acquireTimeout: 20_000 });
  try {
    return await fn(c);
  } finally {
    lock.release();
  }
}

export type SpecialFolders = { inbox: string; sent?: string; drafts?: string; trash?: string; junk?: string; archive?: string };

export async function listFolders(s: Session, fresh = false): Promise<ListResponse[]> {
  const hit = folderCache.get(s.email);
  if (!fresh && hit && Date.now() - hit.at < 5 * 60_000) return hit.list;
  const c = await getClient(s);
  const list = await c.list();
  folderCache.set(s.email, { at: Date.now(), list });
  return list;
}

export async function specialFolders(s: Session): Promise<SpecialFolders> {
  const list = await listFolders(s);
  const by = (u: string) => list.find((f) => f.specialUse === u)?.path;
  return {
    inbox: by("\\Inbox") || "INBOX",
    sent: by("\\Sent"),
    drafts: by("\\Drafts"),
    trash: by("\\Trash"),
    junk: by("\\Junk"),
    archive: by("\\Archive"),
  };
}

export function invalidateFolders(email: string) {
  folderCache.delete(email);
}
