/**
 * What an edit costs, shown in the editor before review (`editCost`): `tactiql diff` of the operations a module starts,
 * and of those that include its fragments, against the snapshot at the base, in `tactiql diff`'s own lines
 * (`operationLines`).
 *
 * Two stages, as the lenses have them. The first compiles only the modules those operations are made of, no check: it
 * does not judge what other modules decide (`NOT_COUNTED`), and says so on each entry (`partial`). The second takes the
 * operations of a whole check, once per snapshot: every change `tactiql diff` would list for them, and the mutations
 * the edit changes what they ask again after.
 */
import { relative, sep } from 'node:path';
import type { Compiler } from '../compiler/compiler.ts';
import type { LinkedOperation } from '../compiler/compiler-types.ts';
import { diffSnapshots, operationLines, type Change, type OperationDiff, type SnapshotDiff } from './snapshot-diff.ts';
import { namesakesIn, sectionsOf, snapshotOf } from './snapshot.ts';
import { parseSnapshot, type Snapshot, type SnapshotOperation } from './snapshot/format.ts';
import { within } from '../checker/text-reads.ts';

/** What the first stage does not count, in the costs guide's words: the editor shows it with a partial entry. */
export const NOT_COUNTED = 'What other queries ask again after a mutation, what a mutation selects for them, and how often a startQuery(todo) is asked are not counted yet.';

/** The kinds of change only the second stage says: what other modules decide. */
const OTHERS: ReadonlySet<Change['kind']> = new Set(['asked', 'refetch', 'patch', 'patched', 'left-alone', 'unpatch', 'shared']);

export interface EditCost {
  /** The operation, as the snapshot names it. */
  operation: string;
  kind: string;
  status: OperationDiff['status'] | 'unchanged';
  /** Its module, and the call that starts it there (a removed one has none). */
  file?: string;
  start?: number;
  end?: number;
  /** `tactiql diff`'s lines for it (`operationLines`); empty when nothing it judges changed. */
  lines: string[];
  changes: Change[];
  /** The first stage: what other modules decide is not judged (`note` says what). Absent in the second. */
  partial?: true;
  note?: string;
}

export interface EditCostOptions {
  /** The second stage: a whole check (once per snapshot), every change `tactiql diff` lists for these operations. */
  operations?: boolean;
}

/**
 * What the module's operations cost now against `base`, the operations snapshot's text at the base (the caller reads it,
 * as `tactiql diff` does with `git show` of the merge base). With no committed snapshot (a new project), give `''`:
 * every operation is a `new request`, the whole request its cost; an operation the base does not have is one too. The
 * lines compare the working tree with the base, not this edit with the last save: when the base is older than other
 * edits to the same operation (another file changed and not committed), their changes are in the lines too.
 *
 * First stage (no `operations`): each operation the module starts, compiled from its own modules (no check). A query's
 * fields, lists, arguments and conditions are judged; a mutation's and a subscription's sections are not (what they
 * select for other queries and ask again after them is decided elsewhere): each entry is `partial` with `NOT_COUNTED`.
 * Second stage: also each operation that includes the module's fragments, and each mutation or subscription whose
 * changes name one of those queries (asked again, patched) or the module's reads (`for other queries`), from a whole
 * check; nothing partial. Undefined for a file that is not a module of the project.
 */
export function editCost(compiler: Compiler, file: string, base: string, options: EditCostOptions = {}): EditCost[] | undefined {
  const frame = compiler.questionFrame();
  const run = () => (options.operations ? wholeCost(compiler, file, base) : ownCost(compiler, file, base));
  return frame ? within(frame, run) : run();
}

/** The module's path as the snapshot's places start: relative to the root, with `/`. */
const placeOf = (compiler: Compiler, file: string) => relative(compiler.config.root, file).split(sep).join('/');
const startsIn = (operation: SnapshotOperation, place: string) => operation.at === place || operation.at.startsWith(`${place} › `);

function ownCost(compiler: Compiler, file: string, base: string): EditCost[] | undefined {
  const analysis = compiler.analyze(file);
  if (!analysis) return undefined;
  const place = placeOf(compiler, file);
  const own = analysis.operations.filter((operation) => !operation.derived);
  const linked = own.map((operation) => compiler.link(operation));
  const queries = linked.filter((operation) => operation.kind === 'query');
  // How often a startQuery(todo) is asked is decided by the modules that render it: left out of both sides.
  const now = withoutAsked(sectionsOf(compiler, queries));
  const before = withoutAsked(restricted(parseSnapshot(base), (operation) => operation.kind === 'query' && (startsIn(operation, place) || queries.some((query) => query.name === operation.name))));
  const diff = diffSnapshots(before, now, namesakesIn(compiler));
  const out: EditCost[] = [];
  for (const operation of linked) {
    const changed = operation.kind === 'query' ? diff.operations.find((each) => each.name === operation.name) : undefined;
    out.push(entry(operation.name, operation.kind, changed, own.find((each) => each.name === operation.name)!, file));
  }
  for (const gone of diff.operations.filter((each) => each.status === 'removed')) out.push(entry(gone.name, gone.kind, gone));
  return out.map((each) => ({ ...each, partial: true as const, note: NOT_COUNTED }));
}

function wholeCost(compiler: Compiler, file: string, base: string): EditCost[] | undefined {
  const analysis = compiler.analyze(file);
  if (!analysis) return undefined;
  const { all, before, diff } = wholeDiff(compiler, base);
  const { mine, concerns } = concerning(compiler, all, before, [file]);
  const names = new Set(mine.map((operation) => operation.name));
  const ir = new Map(analysis.operations.map((operation) => [operation.name, operation]));
  const out: EditCost[] = [];
  for (const operation of mine) {
    out.push(entry(operation.name, operation.kind, diff.operations.find((each) => each.name === operation.name), ir.get(operation.name), operation.file));
  }
  for (const operation of diff.operations) {
    if (names.has(operation.name) || !concerns(operation)) continue;
    const linked = all.find((each) => each.name === operation.name);
    out.push(entry(operation.name, operation.kind, operation, undefined, linked?.file));
  }
  return out;
}

/** The most bases a snapshot keeps a diff against (`wholeDiff`): an editor asks against one, the merge base. */
const BASES = 4;

/**
 * The whole check's operations, and `tactiql diff` of them against a base: once per snapshot and base. A whole check
 * held for the snapshot is taken as it is (another would read every module's diagnostics again); without one, this is
 * that check, every module analysed and every operation linked, which the snapshot then holds.
 */
function wholeDiff(compiler: Compiler, base: string): { all: readonly LinkedOperation[]; before: Snapshot; diff: SnapshotDiff } {
  const diffs = compiler.perSnapshot('editCostDiffs', () => new Map<string, { all: readonly LinkedOperation[]; before: Snapshot; diff: SnapshotDiff }>());
  const known = diffs.get(base);
  if (known) return known;
  const all = (compiler.checkedWhole() ?? compiler.check()).operations;
  const before = parseSnapshot(base);
  const made = { all, before, diff: diffSnapshots(before, snapshotOf(compiler, all), namesakesIn(compiler)) };
  if (diffs.size >= BASES) diffs.delete(diffs.keys().next().value!);
  diffs.set(base, made);
  return made;
}

/**
 * The operations an edit of some modules concerns, of a whole check's (`all`) against the base's snapshot: those the
 * modules start and those their fragments are part of (`mine`); and of a diff, also an operation removed from one of
 * them, and a mutation or a subscription whose changes name one of those queries (asked again, patched) or the
 * modules' reads (`shared`, for other queries). What `editCost`'s second stage and `tactiql diff <file...>` keep.
 */
export function concerning(compiler: Compiler, all: readonly LinkedOperation[], before: Snapshot, files: readonly string[]): {
  mine: LinkedOperation[];
  concerns: (operation: OperationDiff) => boolean;
} {
  const places = files.map((file) => placeOf(compiler, file));
  const mine = all.filter((operation) => files.some((file) => operation.file === file || operation.dependencies.includes(file)));
  const names = new Set(mine.map((operation) => operation.name));
  const queries = mine.filter((operation) => operation.kind === 'query').map((operation) => operation.name);
  const concerns = (operation: OperationDiff) => {
    if (names.has(operation.name)) return true;
    const was = before.operations.find((each) => each.name === operation.name);
    if (operation.status === 'removed' && was && places.some((place) => startsIn(was, place))) return true;
    return operation.changes.some((change) =>
      (change.query !== undefined && change.query.split(', ').some((query) => queries.includes(query))) ||
      (change.kind === 'shared' && places.some((place) => change.because?.includes(place))));
  };
  return { mine, concerns };
}

function entry(name: string, kind: string, diff: OperationDiff | undefined, ir?: { start: number; end: number }, file?: string): EditCost {
  return {
    operation: name,
    kind,
    status: diff?.status ?? 'unchanged',
    ...(file ? { file } : {}),
    ...(ir ? { start: ir.start, end: ir.end } : {}),
    lines: diff ? operationLines(diff) : [],
    changes: diff?.changes ?? [],
  };
}

const restricted = (snapshot: Snapshot, keep: (operation: SnapshotOperation) => boolean): Snapshot => ({ operations: snapshot.operations.filter(keep) });

function withoutAsked(snapshot: Snapshot): Snapshot {
  return { operations: snapshot.operations.map(({ asked: _asked, ...operation }) => operation) };
}

/** The changes the first stage leaves to the second (what other modules decide). */
export function decidedElsewhere(change: Change): boolean {
  return OTHERS.has(change.kind);
}
