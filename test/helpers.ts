import assert from "node:assert/strict";
import { createRequire } from "node:module";

// The parser that sanitize-html itself depends on
const require = createRequire(createRequire(import.meta.url).resolve("sanitize-html"));
type Node = { type: string; name?: string; attribs?: Record<string, string>; children?: Node[]; data?: string };
const { parseDocument } = require("htmlparser2") as { parseDocument: (html: string) => Node };

export const OWN = "mail.example.org";
const FORBIDDEN = new Set("script iframe frame object embed link meta base form input button textarea select svg math template noscript video audio source".split(" "));
const FETCHED = ["src", "srcset", "background", "poster", "data", "action", "formaction", "cite", "longdesc"];

/** Every address some cleaned CSS would load. */
export function cssUrls(css: string): string[] {
  const urls: string[] = [];
  for (const m of css.matchAll(/url\(\s*"((?:[^"\\]|\\.)*)"\s*\)|"(?:[^"\\]|\\.)*"|\/\*\*\/|(?:url|src|image)\s*\(/gi)) {
    if (m[1] !== undefined) urls.push(m[1]);
    else assert.ok(/^["/]/.test(m[0]), "an address was written in an unexpected form");
  }
  return urls;
}

/** Checks a cleaned mail as a tree: only harmless elements, no handlers, and nothing loaded from where it may not. */
export function assertSafe(html: string, { remote }: { remote: boolean }) {
  const resource = (url: string) => {
    if (/^data:(image|font|application)\//i.test(url) || url.startsWith("/api/attachment?")) return;
    assert.ok(remote, `loads ${url.slice(0, 80)}`);
    assert.match(url, /^https?:\/\//, `not absolute: ${url.slice(0, 80)}`);
    assert.notEqual(new URL(url).hostname, OWN, "loads from our own host");
  };
  const css = (text: string) => {
    assert.ok(!text.includes("<"), "CSS holds a <");
    assert.doesNotMatch(text.replace(/"(?:[^"\\]|\\.)*"/g, '""'), /@(import|namespace|charset)/i);
    cssUrls(text).forEach(resource);
  };
  const walk = (n: Node) => {
    if (n.name) {
      assert.ok(!FORBIDDEN.has(n.name), `<${n.name}> survived`);
      for (const [k, v] of Object.entries(n.attribs || {})) {
        assert.ok(!/^on/i.test(k), `handler ${k} survived`);
        if (FETCHED.includes(k)) resource(v);
        if (k === "style") css(v);
        if (k === "href") assert.match(v, /^(https?:\/\/|mailto:|tel:)/i);
      }
      if (n.name === "style") css((n.children || []).map((c) => c.data || "").join(""));
    }
    n.children?.forEach(walk);
  };
  walk(parseDocument(html));
}

/** Small repeatable random generator, so a failure can be reproduced. */
export function random(seed: number) {
  let s = seed;
  return (n: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s % n;
  };
}

export function within(ms: number, fn: () => void) {
  const start = performance.now();
  fn();
  const took = performance.now() - start;
  assert.ok(took < ms, `took ${took.toFixed(0)} ms, expected less than ${ms} ms`);
}
