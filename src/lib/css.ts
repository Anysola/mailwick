// CSS cleaning for untrusted mail. The source is split into tokens (CSS Syntax Level 3) and written out
// again token by token; source text is never copied as is. That gives two guarantees whatever comes in:
// the result contains no "<", and every address in it went through the caller's `url` policy.

/** Decides about one address: the address to write, or null to drop it. */
export type CssUrlPolicy = (url: string) => string | null;

// Rules that load or rename things for the whole sheet; mail never needs them.
const DROPPED_RULES = new Set(["import", "namespace", "charset", "document", "-moz-document"]);

// Functions that can't load anything (vendor prefixes are ignored when looking them up).
const PLAIN_FUNCTIONS = new Set(
  (
    "rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix light-dark " +
    "calc min max clamp round mod rem abs sign pow sqrt hypot exp log sin cos tan asin acos atan atan2 var env " +
    "linear-gradient radial-gradient conic-gradient repeating-linear-gradient repeating-radial-gradient repeating-conic-gradient " +
    "gradient from to color-stop " +
    "translate translatex translatey translatez translate3d rotate rotatex rotatey rotatez rotate3d scale scalex scaley scalez scale3d " +
    "skew skewx skewy matrix matrix3d perspective " +
    "blur brightness contrast drop-shadow grayscale hue-rotate invert opacity saturate sepia " +
    "cubic-bezier steps linear repeat minmax fit-content counter counters symbols format tech local " +
    "circle ellipse inset polygon rect xywh path type " +
    "not is where has matches any lang dir nth-child nth-last-child nth-of-type nth-last-of-type selector"
  ).split(" "),
);
// Functions that take addresses, as url() or as a plain string.
const IMAGE_FUNCTIONS = new Set(["image-set", "cross-fade"]);
// Written in place of any other function: unknown to browsers, so only the declaration (or rule) using it is ignored.
const UNKNOWN = "x()";
// Keeps the tokens around a dropped one apart, so they can't merge into a new token.
const GAP = "/**/";

const isWs = (c: number) => c === 32 || c === 9 || c === 10 || c === 13 || c === 12;
const isNewline = (c: number) => c === 10 || c === 13 || c === 12;
const isDigit = (c: number) => c >= 48 && c <= 57;
const isHex = (c: number) => isDigit(c) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
const isNameStart = (c: number) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95 || c >= 128 || c === 0;
const isName = (c: number) => isNameStart(c) || isDigit(c) || c === 45;
const PUNCTUATION = new Set("{}[]:;,.>+~*=|^$!&/%?#-@");

const hexEscape = (ch: string) => `\\${ch.codePointAt(0)!.toString(16)} `;

function writeName(name: string) {
  let out = "";
  let i = 0;
  for (const ch of name) {
    const c = ch.codePointAt(0)!;
    const leadingDigit = isDigit(c) && (i === 0 || (i === 1 && name[0] === "-"));
    out += isName(c) && c !== 0 && !leadingDigit ? ch : hexEscape(ch);
    i++;
  }
  return out === "-" ? "\\2d " : out;
}

function writeString(value: string) {
  return `"${value.replace(/["\\<\x00-\x1f\x7f]/g, hexEscape)}"`;
}

function writeUrl(value: string) {
  return `url("${value.replace(/["\\<>\s\x00-\x1f\x7f]/g, (c) => "%" + c.charCodeAt(0).toString(16).padStart(2, "0").toUpperCase())}")`;
}

class Reader {
  src: string;
  i = 0;
  constructor(src: string) {
    this.src = src;
  }
  at(offset = 0) {
    const c = this.src.charCodeAt(this.i + offset);
    return c !== c ? -1 : c; // NaN past the end
  }
  get done() {
    return this.i >= this.src.length;
  }
  skipWs() {
    while (isWs(this.at())) this.i++;
  }
  validEscape(offset = 0) {
    return this.at(offset) === 92 && this.at(offset + 1) !== -1 && !isNewline(this.at(offset + 1));
  }
  /** Reads an escape; the position is on the backslash of a valid one. */
  escape(): string {
    this.i++;
    let hex = "";
    while (hex.length < 6 && isHex(this.at())) hex += this.src[this.i++];
    if (!hex) {
      const ch = String.fromCodePoint(this.src.codePointAt(this.i)!);
      this.i += ch.length;
      return ch;
    }
    if (this.at() === 13 && this.at(1) === 10) this.i += 2;
    else if (isWs(this.at())) this.i++;
    const c = parseInt(hex, 16);
    return c === 0 || c > 0x10ffff || (c >= 0xd800 && c <= 0xdfff) ? "\ufffd" : String.fromCodePoint(c);
  }
  startsName() {
    const c = this.at();
    if (c === 45) return isNameStart(this.at(1)) || this.at(1) === 45 || this.validEscape(1);
    return isNameStart(c) || this.validEscape();
  }
  name(): string {
    let out = "";
    for (;;) {
      const start = this.i;
      while (isName(this.at())) this.i++;
      out += this.src.slice(start, this.i);
      if (!this.validEscape()) return out.replaceAll("\0", "\ufffd");
      out += this.escape();
    }
  }
  /** Reads a string; null when a line break cuts it off. */
  string(): string | null {
    const quote = this.src.charCodeAt(this.i++);
    let out = "";
    while (!this.done) {
      const c = this.at();
      if (c === quote) {
        this.i++;
        return out;
      }
      if (c === 92) {
        if (this.validEscape()) out += this.escape();
        else if (this.at(1) === 13 && this.at(2) === 10) this.i += 3;
        else this.i += 2; // escaped line break: the string goes on
      } else if (isNewline(c)) return null;
      else out += this.src[this.i++];
    }
    return out;
  }
  /** Reads the rest of url( … ), quoted or not. */
  url(): string | null {
    this.skipWs();
    if (this.at() === 34 || this.at() === 39) {
      const value = this.string();
      this.skipBlock();
      return value;
    }
    let out = "";
    let valid = true;
    while (!this.done) {
      const c = this.at();
      if (c === 41) {
        this.i++;
        break;
      }
      if (this.validEscape()) out += this.escape();
      else if (isWs(c)) {
        this.skipWs();
        if (this.at() !== 41 && !this.done) valid = false;
      } else {
        if (c === 34 || c === 39 || c === 40 || c === 92) valid = false;
        out += this.src[this.i++];
      }
    }
    return valid ? out : null;
  }
  comment() {
    const end = this.src.indexOf("*/", this.i + 2);
    this.i = end < 0 ? this.src.length : end + 2;
  }
  /** Skips to the ")" that closes the block we are in. */
  skipBlock() {
    let depth = 1;
    while (!this.done && depth) {
      const c = this.at();
      if (c === 34 || c === 39) this.string();
      else if (c === 47 && this.at(1) === 42) this.comment();
      else if (this.validEscape()) this.escape();
      else {
        if (c === 40) depth++;
        else if (c === 41) depth--;
        this.i++;
      }
    }
  }
  /** Skips an at-rule: up to its ";" or past its { … } block. */
  skipRule() {
    let depth = 0;
    while (!this.done) {
      const c = this.at();
      if (c === 34 || c === 39) this.string();
      else if (c === 47 && this.at(1) === 42) this.comment();
      else if (this.validEscape()) this.escape();
      else {
        this.i++;
        if (c === 59 && !depth) return;
        if (c === 123) depth++;
        else if (c === 125 && --depth <= 0) return;
      }
    }
  }
}

export function cleanCss(css: string, url: CssUrlPolicy): string {
  const r = new Reader(css);
  const out: string[] = [];
  const blocks: boolean[] = []; // open "(": true inside a function that takes addresses
  const address = (value: string | null) => {
    const ok = value === null ? null : url(value);
    out.push(ok === null ? "none" : writeUrl(ok));
  };

  while (!r.done) {
    const c = r.at();
    if (isWs(c)) {
      r.skipWs();
      out.push(" ");
    } else if (c === 47 && r.at(1) === 42) {
      r.comment();
      out.push(GAP);
    } else if (c === 34 || c === 39) {
      const value = r.string();
      if (blocks.at(-1)) address(value);
      else out.push(value === null ? GAP : writeString(value));
    } else if (r.src.startsWith("<!--", r.i)) {
      r.i += 4;
      out.push(" ");
    } else if (r.src.startsWith("-->", r.i)) {
      r.i += 3;
      out.push(" ");
    } else if (r.startsName()) {
      const name = r.name();
      if (r.at() !== 40) {
        out.push(writeName(name));
        continue;
      }
      r.i++;
      const fn = name.toLowerCase();
      const base = fn.replace(/^-[a-z]+-/, "");
      if (fn === "url") address(r.url());
      else if (IMAGE_FUNCTIONS.has(base) || (PLAIN_FUNCTIONS.has(base) && !(blocks.at(-1) && (base === "var" || base === "env")))) {
        out.push(writeName(name), "(");
        blocks.push(IMAGE_FUNCTIONS.has(base));
      } else {
        r.skipBlock();
        out.push(UNKNOWN);
      }
    } else if (c === 64) {
      r.i++;
      if (!r.startsName()) out.push(GAP);
      else {
        const name = r.name();
        if (DROPPED_RULES.has(name.toLowerCase())) {
          r.skipRule();
          out.push(" ");
        } else out.push("@", writeName(name));
      }
    } else if (isDigit(c)) {
      const start = r.i;
      while (isDigit(r.at())) r.i++;
      out.push(r.src.slice(start, r.i));
    } else if (c === 40) {
      r.i++;
      out.push("(");
      blocks.push(false);
    } else if (c === 41) {
      r.i++;
      out.push(")");
      blocks.pop();
    } else {
      const ch = r.src[r.i++];
      out.push(PUNCTUATION.has(ch) ? ch : GAP);
    }
  }
  return out.join("").trim();
}
