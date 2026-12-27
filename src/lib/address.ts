// Who is calling: the client address behind a proxy, and the networks that rate limits are counted for.
import { isIP } from "node:net";

export type AddressSource = {
  /** Behind a reverse proxy that appends to X-Forwarded-For. */
  trustProxy: boolean;
  /** A header the proxy always overwrites with the client address (e.g. cf-connecting-ip). */
  header?: string;
};

/** "1.2.3.4:5678" and "[::1]:80" → the address alone; null when it isn't one. */
function parseAddress(value: string | null | undefined): string | null {
  let v = (value || "").trim();
  const bracket = v.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (bracket) v = bracket[1];
  else if (/^[\d.]+:\d+$/.test(v)) v = v.slice(0, v.indexOf(":"));
  v = v.split("%")[0].toLowerCase();
  if (!isIP(v)) return null;
  const ip = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1] ?? v;
  // That is a proxy on this machine which didn't say who it speaks for, not a client.
  return ip === "::1" || ip.startsWith("127.") ? null : ip;
}

/**
 * The client's address, or null when we can't know it. Clients can send any header themselves, so only the
 * entry our own proxy added counts: the last one in X-Forwarded-For.
 */
export function clientAddress(headers: Headers, source: AddressSource): string | null {
  if (source.header) return parseAddress(headers.get(source.header));
  if (!source.trustProxy) return null;
  const forwarded = headers.get("x-forwarded-for");
  return parseAddress(forwarded ? forwarded.split(",").pop() : headers.get("x-real-ip"));
}

/** The first `count` 16-bit groups of an IPv6 address. */
function groups(ip: string, count: number): string {
  const [head, tail] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  // a trailing dotted IPv4 part stands for two groups
  const width = (list: string[]) => list.reduce((n, g) => n + (g.includes(".") ? 2 : 1), 0);
  const zeros = ip.includes("::") ? Array<string>(Math.max(0, 8 - width(left) - width(right))).fill("0") : [];
  return [...left, ...zeros, ...right].slice(0, count).map((g) => g.replace(/^0+(?=.)/, "")).join(":");
}

/** One subscriber: an IPv4 address, or an IPv6 /64 (a single line gets at least that much). */
export function networkOf(ip: string): string {
  return ip.includes(":") ? `${groups(ip, 4)}::/64` : ip;
}

/** The neighbourhood of an address: IPv4 /24, IPv6 /48. */
export function wideNetworkOf(ip: string): string {
  return ip.includes(":") ? `${groups(ip, 3)}::/48` : `${ip.split(".").slice(0, 3).join(".")}.0/24`;
}
