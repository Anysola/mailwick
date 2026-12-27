import "server-only";

// Routes can be bundled separately; state that must exist once per process lives on globalThis.
const store = ((globalThis as unknown as { __mailwick?: Map<string, unknown> }).__mailwick ??= new Map<string, unknown>());

export function shared<T>(name: string, create: () => T): T {
  if (!store.has(name)) store.set(name, create());
  return store.get(name) as T;
}
