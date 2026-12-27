import { HttpError, route, str } from "@/lib/api";
import { sendFile } from "@/lib/download";
import { getAttachment, messageSize } from "@/lib/mail";
import { contentDisposition } from "@/lib/names";

const PREVIEWABLE = /^(image\/(png|jpe?g|gif|webp|avif|bmp)|application\/pdf|text\/plain)$/i;

export const GET = route(
  async (req, s) => {
    const p = req.nextUrl.searchParams;
    const folder = str(p.get("folder"), 500);
    const uid = Number(p.get("uid"));
    const index = Number(p.get("index"));
    if (!Number.isInteger(uid) || uid <= 0 || !Number.isInteger(index) || index < 0) throw new HttpError(400, "errors.badAttachment");
    return sendFile(
      s,
      await messageSize(s, folder, uid),
      () => getAttachment(s, folder, uid, index),
      (a) => {
        const inline = p.get("inline") === "1" && PREVIEWABLE.test(a.contentType);
        return {
          "Content-Type": inline ? (a.contentType.startsWith("text/") ? "text/plain; charset=utf-8" : a.contentType) : "application/octet-stream",
          "Content-Disposition": contentDisposition(inline ? "inline" : "attachment", a.filename),
          "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
          "Cache-Control": "private, max-age=600",
        };
      },
    );
  },
  { use: "file" },
);
