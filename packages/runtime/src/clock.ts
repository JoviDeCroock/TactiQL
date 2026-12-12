/**
 * The time tactiql keeps (when a result was fetched, sent, restored), in milliseconds since
 * the epoch. On a server it is read through `performance`: Next.js's Cache Components stop
 * a prerender (at build time, a static shell) that reads `Date.now()` or `Math.random()`
 * outside a request or a cache scope, and a server's times are only compared with each
 * other (how long ago, which came first). In the browser it is `Date.now()`, which the
 * script that streams results also reads.
 */
export function now(): number {
  if (typeof window === 'undefined' && typeof performance !== 'undefined' && typeof performance.timeOrigin === 'number') {
    return Math.floor(performance.timeOrigin + performance.now());
  }
  return Date.now();
}

let counted = 0;
/** This process's start, for ids. */
const origin = Math.floor((typeof performance !== 'undefined' && typeof performance.timeOrigin === 'number' ? performance.timeOrigin : 0) * 1000).toString(36);

/** An id unique in this process (and practically across processes: it starts with when the process started), without a random number. */
export const processUniqueId = (): string => `${origin}-${(++counted).toString(36)}`;
