import "server-only";
import { LoginGate, type LimitStore } from "./login-gate";
import { redis } from "./redis";

const store: LimitStore = {
  // Fixed window. The key is created with its expiry in the same transaction, so none can stay behind forever.
  async hit(key, limit, seconds) {
    const k = `rl:${key}`;
    const r = await redis.multi().set(k, 0, "EX", seconds, "NX").incr(k).ttl(k).exec();
    const failed = r?.find(([e]) => e)?.[0];
    if (!r || failed) throw failed || new Error("rate limit store unavailable");
    return Number(r[1][1]) > limit ? Math.max(1, Number(r[2][1])) : 0;
  },
  count: async (key) => Number(await redis.get(`rl:${key}`)) || 0,
  has: async (key) => (await redis.exists(`rl:${key}`)) === 1,
  mark: async (key, seconds) => void (await redis.set(`rl:${key}`, 1, "EX", seconds)),
  async take(key, seconds) {
    if (await redis.set(`rl:${key}`, 1, "EX", seconds, "NX")) return 0;
    return Math.max(1, await redis.ttl(`rl:${key}`));
  },
  clear: async (key) => void (await redis.del(`rl:${key}`)),
};

/** Counts one event; returns the seconds remaining if the limit is exceeded, else 0. */
export const hit = store.hit;
export const loginGate = new LoginGate(store);
