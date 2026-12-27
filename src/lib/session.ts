import "server-only";
import crypto from "node:crypto";
import { cookies } from "next/headers";
import { redis } from "./redis";
import { env } from "./env";

const SECURE = process.env.NODE_ENV === "production";
// The __Host- prefix makes browsers refuse this cookie from any other (sub)domain, so nobody can plant one.
const COOKIE = SECURE ? "__Host-mw_sid" : "mw_sid";
// The name before that prefix: still accepted for sessions made back then, never for new ones. Can go once those have run out.
const OLD_COOKIE = "mw_sid";
const LONG = 60 * 60 * 24 * 30; // "remember me": 30 days
const SHORT = 60 * 60 * 24; // browser session: at most 1 day (extended on every request)

export type Session = {
  id: string; // sha256(sid): Redis key and connection pool key
  email: string;
  password: string;
  remember: boolean;
};

type Stored = { email: string; enc: string; remember: boolean; created: number; v?: number };

const hash = (sid: string) => crypto.createHash("sha256").update(sid).digest("hex");

// The password is encrypted with a key derived from the cookie's sid and the server secret,
// so someone who only gets hold of Redis can't decrypt it.
function key(sid: string) {
  return Buffer.from(crypto.hkdfSync("sha256", env.secret, sid, "mailwick/pass", 32));
}

function encrypt(sid: string, text: string) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(sid), iv);
  const ct = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}

function decrypt(sid: string, data: string) {
  const buf = Buffer.from(data, "base64");
  const d = crypto.createDecipheriv("aes-256-gcm", key(sid), buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString("utf8");
}

async function readCookie(): Promise<{ sid: string; old: boolean } | null> {
  const jar = await cookies();
  const current = jar.get(COOKIE)?.value;
  const sid = current || jar.get(OLD_COOKIE)?.value;
  return sid && sid.length <= 100 ? { sid, old: !current } : null;
}

export async function createSession(email: string, password: string, remember: boolean) {
  await destroySession();
  const sid = crypto.randomBytes(32).toString("base64url");
  const ttl = remember ? LONG : SHORT;
  const stored: Stored = { email, enc: encrypt(sid, password), remember, created: Date.now(), v: 2 };
  await redis.set(`s:${hash(sid)}`, JSON.stringify(stored), "EX", ttl);
  const jar = await cookies();
  jar.set(COOKIE, sid, {
    httpOnly: true,
    secure: SECURE,
    sameSite: "lax",
    path: "/",
    ...(remember ? { maxAge: LONG } : {}),
  });
}

export async function getSession(): Promise<Session | null> {
  const cookie = await readCookie();
  if (!cookie) return null;
  const { sid } = cookie;
  const id = hash(sid);
  const raw = await redis.get(`s:${id}`);
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as Stored;
    if (SECURE && cookie.old && s.v) return null;
    if (!s.remember) await redis.expire(`s:${id}`, SHORT);
    return { id, email: s.email, password: decrypt(sid, s.enc), remember: s.remember };
  } catch {
    return null;
  }
}

/** Ends a session on the server; its cookie is worthless from then on. */
export async function endSession(id: string) {
  await redis.del(`s:${id}`);
}

/** Signs this browser out. */
export async function destroySession() {
  const cookie = await readCookie();
  const jar = await cookies();
  const id = cookie && hash(cookie.sid);
  if (id) await endSession(id);
  // browsers only accept a __Host- cookie, its removal included, with these attributes
  if (jar.has(COOKIE)) jar.set(COOKIE, "", { httpOnly: true, secure: SECURE, sameSite: "lax", path: "/", maxAge: 0 });
  if (COOKIE !== OLD_COOKIE && jar.has(OLD_COOKIE)) jar.delete(OLD_COOKIE);
  return id;
}
