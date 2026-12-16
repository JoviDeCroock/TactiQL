/**
 * What each stage of checking knows, and what it may replace of what was published before.
 *
 * - `module`, after each change: the edited module's own analysis and its parse error
 *   (`Compiler.moduleDiagnostics`). It knows nothing of the operations the module's reads are
 *   part of.
 * - `file`, when the editor is idle and on save: `check([file])` with its notes. It knows the
 *   module's operations and those of other modules its reads are part of, not the project-wide
 *   comparisons (two operations or definitions of one name, the installed Graphcache).
 * - `full`, on save: `check()` with its notes. It knows everything, for every file.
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

/** What only a check of the whole project can tell: a name also used in a module not checked, the installed Graphcache. */
export const PROJECT_CODES: ReadonlySet<string> = new Set(['TACTIQL2001', 'TACTIQL1094', 'TACTIQL1250']);

/** A module that does not parse: the editor's own TypeScript says so where it is. */
export const UNPARSABLE = 'TACTIQL2008';

/** One diagnostic, the same in every stage that finds it. */
export function keyOf(diagnostic: Pick<Diagnostic, 'code' | 'file' | 'start' | 'end' | 'message'>): string {
  return `${diagnostic.code}\u0000${diagnostic.file}\u0000${diagnostic.start}\u0000${diagnostic.end}\u0000${diagnostic.message}`;
}

/** The kind of a diagnostic a `file` or `full` stage found: `module` when the module's own analysis finds it too. */
export function kindOf(diagnostic: Diagnostic, own: ReadonlySet<string>): Kind {
  if (own.has(keyOf(diagnostic))) return 'module';
  return PROJECT_CODES.has(diagnostic.code) ? 'project' : 'file';
}

/** A file's diagnostics after a stage: those of the kinds it knows from `next`, the others from `previous`. */
export function merged<T extends { kind: Kind }>(previous: readonly T[], next: readonly T[], stage: Stage): T[] {
  const kinds = REPLACES[stage];
  return [...previous.filter((entry) => !kinds.includes(entry.kind)), ...next.filter((entry) => kinds.includes(entry.kind))];
}
