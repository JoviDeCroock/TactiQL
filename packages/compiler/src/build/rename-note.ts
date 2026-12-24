/** What a build says of operations renamed since the committed snapshot was written. */
import { relative } from 'node:path';
import type { Compiler } from '../compiler/compiler.ts';
import type { LinkedOperation } from '../compiler/compiler-types.ts';
import { namesakesIn, snapshotOf } from '../reports/snapshot.ts';
import { movedName, parseSnapshot, renderSnapshot, retryNameOf } from '../reports/snapshot/format.ts';
import { renamedNote } from '../reports/snapshot-diff.ts';

/** See `BuildSession.renameNote`: `committed` is the snapshot as it is in the project, `operations` the build's. */
export function renameNote(compiler: Compiler, { file, current }: { file: string; current: string }, operations: readonly LinkedOperation[]): string | undefined {
  let committed: Set<string>;
  try {
    committed = new Set(parseSnapshot(current).operations.flatMap((operation) => [
      operation.name,
      ...(operation.retries ?? []).flatMap((line) => retryNameOf(line) ?? []),
    ]));
  } catch {
    return undefined;
  }
  const names = new Set(operations.filter((operation) => !operation.test).flatMap((operation) => [
    operation.name,
    ...(operation.retries ?? []).flatMap((way) => (way.retry ? [way.retry.name] : [])),
  ]));
  const gone = [...committed].filter((name) => !names.has(name));
  const came = [...names].filter((name) => !committed.has(name));
  if (!gone.some((name) => came.some((other) => movedName(name, other)))) return undefined;
  const checked = compiler.check();
  if (checked.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return undefined;
  const note = renamedNote({ file, text: renderSnapshot(snapshotOf(compiler, checked.operations)), current }, namesakesIn(compiler));
  return note && `tactiql: ${relative(compiler.config.root, file)}, the committed operations snapshot, is not what this build sends. ${note} Run "tactiql codegen" and commit it.`;
}
