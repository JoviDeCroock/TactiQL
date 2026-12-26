/**
 * `pollInterval`: the timer of a mounted call site or feed, and of a first load that failed. The error boundary shows
 * that failure in place of the call site, so nothing of the call site is left to poll: `QueryBoundary` goes on for it.
 */
import { now } from '../clock.ts';

/**
 * Calls `ask` every `interval` milliseconds while the page is visible, one at a time: the next call waits for the
 * promise it returned (nothing: it asked nothing). When the page becomes visible again after an interval passed, it is
 * called at once. Returns what stops it.
 */
export function every(interval: number | undefined, ask: () => Promise<unknown> | undefined): () => void {
  if (!interval || interval <= 0 || !Number.isFinite(interval)) return () => {};
  const doc = typeof document === 'undefined' ? undefined : (document as { visibilityState?: string; addEventListener?: Function; removeEventListener?: Function });
  const visible = () => doc?.visibilityState !== 'hidden';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let stopped = false;
  let last = now();
  const schedule = (delay: number) => {
    if (stopped || busy || timer !== undefined) return;
    timer = setTimeout(tick, Math.max(0, delay));
  };
  const tick = () => {
    timer = undefined;
    // A hidden page waits; becoming visible resumes it.
    if (stopped || !visible()) return;
    last = now();
    const answer = ask();
    if (!answer) return schedule(interval);
    busy = true;
    const settled = () => {
      busy = false;
      schedule(interval - (now() - last));
    };
    answer.then(settled, settled);
  };
  const onVisibility = () => {
    if (!visible() || busy) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    schedule(interval - (now() - last));
  };
  doc?.addEventListener?.('visibilitychange', onVisibility);
  schedule(interval);
  return () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    doc?.removeEventListener?.('visibilitychange', onVisibility);
  };
}

/** Asks for a failed first load again: resolves with what hands the answer to the next render, or with nothing when it failed again. */
type Ask = () => Promise<(() => void) | undefined>;

/** The first loads that failed at a call site with a `pollInterval`, by the error it threw. */
const failures = new WeakMap<Error, { interval: number; ask: Ask }>();

/** The error a call site throws for its failed first load, which goes on polling where a `QueryBoundary` shows it. */
export function polled<E extends Error>(error: E, interval: number | undefined, ask: Ask): E {
  if (interval) failures.set(error, { interval, ask });
  return error;
}

/**
 * What a `QueryBoundary` does with the error it shows, told after each commit (nothing: it shows none, or is gone):
 * polls when a call site with a `pollInterval` threw it, and calls `retry` once an answer is in. The fallback stays
 * until then, and the children mount with that answer.
 */
export function followFailures(retry: () => void): (error: Error | undefined) => void {
  let following: Error | undefined;
  let stop: (() => void) | undefined;
  return (error) => {
    if (error === following) return;
    stop?.();
    following = error;
    const failure = error && failures.get(error);
    stop = failure && every(failure.interval, () => failure.ask().then((handOver) => {
      if (!handOver || following !== error) return;
      handOver();
      retry();
    }));
  };
}
