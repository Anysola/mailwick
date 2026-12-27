import assert from "node:assert/strict";
import { test } from "node:test";
import { clientAddress, networkOf, wideNetworkOf } from "../src/lib/address.ts";
import { isAuthFailure, LIMITS, LoginGate, loginInput, type LimitStore } from "../src/lib/login-gate.ts";
import { within } from "./helpers.ts";

/** The Redis store's behaviour, with a clock the test moves. */
function memoryStore() {
  const data = new Map<string, { n: number; until: number }>();
  const clock = { now: 0 };
  const live = (k: string) => {
    const e = data.get(k);
    if (e && e.until > clock.now) return e;
    data.delete(k);
  };
  const store: LimitStore = {
    async hit(k, limit, seconds) {
      const e = live(k) ?? { n: 0, until: clock.now + seconds };
      e.n++;
      data.set(k, e);
      return e.n > limit ? e.until - clock.now : 0;
    },
    count: async (k) => live(k)?.n ?? 0,
    has: async (k) => !!live(k),
    mark: async (k, seconds) => void data.set(k, { n: 1, until: clock.now + seconds }),
    async take(k, seconds) {
      const e = live(k);
      if (e) return e.until - clock.now;
      data.set(k, { n: 1, until: clock.now + seconds });
      return 0;
    },
    clear: async (k) => void data.delete(k),
  };
  return { store, clock, keys: () => [...data.keys()] };
}

const attempts = async (gate: LoginGate, n: number, ip: (i: number) => string | null, email: (i: number) => string) => {
  let passed = 0;
  for (let i = 0; i < n; i++) {
    if (await gate.check(ip(i), email(i))) continue;
    passed++;
    await gate.refused(ip(i));
  }
  return passed;
};

test("sign-in input: shape and length", () => {
  const ok = (email: unknown, password: unknown = "pw") => loginInput({ email, password });
  assert.deepEqual(ok(" Ann@Example.com "), { email: "ann@example.com", password: "pw", remember: false });
  assert.equal(loginInput({ email: "a@b.co", password: "x", remember: true })?.remember, true);
  assert.equal(ok("a+b.c@mail.example.co.uk")?.email, "a+b.c@mail.example.co.uk");
  for (const bad of ["", "ann", "@b.co", "a@", "a@b", "a@.co", "a@b.", "a@b@c.co", "a b@c.co", "a\r\nb@c.co", "a\0b@c.co", 5, null, ["a@b.co"], "a".repeat(255) + "@b.co"]) assert.equal(ok(bad), null, String(bad));
  for (const bad of ["", 5, null, "x".repeat(501)]) assert.equal(ok("a@b.co", bad), null);
  for (const body of [null, undefined, "x", 1, []]) assert.equal(loginInput(body), null);
  within(100, () => void ok("a@" + ".".repeat(5_000_000) + "@"));
});

test("client address: only what our own proxy wrote", () => {
  const h = (o: Record<string, string>) => new Headers(o);
  const proxy = { trustProxy: true };
  assert.equal(clientAddress(h({ "x-forwarded-for": "1.1.1.1, 2.2.2.2" }), proxy), "2.2.2.2");
  assert.equal(clientAddress(h({ "x-forwarded-for": "2.2.2.2", "cf-connecting-ip": "1.1.1.1", "x-real-ip": "1.1.1.1" }), proxy), "2.2.2.2");
  assert.equal(clientAddress(h({ "x-real-ip": "3.3.3.3" }), proxy), "3.3.3.3");
  assert.equal(clientAddress(h({ "x-forwarded-for": "2.2.2.2" }), { trustProxy: false }), null);
  assert.equal(clientAddress(h({ "cf-connecting-ip": "4.4.4.4", "x-forwarded-for": "2.2.2.2" }), { trustProxy: true, header: "cf-connecting-ip" }), "4.4.4.4");
  assert.equal(clientAddress(h({ "x-forwarded-for": "2.2.2.2" }), { trustProxy: true, header: "cf-connecting-ip" }), null);
  for (const [value, ip] of [["2.2.2.2:4711", "2.2.2.2"], ["[2001:db8::1]:443", "2001:db8::1"], ["::ffff:9.8.7.6", "9.8.7.6"], ["unknown", null], ["", null], ["127.0.0.1", null], ["::1", null]]) {
    assert.equal(clientAddress(h({ "x-forwarded-for": value! }), proxy), ip);
  }
});

test("networks: one line, one key", () => {
  assert.equal(networkOf("1.2.3.4"), "1.2.3.4");
  assert.equal(networkOf("2001:db8:1:2::1"), "2001:db8:1:2::/64");
  assert.equal(networkOf("2001:0db8:0001:0002:ffff:1:2:3"), "2001:db8:1:2::/64");
  assert.equal(networkOf("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(networkOf("::1"), "0:0:0:0::/64");
  assert.equal(networkOf("64:ff9b::1.2.3.4"), "64:ff9b:0:0::/64");
  assert.equal(wideNetworkOf("1.2.3.4"), "1.2.3.0/24");
  assert.equal(wideNetworkOf("2001:db8:1:2::1"), "2001:db8:1::/48");
});

test("limits per network, and per address and network", async () => {
  const { store, clock, keys } = memoryStore();
  const gate = new LoginGate(store);
  assert.equal(await attempts(gate, 60, () => "1.1.1.1", (i) => `u${i}@b.co`), LIMITS.network);
  const stored = keys().length;
  assert.equal(await attempts(gate, 60, () => "1.1.1.1", (i) => `more${i}@b.co`), 0);
  assert.equal(keys().length, stored, "a network over its limit stores nothing more");
  assert.equal(await attempts(gate, 20, () => "1.1.1.2", () => "ann@b.co"), LIMITS.pair);
  clock.now += 901;
  assert.equal(await gate.check("1.1.1.1", "ann@b.co"), 0);
});

test("attempts from elsewhere don't lock out the owner", async () => {
  const gate = new LoginGate(memoryStore().store);
  await gate.accepted("5.5.5.5", "ann@b.co");
  assert.equal(await attempts(gate, 200, (i) => `9.${i}.1.1`, () => "ann@b.co"), LIMITS.address);
  assert.equal(await gate.check("5.5.5.5", "ann@b.co"), 0);
});

test("over the server-wide mark only networks that failed have to slow down", async () => {
  const { store, clock } = memoryStore();
  const gate = new LoginGate(store);
  assert.equal(await attempts(gate, LIMITS.failures, (i) => `2001:db8:${i}::1`, (i) => `u${i}@b.co`), LIMITS.failures);
  assert.equal(await attempts(gate, 10, () => "2001:db8:1:77::1", (i) => `v${i}@b.co`), 1);
  clock.now += LIMITS.spacing;
  assert.equal(await gate.check("2001:db8:1:77::1", "w@b.co"), 0);
  assert.equal(await attempts(gate, 5, () => "8.8.8.8", (i) => `x${i}@b.co`), 2); // its first failure, then one per interval
  assert.equal(await gate.check("7.7.7.7", "owner@b.co"), 0);
  assert.equal(await gate.check(null, "owner@b.co"), 0);
});

test("only a refused password ends a session", () => {
  assert.equal(isAuthFailure({ authenticationFailed: true }), true);
  assert.equal(isAuthFailure({ authenticationFailed: true, serverResponseCode: "AUTHENTICATIONFAILED" }), true);
  for (const code of ["UNAVAILABLE", "CONTACTADMIN"]) assert.equal(isAuthFailure({ authenticationFailed: true, serverResponseCode: code }), false);
  for (const e of [{ code: "ETIMEDOUT" }, { code: "NoConnection" }, new Error("x"), null, undefined]) assert.equal(isAuthFailure(e), false);
});
