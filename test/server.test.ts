import assert from "node:assert/strict";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import { BodyTooLarge, readForm, readJson } from "../src/lib/body.ts";
import { mailPolicy, pagePolicy } from "../src/lib/csp.ts";
import type { Job, JobResult } from "../src/lib/mail-jobs.ts";
import { cleanLabel, contentDisposition, emlName } from "../src/lib/names.ts";
import { ParseCache } from "../src/lib/parse-cache.ts";
import { parseUnsubscribe, type ParsedMessage } from "../src/lib/parse-mail.ts";
import { Slots, Streams } from "../src/lib/slots.ts";
import { JobError, WorkerPool } from "../src/lib/worker-pool.ts";
import { assertSafe, OWN } from "./helpers.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const mailPool = (timeoutMs = 10_000) =>
  new WorkerPool({
    create: () => new Worker(new URL("../src/lib/mail-worker.ts", import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: 256 } }),
    size: 1,
    timeoutMs,
    idleMs: 200,
    maxQueue: 10,
  });
const parse = (pool: WorkerPool, mail: string) => pool.run<ParsedMessage>({ kind: "parse", source: new Uint8Array(Buffer.from(mail)) } satisfies Job);

test("the mail worker parses and renders a message", async () => {
  const pool = mailPool();
  const p = await parse(
    pool,
    [
      "Authentication-Results: mx.example; dmarc=pass",
      'From: "Bob \u202eB" <Bob@Example.com>',
      "To: a@b.co, Group: c@d.co, e@f.co;",
      "Subject: =?utf-8?Q?Hi_=C3=A9?=",
      "List-Unsubscribe: <mailto:x@y.co>, <https://y.co/u>",
      "MIME-Version: 1.0",
      "Content-Type: multipart/mixed; boundary=b",
      "",
      "--b",
      "Content-Type: text/html",
      "",
      '<p>Hello</p><img src="cid:pic@x">',
      "--b",
      "Content-Type: image/png",
      "Content-ID: <pic@x>",
      "Content-Transfer-Encoding: base64",
      "",
      "AAEC",
      "--b--",
      "",
    ].join("\r\n"),
  );
  assert.equal(p.subject, "Hi é");
  assert.deepEqual(p.from, [{ name: "Bob B", address: "bob@example.com" }]);
  assert.deepEqual(p.to.map((a) => a.address), ["a@b.co", "c@d.co", "e@f.co"]);
  assert.deepEqual(p.unsubscribe, { mailto: "mailto:x@y.co", url: "https://y.co/u" });
  assert.deepEqual([...p.attachments[0].content], [0, 1, 2]);
  assert.equal(p.forgedSender, false);
  assert.match(p.text, /Hello/);
  const job: Job = { kind: "render", html: p.html, text: p.text, allowRemote: false, ownHosts: [OWN], cids: new Map([["pic@x", 0]]), attachmentBase: "/api/attachment?folder=INBOX&uid=1" };
  const r = await pool.run<JobResult["render"]>(job);
  assert.match(r.html, /src="\/api\/attachment\?folder=INBOX&amp;uid=1&amp;index=0&amp;inline=1"/);
  assertSafe(r.html, { remote: false });
});

test("mail that is out of proportion still opens quickly, as text", async () => {
  const pool = mailPool(5000);
  const head = "From: a@b.co\r\nSubject: s\r\n";
  const wide = await parse(pool, `${head}List-Unsubscribe: ${("<".repeat(900) + "\r\n ").repeat(900)}\r\nContent-Type: text/html\r\n\r\n<p>text</p>`);
  assert.equal(wide.text, "text");
  const deep = await parse(pool, `${head}Content-Type: text/html\r\n\r\n${"<b>".repeat(200_000)}text${"<br".repeat(100_000)}`);
  assert.equal(deep.html, "");
  assert.match(deep.text, /^text/);
});

test("a job past its deadline or memory fails alone", async () => {
  const code = `const { parentPort } = require("node:worker_threads");
    parentPort.on("message", (m) => { if (m === "hang") for (;;); if (m === "eat") { const a = []; for (;;) a.push(new Array(1e5).fill({})); } if (m === "throw") return parentPort.postMessage({ ok: false, message: "no" }); parentPort.postMessage({ ok: true, value: m }); });`;
  const pool = new WorkerPool({ create: () => new Worker(code, { eval: true, resourceLimits: { maxOldGenerationSizeMb: 24 } }), size: 1, timeoutMs: 3000, idleMs: 100, maxQueue: 3 });
  const reason = (r: string) => (e: unknown) => e instanceof JobError && e.reason === r;
  const eat = pool.run("eat");
  const after = pool.run("a");
  await assert.rejects(eat, reason("crash"));
  assert.equal(await after, "a");
  const hang = pool.run("hang");
  const next = pool.run("b");
  await assert.rejects(hang, reason("timeout"));
  assert.equal(await next, "b");
  await assert.rejects(pool.run("throw"), reason("error"));
  const many = [1, 2, 3, 4].map((n) => pool.run(n));
  await assert.rejects(pool.run(5), reason("busy"));
  assert.deepEqual(await Promise.all(many), [1, 2, 3, 4]);
  await sleep(200); // idle workers are gone…
  assert.equal(await pool.run("again"), "again"); // …and come back
});

test("slots: a few at once, the next in order, the rest give up", async () => {
  const slots = new Slots(2);
  const a = await slots.take("x", 0);
  const b = await slots.take("x", 0);
  assert.ok(a && b && (await slots.take("y", 0)));
  assert.equal(await slots.take("x", 20), null);
  const order: string[] = [];
  const c = slots.take("x", 1000).then((r) => (order.push("c"), r));
  const d = slots.take("x", 1000).then((r) => (order.push("d"), r));
  a();
  a(); // releasing twice frees one slot
  const releaseC = await c;
  await sleep(10);
  assert.deepEqual(order, ["c"]);
  releaseC!();
  (await d)!();
  b();
  assert.ok((await slots.take("x", 0)) && (await slots.take("x", 0)));
});

test("streams: the oldest of the same person makes room, nobody else's", () => {
  const streams = new Streams({ session: 2, account: 3, total: 5 });
  const closed: string[] = [];
  const add = (session: string, account: string, name: string) => streams.add(session, account, () => closed.push(name));
  add("s1", "ann", "1");
  add("s1", "ann", "2");
  add("s1", "ann", "3");
  assert.deepEqual(closed, ["1"]);
  add("s2", "ann", "4");
  add("s2", "ann", "5");
  assert.deepEqual(closed, ["1", "2"]);
  add("s3", "bob", "6");
  const leave = add("s4", "eve", "7");
  assert.equal(add("s5", "joe", "8"), null);
  leave!();
  assert.ok(add("s5", "joe", "8"));
  assert.deepEqual(closed, ["1", "2"]);
  assert.equal(streams.size, 5);
  streams.drop("s2");
  assert.deepEqual(closed, ["1", "2", "4", "5"]);
  assert.equal(streams.size, 3);
});

test("bodies: the limit counts bytes, and the rest is read to the end", async () => {
  let sent = 0;
  const request = (chunks: number, headers: Record<string, string> = {}) => {
    sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        if (sent === chunks) return ctrl.close();
        sent++;
        ctrl.enqueue(new Uint8Array(1000).fill(49));
      },
    });
    return new Request("http://x/", { method: "POST", body, headers, duplex: "half" } as RequestInit);
  };
  assert.equal(String(await readJson(request(2), 2000)).length > 0, true);
  await assert.rejects(readJson(request(50), 2000), BodyTooLarge);
  await sleep(20);
  assert.equal(sent, 50);
  await assert.rejects(readForm(request(50, { "content-type": "multipart/form-data; boundary=x" }), 2000));
  await sleep(20);
  assert.equal(sent, 50);
  await assert.rejects(readJson(new Request("http://x/", { method: "POST", body: "{}", headers: { "content-length": "9999" } }), 2000), BodyTooLarge);
  await assert.rejects(readJson(new Request("http://x/", { method: "POST", body: "{" }), 2000), SyntaxError);
});

test("the message cache is bounded by memory and age", async () => {
  const cache = new ParseCache({ entry: 100_000, total: 200_000, ageMs: 50 });
  const message = (text: number, file = 0) => ({ at: Date.now(), flags: new Set<string>(), size: 0, parsed: { html: "", text: "x".repeat(text), attachments: file ? [{ size: file }] : [] } as unknown as ParsedMessage });
  cache.set("big text", message(60_000));
  cache.set("big file", message(0, 95_000));
  assert.equal(cache.size, 0);
  for (const k of ["a|1", "a|2", "b|3"]) cache.set(k, message(35_000));
  assert.equal(cache.get("a|1"), undefined);
  assert.ok(cache.get("a|2") && cache.get("b|3"));
  cache.deletePrefix("a|");
  assert.equal(cache.get("a|2"), undefined);
  await sleep(60);
  cache.sweep();
  assert.equal(cache.size, 0);
});

test("names are safe to show and to put in a header", () => {
  assert.equal(cleanLabel("in\u202evoice\u2066.pdf\r\nX: y"), "invoice.pdf X: y");
  assert.equal(contentDisposition("attachment", 'a"b\\c\r\nd é.pdf'), `attachment; filename="a_b_c d _.pdf"; filename*=UTF-8''a%22b%5Cc%20d%20%C3%A9.pdf`);
  assert.equal(contentDisposition("inline", "it's (1).png").split("''")[1], "it%27s%20%281%29.png");
  assert.equal(emlName("Re: a/b", 5), "Re a b.eml");
  assert.equal(emlName("///", 5), "message-5.eml");
  const emoji = emlName("x".repeat(79) + "😀😀", 5);
  assert.equal(emoji, "x".repeat(79) + "😀.eml");
  assert.doesNotThrow(() => contentDisposition("attachment", "\ud83d broken"));
});

test("unsubscribe addresses", () => {
  assert.deepEqual(parseUnsubscribe("<https://a.co/x>, <mailto:b@c.co>", "List-Unsubscribe=One-Click"), { url: "https://a.co/x", mailto: "mailto:b@c.co", oneClick: true });
  assert.equal(parseUnsubscribe("<http://a.co/x> <javascript:x>", ""), undefined);
});

test("policies: no scripts in mail, and pictures only as allowed", () => {
  const off = mailPolicy("https://m.co", false);
  assert.match(off, /default-src 'none'/);
  assert.match(off, /img-src data: https:\/\/m\.co\/api\/attachment;/);
  assert.doesNotMatch(off, /script-src|https:( |;)/);
  assert.match(mailPolicy("https://m.co", true), /img-src [^;]* https: http:;/);
  assert.match(pagePolicy("abc"), /script-src 'self' 'nonce-abc' 'strict-dynamic';/);
  assert.doesNotMatch(pagePolicy("abc"), /script-src[^;]*unsafe/);
});
