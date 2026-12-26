/**
 * The analysis's own types: what it asks of the compiler (`AnalysisHost`), the values and targets
 * it follows data through, and what it keeps per operation, place, write and guard.
 */
import type { GraphQLField } from 'graphql';
import type { Binders, ClonedProps, Consumer, Entry, LiveQuery, Lost, Member, OpaqueRun, Passed, Returned } from './analysis-results.ts';
import type { Ast, Backend, Sync } from '../checker/backend.ts';
import type { Fix, RelatedLocation } from '../diagnostics/diagnostics.ts';
import type { ExecutorKind, PropertyNames, TypeFacts } from '../checker/facts.ts';
import type { FieldWrites } from './field-writes.ts';
import type { Called, Effects } from './generic-effects.ts';
import type { Origins } from './callbacks/function-origins.ts';
import type { KeptFunctionsFound } from '../compiler/kept-functions.ts';
import type { HandedOn } from './positions/handed-on.ts';
import type { AmbientBinding, AmbientLive, AmbientWrite, ArgSlot, ArgUse, OperationIR, RootIR, SelectionSet, SlotDefaults, VariableDef } from '../ir.ts';
import type { SchemaModel } from '../schema/schema.ts';
import type { Lazy, ReadFrame } from '../checker/text-reads.ts';


export type FnNode =
  | Ast.FunctionDeclaration
  | Ast.FunctionExpression
  | Ast.ArrowFunction
  | Ast.MethodDeclaration;

export type CallLike = Ast.CallExpression | Ast.NewExpression | Ast.JsxSelfClosingElement | Ast.JsxOpeningElement;

/**
 * A field read with arguments whose values are hoisted into variables. In development
 * builds its compiled read evaluates them again where the source wrote them, and the
 * runtime compares them with what the operation was started with (`verifyArguments`).
 */
export interface CheckedRead {
  readonly access: Ast.Node;
  readonly call: Ast.CallExpression;
  readonly key: string;
  /**
   * Operations and fragments the read selects in; variables are theirs. For a fragment,
   * the response paths inside it of the object the read is made on (`author.todos`, ''
   * for the fragment's own object): a fragment spread with different values at several
   * places is told apart at runtime by where the receiver is, spread path plus this.
   */
  readonly roots: Map<string, Set<string>>;
  /** The modules declaring those operations and fragments, whose names theirs start with. */
  readonly rootFiles: Set<string>;
  /** Pairs of a path into the argument object (`filter.status`) and the variable sent for it. */
  readonly paths: readonly string[];
  /**
   * The same pairs by root, where a read selects in roots that name its variables apart:
   * a nested feed's page function reads page one through its parent's fragment (its
   * arguments) and later pages through the pages operation (its variables).
   */
  readonly rootPaths: Map<string, readonly string[]>;
}

export interface AnalysisHost {
  /** What this module's analysis read of other files' text and which frames it entered (see text-reads.ts). */
  readonly frame?: ReadFrame | undefined;
  readonly backend: Backend;
  readonly checker: Sync.Checker;
  readonly schema: SchemaModel;
  readonly facts: TypeFacts;
  /** Canonical path key of the generated schema module. */
  readonly generatedPath: string;
  /** The generated schema module's file name, as the config names it (`generatedPath` may be lowercased). */
  readonly generatedFile: string;
  /** Fragment entry of a function declared anywhere in the project. */
  entryFor(fn: FnNode): Entry | undefined;
  /** What a function declared anywhere in the project returns, computed in its own module. */
  summaryFor(fn: FnNode): readonly Returned[];
  /** A second location for a diagnostic, with its line and column. */
  locate(file: string, start: number, end: number, message: string): RelatedLocation;
  /**
   * The name a module's operations and fragments start with (`moduleNamesFor`): its base name,
   * and the directories that tell it apart from the project's other modules of that base name.
   */
  moduleName(file: string): string;
  /** The consumer fragments of every direct call of a function, across the project (see `consumerBase`). */
  consumersOf(fn: FnNode): readonly Consumer[];
  /** The reader fragments of a context across the project (see `ModuleAnalysis.contextReadersOf`). */
  contextReadersOf(declaration: Ast.VariableDeclaration): readonly Consumer[];
  /** The modules that provide a context (see `ModuleAnalysis.providesContext`). */
  contextProvidersOf(declaration: Ast.VariableDeclaration): readonly string[];
  /** The functions the providers of a context put in its value at `path`, across the project (see `ModuleAnalysis.contextFunctions`). */
  contextFunctionsOf(declaration: Ast.VariableDeclaration, path: readonly string[]): Passed;
  /** The `signals` config: `api.live()` is available. */
  readonly signals: boolean;
  /** The edit of the config file that turns `signals` on (TACTIQL1147), when there is a config file. */
  signalsFix?(): Fix | undefined;
  /** The live query a module-level `const` of any module holds (see `ModuleAnalysis.liveOf`). */
  liveOf(declaration: Ast.VariableDeclaration): LiveQuery | undefined;
  /** The function of a module-level `computed()` of any module that returns schema data (see `ModuleAnalysis.computedOf`). */
  computedOf(declaration: Ast.VariableDeclaration): FnNode | undefined;
  /** What a function declared anywhere in the project writes, by property name (see `FieldWrites`). */
  fieldWritesFor(fn: FnNode): FieldWrites;
  /** The writes to module-level values a function declared anywhere in the project does while it renders (see `ModuleAnalysis.renderWrites`). */
  renderWritesFor(fn: FnNode): readonly AmbientWrite[];
  /** Whether running a function declared anywhere in the project may call code out of sight (see `ModuleAnalysis.runsOpaque`). */
  opaqueFor(fn: FnNode, depth: number): OpaqueRun;
  /** Runs checker requests (their `.gen` forms) in one round trip. */
  batch<T>(requests: readonly Generator<unknown, T, never>[]): T[];
  /**
   * The functions project code passes for a function-typed parameter of `fn` (at
   * `index`, then `path` into it), followed through components that pass it on.
   */
  bindersOf(fn: FnNode, index: number, path: readonly string[], forResult?: boolean): Binders;
  /**
   * Where any module of the project may change what a `const` list or object holds (see
   * `ModuleAnalysis.writesList`), searched in the modules that can name it; undefined when none does.
   */
  listWriter(variable: Ast.VariableDeclaration, elsewhere?: boolean): Ast.Node | undefined;
  /** Every member named `name` the project writes (see `ModuleAnalysis.membersNamed`), in the modules that mention the name. */
  membersNamed(name: string): readonly Member[];
  /** The props any `cloneElement()` of the project may set on an element another component wrote (see `ModuleAnalysis.clonedProps`). */
  clonedProps(): ClonedProps;
  /** The functions a member of the index holds (see `ModuleAnalysis.memberFunctions`). */
  memberFunctions(member: Member): Passed;
  /** The keys every call of a function passes for a parameter, or undefined (see `Compiler.keysPassed`). */
  keysPassed(fn: FnNode, index: number): string[] | undefined;
  /** Whether a value of another module may be a key the code casts, asked of its module (see `castAt` in positions/cast-keys.ts). */
  castAt(node: Ast.Node, path: readonly string[], seen: Set<string>): boolean;
  /** The same of what any call or element of the project gives a parameter of a function (see `Compiler.castByCallers`). */
  castByCallers(fn: FnNode, index: number, path: readonly string[], seen: Set<string>): boolean;
  /** Whether a module (`file`) that imports these specifiers may make a react-hook-form form; never when react-hook-form is not in the program (see `Compiler.formImports`). */
  formImports(file: string, specifiers: readonly string[]): boolean;
  /** Where what a function returns may be changed out of sight: a reference to it other than a call, or a call whose result is (see `Compiler.returnedUse`). */
  returnedUse(fn: FnNode): Ast.Node | undefined;
  /** What the values a function returns hold at a name, asked of its module (see `ModuleAnalysis.returnedValues`). */
  returnedValues(fn: FnNode, name: string, depth: number): PropertyValues | undefined;
  /** What a function of the project does with data at a position of its type parameters, asked of its module (see `ModuleAnalysis.genericEffects`). */
  genericEffectsFor(fn: FnNode, index: number, items: boolean, depth: number, called?: Called): Effects | undefined;
  /** What a function of the project does with data at a place typed loosely, asked of its module (see `ModuleAnalysis.looseEffects`). */
  looseEffectsFor(fn: FnNode, index: number, path: readonly string[], items: boolean, depth: number): Effects | undefined;
  /** The values a function of the project hands on in its body, asked of its module (see `ModuleAnalysis.handedOn`). */
  handedOnFor(fn: FnNode): readonly HandedOn[];
  /** The outermost functions of the project that name a function, a variable of a module or a class (see `Compiler.functionsNaming`). */
  functionsNaming(declaration: Ast.Node): readonly FnNode[];
  /** The functions put, anywhere in the project, where a value comes from (see `Compiler.functionsKept`). */
  functionsKept(origins: Origins, inTest?: boolean): KeptFunctionsFound;
  /** The declarations a module exports under a name (`default` too), for the component a loader takes (see `ModuleAnalysis.lazyComponent`). */
  exportsNamed(file: string, name: string): readonly Ast.Node[];
  /**
   * The first use of an exported `const` Map that is not a read, in any module that can name it (`ModuleAnalysis.mapUseIn`),
   * or a load of its module with `import()` / `require()`, which may change it under any name.
   */
  mapUse(variable: Ast.VariableDeclaration): { node: Ast.Node; changed: boolean } | 'unseen' | undefined;
  /** What a `const` of another module holds at a name, asked of its module (see `ModuleAnalysis.heldValues`). */
  heldValues(variable: Ast.VariableDeclaration, name: string, depth: number): PropertyValues | undefined;
  /** The implementations of a member a receiver's type admits, by member name and type, for the whole project (see `memberImplementations`). */
  /** Another module's answer for the same member and type, or `compute`'s (see `Compiler.implementationsByType`); `partial` while one it asked for is still being found (see `CyclicCache`). */
  readonly implementationsByType: { get(key: string, name: string, compute: () => Passed | undefined): { readonly value: Passed | undefined; readonly partial: boolean } };
  /** What writes a member of the name onto a value of the type, computed once (see `Compiler.writesByType`). */
  readonly writesByType: { get(key: string, compute: () => WritesOfType): WritesOfType };
  /** Whether a file is a test file (`*.test.ts`, `*.spec.ts`, `__tests__/`) only test files import, directly or not. */
  testOnlyForDispatch(file: string): boolean;
  /** `file:line:column` of a node anywhere in the project, for messages. */
  position(node: Ast.Node): string;
  /** The fields that find an object of a type on screen, for optimistic values. */
  identityOf(type: string): readonly string[];
  /** The key fields printing adds to every selection set of a type (`keyFields` in the config). */
  keyFieldsOf(type: string): readonly string[];
  /** Whether the config's `keys` says a type has no key (`keys: { Money: null }`). */
  keyless(type: string): boolean;
  /** The `Query` field the config's `refetch` names for a type, which reads one of it again by its key. */
  refetchFieldOf(type: string): string | undefined;
}

/** What a property of an object may hold (see `propertyValues`). */
export interface PropertyValues {
  values: Ast.Node[];
  params: ParamPath[];
  unknown: Ast.Node | undefined;
  definite: boolean;
}

/** Where selections made on a value end up. */
export interface Target {
  set: SelectionSet;
  root: RootIR;
  /**
   * The value may be one of an earlier render (`useMemo`, `useDeferredValue`): what is
   * read from it is selected whatever the conditions of the read, since it was fetched
   * under the conditions of that render.
   */
  late?: true;
  /**
   * The object fields a copy of the data writes anew (`{ ...todo, author: other.author }`), each with what it is written as,
   * which is data of its own: a read of the field selects there too. `ANY_FIELD` for one under a key the compiler cannot
   * tell. Kept here, not only in the value's `members`: a list, a `Map` or a pattern passes on the targets.
   */
  written?: ReadonlyMap<string, readonly Lazy<Value>[]>;
  /**
   * The fields a copy of the data always writes itself, after the spread (`status` of `{ ...run, status: run.runStatus }`):
   * read of the copy, they are never the data's own, so nothing is selected for them there.
   */
  over?: ReadonlySet<string>;
}

/** See `Target.written`. */
export const ANY_FIELD = '\0any';

/** A call that hands a possible getter to a body, with its arguments after expanding the call. */
export interface GetterReader {
  file: string;
  site: number;
  start: number;
  end: number;
  inputs: Pick<Input, 'expression' | 'index' | 'name'>[];
}

export interface ParamPath {
  fn: FnNode;
  index: number;
  path: readonly string[];
}

/**
 * What the analyzer knows about an expression: the selection sets its schema data
 * reads from, or that it is (part of) a plain props object of a fragment function.
 */
export interface Value {
  targets: readonly Target[];
  param?: ParamPath | undefined;
  /** Why there are no targets although the expression carries schema data, for the error. */
  why?: string | undefined;
  /** Where it was lost, when that is somewhere else (inside a function it calls). */
  lost?: Lost | undefined;
  /** A plain object literal: what each property is written as. */
  members?: ReadonlyMap<string, readonly Ast.Node[]> | undefined;
  /** Of an object `param` is spread into: the names it always writes itself after the spread, which are never the parameter's. */
  after?: ReadonlySet<string> | undefined;
  /** Properties not in `members` may come from a spread the compiler cannot follow. */
  open?: boolean | undefined;
  /**
   * Properties of an object literal under a computed key whose name the compiler cannot
   * tell (`{ [key]: todo }` with `key: \`item-${number}\``): what they are written as,
   * by their key. Any property not in `members` may be one of them.
   */
  computed?: readonly ComputedMember[] | undefined;
  /** Properties of an object returned by a call, computed when read (see `Returned`). */
  lazy?: ReadonlyMap<string, Lazy<Value>> | undefined;
  /** A function returned by a call: what calling it returns (see `Returned`). */
  result?: Lazy<Value> | undefined;
  /** What a `startPages()` call returns: its `pages` read from this operation. */
  feed?: OperationIR | undefined;
  /** What `startQuery(definition, arg)` returns, which `refetch()` takes. */
  definition?: true | undefined;
  /**
   * What a `startPages()` page function returns, read through `feed.pages`: indexing
   * and array callbacks keep its members (`feed.pages.map((page) => page.list)`).
   */
  page?: true | undefined;
  /**
   * Made by a library given no data, of a type nothing can put data into later (`createColumnHelper<Todo>()`): it holds
   * none, whatever its type arguments name, so it is not a value the data was lost in (see `libraryResult`).
   */
  sealed?: true | undefined;
}

/** A reference to a live query, or to a module-level `computed()` of another module, and the base name of its reader fragments. */
export interface SignalSite {
  readonly node: Ast.Identifier;
  readonly base: string;
  /** The named function around the reference, which names its fragment. */
  readonly owner: string | undefined;
  readonly live?: LiveQuery | undefined;
  /**
   * For a module-level alias of another module (`export const data = current.data`), the
   * members of the live query it holds: `['data']`, `['loading']`, or none for the live query.
   */
  readonly path?: readonly string[] | undefined;
  /** The function of the `computed()`. */
  readonly computed?: FnNode | undefined;
}

export interface ComputedMember {
  /** The key expression; undefined when it is out of this module (a call's result), so it may name anything. */
  key?: Ast.Node | undefined;
  get: Lazy<Value>;
}

/**
 * Where a callback's parameters get their data from, or why they cannot be traced, or
 * that a project function calls it (`bound`): then its parameters are fragments, spread
 * where that function calls it.
 */
export type Callback =
  | { readonly sources: readonly Ast.Node[]; readonly why?: undefined; readonly bound?: undefined }
  | { readonly sources?: undefined; readonly why: string; readonly bound?: undefined }
  | { readonly sources?: undefined; readonly why?: undefined; readonly bound: BoundSite };

/** Where a function literal is handed to a project function that calls it. */
export interface BoundSite {
  /** The function it is handed to. */
  callee: FnNode;
  node: CallLike;
  index: number;
  path: readonly string[];
}

/** A way a binding is written after its declaration, as far as the compiler can follow it. */
export type Write =
  | { kind: 'value'; node: Ast.Node }
  | { kind: 'element'; source: Ast.Node }
  | { kind: 'member'; source: Ast.Node; name: string; at: Ast.Node }
  | { kind: 'opaque'; node: Ast.Node }
  /** Arithmetic, `++`, `for (key in ...)`: no schema data, but the binding changes. */
  | { kind: 'other'; node: Ast.Node };

/**
 * A write some code makes, as the write rule sees it: the names written and the object
 * written to, where the code can name it (see `fieldSitesIn`).
 */
export interface FieldSite {
  readonly names: PropertyNames;
  /** The object written: an expression of this module, then `path` below it. Undefined: any object. */
  readonly receiver?: Ast.Node;
  readonly path?: readonly string[];
  /** The write, or the call that leads to it. */
  readonly at: Ast.Node;
  /** Where it runs, for the window of a query: the write, or the call that runs the callback it is in right away. */
  readonly site: Ast.Node;
  /** What the call leading to it runs: the write as written and where. */
  readonly inner?: string;
  /** May run at any time: in a class body, or after a called function returns. */
  readonly later?: boolean;
  /** The call of an async function that does it when that function resumes (see `resumesAfter`). */
  readonly resumes?: Ast.Node;
  /** A binding assigned (`x = ...`): the name written, instead of a property. */
  readonly binding?: Ast.Node;
  /** The object written, when a called function names it itself: a module-level binding (see `placeOf`). */
  readonly place?: Place;
  /** Assumed of a recursive call, not seen (see `fieldWrites`): no reason to reject an argument. */
  readonly assumed?: true;
}
export type AddFieldSite = (names: PropertyNames, receiver: Ast.Node | undefined, at: Ast.Node, site: Ast.Node | undefined, later: boolean, extra?: Partial<FieldSite>) => void;

/**
 * Where a value is, as far as the compiler can tell with certainty: a declaration (a
 * parameter, a binding, `this` of a function) and the path of property names below it
 * (`*`: one it cannot name). Two expressions with the same place reach the same object.
 */
export interface Place {
  readonly root: string;
  readonly path: readonly string[];
}

/**
 * Where code may run between the start of a query and a read: a call, `new`, a tagged
 * template, an iteration, a getter or setter, or code the language runs without a call
 * written (see `implicitRun`): a coercion, `await`, `instanceof`, a decorator,
 * `using`.
 */
export type WindowCall = Ast.Node;

/** Which question a write is asked about a hoisted value (see `writtenAfter`). */
export type WriteRule = 'argument' | 'guard';

/** A write found to reach what a hoisted value reads (see `writtenAfter`). */
export interface StaleWrite {
  readonly reference: Ast.Node;
  readonly site: FieldSite;
  /** The name written that the read depends on (`*`: one the compiler cannot name). */
  readonly name: string;
  /** What the write changes, when it is not `reference`: a signal a computed read there is computed from. */
  readonly through?: Ast.Node | undefined;
}

/** What makes an object provably another than what a read reaches (see `differs`). */
export interface DiffersContext {
  /** Declarations the read starts from, and the `const`s they are other names for: never another object. */
  readonly roots: ReadonlySet<string>;
  /** Where the write happens. */
  readonly at: Ast.Node;
  /** The function whose start the read value was taken at, and where: what it makes after that is new. */
  readonly boundary?: Ast.Node;
  readonly start?: number;
}

/** A guard hoisted to where the query starts: `x` (positive), `!x`, or `x == null` (nullish, for `x ?? ...`). */
export interface HoistedGuard {
  expression: Ast.Node;
  positive: boolean;
  nullish?: true;
}

export interface OperationMeta {
  call: Ast.CallExpression;
  callStart: number;
  /** Innermost function around the call; hoisted expressions must be evaluable in it. */
  boundary: Ast.Node | undefined;
  /** Set for mutations and subscriptions: `executor.field(args, ...)`. */
  executor?: ExecutorMeta | undefined;
  /** `startQuery(options)`: the options, which stay where they are written. */
  options?: Ast.Node | undefined;
  /** Set for `startPages(page, next)`. */
  pages?: PagesMeta | undefined;
  /** The window is a fragment's function as it renders (see `ambientWritten`): handlers and effects run after it. */
  render?: true | undefined;
  /** `startQuery(todo)`: the object read again by its key (see `keyedPath`). */
  keyed?: KeyedMeta | undefined;
}

/** `startQuery(todo, options?)`: the object passed, and how it is read again (built once; null when it cannot be). */
export interface KeyedMeta {
  source: Ast.Node;
  path?: NestedPath | null;
  /** The fragments the object is data of (a component's parameter): where it is spread is where it is asked from. */
  fragments?: string[];
  /**
   * The name the compiled call binds the object to when it is not a plain name (`holder.todo`, a getter): the
   * source evaluates it once, and so does the compiled call, its key variables read off the binding (QA12 #9).
   */
  once?: string;
}

/**
 * The two functions of a `startPages()` call. Each page is one run of the operation:
 * `page` reads it from the query root, given the page parameter, and the variables
 * are computed per page from that parameter and the values `page` captures.
 */
/** One object an arguments object may be (see `argumentObjects`); `none` for the falsy left of `&&` in a spread, which holds nothing. */
export interface ArgumentSide {
  node: Ast.Node;
  type: Sync.Type;
  held: boolean;
  none?: boolean;
}

/** What an ad-hoc query's read is handed of a name its callback captures: the name, and what it is evaluated as at the call. */
export interface Capture {
  name: string;
  value: string;
}

export interface PagesMeta {
  /**
   * `pages` for `startPages(page, next)`; `definition` for `defineQuery((query, arg) => ...)`,
   * whose callback is the body of the operation and its argument the page parameter;
   * `adhoc` for `api.query((query) => ...)`, whose values are computed at the call.
   */
  kind: 'pages' | 'definition' | 'adhoc';
  page: Ast.ArrowFunction | Ast.FunctionExpression;
  /** The second function of `startPages()`; definitions and ad-hoc queries have none. */
  next: Ast.ArrowFunction | Ast.FunctionExpression | undefined;
  /** The page parameter, `after` in `(query, after = null) => ...`; a definition's argument. */
  param: Ast.ParameterDeclaration | undefined;
  /** A definition's name: the `const` it is assigned to. */
  name?: string | undefined;
  /**
   * The argument of a feed definition, `filter` in `definePages((query, after = null, filter = {}) => ..., next)`:
   * its `param` is the page parameter, as for `startPages()`, and `next` its second function.
   */
  arg?: Ast.ParameterDeclaration | undefined;
  /** Set for `startPages(source, page, next)`: the first page comes with the query `source` is read from. */
  nested?: NestedMeta | undefined;
  /**
   * `startPages(page, { previous })` and `definePages(page, { previous })`: the list is read from
   * its end, and `next` (the function in the object) gives the parameter of the page before a page.
   */
  previous?: boolean | undefined;
  /**
   * `startPages()`'s `stableUnder` as the call writes it: the fields (an array of strings),
   * `none` (no options, or options without it), `unknown` (anything the compiler cannot read).
   */
  stableUnder?: readonly string[] | 'none' | 'unknown' | undefined;
}

/**
 * A feed whose first page comes with its parent: the page function is compiled into the
 * selection of `source` where the function reads it, with the page parameter at its
 * default, and into the pages operation under a refetch path to the entity.
 */
export interface NestedMeta {
  /** The schema data the page function's first parameter is, as passed. */
  source: Ast.Expression;
  /** The options' `refetchFrom`, a function literal from the query root to the entity. */
  refetchFrom: Ast.ArrowFunction | Ast.FunctionExpression | undefined;
  /** The refetch path once built (see `nestedPath`); null when there is none, which is reported. */
  path?: NestedPath | null;
}

/** How the pages operation of a nested feed reaches the entity its pages are read from. */
export interface NestedPath {
  /** The selection the page function's first parameter reads in the pages operation. */
  entity: SelectionSet;
  /** Response keys from the root to the entity, the entity's key fields, its type and the path kind. */
  path: readonly string[];
  keys: readonly string[];
  type: string;
  /** `root`, `node`, `refetchFrom`, `config:<field>`, or `path`: each parent's path, replayed (see `OperationIR.derived`). */
  via: string;
}

/** How a call runs a definition (see `ModuleAnalysis.definitionUse`). */
export interface DefinitionUse {
  /**
   * `startQuery(def, arg)`, `api.fetch(def, arg)`, `api.watch(def, arg, listener)`, `api.preload(def, arg)`, `api.live(def, arg)`;
   * for a feed definition (`definePages()`), `startPages(def, arg)` (`pages`) and `api.pages(def, arg)` (`iterate`).
   */
  kind: 'start' | 'fetch' | 'watch' | 'preload' | 'live' | 'pages' | 'iterate';
  /** Whether the definition is a feed definition (`definePages()`), by its type. */
  feed: boolean;
  /** The definition as passed. */
  arg: Ast.Node;
  /** The definition's callback, when the compiler can tell which definition it is. */
  fn: (Ast.ArrowFunction | Ast.FunctionExpression) | undefined;
}

/** A call of a field on a generated `$Mutation` / `$Subscription` executor. */
export interface ExecutorCall {
  kind: ExecutorKind;
  field: GraphQLField<unknown, unknown>;
  receiver: Ast.Node;
}

export interface ExecutorMeta extends ExecutorCall {
  /** The argument holding the field's arguments, when the field has any and one is passed. */
  args: Ast.Node | undefined;
  /** Variables declared for an args object the compiler cannot see into, by argument name. */
  passthrough: Map<VariableDef, string> | undefined;
  /** Selections on the root field's result; undefined for scalar results. */
  target: SelectionSet | undefined;
  /** A subscription's reducer argument, as written. */
  reducer?: Ast.Node | undefined;
  /** The function the reducer is, when the compiler can find it. */
  reducerFn?: FnNode | undefined;
}

/** A guard on one of a fragment function's own parameter slots, before it gets a name. */
export interface Guard {
  slot: ArgSlot;
  use: ArgUse;
  label: string;
  /** The slot's defaults; `undefined` once two reads disagree on them. */
  defaults: SlotDefaults | undefined;
  /** A guard on an ambient value (see `ambientOf`) rather than on a slot. */
  ambient?: { read: AmbientValueRead; node: Ast.Node; positive: boolean } | undefined;
}

/** Why an expression reads a context the compiler cannot name (TACTIQL1136). */
export interface AmbientFail {
  node: Ast.Node;
  message: string;
}

/** An ambient value (see `ModuleAnalysis.ambientOf`): how an operation computes it. */
export interface AmbientValueRead {
  template: readonly (string | number)[];
  bindings: AmbientBinding[];
  contexts: string[];
  contextKeys: string[];
  /** The live queries it reads a signal of (see `AmbientValue.lives`). */
  lives: AmbientLive[];
}

export type AmbientRead = AmbientValueRead | { fail: AmbientFail };

/** One element of an object passed as props, as far as fragment arguments go. */
export type PropertyEntry =
  | { kind: 'property'; name: string; value: Ast.Node | undefined }
  /** A computed key that is one of several names: each may be overridden. */
  | { kind: 'computed'; names: readonly string[] }
  /** A spread, or a computed key that can be any name. */
  | { kind: 'spread' };

/** One thing a call or JSX element hands over: an argument, or a property of one. */
export interface Input {
  index: number;
  /** The property of the argument; undefined when it is the whole argument. */
  name: string | undefined;
  expression: Ast.Node;
  /** `{...expression}`: passes whatever properties it has. */
  spread: boolean;
  /** Inside a list or object written in an argument (`schedule([{ run: show }])`): the way to it from the argument or property (`*`: an element). */
  nested?: readonly string[];
  /**
   * A member of a spread handed to code out of sight (`<DataGrid {...props} />`, `rows` of `props`), for `libraryKeys`:
   * what it resolves to and its type. `expression` is the spread's.
   */
  held?: { targets: readonly Target[]; type: Sync.Type; text: string };
}

/**
 * What schema data is kept in across renders (see `groupKept`): a state hook's value
 * (`useState`, with its setter when it has one) or a store (`useStore = create(...)`); or
 * a class component, whose `this.props` the compiler does not follow.
 */
export interface KeptHolder {
  key: string;
  kind: 'state' | 'store' | 'class' | 'callback';
  name: string;
  hook?: string;
  setter?: string | undefined;
  /** The state hook's call; the library call a callback is handed to. */
  call?: Ast.CallExpression;
  /** The callback handed to a library. */
  fn?: Ast.ArrowFunction | Ast.FunctionExpression;
  /** The store's declaration. */
  store?: Ast.Node;
  list?: boolean;
  /** State that pages are appended to, one after another (see `accumulates`). */
  pages?: boolean;
}

/**
 * Whether code may throw (see `bodyMayThrow`): `low` is the index of the walk still going on it took not to
 * throw (a cycle), Infinity when the answer is final.
 */
export interface Throwing {
  readonly throws: boolean;
  readonly low: number;
}

/** How far the uses of a reference may narrow its type: see `narrowingOf`. */
export type Narrowing = 'none' | 'calls' | 'any';

/** The writes of a member name onto values of one type, in any module (see `AnalysisHost.writesByType`). */
export interface WritesOfType {
  readonly values: readonly Ast.Node[];
  readonly loose: readonly Ast.Node[];
}

/** What a callee names (see `calleeTarget`). */
export interface CalleeTarget {
  /** The node its symbol is looked up at: the identifier, the property name or the key. */
  name: Ast.Node;
  text: string;
  receiver?: Ast.Node | undefined;
  symbol?: Sync.Symbol | undefined;
}

/** A path a form takes, written out (`register('author.name')`): its steps, and where it is written. */
export interface FormKey {
  path: string[];
  at: Ast.Node;
}

/** How a form a package makes of schema data is used in this module (see `formUses`). */
export interface FormUses {
  /**
   * The data given to it: where it is made (`defaultValues: todo`) and to its methods (`reset(todo)`), each at the path of
   * the form a method gives it beside (`setValue('author', todo.author)`).
   */
  data: { node: Ast.Node; prefix: string[] }[];
  /** The paths written out where it takes one. */
  keys: FormKey[];
  /** Values given where it takes a path, known only when the program runs. */
  runtime: Ast.Node[];
  /** The first place it, or its values, go where the compiler does not follow them, as a message says it. */
  leaves: { at: Ast.Node; where: string } | undefined;
  /** Data a function of its options gives it (`defaultValues: async () => todo`). */
  returned: Ast.Node[];
}

export interface SinkContext {
  node: CallLike;
  /** The function the call runs, when the compiler can see it. */
  fn: FnNode | undefined;
  entry: Entry | undefined;
}
