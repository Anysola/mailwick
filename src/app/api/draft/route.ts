import { HttpError, json, route } from "@/lib/api";
import { discardDraft, saveDraft } from "@/lib/compose";
import { readDraft } from "@/lib/draft-request";
import { hit } from "@/lib/ratelimit";

// The composer saves at most every 4 seconds while someone types.
const SAVES_PER_HOUR = 1800;

export const POST = route(
  async (req, s) => {
    const wait = await hit(`draft:${s.email}`, SAVES_PER_HOUR, 60 * 60);
    if (wait) throw new HttpError(429, "errors.tooManyAttempts", { count: Math.ceil(wait / 60) });
    const { draft, draftUid } = await readDraft(req);
    return json(await saveDraft(s, draft, draftUid));
  },
  { heavy: true },
);

export const DELETE = route(async (req, s) => {
  const uid = Number(req.nextUrl.searchParams.get("uid"));
  if (!Number.isInteger(uid) || uid <= 0) throw new HttpError(400, "errors.badDraft");
  await discardDraft(s, uid);
  return json({ ok: true });
});
