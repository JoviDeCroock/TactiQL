/**
 * `withinMeasure`: a test that compiles the soundness project makes at most 1.5 times the checker requests recorded for
 * it in `MEASURES` (vitest.shared.ts). A count of requests is the same on every machine and under any load, so the test
 * goes red only when the compile asks more: the project grew, or the compiler does more per module.
 */
import { expect } from 'vitest';
import { MEASURES } from '../../../vitest.shared.ts';

type Counted = {
  [K in keyof typeof MEASURES]: (typeof MEASURES)[K] extends { requests: number } ? K : never;
}[keyof typeof MEASURES];

/** The requests counted (`countRequests`, one map per compiler the test made) against the record for `key`. */
export function withinMeasure(
  key: Counted,
  counted: ReadonlyMap<string, number> | readonly ReadonlyMap<string, number>[],
): void {
  const maps: readonly ReadonlyMap<string, number>[] =
    counted instanceof Map ? [counted] : (counted as readonly ReadonlyMap<string, number>[]);
  const made = maps.reduce((sum, map) => sum + [...map.values()].reduce((one, count) => one + count, 0), 0);
  const recorded = MEASURES[key].requests;
  // None counted is a counter that no longer sees the checker, not a cheap compile.
  expect(made, `${key}: no checker request counted`).toBeGreaterThan(0);
  expect(
    made,
    `${key} made ${made} checker requests, recorded ${recorded}: measure it alone and record both numbers in MEASURES (vitest.shared.ts)`,
  ).toBeLessThanOrEqual(recorded * 1.5);
}
