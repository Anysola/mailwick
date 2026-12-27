import type { NextRequest } from "next/server";
import { clientAddress } from "@/lib/address";
import { json, jsonError, sameOrigin } from "@/lib/api";
import { readJson } from "@/lib/body";
import { env } from "@/lib/env";
import { verifyLogin } from "@/lib/imap";
import { loginInput } from "@/lib/login-gate";
import { loginGate } from "@/lib/ratelimit";
import { createSession } from "@/lib/session";

const MAX_BODY = 8 * 1024;

let warned = false;

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return jsonError(403, "errors.badOrigin");

  const input = loginInput(await readJson(req, MAX_BODY).catch(() => null));
  if (!input) return jsonError(400, "errors.loginInput");
  const { email, password, remember } = input;
  if (env.allowedDomains.length && !env.allowedDomains.includes(email.split("@")[1])) {
    return jsonError(403, "errors.domainNotAllowed", { domains: env.allowedDomains.map((d) => "@" + d).join(", ") });
  }

  const ip = clientAddress(req.headers, { trustProxy: env.trustProxy, header: env.clientIpHeader });
  if (!ip && !warned) {
    warned = true;
    console.warn("[mail] The client address is unknown, so sign-ins are limited per mail address only. Behind a reverse proxy, set TRUST_PROXY=1 (see README).");
  }
  const wait = await loginGate.check(ip, email);
  if (wait) return jsonError(429, "errors.tooManyAttempts", { count: Math.ceil(wait / 60) });

  let res: Awaited<ReturnType<typeof verifyLogin>>;
  try {
    res = await verifyLogin(email, password);
  } catch (e) {
    console.error("[mail] login", (e as Error).message);
    return jsonError(502, "errors.unreachable");
  }
  if (!res.ok) {
    await loginGate.refused(ip);
    return res.reason === "mfa" ? jsonError(401, "errors.mfa", undefined, { code: "mfa" }) : jsonError(401, "errors.wrongCredentials");
  }

  await loginGate.accepted(ip, email);
  await createSession(email, password, remember);
  return json({ ok: true });
}
