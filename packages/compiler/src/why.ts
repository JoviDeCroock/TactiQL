/**
 * `nogql why file:line:col`: where the read at a position ends up. The analysis records
 * every read it attributes (`ModuleAnalysis.readAt`); this follows the selection set it
 * landed in back to its root, and the root, when it is a fragment, up through the
 * spreads of every operation that includes it.
 */
import type { Compiler, LinkedOperation } from './compiler.ts';
import type { Diagnostic } from './diagnostics.ts';
import type { FragmentIR, RootIR, SelectionSet } from './ir.ts';

export interface WhyLanding {
  /** The fragment or operation the field is selected in. */
  root: { kind: 'operation' | 'fragment'; name: string; file: string };
  /** GraphQL type the field is selected on. */
  on: string;
  /** Response key: the field name, or its alias when it has arguments. */
  key: string;
  /** Response keys from the root down to the field, the field's own key last. */
  path: string[];
}

export interface WhyInclusion {
  operation: { name: string; kind: string; id: string; file: string };
  /** Fragments spread on the way from the operation to the root, outermost first. */
  via: string[];
  /** Response path from the operation's data to the field. */
  path: string[];
}

export interface WhyResult {
  file: string;
  line: number;
  column: number;
  /** The read at the position; undefined when there is no read of schema data there. */
  read: { field: string; text: string; start: number; end: number; line: number; column: number } | undefined;
  landings: WhyLanding[];
  /** Every operation whose document contains the field. */
  operations: WhyInclusion[];
  /** The hop the compiler could not follow, when the read is untraceable. */
  untraced: { text: string; line: number; column: number } | undefined;
  /** Diagnostics at the position. */
  diagnostics: Diagnostic[];
}

/** Response keys from a selection set down to a nested one; undefined when it is not inside. */
function pathTo(from: SelectionSet, to: SelectionSet): string[] | undefined {
  if (from === to) return [];
  for (const [key, field] of from.fields) {
    if (!field.set) continue;
    const rest = pathTo(field.set, to);
    if (rest) return [key, ...rest];
  }
  for (const inline of from.inline.values()) {
    const rest = pathTo(inline, to);
    if (rest) return rest;
  }
  return undefined;
}

/** Every way an operation reaches a fragment through spreads, with the response path to each spread. */
function inclusions(
  compiler: Compiler,
  set: SelectionSet,
  target: FragmentIR,
  path: string[],
  via: string[],
  out: { via: string[]; path: string[] }[],
): void {
  for (const spread of set.spreads.values()) {
    if (via.includes(spread.name)) continue;
    const fragment = compiler.analyze(spread.file)?.fragments.get(spread.name);
    if (!fragment) continue;
    if (fragment === target) out.push({ via: [...via, fragment.name], path });
    else inclusions(compiler, fragment.set, target, path, [...via, fragment.name], out);
  }
  for (const [key, field] of set.fields) if (field.set) inclusions(compiler, field.set, target, [...path, key], via, out);
  for (const inline of set.inline.values()) inclusions(compiler, inline, target, path, via, out);
}

const describeRoot = (root: RootIR): WhyLanding['root'] => ({ kind: root.kind, name: root.name, file: root.file });

export function why(compiler: Compiler, file: string, line: number, column: number): WhyResult | undefined {
  const analysis = compiler.analyze(file);
  if (!analysis) return undefined;
  const text = analysis.sourceText;
  // 1-based line and column to an offset.
  let offset = 0;
  for (let current = 1; current < line; current++) {
    const next = text.indexOf('\n', offset);
    if (next === -1) break;
    offset = next + 1;
  }
  // A column past the end of the line stays on that line.
  const lineEnd = text.indexOf('\n', offset);
  offset += Math.min(Math.max(0, column - 1), (lineEnd === -1 ? text.length : lineEnd) - offset);

  const position = (at: number) => {
    const diagnostic = analysis.diagnostic('error', '', at, at, '');
    return { line: diagnostic.line, column: diagnostic.column };
  };
  const result: WhyResult = {
    file: analysis.file,
    line,
    column,
    read: undefined,
    landings: [],
    operations: [],
    untraced: undefined,
    diagnostics: [],
  };

  const read = analysis.readAt(offset);
  const linked: LinkedOperation[] = analysis.operations.map((operation) => compiler.link(operation));
  const all = [...analysis.diagnostics, ...linked.flatMap((operation) => operation.diagnostics)];
  const range = read ?? { start: offset, end: offset };
  result.diagnostics = all.filter(
    (diagnostic) =>
      diagnostic.file === analysis.file &&
      ((diagnostic.start <= range.end && diagnostic.end >= range.start) ||
        (read?.untraced && diagnostic.start === read.untraced.start && diagnostic.end === read.untraced.end)),
  );
  if (!read) return result;

  result.read = { field: read.field, text: text.slice(read.start, read.end), start: read.start, end: read.end, ...position(read.start) };
  if (read.untraced) result.untraced = { text: read.untraced.text, ...position(read.untraced.start) };

  const { operations } = compiler.check();
  for (const land of read.lands) {
    const inRoot = pathTo(land.root.set, land.set);
    if (!inRoot) continue;
    const path = [...inRoot, land.key];
    result.landings.push({ root: describeRoot(land.root), on: land.set.type, key: land.key, path });

    if (land.root.kind === 'operation') {
      const operation = operations.find((candidate) => candidate.name === land.root.name && candidate.file === land.root.file);
      if (operation) result.operations.push({ operation: describeOperation(operation), via: [], path });
      continue;
    }
    for (const operation of operations) {
      const ir = compiler.analyze(operation.file)?.operations.find((candidate) => candidate.name === operation.name);
      if (!ir) continue;
      const found: { via: string[]; path: string[] }[] = [];
      inclusions(compiler, ir.set, land.root, [], [], found);
      for (const inclusion of found) {
        result.operations.push({ operation: describeOperation(operation), via: inclusion.via, path: [...inclusion.path, ...path] });
      }
    }
  }
  return result;
}

const describeOperation = (operation: LinkedOperation): WhyInclusion['operation'] => ({
  name: operation.name,
  kind: operation.kind,
  id: operation.id,
  file: operation.file,
});
