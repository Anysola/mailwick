import { NextResponse, type NextRequest } from "next/server";
import { pagePolicy } from "@/lib/csp";

// Pages get a fresh nonce per response. API routes must stay out of here: a request that passes
// through this file has its body cut off at proxyClientMaxBodySize (next.config.ts).
export const config = { matcher: ["/", "/login"] };

export function proxy(req: NextRequest) {
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
  const policy = pagePolicy(nonce, process.env.NODE_ENV === "development");
  const headers = new Headers(req.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", policy); // Next reads the nonce for its own scripts from here
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("content-security-policy", policy);
  return res;
}
