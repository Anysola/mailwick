import { HttpError, route, str } from "@/lib/api";
import { sendFile } from "@/lib/download";
import { getRawSource, messageSize } from "@/lib/mail";
import { contentDisposition, emlName } from "@/lib/names";

// Downloads the raw source as .eml.
export const GET = route(
  async (req, s) => {
    const p = req.nextUrl.searchParams;
    const folder = str(p.get("folder"), 500);
    const uid = Number(p.get("uid"));
    if (!Number.isInteger(uid) || uid <= 0) throw new HttpError(400, "errors.badMessage");
    return sendFile(
      s,
      await messageSize(s, folder, uid),
      () => getRawSource(s, folder, uid),
      (r) => ({
        "Content-Type": "message/rfc822",
        "Content-Disposition": contentDisposition("attachment", emlName(r.subject, uid)),
        "Cache-Control": "private, no-store",
      }),
    );
  },
  { use: "file" },
);
