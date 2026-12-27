import { HttpError, json, ownHosts, route, str } from "@/lib/api";
import { getSettings } from "@/lib/compose";
import { readMessage } from "@/lib/mail";

export const GET = route(
  async (req, s) => {
    const p = req.nextUrl.searchParams;
    const folder = str(p.get("folder"), 500);
    const uid = Number(p.get("uid"));
    if (!Number.isInteger(uid) || uid <= 0) throw new HttpError(400, "errors.badMessage");
    const wanted = p.get("images");
    const images = wanted === "1" || (await getSettings(s)).loadImages || (wanted === "sender" && "sender");
    return json(await readMessage(s, folder, uid, { images, markSeen: p.get("peek") !== "1", draft: p.get("compose") === "1", ownHosts: ownHosts(req) }));
  },
  { heavy: true },
);
