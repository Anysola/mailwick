// The work the mail worker can do. Everything here is plain data in, plain data out.
import { parseMessage, type ParsedMessage } from "./parse-mail.ts";
import { htmlToText, sanitizeDraft, sanitizeEmail, sanitizeOutgoing, textToHtml } from "./sanitize.ts";

export type RenderInput = {
  html: string;
  /** Shown when there is no HTML. */
  text: string;
  allowRemote: boolean;
  ownHosts: string[];
  /** Content-ID → attachment index, and the address the index is appended to. */
  cids: Map<string, number>;
  attachmentBase: string;
};

export type Job =
  | { kind: "parse"; source: Uint8Array }
  | ({ kind: "render" } & RenderInput)
  | ({ kind: "draft" } & RenderInput)
  | { kind: "outgoing"; html: string };

export type JobResult = {
  parse: ParsedMessage;
  render: { html: string; blocked: number };
  draft: { html: string; blocked: number };
  outgoing: { html: string; text: string };
};

const options = (j: RenderInput) => ({
  allowRemote: j.allowRemote,
  ownHosts: j.ownHosts,
  cidUrl: (cid: string) => (j.cids.has(cid) ? `${j.attachmentBase}&index=${j.cids.get(cid)}&inline=1` : null),
});

export async function runJob(job: Job): Promise<JobResult[keyof JobResult]> {
  switch (job.kind) {
    case "parse":
      return parseMessage(job.source);
    case "render":
    case "draft":
      if (!job.html) return { html: textToHtml(job.text, job.ownHosts), blocked: 0 };
      return job.kind === "draft" ? { html: sanitizeDraft(job.html, options(job)), blocked: 0 } : sanitizeEmail(job.html, options(job));
    case "outgoing": {
      const html = sanitizeOutgoing(job.html);
      return { html, text: htmlToText(html) };
    }
  }
}

/** Buffers in a result that can be handed over without copying. */
export function transferables(result: JobResult[keyof JobResult]): ArrayBuffer[] {
  if (!("attachments" in result)) return [];
  return result.attachments.map((a) => a.content.buffer as ArrayBuffer);
}
