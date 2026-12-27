// Sign-in limits. Counters live behind a small store interface so the rules can be tested without Redis.
import { createHash } from "node:crypto";
import { networkOf, wideNetworkOf } from "./address.ts";

export type LimitStore = {
  /** Counts one event; returns the seconds left when the limit is exceeded, else 0. */
  hit(key: string, limit: number, seconds: number): Promise<number>;
  count(key: string): Promise<number>;
  has(key: string): Promise<boolean>;
  mark(key: string, seconds: number): Promise<void>;
  /** Takes a key for a while: 0 when it was free, else the seconds until it is. */
  take(key: string, seconds: number): Promise<number>;
  clear(key: string): Promise<void>;
};

const WINDOW = 15 * 60;
export const LIMITS = {
  /** attempts from one network */
  network: 30,
  /** attempts for one mail address from one network */
  pair: 8,
  /** attempts for one mail address from anywhere it hasn't signed in from before */
  address: 50,
  /** refused sign-ins on the whole server before networks that keep failing have to slow down */
  failures: 100,
  /** seconds between their attempts from then on */
  spacing: 60,
};
// Outlasts the longest session, so its owner still counts as known when signing in again
const KNOWN_FOR = 90 * 24 * 3600;

export type LoginInput = { email: string; password: string; remember: boolean };

/** Checks the shape of a sign-in request; null when it can't be one. */
export function loginInput(body: unknown): LoginInput | null {
  const b = body as { email?: unknown; password?: unknown; remember?: unknown } | null | undefined;
  if (typeof b?.email !== "string" || typeof b.password !== "string") return null;
  if (b.email.length > 320 || !b.password || b.password.length > 500) return null;
  const email = b.email.trim().toLowerCase();
  const parts = email.split("@");
  if (email.length > 254 || parts.length !== 2 || !parts[0] || /[\s\x00-\x1f\x7f]/.test(email)) return null;
  const dot = parts[1].lastIndexOf(".");
  if (parts[1].indexOf(".") < 1 || dot === parts[1].length - 1) return null;
  return { email, password: b.password, remember: b.remember === true };
}

// Refusals that say nothing about the password (RFC 5530)
const TEMPORARY = new Set(["UNAVAILABLE", "LIMIT", "INUSE", "SERVERBUG", "CONTACTADMIN"]);

/** The mail server refused the address or password, as opposed to a network or server problem. */
export function isAuthFailure(e: unknown): boolean {
  const err = e as { authenticationFailed?: boolean; serverResponseCode?: string } | null;
  return err?.authenticationFailed === true && !TEMPORARY.has(String(err.serverResponseCode || "").toUpperCase());
}

export const emailKey = (email: string) => createHash("sha256").update(email).digest("hex").slice(0, 32);

export class LoginGate {
  private store: LimitStore;
  constructor(store: LimitStore) {
    this.store = store;
  }

  /** Seconds to wait before this attempt may go to the mail server; 0 to go ahead. `ip` is null when unknown. */
  async check(ip: string | null, email: string): Promise<number> {
    const s = this.store;
    const net = ip && networkOf(ip);
    // The network comes first: once it is over its limit, nothing more is stored for it.
    let wait = net ? await s.hit(`ip:${net}`, LIMITS.network, WINDOW) : 0;
    if (wait) return wait;
    const who = emailKey(email);
    wait = await s.hit(`em:${who}:${net || "-"}`, LIMITS.pair, WINDOW);
    if (wait) return wait;
    // Failed attempts from elsewhere must not lock out the owner, who usually signs in from a known network.
    if (net && !(await s.has(`ok:${who}:${net}`))) {
      wait = await s.hit(`ea:${who}`, LIMITS.address, WINDOW);
      if (wait) return wait;
    }
    // Mail servers ban an address that keeps failing, and all our sign-ins come from one address.
    if (ip && (await s.count("fail")) >= LIMITS.failures) {
      const wide = wideNetworkOf(ip);
      if (await s.has(`bad:${wide}`)) return s.take(`slow:${wide}`, LIMITS.spacing);
    }
    return 0;
  }

  async refused(ip: string | null) {
    await this.store.hit("fail", LIMITS.failures, WINDOW);
    if (ip) await this.store.mark(`bad:${wideNetworkOf(ip)}`, WINDOW);
  }

  async accepted(ip: string | null, email: string) {
    const net = ip && networkOf(ip);
    const who = emailKey(email);
    await this.store.clear(`em:${who}:${net || "-"}`);
    if (net) await this.store.mark(`ok:${who}:${net}`, KNOWN_FOR);
  }
}
