/**
 * `Why`: what `tactiql why` knows of one module. It finds the reads at a position, follows each to the selection set it
 * landed in and up through the spreads of every operation that includes it, and says the conditions and the guards on
 * the way.
 */
import { firstPartHas } from '../link/later.ts';
import { listBounds, type ListBound } from './list-bounds.ts';
import { printInline } from '../shared/print.ts';
import type { ArgumentSite, GuardContext, ReadProvenance, StructuralSelection } from '../analysis/analysis-results.ts';
import type { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import type { Compiler } from '../compiler/compiler.ts';
import type { LinkedOperation } from '../compiler/compiler-types.ts';
import type { Diagnostic } from '../diagnostics/diagnostics.ts';
import { ambientKey, passedValueKey, type FragmentIR, type OperationIR, type RootIR, type SelectionSet } from '../ir.ts';
import { answersFromProject, noteProjectScope, operationsIncluding } from './scope.ts';
import { ownFrame, within } from '../checker/text-reads.ts';
import { getNamedType, getNullableType, isLeafType, isListType, Kind, type DocumentNode } from 'graphql';
import { type ChainLink, type DroppedIn, type Found, inclusions, reachable, siteContextOf, type WhyArgument, type WhyCondition, type WhyDroppedGuard, type WhyInclusion, type WhyLanding, type WhyOptions, type WhyResult } from './why.ts';
import { type ConditionAt, conditionsAlong, fieldsAlong } from './why-conditions.ts';

/** Response keys from a selection set down to a nested one; undefined when it is not inside. */
export function pathTo(from: SelectionSet, to: SelectionSet): string[] | undefined {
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

/** The `@include` argument of the field at response keys under a set, or of a spread there. */
function includeAt(set: SelectionSet, keys: readonly string[], spread: string | undefined): string | undefined {
  const sets = (from: SelectionSet): SelectionSet[] => [from, ...[...from.inline.values()].flatMap(sets)];
  let current = [set];
  for (const [index, key] of keys.entries()) {
    const fields = current.flatMap(sets).flatMap((candidate) => {
      const field = candidate.fields.get(key);
      return field ? [field] : [];
    });
    if (index === keys.length - 1 && spread === undefined) return fields.find((field) => field.include)?.include;
    current = fields.flatMap((field) => (field.set ? [field.set] : []));
  }
  if (spread === undefined) return undefined;
  // A spread's printed name may be specialized: `Name_<hash>`.
  for (const candidate of current.flatMap(sets)) {
    for (const node of candidate.spreads.values()) if ((spread === node.name || spread.startsWith(`${node.name}_`)) && node.include) return node.include;
  }
  return undefined;
}

/**
 * Two ways an operation reaches the same field, one with a guard it drops and one without
 * (`{todo.done && <Details todo={todo} />}<Details todo={todo} />`): the guard saves nothing,
 * since the other way fetches the field whatever it says. The ways that drop one are left out,
 * as `operationFields` leaves out a dropped guard when another read needs the field.
 */
function clean(inclusions: WhyInclusion[]): WhyInclusion[] {
  const free = new Set(inclusions.filter((inclusion) => !inclusion.dropped?.length).map((inclusion) => `${inclusion.operation.name}\0${inclusion.path.join('.')}`));
  // (Two places of one spread that say the same, `<Details todo={todo} />` twice: one way in.)
  const seen = new Set<string>();
  return inclusions.filter((inclusion) => {
    if (inclusion.dropped?.length && free.has(`${inclusion.operation.name}\0${inclusion.path.join('.')}`)) return false;
    const key = JSON.stringify(inclusion);
    return !seen.has(key) && !!seen.add(key);
  });
}

/** A response key a selection set selects on its own object, itself or through the fragments it spreads; `__typename` last. */
function firstKey(compiler: Compiler, set: SelectionSet, seen: Set<string>): string | undefined {
  for (const key of set.fields.keys()) if (key !== '__typename') return key;
  for (const spread of set.spreads.values()) {
    if (seen.has(spread.name)) continue;
    seen.add(spread.name);
    const fragment = compiler.analyze(spread.file)?.fragments.get(spread.name);
    const key = fragment && firstKey(compiler, fragment.set, seen);
    if (key !== undefined) return key;
  }
  for (const inline of set.inline.values()) {
    const key = firstKey(compiler, inline, seen);
    if (key !== undefined) return key;
  }
  return set.fields.has('__typename') ? '__typename' : undefined;
}

/** The fields a selection set selects on its object, through the fragments it spreads: names, `comments` for `comments(first: 3)`. */
function fieldNames(compiler: Compiler, set: SelectionSet, seen: Set<string>): string[] {
  const names = [...set.fields.values()].map((field) => field.name).filter((name) => name !== '__typename');
  for (const spread of set.spreads.values()) {
    if (seen.has(spread.name)) continue;
    seen.add(spread.name);
    const fragment = compiler.analyze(spread.file)?.fragments.get(spread.name);
    if (fragment) names.push(...fieldNames(compiler, fragment.set, seen));
  }
  for (const inline of set.inline.values()) names.push(...fieldNames(compiler, inline, seen));
  return [...new Set(names)];
}

/** A read and the guards around it (see `ModuleAnalysis.readContext`), for `Why.droppedAlong`. */
interface GuardedPlace {
  file: string;
  root: RootIR;
  context: GuardContext;
  around: WhyDroppedGuard['around'];
  /** Response keys from the root to the field. */
  path: readonly string[];
}

/** The place a spread hands its data over (`<Details todo={todo} />`), as `WhyDroppedGuard.around` has it. */
function placeAround(analysis: ModuleAnalysis, link: ChainLink, at: { line: number; column: number }): WhyDroppedGuard['around'] {
  const place = analysis.handedAt(link.spread.start, link.spread.end);
  return { text: siteText(analysis.sourceText, place.start, place.end), file: link.root.file, ...at, spread: link.spread.name.split(' ')[0]! };
}

/** A place in a module as one line: `<Details todo={todo} />`, `summary(todo)`. */
function siteText(text: string, start: number, end: number): string {
  const first = text.slice(start, end).split('\n')[0]!.trim();
  return first.length > 80 ? `${first.slice(0, 79)}…` : first + (text.slice(start, end).includes('\n') ? ' …' : '');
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

/** Per compiler: the field names of the schema. */
const schemaFieldNames = new WeakMap<Compiler, ReadonlySet<string>>();

export class Why {
  private readonly compiler: Compiler;
  private readonly analysis: ModuleAnalysis;
  private readonly text: string;
  private readonly options: WhyOptions;
  private linkedDiagnostics: Diagnostic[] | undefined;
  private structural = new Map<string, StructuralSelection[]>();
  private files = new Map<StructuralSelection, ModuleAnalysis>();
  /** Printed documents, parsed (see `conditionsAlong`). */
  private documents = new Map<string, DocumentNode | null>();
  /** The list bounds of each operation's document, by its id, parsed once (see `bound`). */
  private bounds = new Map<string, ReturnType<typeof listBounds>>();

  constructor(compiler: Compiler, analysis: ModuleAnalysis, options: WhyOptions = {}) {
    this.compiler = compiler;
    this.analysis = analysis;
    this.text = analysis.sourceText;
    this.options = options;
  }

  /** The module's diagnostics and those of its operations, linked when first asked (a note is made while one is linked). */
  private get diagnostics(): Diagnostic[] {
    if (this.linkedDiagnostics) return this.linkedDiagnostics;
    const linked = this.analysis.operations.map((operation) => this.compiler.link(operation));
    return (this.linkedDiagnostics = [...this.analysis.diagnostics, ...linked.flatMap((operation) => operation.diagnostics)]);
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

  /**
   * Structural selections of the modules that can hand schema data to a type declaring a
   * property, in the order of the program's files: only callers of a structural type have
   * them. A selection names the declarations of a property of the type the data is passed
   * to, and a module names that type through what it imports: the selections of a property
   * declared in a module of the project are in the modules importing that one, directly or
   * not (and in it). One declared elsewhere (a declaration file, the generated module, a
   * package) may be named by any module.
   */
  private selections(read: PlainRead): StructuralSelection[] {
    const compiler = this.compiler;
    // A structural type selects only what the schema has: a property no type has a field of is never selected.
    if (!schemaFieldsOf(compiler).has(read.field)) return [];
    const modules = this.declaringModules(read.declarations);
    const key = modules ? modules.join('\n') : '';
    let selections = this.structural.get(key);
    if (!selections) {
      selections = [];
      const sources = compiler.readingModules();
      let files = sources;
      const reach = modules && !answersFromProject(compiler) ? new Set(compiler.importersOf(modules)) : undefined;
      // A module declaring globals passes the type on to modules that do not import it.
      const global = reach && compiler.callerIndexOfProgram().globalFiles().find((file) => reach.has(file));
      if (reach && !global) files = sources.filter((file) => reach.has(file));
      else if (!answersFromProject(compiler)) {
        noteProjectScope(compiler, global
          ? `${global} declares globals and names the type declaring "${read.field}"`
          : `"${read.field}" is declared outside the project's modules, where any module may hand schema data to it`);
      }
      const seen = new Set<ModuleAnalysis>();
      for (const file of files) {
        const analysis = compiler.analyze(file);
        if (!analysis || seen.has(analysis)) continue;
        seen.add(analysis);
        for (const selection of analysis.structural) {
          selections.push(selection);
          this.files.set(selection, analysis);
        }
      }
      this.structural.set(key, selections);
    }
    return selections;
  }

  /** The project modules (not declaration files, not the generated module) declaring a property; undefined when one is elsewhere or declares globals. */
  private declaringModules(declarations: readonly string[]): string[] | undefined {
    const compiler = this.compiler;
    // Which module a declaration's path is: once per snapshot, as its modules are.
    const paths = compiler.perSnapshot('modulesByPath', () => {
      const built = { exact: new Map<string, string>(), folded: new Map<string, string>() };
      for (const file of compiler.sourceFiles()) {
        built.exact.set(file, file);
        built.folded.set(file.toLowerCase(), file);
        // A module's path is a function of its file name, so no text a kept result depends on (each snapshot binds
        // the program anew): not owed by whoever asks `why`.
        const path = within(ownFrame(), () => compiler.sourceFileOf(file)?.path);
        if (path) built.exact.set(path, file);
      }
      return built;
    });
    const globals = new Set(compiler.callerIndexOfProgram().globalFiles());
    const out = new Set<string>();
    for (const key of declarations) {
      const path = key.slice(0, key.lastIndexOf(':'));
      const file = paths.exact.get(path) ?? paths.folded.get(path.toLowerCase());
      if (!file || globals.has(file)) return undefined;
      out.add(file);
    }
    return [...out].sort();
  }

  private selectionsOf(read: PlainRead): StructuralSelection[] {
    return this.selections(read).filter((selection) => selection.declarations.some((key) => read.declarations.includes(key)));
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
    return this.readsIn(start, end);
  }

  /** Reads that start in a range, schema data or structural, by the offset of their name. */
  readsIn(start: number, end: number): number[] {
    const reads = this.analysis.readsIn(start, end);
    const names = new Set(reads.map((read) => read.at));
    // A value handed whole to a structural type (`summary(q.todos({ limit: 2 }))`) starts where the read in it does
    // (`q.todos`), and at that position `readAt` gives the read: it is explained once, at its name.
    const named = reads.filter((read) => {
      const there = this.analysis.readAt(read.at);
      return !there || there.at === read.at || !names.has(there.at);
    });
    const offsets = [...named.map((read) => read.at), ...this.structuralReads(start, end).map((read) => read.at)];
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
    let context: GuardContext | undefined;
    const held = this.analysis.stateOf(read.start, read.end);
    const state = held && { name: held.name, ...this.position(held.start) };
    for (const land of read.lands) {
      const inRoot = rootPath(land.root, land.set);
      if (!inRoot) continue;
      const path = [...inRoot, land.key];
      result.landings.push({
        root: describeRoot(land.root),
        on: land.set.type,
        field: land.field,
        key: land.key,
        path,
        ...(land.structural ? { structural: true as const } : {}),
        ...(state ? { state } : {}),
      });
      context ??= this.analysis.readContext(read.start, true);
      const around = { text: result.read.text, file: this.analysis.file, line: result.read.line, column: result.read.column };
      result.operations.push(...this.includedIn(land.root, path, { file: this.analysis.file, root: land.root, context, around, path }));
    }
    return result;
  }

  private describeStructural(result: WhyResult, read: PlainRead): WhyResult {
    result.kind = 'structural';
    result.read = { field: read.field, text: this.text.slice(read.start, read.end), start: read.start, end: read.end, ...this.position(read.start) };
    for (const selection of this.selectionsOf(read)) {
      const inRoot = rootPath(selection.root, selection.set);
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

  /** The lists on the way to the field at a response path of an operation and what limits each (see `WhyInclusion.bound`). */
  private bound(operation: LinkedOperation, path: readonly string[]): { bound?: ListBound } {
    let bounds = this.bounds.get(operation.id);
    if (!bounds) this.bounds.set(operation.id, (bounds = listBounds(this.compiler.schema, operation)));
    const bound = bounds(path);
    return bound ? { bound } : {};
  }

  /** The arguments an operation sends a field at a response path with (see `WhyInclusion.sent`). */
  private sent(operation: LinkedOperation, path: readonly string[]): { sent?: string[] } {
    const sent = new Set<string>();
    for (const field of fieldsAlong(operation.document, path, this.documents)) {
      for (const argument of field.arguments ?? []) {
        const value = printInline(argument.value);
        const variable = argument.value.kind === Kind.VARIABLE ? operation.variables.find((each) => each.name === (argument.value as { name: { value: string } }).name.value) : undefined;
        sent.add(`${argument.name.value}: ${value}${variable ? ` = ${variable.expr}` : ''}`);
      }
    }
    return sent.size ? { sent: [...sent] } : {};
  }

  /** When an operation fetches the field at a response path (see `WhyInclusion.conditions`). */
  private conditions(operation: LinkedOperation, path: readonly string[]): WhyCondition[][] {
    const found = conditionsAlong(operation.document, path, this.documents) ?? [];
    return found.map((conditions) =>
      conditions.map((condition) => ({
        variable: condition.variable,
        include: condition.include,
        expr: operation.variables.find((candidate) => candidate.name === condition.variable)?.expr ?? '',
        sources: this.guardSources(operation, condition),
      })),
    );
  }

  /**
   * Where the guards of a condition are written: an operation's own, by its variable; one
   * in a fragment, by the guard argument of the field or spread it is on, which linking
   * replaced with the operation's variable.
   */
  private guardSources(operation: LinkedOperation, condition: ConditionAt): WhyCondition['sources'] {
    const own = this.ownGuardSources(operation, condition);
    return own.length ? own : this.mergedGuardSources(operation, condition);
  }

  /**
   * The guards of a value every query computes for itself (a module-level constant or
   * signal, a context) that a merged fragment tests (what a hook's caller reads, what a
   * callback reads): linking moved its fields into the selection it is spread on, where
   * the operation's variable for the value guards them; the guards are in the fragment's
   * module, at each read of the same value.
   */
  private mergedGuardSources(operation: LinkedOperation, condition: ConditionAt): WhyCondition['sources'] {
    const variable = operation.variables.find((candidate) => candidate.name === condition.variable);
    if (!variable?.ambient) return [];
    const key = ambientKey({ ...variable.ambient, type: variable.type });
    // Printed fragments are specialized for their arguments: `Name` or `Name_<hash>`.
    const place = condition.fragment;
    const holds = (into: string) => place === undefined ? into === operation.name : place === into || place.startsWith(`${into}_`);
    const sources: WhyCondition['sources'] = [];
    for (const fragment of operation.fragments) {
      if (!fragment.merged || !fragment.into?.some(holds)) continue;
      const analysis = this.compiler.analyze(fragment.file);
      const ir = analysis?.fragments.get(fragment.name);
      for (const value of ir?.ambient ?? []) {
        if (ambientKey(value) !== key) continue;
        for (const source of analysis!.guardSourcesOf(fragment.name, value.name)) {
          if (!sources.some((other) => other.file === fragment.file && other.start === source.start)) {
            sources.push({ file: fragment.file, ...source, ...this.position(source.start, analysis!) });
          }
        }
      }
    }
    return sources;
  }

  private ownGuardSources(operation: LinkedOperation, condition: ConditionAt): WhyCondition['sources'] {
    let file = operation.file;
    let root = operation.name;
    let variable: string | undefined = condition.variable;
    if (condition.fragment !== undefined) {
      // Printed fragments are specialized for their arguments: `Name` or `Name_<hash>`.
      const printed = condition.fragment;
      const source = operation.fragments
        .filter((fragment) => printed === fragment.name || printed.startsWith(`${fragment.name}_`))
        .sort((a, b) => b.name.length - a.name.length)[0];
      const fragment = source && this.compiler.analyze(source.file)?.fragments.get(source.name);
      variable = fragment ? includeAt(fragment.set, condition.keys, condition.spread) : undefined;
      if (!source || variable === undefined) return [];
      file = source.file;
      root = source.name;
    }
    const analysis = this.compiler.analyze(file);
    if (!analysis) return [];
    return analysis.guardSourcesOf(root, variable).map((source) => ({ file, ...source, ...this.position(source.start, analysis) }));
  }

  /**
   * The operations whose document contains a field of a root at a path. `read`: a read of it
   * in the root's module and the guards around it, which the operations may drop.
   */
  includedIn(root: RootIR, path: string[], read?: GuardedPlace): WhyInclusion[] {
    const only = this.options.operations;
    if (root.kind === 'operation' && root.derived) {
      // A feed read again by each parent's path: the pages operation of every route, the path to
      // the entity before `path`. Its parents include a fragment of its module (page one is read there).
      const fragments = [...(this.compiler.analyze(root.file)?.fragments.values() ?? [])];
      const parents = only ?? (fragments.length ? operationsIncluding(this.compiler, fragments) : this.compiler.check().operations);
      return parents.flatMap((parent) => (parent.routes ?? []).filter((route) => route.feed === root.name)).map((route) => {
        const full = [...route.path, ...path];
        return { operation: describeOperation(route.pages), via: [], path: full, conditions: this.conditions(route.pages, full), ...this.sent(route.pages, full), ...this.bound(route.pages, full) };
      });
    }
    if (root.kind === 'operation') {
      const operation = only
        ? only.find((candidate) => candidate.name === root.name && candidate.file === root.file)
        : this.linkedOperation(root);
      if (!operation) return [];
      const conditions = this.conditions(operation, path);
      const dropped = this.droppedAlong(operation, [], conditions, path, read);
      return [{ operation: describeOperation(operation), via: [], path, conditions, ...this.sent(operation, path), ...this.bound(operation, path), ...(dropped.length ? { dropped } : {}) }];
    }
    const operations = only ?? operationsIncluding(this.compiler, [root]);
    const out: WhyInclusion[] = [];
    for (const operation of operations) {
      const ir = this.compiler.analyze(operation.file)?.operations.find((candidate) => candidate.name === operation.name);
      if (!ir) continue;
      const found: Found[] = [];
      inclusions(this.compiler, ir.set, root as FragmentIR, [], [], found, ir);
      for (const inclusion of found) {
        const renames = inclusion.keys?.renames;
        const full = [...inclusion.path, ...path.map((key) => renames?.get(key) ?? key)];
        const key = renames?.has(path.at(-1)!) && inclusion.keys ? { key: { key: full.at(-1)!, site: inclusion.keys.site, why: inclusion.keys.why } } : {};
        const test = inclusion.test && !operation.test ? { test: { fetched: fieldsAlong(operation.document, full, this.documents).length > 0 } } : {};
        // A fragment argument the operation passes as a constant can fold the field away (`compact` given as `true`
        // around `compact ? null : todo.done`): the operation spreads the fragment, but its document does not select it.
        if (!('test' in test) && !operation.test && !fieldsAlong(operation.document, full, this.documents).length) continue;
        const conditions = this.conditions(operation, full);
        const dropped = this.droppedAlong(operation, inclusion.chain, conditions, full, read);
        const label = inclusion.chain.findLast((link) => link.spread.defer !== undefined)?.spread.defer;
        const part = label ? { part: { label, first: firstPartHas(operation.document, full, label) } } : {};
        out.push({ operation: describeOperation(operation), via: inclusion.via, path: full, conditions, ...this.sent(operation, full), ...this.bound(operation, full), ...key, ...test, ...(dropped.length ? { dropped } : {}), ...(inclusion.through ? { through: inclusion.through } : {}), ...part });
      }
    }
    return clean(out);
  }

  /**
   * The guards an operation does not keep around a field it reaches through these spreads
   * (see `WhyInclusion.dropped`), outermost first: around each place that spreads a fragment
   * on the way, and around the read. A guard is kept when a condition of the field comes from
   * it; a fragment's prop is dropped when its caller passes what the query cannot compute.
   */
  droppedAlong(operation: LinkedOperation, chain: readonly ChainLink[], conditions: WhyCondition[][], path: readonly string[], read?: GuardedPlace, from = 0): WhyDroppedGuard[] {
    const sources = conditions.flat().flatMap((condition) => condition.sources);
    const kept = (file: string, guard: { start: number; end: number }) =>
      sources.some((source) => source.file === file && source.start < guard.end && guard.start < source.end);
    const out: WhyDroppedGuard[] = [];
    // A list is above a guard when it is on the way to the place it guards, or read in its root before the guard (`todos.map((todo) => todo.done && ...)`).
    type Above = (depth: number, guard: { start: number }) => boolean;
    // `prefix`: where the root is in the operation; `guarded`: the field read, or the object handed over.
    const places: {
      file: string; root: RootIR; context: GuardContext; around: WhyDroppedGuard['around']; at: readonly string[]; caller: ChainLink | undefined; above: Above;
      prefix: readonly string[]; guarded: readonly string[]; read: boolean;
    }[] = [];
    for (const [index, link] of chain.entries()) {
      const analysis = this.compiler.analyze(link.root.file);
      if (!analysis || index < from) continue;
      places.push({
        file: link.root.file,
        root: link.root,
        context: siteContextOf(analysis, link.root, link.spread),
        around: placeAround(analysis, link, this.position(analysis.handedAt(link.spread.start, link.spread.end).start, analysis)),
        at: link.path,
        caller: chain[index - 1],
        prefix: chain[index - 1]?.path ?? [],
        guarded: link.path,
        read: false,
        above: (depth, guard) => {
          const from = chain[index - 1]?.path.length ?? 0;
          return depth <= from || this.readBefore(link.root, link.path.slice(from, depth), guard.start, depth - from);
        },
      });
    }
    if (read) {
      const from = path.length - read.path.length;
      places.push({
        file: read.file,
        root: read.root,
        context: read.context,
        around: read.around,
        at: path.slice(0, -1),
        caller: chain.at(-1),
        prefix: path.slice(0, from),
        guarded: path,
        read: true,
        above: (depth, guard) => depth <= from || this.readBefore(read.root, path.slice(from, depth), guard.start, depth - from),
      });
    }
    for (const place of places) {
      const analysis = this.compiler.analyze(place.file)!;
      for (const guard of place.context.guards) {
        if (kept(place.file, guard)) continue;
        if (!guard.argument && guard.why === 'query data' && this.savesNothing(analysis, place, guard)) continue;
        let why = guard.why;
        let passed: WhyDroppedGuard['passed'];
        if (guard.argument) {
          const value = place.caller && this.passedFor(place.caller, guard.text);
          if (!value) continue;
          why = value.why;
          passed = { text: value.text, file: value.file, start: value.start, end: value.end, line: value.line, column: value.column };
        }
        const list = this.listAbove(operation, place.at, (depth) => place.above(depth, guard));
        out.push({
          text: guard.text,
          file: place.file,
          start: guard.start,
          end: guard.end,
          ...this.position(guard.start, analysis),
          why,
          positive: guard.positive,
          around: place.around,
          ...(passed ? { passed } : {}),
          ...(list ? { list } : {}),
        });
      }
    }
    return out;
  }

  /**
   * Whether a guard of query data would save nothing decided before the fetch, so that the field
   * is not "fetched whatever it says": the guard reads the field it guards (`items.length > 0 &&
   * items.map(...)` around `items`); it reads only a list or object the guarded field is in,
   * which it can test for size or presence and nothing below (no items, nothing is fetched for
   * them; `variants.length > 1` around `v.options`); or it is the left side of `||` or `??` on
   * data of the object whose field is the right side (`v.options.join(' / ') || v.name`); or it
   * is an early return that tests only the presence of the object the field is on, or of one
   * above it, and the size or presence of lists and objects on it (`if (!order ||
   * order.lines.length === 0) return ...` before `order.totalWithTax`): the rest of the
   * component renders that object, and only whether it has anything decides the return. A
   * scalar it tests (`if (!open || todo.done) return null`) is a value the query could decide
   * the rest by and cannot: said.
   */
  private savesNothing(
    analysis: ModuleAnalysis,
    place: { root: RootIR; around: WhyDroppedGuard['around']; prefix: readonly string[]; guarded: readonly string[]; read: boolean },
    guard: { start: number; end: number; exit?: true },
  ): boolean {
    const read: string[][] = [];
    // The reads of a scalar or enum field: a value, not a size or presence.
    const values = new Set<string[]>();
    for (const each of analysis.readsIn(guard.start, guard.end)) {
      for (const land of each.lands) {
        const at = land.root === place.root ? rootPath(place.root, land.set) : undefined;
        if (!at) continue;
        const path = [...place.prefix, ...at, land.key];
        read.push(path);
        const definition = this.compiler.schema.field(land.set.type, land.field);
        if (definition && isLeafType(getNamedType(definition.type))) values.add(path);
      }
    }
    if (!read.length) return false;
    const within = (inner: readonly string[], outer: readonly string[]) => inner.length >= outer.length && outer.every((key, index) => inner[index] === key);
    const { guarded } = place;
    if (place.read && read.some((path) => path.length === guarded.length && within(path, guarded))) return true;
    // A list or object above what it guards, and nothing read below it: its size or presence.
    if (read.some((path) => within(guarded, path) && !read.some((other) => other.length > path.length && within(other, path)))) return true;
    if (guard.exit && !read.some((path) => values.has(path)) && read.some((path) => path.length > 1 && within(guarded, path.slice(0, -1)))) return true;
    if (!place.read) return false;
    // The right side is the field alone (`|| v.name`, not `|| v.comments(...).map(...)`), on an object below the root.
    const after = analysis.sourceText.slice(guard.end);
    const operator = /^[\s)]*(?:\|\||\?\?)[\s(]*/.exec(after);
    const right = operator ? after.slice(operator[0].length) : '';
    const object = guarded.slice(0, -1);
    return !!operator && object.length > 0 && right.startsWith(place.around.text) &&
      /^[\s)]*(?:[}\],;:?]|\|\||\?\?|$)/.test(right.slice(place.around.text.length)) &&
      read.some((path) => path.length > object.length && within(path, object));
  }

  /** What a spread passes for a fragment's prop named by a guard (`detailed`, `props.detailed`, `!detailed`), and why the query cannot compute it. */
  private passedFor(caller: ChainLink, guard: string): { text: string; file: string; start: number; end: number; line: number; column: number; why: string } | undefined {
    const name = /([\w$]+)\s*\)?\s*$/.exec(guard)?.[1];
    if (!name) return undefined;
    const analysis = this.compiler.analyze(caller.root.file);
    if (!analysis) return undefined;
    let value: import('../ir.ts').PassedValue | undefined;
    for (const [key, passed] of caller.spread.passed.values) {
      const parsed = JSON.parse(key) as [number, string?];
      if (parsed[1] === name || (parsed[1] === undefined && caller.spread.passed.values.size === 1 && key === passedValueKey(parsed[0]))) value = passed;
    }
    const site = { file: caller.root.file, start: caller.spread.start, end: caller.spread.end, ...this.position(caller.spread.start, analysis) };
    if (!value) return { text: `nothing for "${name}"`, ...site, why: 'its default' };
    if (value.kind === 'unknown' && value.text) {
      const why = analysis.passedReason(caller.root, value.start, value.end) ?? 'a value the query cannot compute where it starts';
      return { text: value.text, file: caller.root.file, start: value.start, end: value.end, ...this.position(value.start, analysis), why };
    }
    const text = value.kind === 'hoist' ? value.expr : value.kind === 'slot' ? value.label : value.kind === 'object' ? value.text : name;
    return { text, ...site, why: 'a value the query cannot compute where it starts' };
  }

  /**
   * The guards an operation drops around something that costs (see `droppedIn`): around each
   * place that spreads a fragment, and around a read of a list or of a field with arguments.
   */
  droppedIn(ir: OperationIR, operation: LinkedOperation): DroppedIn[] {
    const { schema } = this.compiler;
    const out = new Map<string, DroppedIn>();
    const add = (guard: WhyDroppedGuard, fields: readonly string[], operationPath: readonly string[]) => {
      const key = `${guard.file}:${guard.start}:${guard.around.file}:${guard.around.line}:${guard.around.column}`;
      const entry = out.get(key) ?? out.set(key, { guard, fields: [], paths: [] }).get(key)!;
      for (const field of fields) if (!entry.fields.includes(field)) entry.fields.push(field);
      const path = operationPath.join('.');
      if (!entry.paths.includes(path)) entry.paths.push(path);
    };
    const places: { root: RootIR; chain: readonly ChainLink[]; path: readonly string[] }[] = [{ root: ir, chain: [], path: [] }];
    const found: Found[] = [];
    reachable(this.compiler, ir.set, [], [], found, ir);
    for (const inclusion of found) {
      const link = inclusion.chain.at(-1)!;
      const fragment = this.compiler.analyze(link.spread.file)?.fragments.get(link.spread.name);
      if (fragment) places.push({ root: fragment, chain: inclusion.chain, path: inclusion.path });
    }
    const contexts = new Map<number, GuardContext>();
    // What each way in drops, by what it reaches: a way that drops nothing there makes the others' guards save nothing (see `clean`).
    const pending: { at: string; guard: WhyDroppedGuard; fields: readonly string[]; path: readonly string[] }[] = [];
    const free = new Set<string>();
    const consider = (at: string, guards: readonly WhyDroppedGuard[], fields: readonly string[], path: readonly string[]) => {
      if (!guards.length) free.add(at);
      for (const guard of guards) pending.push({ at, guard, fields, path });
    };
    for (const place of places) {
      if (place.chain.length) {
        // A field the fragment selects through this spread: its conditions have the spread's.
        const fragment = place.root as FragmentIR;
        const key = firstKey(this.compiler, fragment.set, new Set());
        if (key !== undefined) {
          const at = [...place.path, key];
          consider(`${place.chain.at(-1)!.spread.name}\0${place.path.join('.')}`,
            this.droppedAlong(operation, place.chain, this.conditions(operation, at), at, undefined, place.chain.length - 1),
            fieldNames(this.compiler, fragment.set, new Set()), place.path);
        }
      }
      const analysis = this.compiler.analyze(place.root.file);
      if (!analysis) continue;
      for (const read of analysis.readsIn(0, analysis.sourceText.length)) {
        for (const land of read.lands) {
          if (land.root !== place.root) continue;
          const definition = schema.field(land.set.type, land.field);
          if (!definition || (!definition.args.length && !isListType(getNullableType(definition.type)))) continue;
          const inRoot = pathTo(place.root.set, land.set);
          if (!inRoot) continue;
          let context = contexts.get(read.start);
          if (!context) contexts.set(read.start, (context = analysis.readContext(read.start, true)));
          const rootPath = [...inRoot, land.key];
          const full = [...place.path, ...rootPath];
          // A read no guard is around: the field is fetched for it, whatever the others' guards say.
          if (!context.guards.length) {
            free.add(full.join('.'));
            continue;
          }
          const around = { text: analysis.sourceText.slice(read.start, read.end), file: analysis.file, ...this.position(read.start, analysis) };
          const guarded = { file: analysis.file, root: place.root, context, around, path: rootPath };
          consider(full.join('.'), this.droppedAlong(operation, place.chain, this.conditions(operation, full), full, guarded, place.chain.length), [land.field], full.slice(0, -1));
        }
      }
    }
    for (const { at, guard, fields, path } of pending) if (!free.has(at)) add(guard, fields, path);
    return [...out.values()];
  }

  /** Whether the root's module reads the field at these response keys of the root before an offset. */
  private readBefore(root: RootIR, keys: readonly string[], before: number, length: number): boolean {
    if (length <= 0 || keys.length < length) return length <= 0;
    const want = keys.slice(0, length);
    const analysis = this.compiler.analyze(root.file);
    for (const read of analysis?.readsIn(0, before) ?? []) {
      for (const land of read.lands) {
        if (land.root !== root) continue;
        const at = pathTo(root.set, land.set);
        if (at && at.length + 1 === want.length && [...at, land.key].every((key, index) => key === want[index])) return true;
      }
    }
    return false;
  }

  /** The outermost list field on a response path of an operation (`todos`), by its name. */
  private listAbove(operation: LinkedOperation, path: readonly string[], above: (depth: number) => boolean): string | undefined {
    const { schema } = this.compiler;
    let type: string | undefined = { query: schema.queryType, mutation: schema.mutationType, subscription: schema.subscriptionType }[operation.kind];
    for (let index = 1; index <= path.length && type; index++) {
      const node = fieldsAlong(operation.document, path.slice(0, index), this.documents)[0];
      if (!node) return undefined;
      const field = schema.field(type, node.name.value);
      if (!field) return undefined;
      if (isListType(getNullableType(field.type))) return above(index) ? node.name.value : undefined;
      type = getNamedType(field.type).name;
    }
    return undefined;
  }

  /** An operation of the project as `Compiler.check()` lists it: linked, when its module is one of the project's. */
  private linkedOperation(root: RootIR): LinkedOperation | undefined {
    const ir = this.compiler.analyze(root.file)?.operations.find((candidate) => candidate.name === root.name);
    return ir ? this.compiler.link(ir as OperationIR) : undefined;
  }
}

/**
 * The response path from a root to a set in it; for the pages operation of a feed read again
 * by each parent's path (\`OperationIR.derived\`), from the entity, which each route's path leads to.
 */
function rootPath(root: RootIR, set: SelectionSet): string[] | undefined {
  return pathTo(root.set, set) ?? (root.kind === 'operation' && root.derived ? pathTo(root.derived.entity, set) : undefined);
}

/** Every field name of the schema's types, and `__typename`. */
export function schemaFieldsOf(compiler: Compiler): ReadonlySet<string> {
  let fields = schemaFieldNames.get(compiler);
  if (!fields) {
    const names = new Set<string>(['__typename']);
    for (const type of Object.values(compiler.schema.schema.getTypeMap())) {
      if ('getFields' in type && !type.name.startsWith('__')) for (const name of Object.keys((type as { getFields(): Record<string, unknown> }).getFields())) names.add(name);
    }
    schemaFieldNames.set(compiler, (fields = names));
  }
  return fields;
}

/** The smallest of some ranges around an offset; a called read also covers its argument list. */
export function innermost<T extends { start: number; end: number; callEnd: number | undefined }>(reads: readonly T[], offset: number): T | undefined {
  let best: T | undefined;
  const size = (read: T) => (read.callEnd ?? read.end) - read.start;
  for (const read of reads) {
    if (offset < read.start || offset > (read.callEnd ?? read.end)) continue;
    if (!best || size(read) < size(best)) best = read;
  }
  return best;
}
