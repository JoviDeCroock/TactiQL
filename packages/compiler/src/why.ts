/**
 * `nogql why file:line[:col]`: where the read at a position ends up. The analysis records
 * every read it attributes (`ModuleAnalysis.readAt`); this follows the selection set it
 * landed in back to its root, and the root, when it is a fragment, up through the
 * spreads of every operation that includes it.
 *
 * A read of a value typed structurally (`author.name` where `author: { name: string }`)
 * selects nothing where it is written: the callers that pass schema data select what
 * the type names. `why` finds those call sites through the property's declaration.
 */
import type { ArgumentSite, LineCall, ModuleAnalysis, ReadProvenance, StructuralSelection } from './analyze.ts';
import type { CheckResult, Compiler, LinkedOperation } from './compiler.ts';
import type { Diagnostic } from './diagnostics.ts';
import type { FragmentIR, RootIR, SelectionSet } from './ir.ts';

/**
 * - `read`: a read of schema data the compiler selected.
 * - `untraced`: a read of schema data the compiler could not follow back (an error).
 * - `structural`: a read of a plain object type that callers hand schema data to; it is
 *   selected at those call sites.
 * - `argument`: an argument expression of a read, not a read itself; see `arguments`.
 * - `none`: no read of schema data at the position.
 */
export type WhyKind = 'none' | 'read' | 'untraced' | 'structural' | 'argument';

/** What an argument expression becomes: a variable, computed where the query starts, or a literal. */
export interface WhyArgument {
  text: string;
  line: number;
  column: number;
  /** The operation (or fragment) whose document has it. */
  root: { kind: 'operation' | 'fragment'; name: string };
  /** The argument, then the input fields down to the expression (`filter.done`). */
  argument: string;
  /** The variable it is sent as, and the expression evaluated where the query starts. */
  variable?: { name: string; type: string; expr: string };
  /** The literal it is folded into, when it is a constant. */
  literal?: string;
  /**
   * A value of a fragment every operation including it computes for itself where its
   * query starts (a module-level const or signal, a context): the fragment's variable.
   */
  ambient?: { name: string; type: string; expr: string };
}

export interface WhyLanding {
  /** The fragment or operation the field is selected in. */
  root: { kind: 'operation' | 'fragment'; name: string; file: string };
  /** GraphQL type the field is selected on. */
  on: string;
  /** The field selected. */
  field: string;
  /** Response key: the field name, or its alias when it has arguments. */
  key: string;
  /** Response keys from the root down to the field, the field's own key last. */
  path: string[];
  /** Selected because the data is passed to a structural type that names the field, not read here. */
  structural?: true;
}

export interface WhyInclusion {
  operation: { name: string; kind: string; id: string; file: string };
  /** Fragments spread on the way from the operation to the root, outermost first. */
  via: string[];
  /** Response path from the operation's data to the field. */
  path: string[];
}

/** A call site where schema data is passed to a structural type, and the field it selects there. */
export interface WhySite extends WhyLanding {
  file: string;
  /** The expression passed. */
  text: string;
  line: number;
  column: number;
}

export interface WhyResult {
  file: string;
  line: number;
  column: number;
  kind: WhyKind;
  /** The read at the position; undefined when there is none. `field` is undefined when the expression only passes data on. */
  read: { field: string | undefined; text: string; start: number; end: number; line: number; column: number } | undefined;
  landings: WhyLanding[];
  /** Every operation whose document contains the field. */
  operations: WhyInclusion[];
  /**
   * The hop the compiler could not follow, when the read is untraceable, and `lost`: the
   * expression inside or before it where the data was lost (a library call, an array
   * method, a function), as NOGQL1001 names it.
   */
  untraced: { text: string; line: number; column: number; lost?: { file: string; text: string; line: number; column: number } } | undefined;
  /** For a structural read: the call sites that select it. */
  selectedAt: WhySite[];
  /** When there is no read at the position: the closest read on the same line. */
  nearest: { line: number; column: number; text: string } | undefined;
  /** The argument expressions at the position (or, for a whole line, in the read's argument list). */
  arguments: WhyArgument[];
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

const describeOperation = (operation: LinkedOperation): WhyInclusion['operation'] => ({
  name: operation.name,
  kind: operation.kind,
  id: operation.id,
  file: operation.file,
});

/** A read of a structurally typed value: no selection here, the declarations of its property lead to the callers. */
type PlainRead = ReturnType<ModuleAnalysis['plainReadsIn']>[number];

class Why {
  private readonly compiler: Compiler;
  private readonly analysis: ModuleAnalysis;
  private readonly text: string;
  private readonly checked: CheckResult;
  private readonly diagnostics: Diagnostic[];
  private structural: StructuralSelection[] | undefined;
  private files = new Map<StructuralSelection, ModuleAnalysis>();

  constructor(compiler: Compiler, analysis: ModuleAnalysis) {
    this.compiler = compiler;
    this.analysis = analysis;
    this.text = analysis.sourceText;
    this.checked = compiler.check();
    const linked = analysis.operations.map((operation) => compiler.link(operation));
    this.diagnostics = [...analysis.diagnostics, ...linked.flatMap((operation) => operation.diagnostics)];
  }

  /** 1-based line to the offsets of its start and end. */
  lineRange(line: number): { start: number; end: number } {
    let start = 0;
    for (let current = 1; current < line; current++) {
      const next = this.text.indexOf('\n', start);
      if (next === -1) break;
      start = next + 1;
    }
    const end = this.text.indexOf('\n', start);
    return { start, end: end === -1 ? this.text.length : end };
  }

  position(at: number, analysis = this.analysis): { line: number; column: number } {
    const diagnostic = analysis.diagnostic('error', '', at, at, '');
    return { line: diagnostic.line, column: diagnostic.column };
  }

  /** Structural selections of every module, which only callers of a structural type have. */
  private selections(): StructuralSelection[] {
    if (!this.structural) {
      this.structural = [];
      const seen = new Set<ModuleAnalysis>();
      for (const file of this.compiler.sourceFiles()) {
        const analysis = this.compiler.analyze(file);
        if (!analysis || seen.has(analysis)) continue;
        seen.add(analysis);
        for (const selection of analysis.structural) {
          this.structural.push(selection);
          this.files.set(selection, analysis);
        }
      }
    }
    return this.structural;
  }

  private selectionsOf(read: PlainRead): StructuralSelection[] {
    return this.selections().filter((selection) => selection.declarations.some((key) => read.declarations.includes(key)));
  }

  /** Plain reads of a line that some caller selects for. */
  private structuralReads(start: number, end: number): PlainRead[] {
    return this.analysis.plainReadsIn(start, end).filter((read) => this.selectionsOf(read).length);
  }

  /** Argument expressions that start on a line and are not inside another one, by their offset. */
  argumentsOnLine(line: number): number[] {
    const { start, end } = this.lineRange(line);
    const sites = this.analysis.argumentsIn(start, end).filter((site) => site.start >= start && site.start <= end);
    const outer = sites.filter((site) => !sites.some((other) => other !== site && other.start <= site.start && other.end >= site.end));
    return [...new Set(outer.map((site) => site.start))].sort((a, b) => a - b);
  }

  /** Reads that start on a line, schema data or structural, by the offset of their name. */
  readsOnLine(line: number): number[] {
    const { start, end } = this.lineRange(line);
    const offsets = [...this.analysis.readsIn(start, end).map((read) => read.at), ...this.structuralReads(start, end).map((read) => read.at)];
    return [...new Set(offsets)].sort((a, b) => a - b);
  }

  private describeArguments(sites: readonly ArgumentSite[]): WhyArgument[] {
    return sites.map((site) => ({
      text: this.text.slice(site.start, site.end),
      ...this.position(site.start),
      root: site.root,
      argument: site.argument,
      ...(site.variable ? { variable: site.variable } : {}),
      ...(site.literal !== undefined ? { literal: site.literal } : {}),
      ...(site.ambient ? { ambient: site.ambient } : {}),
    }));
  }

  /** `whole`: the position is a read's name, standing for its line: its arguments are all of interest. */
  at(line: number, offset: number, whole = false): WhyResult {
    const { analysis, text } = this;
    const result: WhyResult = {
      file: analysis.file,
      ...this.position(offset),
      kind: 'none',
      read: undefined,
      landings: [],
      operations: [],
      untraced: undefined,
      selectedAt: [],
      nearest: undefined,
      arguments: [],
      diagnostics: [],
    };
    const read = analysis.readAt(offset);
    // An argument expression: the innermost one at the position, or each one a read is called with.
    const sites = whole && read?.callEnd !== undefined ? analysis.argumentsIn(read.start, read.callEnd) : analysis.argumentsIn(offset, offset);
    const inner = whole ? sites : sites.filter((site) => site.start === sites[0]!.start && site.end === sites[0]!.end);
    result.arguments = this.describeArguments(inner.sort((a, b) => a.start - b.start));
    const { start, end } = this.lineRange(line);
    const plain = read ? undefined : innermost(this.structuralReads(start, end), offset);
    const range = read ?? plain ?? { start: offset, end: offset };
    result.diagnostics = this.diagnostics.filter(
      (diagnostic) =>
        diagnostic.file === analysis.file &&
        ((diagnostic.start <= range.end && diagnostic.end >= range.start) ||
          (read?.untraced && diagnostic.start === read.untraced.start && diagnostic.end === read.untraced.end)),
    );
    if (read) return this.describeRead(result, read);
    if (plain) return this.describeStructural(result, plain);
    if (result.arguments.length) {
      result.kind = 'argument';
      return result;
    }

    const candidates = this.readsOnLine(line);
    const closest = candidates.sort((a, b) => Math.abs(a - offset) - Math.abs(b - offset))[0];
    if (closest !== undefined) {
      const near = analysis.readAt(closest) ?? innermost(this.structuralReads(start, end), closest);
      if (near) result.nearest = { ...this.position(closest), text: text.slice(near.start, near.end) };
    }
    return result;
  }

  private describeRead(result: WhyResult, read: ReadProvenance): WhyResult {
    result.kind = read.untraced ? 'untraced' : 'read';
    result.read = { field: read.field, text: this.text.slice(read.start, read.end), start: read.start, end: read.end, ...this.position(read.start) };
    if (read.untraced) {
      const { lost } = read.untraced;
      const where = lost && (lost.file === this.analysis.file ? this.analysis : this.compiler.analyze(lost.file));
      result.untraced = {
        text: read.untraced.text,
        ...this.position(read.untraced.start),
        ...(lost && where ? { lost: { file: lost.file, text: lost.text, ...this.position(lost.start, where) } } : {}),
      };
    }
    for (const land of read.lands) {
      const inRoot = pathTo(land.root.set, land.set);
      if (!inRoot) continue;
      const path = [...inRoot, land.key];
      result.landings.push({
        root: describeRoot(land.root),
        on: land.set.type,
        field: land.field,
        key: land.key,
        path,
        ...(land.structural ? { structural: true as const } : {}),
      });
      result.operations.push(...this.includedIn(land.root, path));
    }
    return result;
  }

  private describeStructural(result: WhyResult, read: PlainRead): WhyResult {
    result.kind = 'structural';
    result.read = { field: read.field, text: this.text.slice(read.start, read.end), start: read.start, end: read.end, ...this.position(read.start) };
    for (const selection of this.selectionsOf(read)) {
      const inRoot = pathTo(selection.root.set, selection.set);
      if (!inRoot) continue;
      const caller = this.files.get(selection)!;
      const path = [...inRoot, selection.key];
      result.selectedAt.push({
        file: caller.file,
        text: caller.sourceText.slice(selection.start, selection.end),
        ...this.position(selection.start, caller),
        root: describeRoot(selection.root),
        on: selection.set.type,
        field: selection.field,
        key: selection.key,
        path,
        structural: true,
      });
      result.operations.push(...this.includedIn(selection.root, path));
    }
    result.selectedAt.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.column - b.column));
    return result;
  }

  /** The operations whose document contains a field of a root at a path. */
  private includedIn(root: RootIR, path: string[]): WhyInclusion[] {
    const { operations } = this.checked;
    if (root.kind === 'operation') {
      const operation = operations.find((candidate) => candidate.name === root.name && candidate.file === root.file);
      return operation ? [{ operation: describeOperation(operation), via: [], path }] : [];
    }
    const out: WhyInclusion[] = [];
    for (const operation of operations) {
      const ir = this.compiler.analyze(operation.file)?.operations.find((candidate) => candidate.name === operation.name);
      if (!ir) continue;
      const found: { via: string[]; path: string[] }[] = [];
      inclusions(this.compiler, ir.set, root as FragmentIR, [], [], found);
      for (const inclusion of found) {
        out.push({ operation: describeOperation(operation), via: inclusion.via, path: [...inclusion.path, ...path] });
      }
    }
    return out;
  }
}

/** The smallest of some ranges around an offset; a called read also covers its argument list. */
function innermost<T extends { start: number; end: number; callEnd: number | undefined }>(reads: readonly T[], offset: number): T | undefined {
  let best: T | undefined;
  const size = (read: T) => (read.callEnd ?? read.end) - read.start;
  for (const read of reads) {
    if (offset < read.start || offset > (read.callEnd ?? read.end)) continue;
    if (!best || size(read) < size(best)) best = read;
  }
  return best;
}

/** `why` at a 1-based line and column. */
export function why(compiler: Compiler, file: string, line: number, column: number): WhyResult | undefined {
  const analysis = compiler.analyze(file);
  if (!analysis) return undefined;
  const context = new Why(compiler, analysis);
  const { start, end } = context.lineRange(line);
  // A column past the end of the line stays on that line.
  const offset = start + Math.min(Math.max(0, column - 1), end - start);
  return { ...context.at(line, offset), line, column };
}

/** A call on a line that is not a read of schema data (see `ModuleAnalysis.callsIn`), at its 1-based position. */
export interface WhyCall {
  line: number;
  column: number;
  text: string;
  kind: LineCall['kind'];
  data: boolean;
  traced: boolean;
  note: string;
}

/**
 * The calls on a 1-based line that are not reads (array methods, functions), with what
 * each does with schema data: what `why` says about a line without reads.
 */
export function callsOnLine(compiler: Compiler, file: string, line: number): WhyCall[] | undefined {
  const analysis = compiler.analyze(file);
  if (!analysis) return undefined;
  const text = analysis.sourceText;
  let start = 0;
  for (let current = 1; current < line && start !== -1; current++) start = text.indexOf('\n', start) + 1 || -1;
  if (start === -1) return [];
  const end = text.indexOf('\n', start) === -1 ? text.length : text.indexOf('\n', start);
  return analysis.callsIn(start, end).map((call) => {
    const at = analysis.diagnostic('error', '', call.at, call.at, '');
    return { line: at.line, column: at.column, text: call.text, kind: call.kind, data: call.data, traced: call.traced, note: call.note };
  });
}

/** `why` for every read on a 1-based line, in source order; each one's column points at its name. */
export function whyLine(compiler: Compiler, file: string, line: number): WhyResult[] | undefined {
  const analysis = compiler.analyze(file);
  if (!analysis) return undefined;
  const context = new Why(compiler, analysis);
  const reads = context.readsOnLine(line);
  if (reads.length) return reads.map((offset) => context.at(line, offset, true));
  // A line of a call written over several: the argument expressions on it.
  return context.argumentsOnLine(line).map((offset) => context.at(line, offset));
}
