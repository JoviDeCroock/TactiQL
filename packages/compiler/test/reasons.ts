/**
 * `checkReasons`: every field of every operation has a reason (`print --fields`), and none names a null check or a
 * narrowing of the object itself as a guard the query ignored. Held over the fixture app (fields.test.ts) and the
 * soundness project (scope.test.ts, on the compiler it already checked).
 */
import { expect } from 'vitest';
import { operationFields, readIndex, type Compiler, type LinkedOperation } from '../src/index.ts';

/** Checks the reasons of every field of `operations`, and returns the kinds of reason given. */
export function checkReasons(compiler: Compiler, operations: readonly LinkedOperation[]): Set<string> {
  const index = readIndex(compiler);
  const empty: string[] = [];
  const kinds = new Set<string>();
  for (const operation of operations) {
    for (const row of operationFields(compiler, operation, index).rows) {
      if (!row.because.length) empty.push(`${operation.name} ${row.path}`);
      for (const entry of row.because) {
        kinds.add(entry.kind);
        // A null check or type narrowing on the object itself never guards a field.
        if ('ignoredGuard' in entry && entry.ignoredGuard) expect(entry.ignoredGuard.text).not.toMatch(/__typename/);
      }
    }
  }
  expect(empty).toEqual([]);
  return kinds;
}
