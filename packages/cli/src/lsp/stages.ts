/**
 * What each stage of checking knows, and what it may replace of what was published before.
 *
 * - `module`, after each change: the edited module's own analysis and its parse error
 *   (`Compiler.moduleDiagnostics`). It knows nothing of the operations the module's reads are
 *   part of.
 * - `file`, when the editor is idle and on save: one `check([...])` with its notes of the edited
 *   modules, every open document, and every file with a diagnostic of kind `file` (with the modules
 *   of the stage that found it). It knows their operations and those of other modules their reads
 *   are part of; what it finds in a file it did not check is added there, never clearing anything.
 * - `full`, on save: `check()` with its notes. It knows everything, for every file. What it finds
 *   that a check of the open documents finds too is of kind `file`, with those modules: the next
 *   `file` stage checks them, and clears it once it is no longer true.
 *
 * Each diagnostic published for a file has the kind of the stage that first knows it. A stage
 * replaces, in the files it covered, the kinds it knows, and keeps the others as they were: a
 * stage never clears what it did not compute again.
 */
import type { Diagnostic } from '@tactiql/compiler';

export type Stage = 'module' | 'file' | 'full';
export type Kind = 'module' | 'file' | 'project';

const REPLACES: Record<Stage, readonly Kind[]> = {
  module: ['module'],
  file: ['module', 'file'],
  full: ['module', 'file', 'project'],
};

/** A module that does not parse: the editor's own TypeScript says so where it is. */
export const UNPARSABLE = 'TACTIQL2008';

/** One diagnostic, the same in every stage that finds it. */
export function keyOf(diagnostic: Pick<Diagnostic, 'code' | 'file' | 'start' | 'end' | 'message'>): string {
  return `${diagnostic.code}\u0000${diagnostic.file}\u0000${diagnostic.start}\u0000${diagnostic.end}\u0000${diagnostic.message}`;
}

/**
 * The kind of a diagnostic a `file` or `full` stage found, by what found it: `module` when its
 * module's own analysis does, `file` when a check of its module alone does (`scoped`; undefined: the
 * stage is that check), else `project`. Not by its code: whether a check of one module finds a
 * diagnostic depends on where it is found (a context a component reads, computed where a query in
 * a module that imports it starts, is found linking that module's operation), not on what it is.
 */
export function kindOf(diagnostic: Diagnostic, own: ReadonlySet<string>, scoped: ReadonlySet<string> | undefined): Kind {
  if (own.has(keyOf(diagnostic))) return 'module';
  return !scoped || scoped.has(keyOf(diagnostic)) ? 'file' : 'project';
}

/**
 * A file's diagnostics after a stage: those of the kinds it knows from `next`, the others from
 * `previous`. One of `previous` that `next` has too (by `key`: a stage that found it where an
 * earlier one could not) is kept once, as `next` has it.
 */
export function merged<T extends { kind: Kind }>(previous: readonly T[], next: readonly T[], stage: Stage, key?: (entry: T) => string): T[] {
  const kinds = REPLACES[stage];
  const found = next.filter((entry) => kinds.includes(entry.kind));
  const again = key ? new Set(found.map(key)) : new Set<string>();
  return [...previous.filter((entry) => !kinds.includes(entry.kind) && !(key && again.has(key(entry)))), ...found];
}

/** What a stage adds to a file it did not check (a closed file the edited query reaches): nothing there is cleared. */
export function added<T>(previous: readonly T[], next: readonly T[], key: (entry: T) => string): T[] {
  const had = new Set(previous.map(key));
  return [...previous, ...next.filter((entry) => !had.has(key(entry)))];
}
