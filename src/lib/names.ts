// Names and subjects from mail headers, made safe to show and to put in a header of our own.

/** Drops control characters and marks that force a reading direction, so a name reads as it is, and clips it. */
export function cleanLabel(s: string, max = 2000): string {
  const text = s.replace(/[\u202a-\u202e\u2066-\u2069]/g, "").replace(/[\x00-\x1f\x7f]+/g, " ");
  return (text.length > max ? text.slice(0, max) : text).toWellFormed();
}

/** Content-Disposition value with an ASCII fallback and the full name (RFC 6266). */
export function contentDisposition(kind: "inline" | "attachment", name: string): string {
  const clean = cleanLabel(name, 250).trim() || "file";
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_").replace(/["\\%]/g, "_");
  const full = encodeURIComponent(clean).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${full}`;
}

/** File name for a downloaded message, from its subject. */
export function emlName(subject: string, uid: number): string {
  const base = [...cleanLabel(subject.replace(/[\\/:*?"<>|\s]+/g, " "))].slice(0, 80).join("").trim();
  return `${base || `message-${uid}`}.eml`;
}
