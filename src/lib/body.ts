// Request bodies with a size limit that counts what arrives, not what the headers claim.

export class BodyTooLarge extends Error {}

/**
 * The body as a stream that fails past `max` bytes. The rest is still read, and thrown away: leaving it
 * unread or cancelling it would cut the connection, and a proxy may be about to use it for someone else.
 */
export function limitBody(req: Request, max: number): ReadableStream<Uint8Array> | null {
  // Refused before reading anything: the HTTP server discards an untouched body by itself.
  if (Number(req.headers.get("content-length") || 0) > max) throw new BodyTooLarge();
  const reader = req.body?.getReader();
  if (!reader) return null;
  const drain = async () => {
    try {
      while (!(await reader.read()).done);
    } catch {
      // the client went away
    }
  };
  let size = 0;
  return new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      const { done, value } = await reader.read();
      if (done) return ctrl.close();
      size += value.byteLength;
      if (size <= max) return ctrl.enqueue(value);
      ctrl.error(new BodyTooLarge());
      void drain();
    },
    cancel: () => void drain(),
  });
}

const limited = (req: Request, max: number) =>
  new Response(limitBody(req, max), { headers: { "content-type": req.headers.get("content-type") || "" } });

/** The parsed JSON body. Throws BodyTooLarge, or SyntaxError when it isn't JSON. */
export async function readJson(req: Request, max: number): Promise<unknown> {
  return JSON.parse(await limited(req, max).text());
}

export async function readForm(req: Request, max: number): Promise<FormData> {
  return limited(req, max).formData();
}
