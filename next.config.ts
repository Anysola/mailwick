import type { NextConfig } from "next";
import { BASE_POLICY } from "./src/lib/csp";

const nextConfig: NextConfig = {
  output: "standalone",
  // Don't buffer the SSE stream for compression; Cloudflare compresses anyway.
  compress: false,
  poweredByHeader: false,
  // Only page requests go through src/proxy.ts, and those have no body worth keeping in memory
  experimental: { proxyClientMaxBodySize: "16kb" },
  images: { unoptimized: true }, // not used; leaves no public image resizer behind
  serverExternalPackages: ["imapflow", "nodemailer", "mailparser", "ioredis", "sanitize-html"],
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
      // Pages get theirs from src/proxy.ts, attachments their own (sandboxed) from the route
      { source: "/((?!login$|api/attachment$).+)", headers: [{ key: "Content-Security-Policy", value: BASE_POLICY }] },
    ];
  },
};

export default nextConfig;
