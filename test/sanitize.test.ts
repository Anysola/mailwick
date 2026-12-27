import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanCss } from "../src/lib/css.ts";
import { htmlToText, nestsDeeperThan, sanitizeDraft, sanitizeEmail, sanitizeOutgoing, textToHtml } from "../src/lib/sanitize.ts";
import { assertSafe, cssUrls, OWN, random, within } from "./helpers.ts";

const PIC = "https://pictures.example/a.png";
const clean = (html: string, allowRemote = false) =>
  sanitizeEmail(html, { allowRemote, ownHosts: [OWN], cidUrl: (cid) => (cid === "known" ? "/api/attachment?folder=INBOX&uid=1&index=0&inline=1" : null) });

test("ordinary mail keeps its look", () => {
  const { html, blocked } = clean(
    `<style>.a > b, a:hover{color:#1a2b3c;margin:-1px 0 .5em}@media only screen and (max-width:600px){.sm\\:w{width:calc(100% - 10px)!important}}</style>` +
      `<table width="600" bgcolor="#fff" cellpadding="0"><tr><td class="x" style="font-family:'Segoe UI',Arial;background:linear-gradient(90deg,#fff,rgba(0,0,0,.5))">Hi <a href="https://example.com/?a=1&amp;b=2">there</a></td></tr></table>`,
  );
  assert.equal(blocked, 0);
  assert.match(html, /\.a > b, a:hover\{color:#1a2b3c;margin:-1px 0 \.5em\}/);
  assert.match(html, /@media only screen and \(max-width:600px\)\{\.sm\\3a w\{width:calc\(100% - 10px\)!important\}\}/);
  assert.match(html, /style="font-family:&quot;Segoe UI&quot;,Arial;background:linear-gradient\(90deg,#fff,rgba\(0,0,0,\.5\)\)"/);
  assert.match(html, /<a href="https:\/\/example\.com\/\?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">there<\/a>/);
});

test("remote pictures load only with permission, and blocked ones are counted", () => {
  const mail = `<body background="${PIC}"><img src="${PIC}" alt="x"><p style="background:#fff url(${PIC}) no-repeat">t</p><style>p{background-image:url('${PIC}')}</style></body><table background="${PIC}"></table>`;
  const off = clean(mail);
  assertSafe(off.html, { remote: false });
  assert.equal(off.blocked, 4); // <body> itself is not kept, so its picture is not missed
  assert.match(off.html, /background:#fff none no-repeat/);
  const on = clean(mail, true);
  assertSafe(on.html, { remote: true });
  assert.equal(on.blocked, 0);
  assert.equal(on.html.split(PIC).length - 1, 4);
});

test("an address counts however CSS or HTML spells it", () => {
  for (const css of [`u\\72l(${PIC})`, `\\55 RL("${PIC}")`, `url(/**/${PIC})`, `image-set('${PIC}' 1x)`, `-webkit-image-set(url(${PIC}) 1x, "${PIC}" 2x)`, `cross-fade(url(${PIC}), red)`, `image("${PIC}")`, `src("${PIC}")`]) {
    for (const mail of [`<p style="background:${css.replace(/"/g, "&quot;")}">x</p>`, `<style>p{background:${css}}</style>`, `<style>@font-face{font-family:f;src:${css}}</style>`]) {
      const { html } = clean(mail);
      assertSafe(html, { remote: false });
      assert.ok(!html.includes("pictures.example"), css);
    }
  }
  assert.ok(!clean(`<table background=" ${PIC}">`).html.includes("pictures.example"));
  assert.ok(!clean(`<style>@import "${PIC}";@import url(${PIC}) screen;p{color:red}</style>`, true).html.includes("pictures.example"));
  assert.match(clean(`<style>@import "${PIC}";p{color:red}</style>`).html, /p\{color:red\}/);
});

test("mail loads nothing from our own host, except its own attachments", () => {
  for (const url of ["/api/settings", "api/settings", "//" + OWN + "/x", `https://${OWN}/x`, `http://${OWN.toUpperCase()}./x`, `https://a@${OWN}:8443/x`, "?x", "#x"]) {
    for (const remote of [false, true]) {
      const { html, blocked } = clean(`<img src="${url}"><table background="${url}"><tr><td style="background:url(${url})">x</td></tr></table><style>p{background:url("${url}")}</style>`, remote);
      assertSafe(html, { remote });
      assert.ok(!/settings|\/x|\?x|#x/.test(html), html);
      assert.equal(blocked, 0);
    }
  }
  assert.match(clean(`<img src="cid:known"><img src="cid:other">`).html, /<img src="\/api\/attachment\?[^"]+" \/><img \/>/);
  assert.equal(clean(`<a href="https://${OWN}/api/raw?uid=1">a</a><a href="/x">b</a>`).html.includes("href"), false);
  assert.ok(clean(`<a href="https:api/raw?uid=1">a</a>`).html.includes(`href="https://api/raw?uid=1"`)); // another host, not a path of ours
  assert.ok(clean(`<a href="https://${OWN}/">mailbox</a>`).html.includes(`href="https://${OWN}/"`));
});

test("whatever is taken out, the rest never becomes markup", () => {
  const pieces = ["@import a;", "@charset ''", "@namespace x{", "url(a)", "url(", "u\\72l('b')", "/*", "*/", "/**/", "<", ">", "</", "sty", "le", "style>", "<style>", "</style>", "<!--", "-->", "<img src=x onerror=y>", "<script>z</script>", "<svg>", "</p>", "<a title='", '"', "'", "\\", "\\3c ", "\\3c/", "{", "}", "(", ")", ";", ":", " ", "\n", "color:red", "expression(", "\0", "]]>", "<![CDATA["];
  const pick = random(7);
  for (let i = 0; i < 4000; i++) {
    const css = Array.from({ length: 1 + pick(14) }, () => pieces[pick(pieces.length)]).join("");
    const mail = [`<style>${css}</style><p>t</p>`, `<p style="${css.replace(/"/g, "&quot;")}">t</p>`, `<div>${css}</div>`, css][pick(4)];
    try {
      assert.ok(!cleanCss(css, () => null).includes("<"));
      for (const remote of [false, true]) assertSafe(clean(mail, remote).html, { remote });
      assertSafe(sanitizeOutgoing(mail).replace(/ (src|style|href)="[^"]*"/g, ""), { remote: false });
    } catch (e) {
      throw new Error(`for ${JSON.stringify(mail)}: ${(e as Error).message}`);
    }
  }
});

test("a draft for the composer has no style sheet and follows the same address rules", () => {
  const draft = (remote: boolean) => sanitizeDraft(`<style>p{color:red}</style><p class="x" style="color:red">t</p><img src="${PIC}"><img src="/api/settings"><blockquote class="mw-quote" type="cite">q</blockquote>`, { allowRemote: remote, ownHosts: [OWN], cidUrl: () => null });
  assertSafe(draft(false), { remote: false });
  assert.equal(draft(true), `<p style="color:red">t</p><img src="${PIC}" /><img /><blockquote class="mw-quote" type="cite">q</blockquote>`);
});

test("plain text: links, quotes, nothing else", () => {
  const html = textToHtml(`a <b> https://example.com/?a=1&b=2.\n> quoted\nhttps://${OWN}/api/raw?uid=1`, [OWN]);
  assert.equal(
    html,
    `<div class="plain">a &lt;b&gt; <a href="https://example.com/?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">https://example.com/?a=1&amp;b=2</a>.<div class="q">&gt; quoted</div>https://${OWN}/api/raw?uid=1</div>`,
  );
});

test("HTML to text", () => {
  assert.equal(htmlToText("<style>x{}</style><title>no</title><p>a &amp;lt; b</p><p>c<br class='x'>d</p>"), "a &lt; b\nc\nd");
});

test("nesting depth ignores what does not nest", () => {
  assert.equal(nestsDeeperThan("<div>".repeat(501), 500), true);
  assert.equal(nestsDeeperThan("<div><b>x</b></div>".repeat(5000), 500), false);
  assert.equal(nestsDeeperThan("<tr><td><p>x<br>".repeat(5000), 500), false);
  assert.equal(nestsDeeperThan("<!--[if mso]><table><![endif]-->".repeat(5000), 500), false);
});

test("cleaning takes time in proportion to the size of the mail", () => {
  const n = 200_000;
  const samples = ["url(", "url( ", " ", "(", "@import ", "'", "\\", "/*", "image-set(", "a{", "<!--", "-"].map((s) => s.repeat(n));
  for (const s of samples) {
    within(3000, () => void clean(`<style>a{b:url(${s}</style>`));
    within(3000, () => void cleanCss(s, () => null));
  }
  for (const s of ["<br", "<style", "<", "</p ", "&", "\n", "<!--"]) {
    within(3000, () => void htmlToText(s.repeat(n)));
    within(3000, () => void nestsDeeperThan(s.repeat(n), 500));
  }
  within(3000, () => void textToHtml("http://".repeat(n) + ".".repeat(n)));
});

test("a data: picture in CSS stays usable and can't end its string", () => {
  const css = cleanCss(`p{background:url(data:image/svg+xml,%3Csvg%3E),url("data:image/svg+xml,<svg a='b'>\\"")}`, (u) => u);
  assert.deepEqual(cssUrls(css), ["data:image/svg+xml,%3Csvg%3E", "data:image/svg+xml,%3Csvg%20a='b'%3E%22"]);
});
