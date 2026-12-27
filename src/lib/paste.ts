// Pasted rich text for the composer. The clipboard may hold anything a web page put there, so the content is
// parsed in an inert document and rebuilt from the elements and attributes listed here (what sending keeps).

const DROP = new Set(["SCRIPT", "STYLE", "META", "LINK", "TITLE", "IFRAME", "OBJECT", "EMBED", "FORM", "INPUT", "BUTTON", "SELECT", "TEXTAREA", "TEMPLATE", "NOSCRIPT", "NOEMBED", "NOFRAMES", "XMP", "PLAINTEXT"]);
const KEEP = new Set(["A", "B", "STRONG", "I", "EM", "U", "S", "STRIKE", "BR", "P", "DIV", "SPAN", "UL", "OL", "LI", "BLOCKQUOTE", "PRE", "CODE", "H1", "H2", "H3", "HR", "IMG", "TABLE", "TBODY", "THEAD", "TR", "TD", "TH", "FONT", "SUB", "SUP"]);
const ATTRIBUTES: Record<string, string[]> = {
  IMG: ["alt", "width", "height"],
  TD: ["colspan", "rowspan"],
  TH: ["colspan", "rowspan"],
  FONT: ["color", "face", "size"],
};
const STYLES = ["color", "background-color", "font-family", "font-size", "font-style", "font-weight", "text-decoration-line", "vertical-align", "white-space"];
const HTML = "http://www.w3.org/1999/xhtml";
const MAX_DEPTH = 200;

function copyAttributes(from: HTMLElement, to: HTMLElement) {
  for (const name of ["dir", ...(ATTRIBUTES[from.tagName] || [])]) {
    const value = from.getAttribute(name);
    if (value !== null) to.setAttribute(name, value);
  }
  const href = from.getAttribute("href")?.trim();
  if (from.tagName === "A" && href && /^(https?:|mailto:|tel:)/i.test(href)) to.setAttribute("href", href);
  const src = from.getAttribute("src")?.trim();
  if (from.tagName === "IMG" && src && /^(https?:|data:image\/)/i.test(src)) to.setAttribute("src", src);
  if (from.tagName === "SPAN") {
    for (const name of STYLES) {
      const value = from.style.getPropertyValue(name);
      if (value && !/url|image/i.test(value)) to.style.setProperty(name, value);
    }
  }
}

function copy(from: Node, to: Node, doc: Document, depth: number) {
  for (const node of from.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) to.appendChild(doc.createTextNode(node.nodeValue || ""));
    if (node.nodeType !== Node.ELEMENT_NODE || depth > MAX_DEPTH) continue;
    const el = node as HTMLElement;
    // SVG and MathML are not text, and their content is read by other rules
    if (el.namespaceURI !== HTML || DROP.has(el.tagName)) continue;
    if (!KEEP.has(el.tagName)) {
      copy(el, to, doc, depth + 1);
      continue;
    }
    const made = doc.createElement(el.tagName);
    copyAttributes(el, made);
    copy(el, made, doc, depth + 1);
    to.appendChild(made);
  }
}

/** Safe HTML for insertHTML (which, unlike inserting nodes, keeps undo working). */
export function cleanPaste(html: string): string {
  const parser = new DOMParser();
  const source = parser.parseFromString(html, "text/html");
  const inert = parser.parseFromString("", "text/html"); // elements made here don't load anything
  const out = inert.createElement("div");
  copy(source.body, out, inert, 0);
  return out.innerHTML;
}
