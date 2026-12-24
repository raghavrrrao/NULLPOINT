import type { Timers } from "../../packages/client/src/net/Connection.ts";

/**
 * Node's real timers behind the client's `Timers` interface, for clients that
 * run in real time next to a browser (the Playwright suites). Handles are
 * opaque ids, so nothing outside needs to know Node's timer type.
 */
export function nodeTimers(): Timers {
  const live = new Map<number, NodeJS.Timeout>();
  let next = 1;
  const clear = (handle: unknown): void => {
    if (typeof handle !== "number") return;
    const timer = live.get(handle);
    if (timer !== undefined) clearTimeout(timer);
    live.delete(handle);
  };
  return {
    setTimeout(callback, ms) {
      const id = next++;
      live.set(
        id,
        setTimeout(() => {
          live.delete(id);
          callback();
        }, ms),
      );
      return id;
    },
    setInterval(callback, ms) {
      const id = next++;
      live.set(id, setInterval(callback, ms));
      return id;
    },
    clearTimeout: clear,
    clearInterval(handle) {
      if (typeof handle !== "number") return;
      const timer = live.get(handle);
      if (timer !== undefined) clearInterval(timer);
      live.delete(handle);
    },
  };
}
