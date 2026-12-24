/**
 * A failed first load held for a moment: every render that asks for its request gets the same
 * failure, and nothing is sent, until a retry, input from the user, or a second after the render.
 */
import { now } from '../clock.ts';

/** When a failure was first handed out: the moment (see `moment`) and the time. */
export interface Moment {
  moment: number;
  at: number;
}

/**
 * A failed first load is held: every render that asks for its request gets the same
 * failure, and nothing is sent, until something happens after it was first handed out
 * that only a new render follows. Then the next render that asks sends the request again.
 *
 * - Held for the renders of its moment: the view library renders the call site again
 *   before the error boundary shows the failure (React renders again to recover from the
 *   error, after yielding in the middle of a render; siblings under one boundary ask for
 *   the same request; a sibling's Suspense resolving renders them again). Those renders
 *   must all throw it, or the boundary never shows it and the request is sent again.
 * - While the error shows, the call site is not rendered at all: nothing is sent.
 * - Let go by a `QueryBoundary` retry; by input from the user anywhere in the page (a
 *   click, a key or pointer press, a form submit, a history navigation: what resets a
 *   hand-written error boundary or mounts the component again); and otherwise a second after
 *   the render pass that first handed it out finished (a reset or a remount done by code
 *   alone). Never by another component's render or commit: in Preact a sibling commits
 *   (its Suspense resolving, a clock ticking) while the failing one's boundary has not
 *   shown the failure yet, and that render would send the request again. The second counts
 *   from a task after that pass (see `failedNow`), not from the failure: a render that takes
 *   longer than that (a slow component, a busy CPU) must not let go of a failure the boundary
 *   has not shown yet.
 */
let moment = 0;

/** Starts a new moment: a failure handed out before it is asked for anew. */
function nextMoment(): void {
  moment++;
}

/** How long a failure is held without a new moment, in milliseconds. */
let failureHeld = 1000;

/** For tests: how long failures are held without a new moment, in milliseconds. */
export function holdFailures(ms: number): void {
  failureHeld = ms;
}

/** Failures handed out whose hold has not started yet, and what waits for them to start. */
let starting = 0;
let onStarted: (() => void)[] = [];

/**
 * For tests: resolves once the hold of every failure handed out so far has started (see
 * `failedNow`). With `holdFailures(-1)` they are all let go then: a remount asks again.
 */
export function failureHoldsStarted(): Promise<void> {
  return starting ? new Promise((resolve) => onStarted.push(resolve)) : Promise.resolve();
}

/** Whether a failure first handed out then is let go now (see `moment`). */
export function released(failed: Moment): boolean {
  return failed.moment < moment || now() - failed.at > failureHeld;
}

/**
 * A failure handed out now: held for this moment, and for a second from the first task
 * after the render pass handing it out. A render pass runs in one task; one that yields
 * (React, after a long render) goes on in a task its scheduler queued before the first timer
 * after the hand-out ran. So the second starts at a timer queued by that first timer: by then
 * the pass went on, however long the machine took between the two (a busy CPU, a slow
 * device). Started at the first timer, a gap longer than the hold let go of a failure the
 * boundary had not shown yet, and the rest of the pass sent the request again.
 *
 * Its limit: the second is counted from the first slice after the hand-out, not from the
 * last. A pass that yields again and again, with gaps adding up past the hold before the
 * boundary shows the error, can still send the request once more.
 */
export function failedNow(): Moment {
  const failed: Moment = { moment, at: Infinity };
  starting++;
  setTimeout(() => void setTimeout(() => {
    failed.at = now();
    if (--starting) return;
    const waiting = onStarted;
    onStarted = [];
    for (const resolve of waiting) resolve();
  }, 0), 0);
  return failed;
}

/** What the user does that starts a new moment: what resets an error boundary or navigates. */
const INPUT = ['pointerdown', 'mousedown', 'touchstart', 'keydown', 'click', 'submit', 'popstate', 'hashchange'];
let listening = false;

/** Listens for input from the user once a failure is held, where there is a window. */
export function listenForInput(): void {
  if (listening) return;
  listening = true;
  const target = (globalThis as { window?: { addEventListener?: (type: string, listener: () => void, options: object) => void } }).window;
  for (const type of INPUT) target?.addEventListener?.(type, nextMoment, { capture: true, passive: true });
}

/** Called by `QueryBoundary` when it retries: failures thrown before are asked for anew. */
export function boundaryRetried(): void {
  nextMoment();
}

/**
 * What an action threw, as an `Error`. Anything can be thrown: a value without a string
 * conversion (`Object.create(null)`), or a revoked proxy that throws on every look.
 */
export function asError(thrown: unknown): Error {
  try {
    if (thrown instanceof Error) return thrown;
  } catch {
    // A proxy whose prototype cannot be read.
  }
  let text: string;
  try {
    text = String(thrown);
  } catch {
    try {
      text = Object.prototype.toString.call(thrown);
    } catch {
      text = 'a value that is not an Error';
    }
  }
  const error = new Error(text);
  (error as { cause?: unknown }).cause = thrown;
  return error;
}
