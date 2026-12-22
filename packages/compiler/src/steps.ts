/**
 * Work done in steps: each `yield` is a place where it can stop while other work runs, and go on later if nothing it
 * depends on changed meanwhile (`BuildSession.scheduleSnapshot` writes the operations snapshot this way, a step at a
 * time between a dev server's requests). `runSteps` does it all at once, with the same result.
 */
export type Steps<T> = Generator<void, T, void>;

/** Does work given in steps all at once. */
export function runSteps<T>(steps: Steps<T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}
