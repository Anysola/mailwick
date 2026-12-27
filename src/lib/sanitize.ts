// HTML cleaning for received and composed mail. No server-only import here: the mail worker and the tests load this file directly.
import sanitizeHtml from "sanitize-html";
import { cleanCss } from "./css.ts";

const TAGS = [
  "a", "abbr", "address", "b", "big", "blockquote", "br", "caption", "center", "cite", "code", "col",
  "colgroup", "dd", "del", "details", "dfn", "div", "dl", "dt", "em", "figcaption", "figure", "font",
  "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "ins", "kbd", "li", "mark", "ol", "p", "pre",
  "q", "s", "small", "span", "strike", "strong", "sub", "summary", "sup", "table", "tbody", "td",
  "tfoot", "th", "thead", "time", "tr", "tt", "u", "ul", "wbr", "style",
];

const KEPT = new Set(TAGS);

const COMMON = ["style", "class", "id", "align", "valign", "width", "height", "bgcolor", "color", "dir", "lang", "title", "border", "background"];

// Elements whose content is not text to read
const NON_TEXT = ["script", "style", "textarea", "option", "noscript", "title", "xmp"];

export type SanitizeOpts = {
  /** The reader allowed remote pictures and fonts. */
  allowRemote: boolean;
  /** Hostnames this app answers on: mail may not load anything from them. */
  ownHosts?: string[];
  cidUrl: (cid: string) => string | null;
};

const bareHost = (h: string) => h.toLowerCase().replace(/\.$/, "");

function absoluteUrl(value: string): URL | null {
  const v = value.trim();
  try {
    const u = new URL(v.startsWith("//") ? `https:${v}` : v);
    return u.protocol === "http:" || u.protocol === "https:" ? u : null;
  } catch {
    return null; // relative or malformed
  }
}

/** Address rules shared by attributes and CSS. Relative addresses would resolve to this app, so they never pass. */
function urlRules(opts: SanitizeOpts) {
  const own = new Set((opts.ownHosts || []).map(bareHost));
  const isOwn = (u: URL) => own.has(bareHost(u.hostname));
  const rules = {
    blocked: 0,
    /** Pictures and fonts: remote ones only with permission, never from our own host. */
    resource(value: string, data: RegExp): string | null {
      if (/^\s*data:/i.test(value)) return data.test(value) ? value.trim() : null;
      const u = absoluteUrl(value);
      if (!u || isOwn(u)) return null;
      if (opts.allowRemote) return u.href;
      rules.blocked++;
      return null;
    },
    /** Links open in a new tab; only our API is off limits. */
    link(value: string): string | null {
      const v = value.trim();
      if (/^(mailto|tel):/i.test(v)) return v;
      if (v.startsWith("//")) return null;
      const u = absoluteUrl(v);
      // The address as checked: a browser reads "https:path" as relative to the page it is on
      return u && !(isOwn(u) && /^\/+api(\/|$)/i.test(decodePath(u.pathname))) ? u.href : null;
    },
  };
  return rules;
}

function decodePath(path: string) {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

const DATA_IMAGE = /^\s*data:image\//i;
const DATA_CSS = /^\s*data:(image|font|application\/(x-)?font|application\/octet-stream)/i;

export function sanitizeEmail(html: string, opts: SanitizeOpts): { html: string; blocked: number } {
  const rules = urlRules(opts);
  const css = (text: string) => cleanCss(text, (u) => rules.resource(u, DATA_CSS));
  const styles: string[] = [];

  const body = sanitizeHtml(html, {
    allowedTags: TAGS,
    allowVulnerableTags: true, // <style> is taken out below and written back from cleaned CSS
    nonTextTags: NON_TEXT.filter((t) => t !== "style"),
    parseStyleAttributes: false, // cleanCss does it
    allowedAttributes: {
      "*": COMMON,
      a: [...COMMON, "href", "name", "target", "rel"],
      img: [...COMMON, "src", "alt", "data-blocked-src", "hspace", "vspace"],
      table: [...COMMON, "cellpadding", "cellspacing", "summary"],
      td: [...COMMON, "colspan", "rowspan", "nowrap"],
      th: [...COMMON, "colspan", "rowspan", "nowrap", "scope"],
      col: [...COMMON, "span"],
      font: [...COMMON, "face", "size"],
      blockquote: [...COMMON, "type"],
      ol: [...COMMON, "start", "type"],
      time: ["datetime"],
    },
    allowedSchemes: ["http", "https", "mailto", "tel", "cid", "data"],
    allowedSchemesByTag: { a: ["http", "https", "mailto", "tel"], img: ["http", "https", "cid", "data"] },
    allowProtocolRelative: false,
    transformTags: {
      "*": (tagName, source) => {
        const attribs = { ...source };
        if (!KEPT.has(tagName)) return { tagName, attribs }; // the element goes, so nothing of it was blocked
        const set = (name: string, value: string | null) => {
          if (value) attribs[name] = value;
          else delete attribs[name];
        };
        if (attribs.style !== undefined) set("style", css(attribs.style));
        if (attribs.background !== undefined) set("background", rules.resource(attribs.background, DATA_IMAGE));
        if (tagName === "a") {
          if (attribs.href !== undefined) set("href", rules.link(attribs.href));
          attribs.target = "_blank";
          attribs.rel = "noopener noreferrer";
        } else if (tagName === "img") {
          const src = (attribs.src || "").trim();
          const before = rules.blocked;
          delete attribs["data-blocked-src"];
          if (/^cid:/i.test(src)) set("src", opts.cidUrl(src.slice(4).replace(/^<|>$/g, "")));
          else set("src", src.startsWith("//") ? null : rules.resource(src, DATA_IMAGE));
          if (rules.blocked > before) attribs["data-blocked-src"] = src;
        }
        return { tagName, attribs };
      },
    },
    exclusiveFilter: (frame) => {
      if (frame.tag !== "style") return false;
      const text = css(frame.text);
      if (text) styles.push(text);
      return true;
    },
  });

  return { html: styles.map((s) => `<style>${s}</style>`).join("") + body, blocked: rules.blocked };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Converts plain text to HTML with clickable links and dimmed quotes. */
export function textToHtml(text: string, ownHosts: string[] = []): string {
  const rules = urlRules({ allowRemote: false, ownHosts, cidUrl: () => null });
  const link = (l: string) =>
    l.replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/g, (u) =>
      rules.link(u.replace(/&amp;/g, "&")) ? `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>` : u,
    );
  const out: string[] = [];
  let quote: string[] = [];
  const flush = () => {
    if (quote.length) out.push(`<div class="q">${quote.join("\n")}</div>`);
    quote = [];
  };
  for (const l of esc(text).split(/\r?\n/)) {
    if (/^&gt;/.test(l)) quote.push(link(l));
    else {
      flush();
      out.push(link(l));
    }
  }
  flush();
  // trim extra line breaks around block divs
  return `<div class="plain">${out.join("\n").replace(/\n<div class="q">/g, '<div class="q">').replace(/<\/div>\n/g, "</div>")}</div>`;
}

export function htmlToText(html: string): string {
  return sanitizeHtml(html.replace(/<(br|\/p|\/div|\/tr|\/h[1-6]|\/li)[^<>]*>/gi, "\n"), {
    allowedTags: [],
    allowedAttributes: {},
    nonTextTags: NON_TEXT,
  })
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const OUTGOING: sanitizeHtml.IOptions = {
  allowedTags: ["a", "b", "strong", "i", "em", "u", "s", "strike", "br", "p", "div", "span", "ul", "ol", "li", "blockquote", "pre", "code", "h1", "h2", "h3", "hr", "img", "table", "tbody", "thead", "tr", "td", "th", "font", "sub", "sup"],
  allowedAttributes: {
    "*": ["style", "dir"],
    a: ["href", "style", "target"],
    img: ["src", "alt", "width", "height", "style"],
    td: ["colspan", "rowspan", "style"],
    th: ["colspan", "rowspan", "style"],
    font: ["color", "face", "size"],
    blockquote: ["type", "style", "cite", "class"],
    div: ["class", "style", "dir"],
  },
  allowedSchemes: ["http", "https", "mailto", "tel", "data"],
  allowedSchemesByTag: { img: ["http", "https", "data"] },
};

/** Stricter sanitizing for composed mail HTML (composer). */
export function sanitizeOutgoing(html: string): string {
  return sanitizeHtml(html, OUTGOING);
}

/**
 * A stored draft on its way back into the composer, which is part of the page and not a sandboxed frame:
 * what sending would keep anyway, minus anything that would load from an address the rules don't allow.
 */
export function sanitizeDraft(html: string, opts: SanitizeOpts): string {
  const rules = urlRules(opts);
  return sanitizeHtml(html, {
    ...OUTGOING,
    parseStyleAttributes: false,
    transformTags: {
      "*": (tagName, source) => {
        const attribs = { ...source };
        if (attribs.style !== undefined) attribs.style = cleanCss(attribs.style, (u) => rules.resource(u, DATA_CSS));
        if (tagName === "img") {
          const src = (attribs.src || "").trim();
          const ok = /^cid:/i.test(src) ? opts.cidUrl(src.slice(4).replace(/^<|>$/g, "")) : rules.resource(src, DATA_IMAGE);
          if (ok) attribs.src = ok;
          else delete attribs.src;
        }
        return { tagName, attribs };
      },
    },
  });
}

const VOID = new Set("area base br col embed hr img input link meta param source track wbr".split(" "));
// A sibling closes these by itself, so a run of unclosed ones does not nest
const SELF_CLOSING_RUNS = new Set("p li dt dd option optgroup tr td th thead tbody tfoot rt rp".split(" "));

/**
 * True when elements nest deeper than `max`. Parsing slows down with the square of the depth;
 * browsers flatten anything past 512 levels, so real mail stays far below that.
 */
export function nestsDeeperThan(html: string, max: number): boolean {
  const stack: string[] = [];
  const open = new Map<string, number>();
  for (const m of html.matchAll(/<!--[\s\S]*?(?:-->|$)|<(\/?)([a-z][^\s/>]*)/gi)) {
    if (!m[2]) continue;
    const tag = m[2].toLowerCase();
    if (VOID.has(tag) || SELF_CLOSING_RUNS.has(tag)) continue;
    if (!m[1]) {
      stack.push(tag);
      open.set(tag, (open.get(tag) || 0) + 1);
      if (stack.length > max) return true;
    } else if (open.get(tag)) {
      let top: string;
      do {
        top = stack.pop()!;
        open.set(top, open.get(top)! - 1);
      } while (top !== tag);
    }
  }
  return false;
}
