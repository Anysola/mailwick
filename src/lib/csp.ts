// Content Security Policies: one for the app's own pages, one for documents that show a mail.

/** For pages: only scripts carrying this response's nonce run. */
export function pagePolicy(nonce: string, dev = false): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    // The reading frame inherits this policy, so it has to allow what a mail may load; mailPolicy narrows it down.
    "img-src 'self' data: blob: https: http:",
    "font-src 'self' data: https:",
    `connect-src 'self'${dev ? " ws:" : ""}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** For everything that is not a page. */
export const BASE_POLICY = "object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/** For the reading frame and the print window: no scripts, and pictures only from where the reader allowed them. */
export function mailPolicy(origin: string, remote: boolean): string {
  const attachments = `${origin}/api/attachment`;
  return [
    "default-src 'none'",
    `img-src data: ${attachments}${remote ? " https: http:" : ""}`,
    `font-src data:${remote ? " https:" : ""}`,
    "style-src 'unsafe-inline'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}
