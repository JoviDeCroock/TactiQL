/**
 * The operations snapshot: every request the app can send, field by field, with what a
 * reviewer needs beside each field and the document alone does not say (where it is read,
 * how many times it is fetched, why a mutation's response carries it). A `.graphql` file
 * the compiler keeps current (`tactiql codegen`, the dev plugins) and `tactiql check` compares,
 * so that a pull request's own diff shows what a change costs. `tactiql diff` reads two of
 * them (the base's with `git show`) and says the change in words (see `diffSnapshots` in snapshot-diff.ts).
 *
 * The format, which `parseSnapshot` reads back:
 *
 *     # TodoListQuery · query · src/TodoList.tsx › TodoList · id 6b5e6908aeb0
 *     query TodoListQuery($limit: Int) {
 *       #@ read at src/TodoList.tsx › TodoList
 *       todos(limit: $limit) {  # list
 *         #@ read at src/TodoItem.tsx › TodoItem · from src/TodoList.tsx › TodoList `todo`
 *         text  # per item of todos(limit: $limit)
 *       }
 *     }
 *     # after this mutation: TodoListQuery asked again: list of Todo
 *
 * One field is one line, and its provenance the `#@` line just above it, as a comment
 * stands above the code it is about: a read added is the field's line and that one.
 * Fragments are flattened into the operation (a field's cost depends on where it lands, not
 * on the fragment it was written in), aliases left out unless two siblings need them,
 * `__typename` left out.
 *
 * Places are a module and the named functions around the code, outermost first
 * (`src/TodoItem.tsx › TodoItem › onToggle`), never line numbers: a line added above a
 * read changes no byte of the file, and the file changes when a read moves to another
 * function. Reads of a field in one place are one entry. `tactiql diff` compiles the working
 * tree and shows the lines there (`lines`, `line`: never written to the file).
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import type { LinkedOperation } from '../compiler/compiler-types.ts';
import type { Compiler } from '../compiler/compiler.ts';
import type { ResolvedConfig } from '../project/config.ts';
import { during } from '../shared/doing.ts';
import { fieldModules, readIndex } from './fields.ts';
import { readSnapshot, renderSnapshot, type Snapshot } from './snapshot/format.ts';
import { appOperations, assemble, partOf, placesOf } from './snapshot/sections.ts';

/** The project's snapshot file when it keeps one: the config names it, or the file is there (`snapshot` not `false`). */
export function snapshotFile(config: Pick<ResolvedConfig, 'snapshot'>): string | undefined {
  const snapshot = config.snapshot;
  if (!snapshot) return undefined;
  return snapshot.explicit || existsSync(snapshot.file) ? snapshot.file : undefined;
}

/** The snapshot as `tactiql codegen` writes it, and what the file holds (undefined: no file). */
export interface SnapshotState {
  file: string;
  text: string;
  current: string | undefined;
}

/** What the project's snapshot should be, and is; undefined when it keeps none (or `force`: the file it would be). */
export function snapshotState(compiler: Compiler, operations: readonly LinkedOperation[], force = false): SnapshotState | undefined {
  const file = force ? compiler.config.snapshot?.file : snapshotFile(compiler.config);
  if (!file) return undefined;
  return { file, text: renderSnapshot(snapshotOf(compiler, operations)), current: readSnapshot(file) };
}

/** Writes the snapshot when the file is not that already (so a watcher sees no change). Whether it wrote. */
export function writeSnapshot(state: SnapshotState): boolean {
  if (state.current === state.text) return false;
  mkdirSync(dirname(state.file), { recursive: true });
  writeFileSync(state.file, state.text);
  state.current = state.text;
  return true;
}

/** The project's other files of a file's base name, both as the snapshot names files (relative to the root): what a rename note says caused it. */
export function namesakesIn(compiler: Compiler): (file: string) => string[] {
  const root = compiler.config.root;
  return (file) => compiler.namesakesOf(resolve(root, file)).map((other) => relative(root, other).split(sep).join('/'));
}

/** The snapshot of these operations (those only tests start are left out, as in the manifest). */
export function snapshotOf(compiler: Compiler, linked: readonly LinkedOperation[]): Snapshot {
  const operations = appOperations(linked);
  const reads = readIndex(compiler, compiler.readingModules());
  const places = placesOf(compiler);
  return assemble(compiler, operations.map((operation) =>
    during({ task: 'writing the snapshot of', operation: operation.name, file: operation.file }, () => partOf(compiler, operation, reads, places))));
}

/**
 * The sections of these operations alone, their reads found for them only (`readIndex` told the operations): what their
 * own modules decide. What other operations add is not right in it: a mutation's `after this mutation` lines and `for
 * other queries` notes, a `startQuery(todo)`'s `asked once per` lines (see `editCost`). No check: the modules the
 * operations are made of.
 */
export function sectionsOf(compiler: Compiler, linked: readonly LinkedOperation[]): Snapshot {
  const operations = appOperations(linked);
  const reads = readIndex(compiler, fieldModules(operations), { operations });
  const places = placesOf(compiler);
  return assemble(compiler, operations.map((operation) =>
    during({ task: 'writing the snapshot of', operation: operation.name, file: operation.file }, () => partOf(compiler, operation, reads, places))));
}
