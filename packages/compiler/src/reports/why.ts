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
import { firstPartHas } from '../link/later.ts';
import { listBounds, type ListBound } from './list-bounds.ts';
import { printInline } from '../shared/print.ts';
import type { ArgumentSite, GuardContext, KeyedQuery, LineCall, ReadProvenance, StructuralSelection } from '../analysis/analysis-results.ts';
import type { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import type { Compiler } from '../compiler/compiler.ts';
import type { LinkedOperation } from '../compiler/compiler-types.ts';
import type { Diagnostic } from '../diagnostics/diagnostics.ts';
import { ambientKey, passedValueKey, type FragmentIR, type OperationIR, type RootIR, type SelectionSet, type SpreadNode } from '../ir.ts';
import { answersFromProject, noteProjectScope, operationsIncluding } from './scope.ts';
import { frameMethods, ownFrame, within } from '../checker/text-reads.ts';
import { getNamedType, getNullableType, isLeafType, isListType, Kind, parse, type DirectiveNode, type DocumentNode, type FieldNode, type FragmentDefinitionNode, type SelectionSetNode } from 'graphql';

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

/**
 * The `@include` and `@skip` variables on each way to a field in a printed document, by
 * response path: one list per place the field is selected. Undefined when it is not there.
 */
/** Where a condition is in a printed document: in a fragment, by the response keys from its root to the field, or the spread it is on. */
interface ConditionAt {
  variable: string;
  include: boolean;
  fragment?: string;
  keys: readonly string[];
  spread?: string;
}

function conditionsAlong(document: string, path: readonly string[], cache: Map<string, DocumentNode | null>): ConditionAt[][] | undefined {
  let parsed = cache.get(document);
  if (parsed === undefined) {
    try {
      parsed = parse(document, { noLocation: true });
    } catch {
      parsed = null;
    }
    cache.set(document, parsed);
  }
  if (!parsed) return undefined;
  const fragments = new Map<string, FragmentDefinitionNode>();
  let root: SelectionSetNode | undefined;
  for (const definition of parsed.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
    else if (definition.kind === Kind.OPERATION_DEFINITION) root ??= definition.selectionSet;
  }
  if (!root) return undefined;
  type Condition = ConditionAt;
  /** Where the walk is: the printed fragment it is in (none: the operation), and the response keys from its root. */
  type Place = { fragment?: string; keys: readonly string[] };
  const of = (directives: readonly DirectiveNode[] | undefined, place: Place, spread?: string): Condition[] =>
    (directives ?? []).flatMap((directive) => {
      const name = directive.name.value;
      const value = directive.arguments?.find((argument) => argument.name.value === 'if')?.value;
      if ((name !== 'include' && name !== 'skip') || value?.kind !== Kind.VARIABLE) return [];
      return [{ variable: value.name.value, include: name === 'include', ...place, ...(spread ? { spread } : {}) }];
    });
  let frontier: { set: SelectionSetNode; conditions: Condition[]; place: Place }[] = [{ set: root, conditions: [], place: { keys: [] } }];
  const found: Condition[][] = [];
  for (let index = 0; index < path.length; index++) {
    const next: typeof frontier = [];
    const visit = (set: SelectionSetNode, conditions: Condition[], place: Place, seen: ReadonlySet<string>) => {
      for (const selection of set.selections) {
        if (selection.kind === Kind.FIELD) {
          const key = (selection.alias ?? selection.name).value;
          if (key !== path[index]) continue;
          const at = { ...place, keys: [...place.keys, key] };
          const here = [...conditions, ...of(selection.directives, at)];
          if (index === path.length - 1) found.push(here);
          else if (selection.selectionSet) next.push({ set: selection.selectionSet, conditions: here, place: at });
        } else if (selection.kind === Kind.INLINE_FRAGMENT) {
          visit(selection.selectionSet, [...conditions, ...of(selection.directives, place)], place, seen);
        } else {
          const name = selection.name.value;
          const fragment = fragments.get(name);
          if (fragment && !seen.has(name)) {
            visit(fragment.selectionSet, [...conditions, ...of(selection.directives, place, name)], { fragment: name, keys: [] }, new Set([...seen, name]));
          }
        }
      }
    };
    for (const entry of frontier) visit(entry.set, entry.conditions, entry.place, new Set());
    frontier = next;
  }
  if (!found.length) return undefined;
  // Selected without a condition somewhere: always fetched.
  if (found.some((conditions) => !conditions.length)) return [];
  const unique = new Map<string, Condition[]>();
  for (const conditions of found) {
    const distinct = [...new Map(conditions.map((condition) => [`${condition.include}:${condition.variable}`, condition])).values()];
    unique.set(JSON.stringify(distinct), distinct);
  }
  return [...unique.values()];
}

/** The fields at a response path of a printed document, through its fragments. */
function fieldsAlong(document: string, path: readonly string[], cache: Map<string, DocumentNode | null>): FieldNode[] {
  if (!cache.has(document)) {
    try {
      cache.set(document, parse(document, { noLocation: true }));
    } catch {
      cache.set(document, null);
    }
  }
  const parsed = cache.get(document);
  if (!parsed) return [];
  const fragments = new Map<string, FragmentDefinitionNode>();
  let root: SelectionSetNode | undefined;
  for (const definition of parsed.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
    else if (definition.kind === Kind.OPERATION_DEFINITION) root ??= definition.selectionSet;
  }
  let sets = root ? [root] : [];
  let found: FieldNode[] = [];
  for (const key of path) {
    found = [];
    const visit = (set: SelectionSetNode, seen: ReadonlySet<string>) => {
      for (const selection of set.selections) {
        if (selection.kind === Kind.FIELD) {
          if ((selection.alias ?? selection.name).value === key) found.push(selection);
        } else if (selection.kind === Kind.INLINE_FRAGMENT) {
          visit(selection.selectionSet, seen);
        } else {
          const fragment = fragments.get(selection.name.value);
          if (fragment && !seen.has(fragment.name.value)) visit(fragment.selectionSet, new Set([...seen, fragment.name.value]));
        }
      }
    };
    for (const set of sets) visit(set, new Set());
    sets = found.flatMap((field) => (field.selectionSet ? [field.selectionSet] : []));
  }
  return found;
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

/** Every way an operation reaches a fragment through spreads, with the response path to each spread. */
/** A site with keys of its own on the way to a fragment (see `WhyInclusion.key`). */
type SiteKeys = NonNullable<ReturnType<Compiler['siteKeys']>>;

function inclusions(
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
export function spreadPlaces(spread: SpreadNode): readonly SpreadNode[] {
  if (!spread.sites?.length) return [spread];
  let places = placesOf.get(spread);
  if (!places) placesOf.set(spread, places = [spread, ...spread.sites.map((site) => ({ ...spread, start: site.start, end: site.end, sites: undefined }))]);
  return places;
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

/** A spread on the way from an operation to a fragment: the root it is in, and the response path it is at. */
interface ChainLink {
  root: RootIR;
  spread: SpreadNode;
  path: readonly string[];
}

type Found = { via: string[]; path: string[]; chain: readonly ChainLink[]; keys?: SiteKeys; test?: true; through?: { fragment: string; call: string }[] };

/** A guard an operation drops around something that costs, and what: the fields (names) it does not decide, and the response paths of what it guards. */
export interface DroppedIn {
  guard: WhyDroppedGuard;
  fields: string[];
  paths: string[];
}

/** Every way an operation reaches each fragment through spreads (as `inclusions`, for every fragment). */
function reachable(compiler: Compiler, set: SelectionSet, path: string[], via: string[], out: Found[], root: RootIR, chain: readonly ChainLink[] = []): void {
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

/** A read and the guards around it (see `ModuleAnalysis.readContext`), for `Why.droppedAlong`. */
interface GuardedPlace {
  file: string;
  root: RootIR;
  context: GuardContext;
  around: WhyDroppedGuard['around'];
  /** Response keys from the root to the field. */
  path: readonly string[];
}

/** `siteContext` of each spread, once per analysis. */
const siteContexts = new WeakMap<ModuleAnalysis, Map<SpreadNode, GuardContext>>();

function siteContextOf(analysis: ModuleAnalysis, root: RootIR, spread: SpreadNode): GuardContext {
  let byNode = siteContexts.get(analysis);
  if (!byNode) siteContexts.set(analysis, (byNode = new Map()));
  let context = byNode.get(spread);
  if (!context) byNode.set(spread, (context = analysis.siteContext(root, spread.start, spread.end)));
  return context;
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

/** Options of `why`, `whyFile` and `structuralSites`. */
export interface WhyOptions {
  /**
   * The operations to say a read is part of (in this order): the others are left out.
   * Without it, every operation of the project that includes the read (see scope.ts).
   */
  operations?: readonly LinkedOperation[];
}


/** Per compiler: the field names of the schema. */
const schemaFieldNames = new WeakMap<Compiler, ReadonlySet<string>>();

class Why {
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
function schemaFieldsOf(compiler: Compiler): ReadonlySet<string> {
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
  for (const spread of set.spreads.values()) visit(spread);
  for (const field of set.fields.values()) if (field.set) walkSpreads(field.set, visit);
  for (const inline of set.inline.values()) walkSpreads(inline, visit);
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
  const analysis = compiler.analyze(file);
  if (!analysis) return undefined;
  const context = new Why(compiler, analysis, options);
  return context.readsIn(0, analysis.sourceText.length).map((offset) => context.at(context.position(offset).line, offset, true));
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
  const analysis = compiler.analyze(file);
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

/**
 * When an operation fetches a field, as `why --brief` and `print --fields` say it:
 * `$a and not $b`, alternatives in parentheses joined by `or`; empty when always.
 */
export function formatConditions(alternatives: readonly (readonly WhyCondition[])[]): string {
  const all = (conditions: readonly WhyCondition[]) => conditions.map((condition) => `${condition.include ? '' : 'not '}$${condition.variable}`).join(' and ');
  if (alternatives.length === 1) return all(alternatives[0]!);
  return alternatives.map((conditions) => `(${all(conditions)})`).join(' or ');
}

/** The conditions on each way to a field of a printed document, by its response path (see `WhyInclusion.conditions`), without their sources. */
export function conditionsAt(document: string, path: readonly string[], cache = new Map<string, DocumentNode | null>()): WhyCondition[][] {
  return (conditionsAlong(document, path, cache) ?? []).map((conditions) =>
    conditions.map((condition) => ({ variable: condition.variable, include: condition.include, expr: '', sources: [] })));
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
