/**
 * `tactiql why file:line[:col]`: where the read at a position ends up. The analysis records
 * every read it attributes (`ModuleAnalysis.readAt`); this follows the selection set it
 * landed in back to its root, and the root, when it is a fragment, up through the
 * spreads of every operation that includes it.
 *
 * A read of a value typed structurally (`author.name` where `author: { name: string }`)
 * selects nothing where it is written: the callers that pass schema data select what
 * the type names. `why` finds those call sites through the property's declaration.
 */
import type { ListBound } from './list-bounds.ts';
import type { GuardContext, KeyedQuery, LineCall } from '../analysis/analysis-results.ts';
import type { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import type { Compiler } from '../compiler/compiler.ts';
import type { HandedMembers, LinkedOperation } from '../compiler/compiler-types.ts';
import type { Diagnostic } from '../diagnostics/diagnostics.ts';
import { pathTo, walkSelectionSets, type FragmentIR, type OperationIR, type RootIR, type SelectionSet, type SpreadNode } from '../ir.ts';
import { frameMethods } from '../checker/text-reads.ts';
import { getNullableType, isListType } from 'graphql';
import { innermost, schemaFieldsOf, Why } from './why-module.ts';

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
  /**
   * Read through the state of a `useState` that its component sets with query data (`selected.text`):
   * the state, and where it is declared. Fetched whatever the conditions of the read.
   */
  state?: { name: string; line: number; column: number };
}

export interface WhyInclusion {
  operation: { name: string; kind: string; id: string; file: string };
  /** Fragments spread on the way from the operation to the root, outermost first. */
  via: string[];
  /** Response path from the operation's data to the field. */
  path: string[];
  /**
   * When the operation fetches the field: it does when every condition of one of these
   * lists holds (the field is selected in more than one place, each under its own
   * conditions). Empty: always.
   */
  conditions: WhyCondition[][];
  /**
   * The field's arguments as the operation sends them (`size: 6`), a variable with what
   * it is computed as where the query starts (`size: $size = (k + 1) * 2`). Left out
   * when the field has none.
   */
  sent?: string[];
  /**
   * The lists the field is under in the operation's response, outermost first (its own when it is one), what limits
   * each and their product (list-bounds.ts; `boundLine` says it in words); absent under no list.
   */
  bound?: ListBound;
  /**
   * When a JSX site on the way reads under response keys of its own (see `KeyPlan` in
   * link.ts): the key the field is under there (the last of `path`), where the site is,
   * and why it has keys of its own. The compiler passes the component the key in the
   * hidden prop `$tactiql`.
   */
  key?: { key: string; site: string; why: string };
  /** The fragments of `via` spread through a component loaded lazily, with the call (`lazy(() => import('./Details'))`). */
  through?: { fragment: string; call: string }[];
  /**
   * Inside `<Later>` on the way: the part of the response the field is in (the innermost
   * `@defer` label), and whether it comes with the first part anyway (selected outside it too).
   */
  part?: { label: string; first: boolean };
  /**
   * A read in a test module (the config's `tests`) of an app operation's data: it adds
   * nothing to the document, and is checked against it. `fetched`: whether the app's
   * modules select the field there (otherwise it is TACTIQL1320 at the read).
   */
  test?: { fetched: boolean };
  /** Guards around the read, or around the places on the way that spread its fragment, that the document does not keep. */
  dropped?: WhyDroppedGuard[];
}

/**
 * A guard around the read, or around a place on the way that spreads the fragment it is in
 * (`open && <Details todo={todo} />`), that the operation does not keep: the field is
 * fetched whatever it says.
 */
export interface WhyDroppedGuard {
  text: string;
  file: string;
  start: number;
  end: number;
  line: number;
  column: number;
  /**
   * Why the query cannot compute it where it starts: `query data`, `a call`, `local state` (a
   * fragment's own), `declared at line n, after startQuery()`, `in onClick` (a nested function);
   * for a fragment's prop, why the query cannot compute what its caller passes (see `passed`).
   */
  why: string;
  /** The place it guards: the read, or the spread (a JSX element, a hook or function given the data). */
  around: { text: string; file: string; line: number; column: number; spread?: string };
  /** Whether what it guards is where it holds (`open && x`), or where it does not (`open ? y : x`). */
  positive: boolean;
  /** For a fragment's prop: what the caller passes for it, and where. */
  passed?: { text: string; file: string; start: number; end: number; line: number; column: number } | undefined;
  /** The outermost list on the response path above it (`todos`): the field is fetched for every item of it. */
  list?: string | undefined;
}

/** An `@include` (or `@skip`) variable on the way to a field, and the code it is computed from. */
export interface WhyCondition {
  /** The operation variable, without `$`. */
  variable: string;
  /** `@include` (true) or `@skip` (false). */
  include: boolean;
  /** What the variable is computed as where the query starts. */
  expr: string;
  /** The guards in the code it is computed from, in the module that starts the query (none for a fragment's guard, linked). */
  sources: { file: string; text: string; start: number; end: number; line: number; column: number }[];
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
   * method, a function), as TACTIQL1001 names it.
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

/** Every way an operation reaches a fragment through spreads, with the response path to each spread. */
/** A site with keys of its own on the way to a fragment (see `WhyInclusion.key`). */
type SiteKeys = NonNullable<ReturnType<Compiler['siteKeys']>>;

export function inclusions(
  compiler: Compiler,
  set: SelectionSet,
  target: FragmentIR,
  path: string[],
  via: string[],
  out: Found[],
  root: RootIR,
  keys?: SiteKeys,
  test = false,
  chain: readonly ChainLink[] = [],
  through: readonly { fragment: string; call: string }[] = [],
): void {
  for (const spread of set.spreads.values()) {
    if (via.includes(spread.name)) continue;
    const fragment = compiler.analyze(spread.file)?.fragments.get(spread.name);
    if (!fragment) continue;
    // A spread passing a keyed site's values on reads under its keys; another may have its own.
    const own = keys && compiler.passesOn(spread, fragment, root) ? keys : compiler.siteKeys(root, spread);
    // Through a test module's fragment: what it (and what it renders) reads adds nothing to an app operation.
    const inTest = test || compiler.testOnly(fragment.file);
    const hops = spread.through ? [...through, { fragment: fragment.name, call: spread.through }] : through;
    for (const place of spreadPlaces(spread)) {
      const links = [...chain, { root, spread: place, path }];
      if (fragment === target) out.push({ via: [...via, fragment.name], path, chain: links, ...(own ? { keys: own } : {}), ...(inTest ? { test: true as const } : {}), ...(hops.length ? { through: [...hops] } : {}) });
      else inclusions(compiler, fragment.set, target, path, [...via, fragment.name], out, fragment, own, inTest, links, hops);
    }
  }
  for (const [key, field] of set.fields) if (field.set) inclusions(compiler, field.set, target, [...path, keys?.renames.get(key) ?? key], via, out, root, keys, test, chain, through);
  for (const inline of set.inline.values()) inclusions(compiler, inline, target, path, via, out, root, keys, test, chain, through);
}

/** Each place a spread comes from, as a spread of its own (the first is the spread itself): its guards are each place's. */
const placesOf = new WeakMap<SpreadNode, readonly SpreadNode[]>();
function spreadPlaces(spread: SpreadNode): readonly SpreadNode[] {
  if (!spread.sites?.length) return [spread];
  let places = placesOf.get(spread);
  if (!places) placesOf.set(spread, places = [spread, ...spread.sites.map((site) => ({ ...spread, start: site.start, end: site.end, sites: undefined }))]);
  return places;
}

/** A spread on the way from an operation to a fragment: the root it is in, and the response path it is at. */
export interface ChainLink {
  root: RootIR;
  spread: SpreadNode;
  path: readonly string[];
}

export type Found = { via: string[]; path: string[]; chain: readonly ChainLink[]; keys?: SiteKeys; test?: true; through?: { fragment: string; call: string }[] };

/** A guard an operation drops around something that costs, and what: the fields (names) it does not decide, and the response paths of what it guards. */
export interface DroppedIn {
  guard: WhyDroppedGuard;
  fields: string[];
  paths: string[];
}

/** Every way an operation reaches each fragment through spreads (as `inclusions`, for every fragment). */
export function reachable(compiler: Compiler, set: SelectionSet, path: string[], via: string[], out: Found[], root: RootIR, chain: readonly ChainLink[] = []): void {
  for (const spread of set.spreads.values()) {
    if (via.includes(spread.name)) continue;
    const fragment = compiler.analyze(spread.file)?.fragments.get(spread.name);
    if (!fragment) continue;
    for (const place of spreadPlaces(spread)) {
      const links = [...chain, { root, spread: place, path }];
      out.push({ via: [...via, fragment.name], path, chain: links });
      reachable(compiler, fragment.set, path, [...via, fragment.name], out, fragment, links);
    }
  }
  for (const [key, field] of set.fields) if (field.set) reachable(compiler, field.set, [...path, key], via, out, root, chain);
  for (const inline of set.inline.values()) reachable(compiler, inline, path, via, out, root, chain);
}

/**
 * The guards an operation drops around something that costs: a fragment spread (a component,
 * a hook or function given the data), a list, a field with arguments. Not one on whether an
 * object is there, and not one around a scalar read alone. For the note TACTIQL1342.
 */
/**
 * A place an operation hands an object to a component that reads it again by its key
 * (`startQuery(todo)` in Details, `<Details todo={todo} />` here): the request that component
 * sends when it mounts, and how often.
 */
export interface KeyedSite {
  /** The operation of `startQuery(todo)`, the component it is in, and the object as written there. */
  query: KeyedQuery;
  /**
   * Where the object is handed over (`<Details todo={todo} />`), in the module of `file`: the JSX
   * element that renders the component asking, also when a hook of it calls `startQuery(todo)`
   * (`useMore(todo)` in Author: `<Author todo={todo} />`).
   */
  file: string;
  start: number;
  end: number;
  /** The component that element renders (`Author`), and the value it is given there (`todo`, `todo.parent`). */
  rendered: string;
  value: string;
  /** The operation it is handed from. */
  from: string;
  /** The list it is rendered for every item of, by field names from the operation (`todos`, `todoPages.edges`). */
  list?: string;
  /** A guard decides whether it renders, on the way from the operation to it. */
  guarded: boolean;
}

const keyedOf = new WeakMap<ModuleAnalysis, KeyedQuery[]>();

/** Where an operation hands objects to components that read them again by their key (see `KeyedSite`). */
export function keyedSitesIn(compiler: Compiler, ir: OperationIR): KeyedSite[] {
  const found: Found[] = [];
  reachable(compiler, ir.set, [], [], found, ir);
  const out: KeyedSite[] = [];
  for (const inclusion of found) {
    const link = inclusion.chain.at(-1)!;
    const owner = compiler.analyze(link.spread.file);
    if (!owner) continue;
    let queries = keyedOf.get(owner);
    if (!queries) keyedOf.set(owner, (queries = owner.keyedQueries()));
    const reading = queries.filter((query) => query.fragments.includes(link.spread.name));
    const at = compiler.analyze(link.root.file);
    if (!reading.length || !at) continue;
    const guarded = inclusion.chain.some((step) => {
      const analysis = compiler.analyze(step.root.file);
      return !!step.spread.cond?.size || (!!analysis && siteContextOf(analysis, step.root, step.spread).guards.length > 0);
    });
    const list = listOn(compiler, inclusion.chain);
    // The element: the last spread on the way handed over at a JSX element (not a hook's call, not a function's).
    let where = { analysis: at, place: at.handedAt(link.spread.start, link.spread.end), spread: link.spread };
    for (const step of [...inclusion.chain].reverse()) {
      const analysis = compiler.analyze(step.root.file);
      const place = analysis?.handedAt(step.spread.start, step.spread.end);
      if (!analysis || !place || analysis.sourceText[place.start] !== '<') continue;
      where = { analysis, place, spread: step.spread };
      break;
    }
    const { analysis, place, spread } = where;
    const rendered = /^<([\w$.]+)/.exec(analysis.sourceText.slice(place.start, place.end))?.[1];
    const value = analysis.sourceText.slice(spread.start, spread.end);
    for (const query of reading) {
      out.push({ query, file: analysis.file, start: place.start, end: place.end, rendered: rendered ?? query.component, value, from: ir.name, ...(list ? { list } : {}), guarded });
    }
  }
  return out;
}

/** The first list on the way to a spread, by field names from the root it is in (`todoPages.edges`). */
function listOn(compiler: Compiler, chain: readonly ChainLink[]): string | undefined {
  let before: readonly string[] = [];
  for (const link of chain) {
    let set: SelectionSet | undefined = link.root.set;
    const names: string[] = [];
    for (const key of link.path.slice(before.length)) {
      const found: { field: NonNullable<ReturnType<SelectionSet['fields']['get']>>; set: SelectionSet } | undefined = set && fieldIn(set, key);
      if (!found) break;
      names.push(found.field.name);
      const definition = compiler.schema.field(found.set.type, found.field.name);
      if (definition && isListType(getNullableType(definition.type))) return names.join('.');
      set = found.field.set;
    }
    before = link.path;
  }
  return undefined;
}

function fieldIn(set: SelectionSet, key: string): { field: NonNullable<ReturnType<SelectionSet['fields']['get']>>; set: SelectionSet } | undefined {
  const field = set.fields.get(key);
  if (field) return { field, set };
  for (const inline of set.inline.values()) {
    const found = fieldIn(inline, key);
    if (found) return found;
  }
  return undefined;
}

export function droppedIn(compiler: Compiler, ir: OperationIR, operation: LinkedOperation): DroppedIn[] {
  const analysis = compiler.analyze(ir.file);
  if (!analysis) return [];
  return new Why(compiler, analysis, { operations: [operation] }).droppedIn(ir, operation);
}

/** `siteContext` of each spread, once per analysis. */
const siteContexts = new WeakMap<ModuleAnalysis, Map<SpreadNode, GuardContext>>();

export function siteContextOf(analysis: ModuleAnalysis, root: RootIR, spread: SpreadNode): GuardContext {
  let byNode = siteContexts.get(analysis);
  if (!byNode) siteContexts.set(analysis, (byNode = new Map()));
  let context = byNode.get(spread);
  if (!context) byNode.set(spread, (context = analysis.siteContext(root, spread.start, spread.end)));
  return context;
}

/** Options of `why`, `whyFile` and `structuralSites`. */
export interface WhyOptions {
  /**
   * The operations to say a read is part of (in this order): the others are left out.
   * Without it, every operation of the project that includes the read (see scope.ts).
   */
  operations?: readonly LinkedOperation[];
  /**
   * With `operations`: what the modules they are made of hand their data to (`Compiler.handedBy`). Reads anywhere else are
   * looked for by those members alone, not by what every module hands on.
   */
  handed?: HandedMembers;
}

/**
 * The plain read at an offset of a field the schema has, from the module alone: `why` finds it a structural read when
 * a caller hands schema data to its value, which takes the callers to tell (`hoverAt` with `operations: 'known'`).
 */
export function plainSchemaReadAt(compiler: Compiler, analysis: ModuleAnalysis, offset: number): { start: number; end: number; field: string; declarations: string[] } | undefined {
  const text = analysis.sourceText;
  const start = text.lastIndexOf('\n', offset - 1) + 1;
  const newline = text.indexOf('\n', offset);
  const fields = schemaFieldsOf(compiler);
  return innermost(analysis.plainReadsIn(start, newline < 0 ? text.length : newline).filter((read) => fields.has(read.field)), offset);
}

/** `why` at a 1-based line and column. */
export function why(compiler: Compiler, file: string, line: number, column: number, options: WhyOptions = {}): WhyResult | undefined {
  const analysis = compiler.analyze(file);
  if (!analysis) return undefined;
  const context = new Why(compiler, analysis, options);
  const { start, end } = context.lineRange(line);
  // A column past the end of the line stays on that line.
  const offset = start + Math.min(Math.max(0, column - 1), end - start);
  return { ...context.at(line, offset), line, column };
}

/** What a guard at a position does not decide, in one operation (see `guardedAt`). */
export interface WhyGuarded {
  guard: WhyDroppedGuard;
  operation: string;
  /** The fields fetched whatever it says: their response paths, and the reads that select them. */
  fields: { path: string; text: string; file: string; line: number; column: number }[];
}

/**
 * `why` asked on a guard (`open && <Details todo={todo} />`, `if (todo.done) return ...`, or a
 * value passed for a fragment's guard, `detailed={todo.done}`): the operations that fetch
 * what it guards whatever it says, and the fields. Empty when every operation keeps it (an
 * `@include`), or there is no such guard at the position (a 1-based line, or a column of it).
 */
export function guardedAt(compiler: Compiler, file: string, line: number, column?: number, options: WhyOptions = {}): WhyGuarded[] {
  const analysis = compiler.analyze(file);
  if (!analysis) return [];
  const context = new Why(compiler, analysis, options);
  const range = context.lineRange(line);
  const [low, high] = column === undefined ? [range.start, range.end] : [range.start + column - 1, range.start + column - 1];
  const hits = (at: { file: string; start: number; end: number } | undefined) => !!at && at.file === file && at.start <= high && low <= at.end;
  // Where what it guards is read: this module, and the modules of the fragments spread under it.
  const files = new Set([file]);
  const follow = (fragment: FragmentIR | undefined) => {
    if (!fragment || files.has(`${fragment.file}#${fragment.name}`)) return;
    files.add(`${fragment.file}#${fragment.name}`);
    files.add(fragment.file);
    walkSpreads(fragment.set, (spread) => follow(compiler.analyze(spread.file)?.fragments.get(spread.name)));
  };
  for (const root of [...analysis.operations, ...analysis.fragments.values()]) {
    walkSpreads(root.set, (spread) => {
      const place = analysis.handedAt(spread.start, spread.end);
      const guarded = siteContextOf(analysis, root, spread).guards.some((guard) => hits({ file, ...guard }));
      if (guarded || hits({ file, ...place })) follow(compiler.analyze(spread.file)?.fragments.get(spread.name));
    });
  }
  const out = new Map<string, WhyGuarded>();
  for (const module of files) {
    if (module.includes('#')) continue;
    for (const result of whyFile(compiler, module, options) ?? []) {
      for (const inclusion of result.operations) {
        for (const guard of inclusion.dropped ?? []) {
          if (!hits(guard) && !hits(guard.passed)) continue;
          const key = `${inclusion.operation.name}|${guard.file}:${guard.start}`;
          const entry = out.get(key) ?? out.set(key, { guard, operation: inclusion.operation.name, fields: [] }).get(key)!;
          const path = inclusion.path.join('.');
          if (!entry.fields.some((field) => field.path === path)) entry.fields.push({ path, text: result.read?.text ?? '', file: result.file, line: result.line, column: result.column });
        }
      }
    }
  }
  return [...out.values()];
}

/** Every spread of a selection set, at any depth of its fields and inline fragments. */
function walkSpreads(set: SelectionSet, visit: (spread: SpreadNode) => void): void {
  walkSelectionSets(set, (each) => {
    for (const spread of each.spreads.values()) visit(spread);
  });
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

/** A read on a line the compiler does not follow, and the diagnostic that says why (`untypedReadsIn`), at 1-based positions. */
export interface WhyUntyped {
  line: number;
  column: number;
  text: string;
  /** What it reads from, declared with that type. */
  name: string;
  code: string;
  at: { line: number; column: number };
}

/** The reads on a 1-based line through a value typed any (see `ModuleAnalysis.untypedReadsIn`), with the diagnostic on its type. */
export function untypedReadsOnLine(compiler: Compiler, file: string, line: number): WhyUntyped[] {
  const analysis = compiler.analyze(file);
  if (!analysis) return [];
  const text = analysis.sourceText;
  let start = 0;
  for (let current = 1; current < line && start !== -1; current++) start = text.indexOf('\n', start) + 1 || -1;
  if (start === -1) return [];
  const end = text.indexOf('\n', start) === -1 ? text.length : text.indexOf('\n', start);
  return analysis.untypedReadsIn(start, end).map((read) => {
    const at = analysis.diagnostic('error', '', read.at, read.at, '');
    return { line: at.line, column: at.column, text: read.text, name: read.name, code: read.diagnostic.code, at: { line: read.diagnostic.line, column: read.diagnostic.column } };
  });
}

/** One module's `why`, asked many times (for reads.ts). */
export interface WhyOfModule {
  /** `why` at an offset, as at its line and that column. */
  at(offset: number): WhyResult;
  /** Where the name of each read that starts in a range is, schema data or structural, as `whyFile` takes them. */
  readOffsets(start: number, end: number): number[];
  /** The operations that include the field of a root of the module at a response path, as `structuralSites` gives them. */
  includedIn(root: RootIR, path: string[]): WhyInclusion[];
}

/** `why` of a module, keeping what it finds between questions, as `whyFile` does (for reads.ts). */
export function whyOfModule(compiler: Compiler, file: string, options: WhyOptions = {}): WhyOfModule | undefined {
  const analysis = compiler.analyze(file);
  if (!analysis) return undefined;
  const context = new Why(compiler, analysis, options);
  return {
    at: (offset) => context.at(context.position(offset).line, offset, true),
    readOffsets: (start, end) => context.readsIn(start, end),
    includedIn: (root, path) => context.includedIn(root, path),
  };
}

/** `why` for every read of a module, schema data or structural, in source order; each one's line and column point at its name. */
export function whyFile(compiler: Compiler, file: string, options: WhyOptions = {}): WhyResult[] | undefined {
  const analysis = compiler.forReads(file, options.handed);
  if (!analysis) return undefined;
  const context = new Why(compiler, analysis, options);
  return context.readsIn(0, analysis.sourceText.length).map((offset) => context.at(context.position(offset).line, offset, true));
}

/**
 * Whether a module other than those of `handed` reads a member they hand their data to, told without analysing it: nothing
 * else in it lands in their operations and fragments (see `Compiler.handedBy`).
 */
export function readsHanded(compiler: Compiler, file: string, options: WhyOptions & { handed: HandedMembers }): boolean {
  const analysis = compiler.unanalysed(file);
  return !!analysis && new Why(compiler, analysis, options).readsHanded();
}

/**
 * Every place of a module that hands schema data to a structural type (a parameter, an
 * annotation, a cast typed `{ name: string }`), with each field the type names: where it
 * lands in each operation. A field it names is selected there whether or not code reads it.
 */
export function structuralSites(
  compiler: Compiler,
  file: string,
  options: WhyOptions = {},
): { file: string; line: number; column: number; text: string; field: string; operations: WhyInclusion[] }[] {
  const analysis = compiler.forReads(file, options.handed);
  if (!analysis) return [];
  const context = new Why(compiler, analysis, options);
  return analysis.structural.flatMap((selection) => {
    const inRoot = pathTo(selection.root.set, selection.set);
    if (!inRoot) return [];
    return [{
      file: analysis.file,
      ...context.position(selection.start),
      text: analysis.sourceText.slice(selection.start, selection.end),
      field: selection.field,
      operations: context.includedIn(selection.root, [...inRoot, selection.key]),
    }];
  });
}

/** `why` for every read on a 1-based line, in source order; each one's column points at its name. */
export function whyLine(compiler: Compiler, file: string, line: number, options: WhyOptions = {}): WhyResult[] | undefined {
  const analysis = compiler.analyze(file);
  if (!analysis) return undefined;
  const context = new Why(compiler, analysis, options);
  const reads = context.readsOnLine(line);
  if (reads.length) return reads.map((offset) => context.at(line, offset, true));
  // A line of a call written over several: the argument expressions on it.
  return context.argumentsOnLine(line).map((offset) => context.at(line, offset));
}

// A question asked from outside any frame (the CLI, an editor) reads under the compiler's question frame; one asked
// under a frame (`droppedIn` while a module compiles) records in that frame.
frameMethods(Why, Object.getOwnPropertyNames(Why.prototype).filter((name) => {
  const descriptor = Object.getOwnPropertyDescriptor(Why.prototype, name)!;
  return name !== 'constructor' && (typeof descriptor.value === 'function' || !!descriptor.get);
}), (why) => (why as unknown as { compiler: Compiler }).compiler.questionFrame());
