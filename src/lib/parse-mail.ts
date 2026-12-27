// Turns a raw message into plain data. Runs in the mail worker (see mail-worker.ts), never on the server's main thread.
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser";
import { cleanLabel } from "./names.ts";
import { htmlToText, nestsDeeperThan } from "./sanitize.ts";
import type { Addr, MessageFull } from "./types.ts";

/** Longest HTML or text we show; far above real mail, inline pictures included. */
export const MAX_BODY = 10_000_000;
const MAX_DEPTH = 1000;

export type ParsedAttachment = {
  filename?: string;
  contentType: string;
  contentDisposition?: string;
  contentId?: string;
  size: number;
  content: Uint8Array;
};

export type ParsedMessage = {
  subject: string;
  messageId?: string;
  inReplyTo?: string;
  references: string[];
  date?: string;
  from: Addr[];
  to: Addr[];
  cc: Addr[];
  bcc: Addr[];
  replyTo: Addr[];
  /** Raw, unsanitized HTML; empty when there is none we can show. */
  html: string;
  text: string;
  attachments: ParsedAttachment[];
  unsubscribe?: MessageFull["unsubscribe"];
  /** The receiving server says the From address is not genuine. */
  forgedSender: boolean;
};

function addresses(v?: AddressObject | AddressObject[]): Addr[] {
  const out: Addr[] = [];
  const walk = (items: AddressObject["value"]) => {
    for (const a of items) {
      if (a.group) walk(a.group);
      else if (a.address && a.address.length <= 320) out.push({ name: cleanLabel(a.name || "", 200) || undefined, address: a.address.toLowerCase() });
    }
  };
  for (const o of !v ? [] : Array.isArray(v) ? v : [v]) walk(o.value);
  return out;
}

const headerLines = (p: ParsedMail, key: string) =>
  p.headerLines.filter((h) => h.key === key).map((h) => h.line.replace(/^[^:]+:\s*/, "").replace(/\r?\n\s+/g, " "));

/** Parses List-Unsubscribe: <https://…>, <mailto:…> (RFC 2369) and one-click (RFC 8058). */
export function parseUnsubscribe(list: string, post: string): MessageFull["unsubscribe"] {
  const out: NonNullable<MessageFull["unsubscribe"]> = {};
  for (const m of list.matchAll(/<([^<>]+)>/g)) {
    const u = m[1].trim();
    if (/^https:\/\//i.test(u) && !out.url) out.url = u;
    else if (/^mailto:/i.test(u) && !out.mailto) out.mailto = u;
  }
  if (!out.url && !out.mailto) return undefined;
  if (out.url && /one-click/i.test(post)) out.oneClick = true;
  return out;
}

export async function parseMessage(source: Uint8Array): Promise<ParsedMessage> {
  const p = await simpleParser(Buffer.from(source.buffer, source.byteOffset, source.byteLength), {
    keepCidLinks: true,
    skipTextToHtml: true,
    skipImageLinks: true,
  });
  let html = typeof p.html === "string" ? p.html : "";
  let text = p.text || "";
  const showable = html.length <= MAX_BODY && !nestsDeeperThan(html, MAX_DEPTH);
  if (!text && html) text = showable ? htmlToText(html) : html.slice(0, MAX_BODY).replace(/<[^<>]*>/g, " ").replace(/\s+/g, " ").trim();
  if (!showable) html = "";

  return {
    subject: cleanLabel(p.subject || ""),
    messageId: p.messageId,
    inReplyTo: p.inReplyTo,
    references: (Array.isArray(p.references) ? p.references : p.references ? [p.references] : []).slice(-100),
    date: p.date && !isNaN(p.date.getTime()) ? p.date.toISOString() : undefined,
    from: addresses(p.from),
    to: addresses(p.to),
    cc: addresses(p.cc),
    bcc: addresses(p.bcc),
    replyTo: addresses(p.replyTo),
    html,
    text,
    attachments: p.attachments.map((a) => ({
      filename: a.filename ? cleanLabel(a.filename, 250) : undefined,
      contentType: a.contentType || "application/octet-stream",
      contentDisposition: a.contentDisposition,
      contentId: a.contentId?.replace(/^<|>$/g, ""),
      size: a.size,
      content: new Uint8Array(a.content), // own memory, so it can be handed over instead of copied
    })),
    unsubscribe: parseUnsubscribe(headerLines(p, "list-unsubscribe").join(", "), headerLines(p, "list-unsubscribe-post").join(", ")),
    // Servers put their own verdict on top; anything below may have come with the message
    forgedSender: /\bdmarc=fail\b/i.test(headerLines(p, "authentication-results")[0] || ""),
  };
}
