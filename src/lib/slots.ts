// Limits on what one person can have running at once, so nobody can use up the server for the others.

/** Lets `max` holders per key in; the next ones wait their turn for a while. */
export class Slots {
  private max: number;
  private held = new Map<string, number>();
  private waiting = new Map<string, Set<() => void>>();

  constructor(max: number) {
    this.max = max;
  }

  /** Resolves to a release function, or null when no slot came free in time. */
  take(key: string, waitMs: number): Promise<(() => void) | null> {
    const release = () => {
      let done = false;
      return () => {
        if (done) return;
        done = true;
        const next = this.waiting.get(key)?.values().next().value;
        if (next) return next(); // the slot passes on, the count stays
        const n = this.held.get(key)! - 1;
        if (n) this.held.set(key, n);
        else this.held.delete(key);
      };
    };
    const n = this.held.get(key) || 0;
    if (n < this.max) {
      this.held.set(key, n + 1);
      return Promise.resolve(release());
    }
    return new Promise((resolve) => {
      const queue = this.waiting.get(key) ?? new Set<() => void>();
      this.waiting.set(key, queue);
      const leave = () => {
        clearTimeout(timer);
        queue.delete(enter);
        if (!queue.size) this.waiting.delete(key);
      };
      const enter = () => {
        leave();
        resolve(release());
      };
      const timer = setTimeout(() => {
        leave();
        resolve(null);
      }, waitMs);
      queue.add(enter);
    });
  }
}

type Stream = { session: string; account: string; close: () => void };

/** Open event streams. A new one replaces the person's oldest once they have too many. */
export class Streams {
  private open = new Set<Stream>(); // oldest first
  private limits: { session: number; account: number; total: number };

  constructor(limits: { session: number; account: number; total: number }) {
    this.limits = limits;
  }

  /** Registers a stream; returns its remover, or null when the server is full. `close` is called when it is replaced. */
  add(session: string, account: string, close: () => void): (() => void) | null {
    for (const [field, value] of [["session", session], ["account", account]] as const) {
      const mine = [...this.open].filter((s) => s[field] === value);
      for (const s of mine.slice(0, Math.max(0, mine.length - this.limits[field] + 1))) {
        this.open.delete(s);
        s.close();
      }
    }
    if (this.open.size >= this.limits.total) return null;
    const stream = { session, account, close };
    this.open.add(stream);
    return () => void this.open.delete(stream);
  }

  /** Closes what a session still has open, once it has ended. */
  drop(session: string) {
    for (const s of [...this.open]) {
      if (s.session !== session) continue;
      this.open.delete(s);
      s.close();
    }
  }

  get size() {
    return this.open.size;
  }
}
