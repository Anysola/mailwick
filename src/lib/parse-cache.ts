// Recently opened messages, so attachments and "show images" don't fetch and parse them again.
// Bounded by the memory it holds, not by the number of messages.
import type { ParsedMessage } from "./parse-mail.ts";

export type CachedMessage = { at: number; parsed: ParsedMessage; flags: Set<string>; threadId?: string; size: number };

const weigh = (p: ParsedMessage) => 2 * (p.html.length + p.text.length) + p.attachments.reduce((n, a) => n + a.size, 0) + 10_000;

export class ParseCache {
  private limits: { entry: number; total: number; ageMs: number };
  private entries = new Map<string, { message: CachedMessage; bytes: number }>();
  private bytes = 0;

  constructor(limits: { entry: number; total: number; ageMs: number }) {
    this.limits = limits;
  }

  get(key: string): CachedMessage | undefined {
    const hit = this.entries.get(key)?.message;
    if (hit && Date.now() - hit.at < this.limits.ageMs) return hit;
    this.delete(key);
    return undefined;
  }

  set(key: string, message: CachedMessage) {
    this.delete(key);
    const bytes = weigh(message.parsed);
    if (bytes > this.limits.entry) return;
    this.entries.set(key, { message, bytes });
    this.bytes += bytes;
    for (const oldest of this.entries.keys()) {
      if (this.bytes <= this.limits.total) break;
      this.delete(oldest);
    }
  }

  delete(key: string) {
    const e = this.entries.get(key);
    if (!e) return;
    this.entries.delete(key);
    this.bytes -= e.bytes;
  }

  deletePrefix(prefix: string) {
    for (const k of [...this.entries.keys()]) if (k.startsWith(prefix)) this.delete(k);
  }

  sweep() {
    for (const [k, e] of [...this.entries]) if (Date.now() - e.message.at >= this.limits.ageMs) this.delete(k);
  }

  get size() {
    return this.bytes;
  }
}
