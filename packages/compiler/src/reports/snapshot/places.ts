/** Where an operation and each of its fields are read, as the operations snapshot names places: a module and the functions around the code. */
import type { LinkedOperation } from '../../compiler/compiler-types.ts';
import type { Compiler } from '../../compiler/compiler.ts';
import type { SelectionSet, SpreadNode } from '../../ir.ts';
import type { FieldRow, ReadBecause } from '../fields.ts';
import { droppedGuard } from '../guard-notes.ts';
import { compare } from './format.ts';

/** A place in the code, as the file names it (`src/TodoItem.tsx › TodoItem`), and as `tactiql diff` shows it (`src/TodoItem.tsx:28`). */
export interface Site {
  place: string;
  line: string;
}

/**
 * Places by offset: a module, then the named functions around the offset, outermost first
 * (see `ModuleAnalysis.enclosingFunctions`).
 */
export class Places {
  private compiler: Compiler;
  readonly display: (file: string) => string;
  constructor(compiler: Compiler, display: (file: string) => string) {
    this.compiler = compiler;
    this.display = display;
  }

  place(file: string, offset: number): string {
    const names = this.compiler.analyze(file)?.enclosingFunctions(offset) ?? [];
    return [this.display(file), ...names].join(' › ');
  }

  /** ` › selected (state)` for a read through the state of a `useState` the compiler follows (see `stateOf`), else nothing. */
  state(file: string, offset: number): string {
    const analysis = this.compiler.analyze(file);
    const read = analysis?.readAt(offset);
    const state = read && analysis!.stateOf(read.start, read.end);
    return state ? ` › ${state.name} (state)` : '';
  }

  line(file: string, offset: number): string {
    const text = this.compiler.analyze(file)?.sourceText ?? '';
    return `${this.display(file)}:${text.slice(0, offset).split('\n').length}`;
  }

  /** A 1-based line and column, as reads have them, as an offset. */
  offset(file: string, line: number, column: number): number {
    const text = this.compiler.analyze(file)?.sourceText ?? '';
    let at = 0;
    for (let current = 1; current < line; current++) {
      const next = text.indexOf('\n', at);
      if (next < 0) break;
      at = next + 1;
    }
    return at + column - 1;
  }
}

/** Where an operation starts in its module. */
export function startOf(compiler: Compiler, operation: LinkedOperation): number {
  return compiler.analyze(operation.file)?.operations.find((each) => each.name === operation.name)?.start ?? 0;
}

/** The reads of a field row by place (one entry for every read in one place), sorted; each with its first line. */
export function readSites(row: FieldRow, places: Places): Site[] {
  const sites = new Map<string, { line: string; at: number }>();
  for (const entry of row.because) {
    if (entry.kind !== 'read' && entry.kind !== 'structural') continue;
    const read = entry as ReadBecause;
    const offset = places.offset(read.file, read.line, read.column);
    const place = places.place(read.file, offset) + places.state(read.file, offset);
    const known = sites.get(place);
    if (!known || read.line < known.at) sites.set(place, { line: `${places.display(read.file)}:${read.line}`, at: read.line });
  }
  return [...sites].map(([place, { line }]) => ({ place, line })).sort((a, b) => compare(a.place, b.place));
}

/** `read at a, b and 3 more`, by place for the file and by line for the diff. */
export function listed(sites: readonly Site[], max: number): { place: string; line: string } {
  const list = (key: 'place' | 'line') => {
    const all = sites.map((site) => site[key]);
    return all.length > max ? `${all.slice(0, max).join(', ')} and ${all.length - max} more` : all.join(', ');
  };
  return { place: list('place'), line: list('line') };
}

/**
 * The guards a field is fetched whatever they say: those of its reads the query cannot keep as
 * conditions, when every read has one (`ignoredGuard`, as `print --fields` has it). In the
 * TACTIQL1342 note's words, by place (no line number) and by line (where the guard is decided).
 */
export function guardSites(row: FieldRow, places: Places): Site[] {
  const out = new Map<string, Site>();
  for (const entry of row.because) {
    if ((entry.kind !== 'read' && entry.kind !== 'structural') || !entry.ignoredGuard) continue;
    const guard = entry.ignoredGuard;
    const at = guard.passed ?? guard;
    const key = `${at.file}:${at.line}:${at.column}`;
    if (out.has(key)) continue;
    const { subject } = droppedGuard(guard);
    const whom = guard.list ? ` for every item of ${guard.list}` : '';
    const words = (reason: string) => `fetched${whom} whatever ${subject} says (${reason})`;
    out.set(key, {
      place: `${words(droppedGuard(guard, true).reason)} in ${places.place(at.file, places.offset(at.file, at.line, at.column))}`,
      line: `${words(droppedGuard(guard).reason)} at ${places.display(at.file)}:${at.line}`,
    });
  }
  return [...out.values()].sort((a, b) => compare(a.place, b.place));
}

/** Where each fragment of an operation is first spread (`src/AllTodos.tsx › AllTodos \`todos.find(...)\``), and at which response path. */
export function spreadSites(compiler: Compiler, operation: LinkedOperation, places: Places): Map<string, Site & { path: string }> {
  const sites = new Map<string, Site & { path: string }>();
  const seen = new Set<string>();
  const walk = (set: SelectionSet | undefined, file: string, path: string) => {
    if (!set) return;
    for (const field of set.fields.values()) walk(field.set, file, path ? `${path}.${field.key}` : field.key);
    for (const inline of set.inline.values()) walk(inline, file, path);
    for (const spread of set.spreads.values()) visit(spread, file, path);
  };
  const visit = (spread: SpreadNode, file: string, path: string) => {
    if (!sites.has(spread.name)) {
      const analysis = compiler.analyze(file);
      if (analysis) {
        const text = analysis.sourceText.slice(spread.start, spread.end).replace(/\s+/g, ' ').trim();
        const short = `\`${text.length > 48 ? `${text.slice(0, 45)}...` : text}\``;
        sites.set(spread.name, { place: `${places.place(file, spread.start)} ${short}`, line: `${places.line(file, spread.start)} ${short}`, path });
      }
    }
    if (seen.has(`${spread.file} ${spread.name}`)) return;
    seen.add(`${spread.file} ${spread.name}`);
    const fragment = compiler.analyze(spread.file)?.fragments.get(spread.name);
    if (fragment) walk(fragment.set, fragment.file, path);
  };
  const analysis = compiler.analyze(operation.file);
  const ir = analysis?.operations.find((each) => each.name === operation.name);
  if (ir) walk(ir.set, ir.file, '');
  return sites;
}
