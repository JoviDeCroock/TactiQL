import { createHash } from 'node:crypto';
import { basename, dirname, relative } from 'node:path';
import {
  getNamedType,
  getNullableType,
  isCompositeType,
  isEnumType,
  isInputObjectType,
  isListType,
  isNonNullType,
  isScalarType,
  print,
  valueToLiteral,
  type GraphQLArgument,
  type GraphQLField,
  type GraphQLInputType,
} from 'graphql';
import type { Ast, Backend, Sync } from './backend.ts';
import { CONNECT, DEFINE_QUERY, ERRORS_OF, IS_STALE, LIVE, REFETCH, START_MUTATION, START_PAGES, START_QUERY, START_SUBSCRIPTION, USE_ACTION } from './codegen.ts';
import { codes, enrich, type Diagnostic, type RelatedLocation, type Severity } from './diagnostics.ts';
import type { ExecutorKind, PropertyNames, TypeFacts } from './facts.ts';
import { listOptions, optimisticShape, readOptions, type ListOptionsHost, type OptimisticHost } from './optimistic.ts';
import {
  artifactBinding,
  createSelectionSet,
  mergeCondition,
  passedValueKey,
  atomicText,
  computedKey,
  defaultsKey,
  slotKey,
  walkSelectionSets,
  type Argument,
  type ArgSlot,
  type ArgUse,
  type ArgValue,
  type ComputedArgument,
  type Condition,
  type FragmentIR,
  type JsLiteral,
  type OperationIR,
  type PassedValue,
  type PassedValues,
  type RootIR,
  type SelectionSet,
  type SlotDefault,
  type SlotDefaults,
  type VariableDef,
  type AmbientBinding,
  type AmbientLive,
  type AmbientSource,
  type ProviderSite,
  type AmbientPlace,
  type AmbientWrite,
  ambientBindingKey,
  ambientKey,
} from './ir.ts';
import { literalToValue, placeholderFor, truthy } from './literal.ts';
import { printArguments } from './print.ts';
import { refetchProblem, type SchemaModel } from './schema.ts';

export type FnNode =
  | Ast.FunctionDeclaration
  | Ast.FunctionExpression
  | Ast.ArrowFunction
  | Ast.MethodDeclaration;

type CallLike = Ast.CallExpression | Ast.NewExpression | Ast.JsxSelfClosingElement | Ast.JsxOpeningElement;

/** A place in a function's parameters that receives schema data, i.e. a fragment. */
export interface Slot {
  /** Parameter index. */
  index: number;
  /** Property path inside the parameter; empty when the parameter itself is the data. */
  path: readonly string[];
  fragment: string;
  on: string;
}

/** A function that owns fragments: callers spread them where they pass data in. */
export interface Entry {
  file: string;
  name: string;
  slots: readonly Slot[];
}

export interface Edit {
  start: number;
  end: number;
  text: string;
}

/**
 * The names compiled code introduces, before `ModuleAnalysis.binding` makes them unique
 * in the module: the runtime's `verifyArguments` in development builds, and the
 * variable that holds the receiver of a checked read (see `verifyEdit`).
 */
const VERIFY_BINDING = '$nogqlVerify';
const RECEIVER_BINDING = '$nogqlReceiver';

/**
 * A field read with arguments whose values are hoisted into variables. In development
 * builds its compiled read evaluates them again where the source wrote them, and the
 * runtime compares them with what the operation was started with (`verifyArguments`).
 */
interface CheckedRead {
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
  /** Pairs of a path into the argument object (`filter.status`) and the variable sent for it. */
  readonly paths: readonly string[];
}

/** The response keys from `root` down to `set` (inline fragments add none); undefined when `set` is not under it. */
function responsePath(root: SelectionSet, set: SelectionSet): string[] | undefined {
  if (root === set) return [];
  for (const inline of root.inline.values()) {
    const found = responsePath(inline, set);
    if (found) return found;
  }
  for (const field of root.fields.values()) {
    const found = field.set && responsePath(field.set, set);
    if (found) return [field.key, ...found];
  }
  return undefined;
}

/** Each variable in printed arguments, with the path to its value in the argument object. */
function variablePaths(args: readonly Argument[]): string[] {
  const out: string[] = [];
  const visit = (value: ArgValue, path: string): void => {
    if (value.kind === 'variable') out.push(path, value.name);
    else if (value.kind === 'list') value.items.forEach((item, index) => visit(item, `${path}.${index}`));
    else if (value.kind === 'object') for (const field of value.fields) visit(field.value, `${path}.${field.name}`);
  };
  for (const arg of args) visit(arg.value, arg.name);
  return out;
}

export interface AnalysisHost {
  readonly backend: Backend;
  readonly checker: Sync.Checker;
  readonly schema: SchemaModel;
  readonly facts: TypeFacts;
  /** Canonical path key of the generated schema module. */
  readonly generatedPath: string;
  /** Fragment entry of a function declared anywhere in the project. */
  entryFor(fn: FnNode): Entry | undefined;
  /** What a function declared anywhere in the project returns, computed in its own module. */
  summaryFor(fn: FnNode): readonly Returned[];
  /** A second location for a diagnostic, with its line and column. */
  locate(file: string, start: number, end: number, message: string): RelatedLocation;
  /** The consumer fragments of every direct call of a function, across the project (see `consumerBase`). */
  consumersOf(fn: FnNode): readonly Consumer[];
  /** The reader fragments of a context across the project (see `ModuleAnalysis.contextReadersOf`). */
  contextReadersOf(declaration: Ast.VariableDeclaration): readonly Consumer[];
  /** The modules that provide a context (see `ModuleAnalysis.providesContext`). */
  contextProvidersOf(declaration: Ast.VariableDeclaration): readonly string[];
  /** The `signals` config: `api.live()` is available. */
  readonly signals: boolean;
  /** The live query a module-level `const` of any module holds (see `ModuleAnalysis.liveOf`). */
  liveOf(declaration: Ast.VariableDeclaration): LiveQuery | undefined;
  /** The function of a module-level `computed()` of any module that returns schema data (see `ModuleAnalysis.computedOf`). */
  computedOf(declaration: Ast.VariableDeclaration): FnNode | undefined;
  /** What a function declared anywhere in the project writes, by property name (see `FieldWrites`). */
  fieldWritesFor(fn: FnNode): FieldWrites;
  /** Whether running a function declared anywhere in the project may call code out of sight (see `ModuleAnalysis.runsOpaque`). */
  opaqueFor(fn: FnNode, depth: number): OpaqueRun;
  /** Runs checker requests (their `.gen` forms) in one round trip. */
  batch<T>(requests: readonly Generator<unknown, T, any>[]): T[];
  /**
   * The functions project code passes for a function-typed parameter of `fn` (at
   * `index`, then `path` into it), followed through components that pass it on.
   */
  bindersOf(fn: FnNode, index: number, path: readonly string[]): Binders;
  /**
   * Where any module of the project may change what a `const` list or object holds (see
   * `ModuleAnalysis.writesList`), searched in the modules that can name it; undefined when none does.
   */
  listWriter(variable: Ast.VariableDeclaration): Ast.Node | undefined;
  /** `file:line:column` of a node anywhere in the project, for messages. */
  position(node: Ast.Node): string;
  /** The fields that find an object of a type on screen, for optimistic values. */
  identityOf(type: string): readonly string[];
  /** The key fields printing adds to every selection set of a type (`keyFields` in the config). */
  keyFieldsOf(type: string): readonly string[];
  /** The `Query` field the config's `refetch` names for a type, which reads one of it again by its key. */
  refetchFieldOf(type: string): string | undefined;
}

/** The functions callers bind to a callback parameter, as far as the compiler can find them. */
export interface Binders {
  readonly fns: readonly FnNode[];
  /** The chain of components passing the callback on is longer than the compiler follows. */
  readonly overflow: boolean;
  /** Something passed for it that may be a function the compiler does not find (see `Passed`). */
  readonly unknown?: Ast.Node | undefined;
}

/**
 * What is passed for a callback parameter at one call: functions, and parameters of the
 * caller passed on. `unknown`: a value passed that may be another function, which the
 * compiler does not find.
 */
export interface Passed {
  fns: FnNode[];
  params: { fn: FnNode; index: number; path: readonly string[] }[];
  unknown?: Ast.Node | undefined;
}

/** What a property of an object may hold (see `ModuleAnalysis.propertyValues`). */
interface PropertyValues {
  values: Ast.Node[];
  params: ParamPath[];
  unknown: Ast.Node | undefined;
  definite: boolean;
}

/** A direct call of a function that returns data of its own query, in another module or this one. */
export interface Consumer {
  readonly file: string;
  /** Name of the caller's consumer fragments, before the member path (see `consumerName`). */
  readonly base: string;
}

/** A field read on the way from a parameter's data down to what a function returns. */
export interface ReturnStep {
  readonly name: string;
  readonly key: string;
  /** Constants only: arguments that depend on the function's parameters make it opaque. */
  readonly args: readonly Argument[];
  /** Concrete types the field is read on, narrowed by `__typename` checks. */
  readonly on: readonly string[];
}

/**
 * Where schema data a function returns comes from, so that callers can read from
 * their own data: one of its parameter slots some fields down (`return todo.author`),
 * an object of such things (`return { todos, viewer }`), or somewhere callers cannot
 * follow.
 */
export type Returned =
  | { readonly kind: 'slot'; readonly index: number; readonly path: readonly string[]; readonly steps: readonly ReturnStep[] }
  /** An object literal, or a list of them (`todos.map((todo) => ({ todo }))`) read like the pages of a feed. */
  | { readonly kind: 'object'; readonly members: ReadonlyMap<string, readonly Returned[]>; readonly list?: true | undefined }
  /**
   * Data of the function's own operation (a query, a mutation, a subscription): each
   * caller reads it through a consumer fragment.
   */
  | {
      readonly kind: 'query';
      readonly on: string;
      /** The whole of what `startQuery(definition, arg)` returned, which `refetch()` takes. */
      readonly whole?: true | undefined;
    }
  /** A function it makes (`return (text) => mutation.addTodo({ text })`): what calling it returns. */
  | { readonly kind: 'function'; readonly returns: readonly Returned[] }
  | { readonly kind: 'opaque'; readonly why: string; readonly lost?: Lost | undefined };

/**
 * Where tracing schema data stops: the expression whose value the compiler can no
 * longer follow although what is inside it is traced (`page.slice(0, 3)` in a hook,
 * `sortBy(todos)`), and why, for NOGQL1001 to point at it.
 */
export interface Lost {
  readonly file: string;
  readonly start: number;
  readonly end: number;
  readonly text: string;
  /** A library call, a project function, a cast, a computed key, or a value that comes from elsewhere. */
  readonly cause: 'library' | 'array' | 'function' | 'cast' | 'key' | 'value';
  /** The name of the callee for a call. */
  readonly callee?: string | undefined;
}

/** The member path segment for what a returned function returns when it is called. */
const CALLED = '()';
/** The member path segment for properties a returned object has under keys the compiler cannot name (`{ [key]: todo }`). */
const COMPUTED = '[]';

/** The parameter path segment for any element of a list (`props.columns[i].cell`, `columns.map((column) => column.cell)`). */
export const ELEMENT = '[*]';

/** Which parameters of an array method's callback get an element of the list. */
const ELEMENT_PARAMETERS: Record<string, readonly number[]> = {
  every: [0], filter: [0], find: [0], findIndex: [0], findLast: [0], findLastIndex: [0], flatMap: [0], forEach: [0], map: [0], some: [0],
  sort: [0, 1], toSorted: [0, 1], reduce: [1], reduceRight: [1],
};

/** Methods of a list that make a list of the same elements (or some of them). */
const SAME_ELEMENTS: ReadonlySet<string> = new Set(['filter', 'slice', 'toSorted', 'toReversed', 'sort', 'reverse', 'concat', 'toSpliced']);

/** Methods of a list that return one of its elements. */
const PICKED_ELEMENT: ReadonlySet<string> = new Set(['find', 'findLast', 'at']);

/** A parameter path for messages: `columns[].cell`. */
export const pathText = (path: readonly string[]): string => path.join('.').replaceAll(`.${ELEMENT}`, '[]').replaceAll(ELEMENT, '[]');

/** The consumer fragment of a call for what the callee returns at a member path. */
export const consumerName = (base: string, path: readonly string[]): string =>
  path.length
    ? `${base}_${path.map((segment) => (segment === CALLED ? 'result' : segment === COMPUTED ? 'key' : graphqlName(segment))).join('_')}`
    : base;

/** Where selections made on a value end up. */
interface Target {
  set: SelectionSet;
  root: RootIR;
  /**
   * The value may be one of an earlier render (`useMemo`, `useDeferredValue`): what is
   * read from it is selected whatever the conditions of the read, since it was fetched
   * under the conditions of that render.
   */
  late?: true;
}

interface ParamPath {
  fn: FnNode;
  index: number;
  path: readonly string[];
}

/**
 * What the analyzer knows about an expression: the selection sets its schema data
 * reads from, or that it is (part of) a plain props object of a fragment function.
 */
interface Value {
  targets: readonly Target[];
  param?: ParamPath | undefined;
  /** Why there are no targets although the expression carries schema data, for the error. */
  why?: string | undefined;
  /** Where it was lost, when that is somewhere else (inside a function it calls). */
  lost?: Lost | undefined;
  /** A plain object literal: what each property is written as. */
  members?: ReadonlyMap<string, readonly Ast.Node[]> | undefined;
  /** Properties not in `members` may come from a spread the compiler cannot follow. */
  open?: boolean | undefined;
  /**
   * Properties of an object literal under a computed key whose name the compiler cannot
   * tell (`{ [key]: todo }` with `key: \`item-${number}\``): what they are written as,
   * by their key. Any property not in `members` may be one of them.
   */
  computed?: readonly ComputedMember[] | undefined;
  /** Properties of an object returned by a call, computed when read (see `Returned`). */
  lazy?: ReadonlyMap<string, () => Value> | undefined;
  /** A function returned by a call: what calling it returns (see `Returned`). */
  result?: (() => Value) | undefined;
  /** What a `startPages()` call returns: its `pages` read from this operation. */
  feed?: OperationIR | undefined;
  /** What `startQuery(definition, arg)` returns, which `refetch()` takes. */
  definition?: true | undefined;
  /**
   * What a `startPages()` page function returns, read through `feed.pages`: indexing
   * and array callbacks keep its members (`feed.pages.map((page) => page.list)`).
   */
  page?: true | undefined;
}

/** A module-level `const` holding `api.live(definition, arg)` (see `ModuleAnalysis.liveOf`). */
export interface LiveQuery {
  readonly declaration: Ast.VariableDeclaration;
  /** The const's name. */
  readonly name: string;
  /** The definition's callback. */
  readonly fn: Ast.ArrowFunction | Ast.FunctionExpression;
  /** The definition's name, which its readers' fragments say they read from. */
  readonly definition: string;
}

/** A reference to a live query, or to a module-level `computed()` of another module, and the base name of its reader fragments. */
interface SignalSite {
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

/**
 * A module-level context made with `createContext()` whose value holds schema data: what
 * its readers read is added to the query of every provider (see `contextFragment`).
 */
export interface DataContext {
  readonly declaration: Ast.VariableDeclaration;
  readonly name: string;
  /** Where the value holds schema data, as a summary of what a function returns. */
  readonly shape: readonly Returned[];
}

/** What a callee names (see `ModuleAnalysis.calleeTarget`). */
interface CalleeTarget {
  /** The node its symbol is looked up at: the identifier, the property name or the key. */
  name: Ast.Node;
  text: string;
  receiver?: Ast.Node | undefined;
  symbol?: Sync.Symbol | undefined;
}

interface ComputedMember {
  /** The key expression; undefined when it is out of this module (a call's result), so it may name anything. */
  key?: Ast.Node | undefined;
  get: () => Value;
}

/**
 * Where a callback's parameters get their data from, or why they cannot be traced, or
 * that a project function calls it (`bound`): then its parameters are fragments, spread
 * where that function calls it.
 */
type Callback =
  | { readonly sources: readonly Ast.Node[]; readonly why?: undefined; readonly bound?: undefined }
  | { readonly sources?: undefined; readonly why: string; readonly bound?: undefined }
  | { readonly sources?: undefined; readonly why?: undefined; readonly bound: BoundSite };

/** Where a function literal is handed to a project function that calls it. */
interface BoundSite {
  /** The function it is handed to. */
  callee: FnNode;
  node: CallLike;
  index: number;
  path: readonly string[];
}

/** A way a binding is written after its declaration, as far as the compiler can follow it. */
type Write =
  | { kind: 'value'; node: Ast.Node }
  | { kind: 'element'; source: Ast.Node }
  | { kind: 'member'; source: Ast.Node; name: string; at: Ast.Node }
  | { kind: 'opaque'; node: Ast.Node }
  /** Arithmetic, `++`, `for (key in ...)`: no schema data, but the binding changes. */
  | { kind: 'other'; node: Ast.Node };

/**
 * What a function writes, as its callers see it: the property names it writes on objects
 * it did not make itself, and which object each is, as far as a caller can tell (see
 * `ModuleAnalysis.fieldWrites`). Computed in the function's own module.
 */
export interface FieldWrites {
  readonly writes: readonly FieldWrite[];
  /** Parameters (and paths into them) the function calls before it returns: callbacks it runs right away. */
  readonly callsNow: readonly { readonly index: number; readonly path: readonly string[] }[];
  /** Functions still being summarized whose unfinished summary this one used: it is not kept. */
  readonly pending?: ReadonlySet<string>;
}

export interface FieldWrite {
  readonly names: PropertyNames;
  /**
   * The object written: under a parameter (`rest`: any argument from `param` on), under
   * `this`, or undefined for an object the caller cannot name. `'*'` in a path is an
   * element or property the function does not name.
   */
  readonly target?:
    | { readonly param: number; readonly path: readonly string[]; readonly rest?: true }
    | { readonly self: readonly string[] }
    | { readonly binding: string; readonly path: readonly string[] };
  /** May happen after the function returns: in a function it makes, after it first suspends, or in a generator. */
  readonly later?: true;
  /** The write as written, with where it is (`o.n++` at writes.ts:26), for messages. */
  readonly text: string;
  /** Assumed while the function's own summary is computed (recursion), not seen. */
  readonly assumed?: true;
}

/**
 * A write some code makes, as the write rule sees it: the names written and the object
 * written to, where the code can name it (see `fieldSitesIn`).
 */
interface FieldSite {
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

/**
 * Where a value is, as far as the compiler can tell with certainty: a declaration (a
 * parameter, a binding, `this` of a function) and the path of property names below it
 * (`*`: one it cannot name). Two expressions with the same place reach the same object.
 */
interface Place {
  readonly root: string;
  readonly path: readonly string[];
}

/**
 * Whether running a function may call code the compiler cannot see into (see
 * `ModuleAnalysis.runsOpaque`). `pending`: functions still being answered, or the depth
 * limit, whose unfinished answer this one used: it is not kept.
 */
export interface OpaqueRun {
  readonly opaque: boolean;
  readonly pending?: ReadonlySet<string>;
  /**
   * The parameters whose objects the function (or what it calls) hands to a library
   * function, which may change them: its callers check what they pass there against what
   * a guard reads, as they check a library call of their own (see `followedOpaque`).
   */
  readonly handed?: ReadonlySet<number>;
}

/**
 * Where code may run between the start of a query and a read: a call, `new`, a tagged
 * template, an iteration, a getter or setter, or code the language runs without a call
 * written (see `ModuleAnalysis.implicitRun`): a coercion, `await`, `instanceof`, a decorator,
 * `using`.
 */
type WindowCall = Ast.Node;

/** How deep `runsOpaque` follows callees: further, a call counts as one it cannot see into. */
const OPAQUE_DEPTH = 12;

/** Which question a write is asked about a hoisted value (see `writtenAfter`). */
type WriteRule = 'argument' | 'guard';

/** A write found to reach what a hoisted value reads (see `writtenAfter`). */
interface StaleWrite {
  readonly reference: Ast.Node;
  readonly site: FieldSite;
  /** The name written that the read depends on (`*`: one the compiler cannot name). */
  readonly name: string;
  /** What the write changes, when it is not `reference`: a signal a computed read there is computed from. */
  readonly through?: Ast.Node | undefined;
}

/** What makes an object provably another than what a read reaches (see `differs`). */
interface DiffersContext {
  /** Declarations the read starts from, and the `const`s they are other names for: never another object. */
  readonly roots: ReadonlySet<string>;
  /** Where the write happens. */
  readonly at: Ast.Node;
  /** The function whose start the read value was taken at, and where: what it makes after that is new. */
  readonly boundary?: Ast.Node;
  readonly start?: number;
}

/** A property name that is an element of a list. */
const INDEX_NAME = /^(?:0|[1-9]\d*)$/;
const NO_NAMES: PropertyNames = { names: new Set() };
const ANY_NAMES: PropertyNames = { names: new Set(), any: true };
/** What changing a list's elements writes: any element, and its length. */
const LIST_NAMES: PropertyNames = { names: new Set(['length']), index: true };
const NO_ROOTS: ReadonlySet<string> = new Set();
/** Methods of built-in lists that return a new list (`with` and `map` are followed further, see `copyOf`). */
const LIST_COPIES = new Set(['filter', 'slice', 'concat', 'flat', 'flatMap', 'toSorted', 'toReversed', 'toSpliced', 'keys', 'values', 'entries']);
/** `Object.<name>(x)` that returns a new object or list. */
const OBJECT_COPIES = new Set(['values', 'keys', 'fromEntries', 'getOwnPropertyNames', 'getOwnPropertyDescriptors', 'groupBy', 'create']);
/** `Object.<name>(x, ...)` that returns `x`. */
const RETURNS_TARGET = new Set(['assign', 'seal', 'freeze', 'preventExtensions', 'defineProperty', 'defineProperties', 'setPrototypeOf']);
/** Built-in methods that return the object they are called on. */
const RETURNS_RECEIVER = new Set(['sort', 'reverse', 'fill', 'copyWithin', 'set', 'add']);
/** Methods of `Map` and `Set` that change what `size` reads. */
const COLLECTION_MUTATORS = new Set(['set', 'add', 'delete', 'clear']);
/** Methods that put values into a list or collection (see `withFills`). */
const FILLERS = new Set(['push', 'unshift', 'splice', 'set', 'add']);
/** How many components or functions a callback may be passed on through before it is called. */
export const MAX_CALLBACK_HOPS = 8;

/** Calls that change their first argument. */
const OBJECT_MUTATORS = new Set(['assign', 'defineProperty', 'defineProperties', 'setPrototypeOf']);
const REFLECT_MUTATORS = new Set(['set', 'defineProperty', 'deleteProperty', 'setPrototypeOf']);
/** Array methods that change the array they are called on. */
/** Methods a conversion to a primitive may run. */
const COERCION_METHODS = new Set(['valueOf', 'toString', 'toJSON', 'toLocaleString']);
/** Built-ins that iterate their first argument (see `ModuleAnalysis.builtinLeaves`). */
const ITERATING_BUILTINS = new Set([
  'Array.from', 'Array.fromAsync', 'Object.fromEntries', 'Object.groupBy', 'Map.groupBy', 'Set', 'Map', 'WeakSet', 'WeakMap',
  'Promise.all', 'Promise.allSettled', 'Promise.race', 'Promise.any', 'Iterator.from',
]);
/** Built-ins that convert their arguments to primitives (and `Math.*`). */
const COERCING_BUILTINS = new Set([
  'String', 'Number', 'BigInt', 'Symbol', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'Date', 'Date.UTC', 'JSON.stringify',
  'encodeURIComponent', 'encodeURI', 'decodeURIComponent', 'decodeURI', 'Number.parseInt', 'Number.parseFloat', 'String.raw',
]);
const ARRAY_MUTATORS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin']);
/** Array methods whose result is elements of the list they are called on, or a list of them. */
/** The generated module's exports compiled code imports differently (see `importEdits`). */
const WATCHED_IMPORTS = new Set([DEFINE_QUERY, CONNECT]);
const ELEMENT_KEEPERS = new Set(['filter', 'slice', 'toSorted', 'toReversed', 'sort', 'reverse', 'find', 'findLast', 'at']);
/** Array methods that call the function they are passed right away, with the elements. */
const ARRAY_CALLBACKS = new Set([
  'every', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex', 'flatMap', 'forEach', 'map', 'reduce', 'reduceRight', 'some', 'sort', 'toSorted',
]);

/** A guard hoisted to where the query starts: `x` (positive), `!x`, or `x == null` (nullish, for `x ?? ...`). */
interface HoistedGuard {
  expression: Ast.Node;
  positive: boolean;
  nullish?: true;
}

interface OperationMeta {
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
}

/**
 * The two functions of a `startPages()` call. Each page is one run of the operation:
 * `page` reads it from the query root, given the page parameter, and the variables
 * are computed per page from that parameter and the values `page` captures.
 */
/** What an ad-hoc query's read is handed of a name its callback captures: the name, and what it is evaluated as at the call. */
interface Capture {
  name: string;
  value: string;
}

interface PagesMeta {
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
  /** Set for `startPages(source, page, next)`: the first page comes with the query `source` is read from. */
  nested?: NestedMeta | undefined;
}

/**
 * A feed whose first page comes with its parent: the page function is compiled into the
 * selection of `source` where the function reads it, with the page parameter at its
 * default, and into the pages operation under a refetch path to the entity.
 */
interface NestedMeta {
  /** The schema data the page function's first parameter is, as passed. */
  source: Ast.Expression;
  /** The options' `refetchFrom`, a function literal from the query root to the entity. */
  refetchFrom: Ast.ArrowFunction | Ast.FunctionExpression | undefined;
  /** The refetch path once built (see `nestedPath`); null when there is none, which is reported. */
  path?: NestedPath | null;
}

/** How the pages operation of a nested feed reaches the entity its pages are read from. */
interface NestedPath {
  /** The selection the page function's first parameter reads in the pages operation. */
  entity: SelectionSet;
  /** Response keys from the root to the entity, the entity's key fields, its type and the path kind. */
  path: readonly string[];
  keys: readonly string[];
  type: string;
  /** `root`, `node`, `refetchFrom` or `config:<field>`. */
  via: string;
}

/** How a call runs a definition (see `ModuleAnalysis.definitionUse`). */
interface DefinitionUse {
  /** `startQuery(def, arg)`, `api.fetch(def, arg)`, `api.watch(def, arg, listener)`, `api.preload(def, arg)`, `api.live(def, arg)`. */
  kind: 'start' | 'fetch' | 'watch' | 'preload' | 'live';
  /** The definition as passed. */
  arg: Ast.Node;
  /** The definition's callback, when the compiler can tell which definition it is. */
  fn: (Ast.ArrowFunction | Ast.FunctionExpression) | undefined;
}

/** A call of a field on a generated `$Mutation` / `$Subscription` executor. */
interface ExecutorCall {
  kind: ExecutorKind;
  field: GraphQLField<unknown, unknown>;
  receiver: Ast.Node;
}

interface ExecutorMeta extends ExecutorCall {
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
interface Guard {
  slot: ArgSlot;
  use: ArgUse;
  label: string;
  /** The slot's defaults; `undefined` once two reads disagree on them. */
  defaults: SlotDefaults | undefined;
  /** A guard on an ambient value (see `ambientOf`) rather than on a slot. */
  ambient?: { read: AmbientValueRead; node: Ast.Node; positive: boolean } | undefined;
}

/** Why an expression reads a context the compiler cannot name (NOGQL1136). */
interface AmbientFail {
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

/** Adjacent text parts of a template, joined. */
function joinParts(parts: readonly (string | number)[]): (string | number)[] {
  const out: (string | number)[] = [];
  for (const part of parts) {
    if (typeof part === 'string' && typeof out.at(-1) === 'string') out[out.length - 1] += part;
    else out.push(part);
  }
  return out;
}

/** Where the fields of one read ended up, or which hop could not be followed: for `nogql why`. */
/**
 * Data made in the code (a test fixture) passed where a fragment is expected: it selects
 * nothing. A plain object cannot answer the compiled read of a field with arguments
 * (`todo.comments_253c1bf9`); `mock()` can. The compiler checks the fragment once linked.
 */
export interface FixtureSite {
  start: number;
  end: number;
  /** The fragment of the parameter it is passed to, and the module that defines it. */
  fragment: string;
  file: string;
  /** The schema type it stands for. */
  on: string;
  /** The component or function it is passed to. */
  callee: string;
  /** Made by `mock()`, which answers such reads. */
  mock: boolean;
}

/** What an argument expression becomes (`nogql why` on it): a variable of an operation, or a literal. */
export interface ArgumentSite {
  start: number;
  end: number;
  root: { kind: 'operation' | 'fragment'; name: string };
  /** Where it is written: the argument, then the input fields down to it (`filter.done`). */
  argument: string;
  /** The variable it is sent as, and the expression computing it where the query starts. */
  variable?: { name: string; type: string; expr: string };
  /** The literal it is printed as, when it is a constant. */
  literal?: string;
  /**
   * A value of a fragment that every operation computes for itself where its query starts
   * (a module-level const or signal, a context): the fragment's variable and the expression.
   */
  ambient?: { name: string; type: string; expr: string };
}

export interface ReadProvenance {
  /** Range of the read: a property access or a destructured binding. */
  start: number;
  end: number;
  /** Start of the name the read is written with (`name` in `user.name`). */
  at: number;
  /** End of the argument list when the read is called (`avatar({ size: 48 })`): positions in it mean this read. */
  callEnd: number | undefined;
  /** The field read here; undefined when the expression only hands data to a structural type. */
  field: string | undefined;
  /**
   * Each selection set a field was added to, under which response key. `structural`
   * lands are fields a structural type the data is passed to selects, not the read itself.
   */
  lands: { root: RootIR; set: SelectionSet; key: string; field: string; structural?: boolean }[];
  /** The expression whose source the compiler lost, when the read is untraceable. */
  untraced?: {
    start: number;
    end: number;
    text: string;
    /** Where the compiler lost the data, when that is an expression inside or before it (see `Lost`). */
    lost?: { file: string; start: number; end: number; text: string };
  } | undefined;
}

/**
 * A field a structural type selects where schema data is passed to it, keyed by the
 * declarations of the type's property: `why` inside the callee, where the read is
 * of a plain object type, finds the call sites through them.
 */
export interface StructuralSelection {
  /** `path:index` of each declaration of the property (see `declarationKeys`). */
  declarations: readonly string[];
  /** The expression passed: the call site. */
  start: number;
  end: number;
  field: string;
  root: RootIR;
  set: SelectionSet;
  key: string;
}

/** One element of an object passed as props, as far as fragment arguments go. */
type PropertyEntry =
  | { kind: 'property'; name: string; value: Ast.Node | undefined }
  /** A computed key that is one of several names: each may be overridden. */
  | { kind: 'computed'; names: readonly string[] }
  /** A spread, or a computed key that can be any name. */
  | { kind: 'spread' };

const NO_DEFAULT: SlotDefault = Object.freeze({ kind: 'none' });

/** One thing a call or JSX element hands over: an argument, or a property of one. */
interface Input {
  index: number;
  /** The property of the argument; undefined when it is the whole argument. */
  name: string | undefined;
  expression: Ast.Node;
  /** `{...expression}`: passes whatever properties it has. */
  spread: boolean;
}

interface SinkContext {
  node: CallLike;
  /** The function the call runs, when the compiler can see it. */
  fn: FnNode | undefined;
  entry: Entry | undefined;
}

const EMPTY: Value = Object.freeze({ targets: Object.freeze([]) as readonly Target[] });

/** Library hooks whose result is computed from the current render: they pass data through. */
const RENDER_HOOKS = new Set(['useMemo', 'useCallback', 'useDeferredValue']);

/** Hooks and functions whose callback runs after rendering, never while it runs. */
const EFFECT_HOOKS = new Set(['useEffect', 'useLayoutEffect', 'useInsertionEffect', 'useSignalEffect', 'effect']);

/** The classes and interfaces of `@preact/signals-core` whose `value` and `peek()` read a signal. */
const SIGNAL_TYPES = new Set(['Signal', 'ReadonlySignal', 'Computed']);
const SIGNAL_MODULE = /^@preact\/signals(?:-core|-react)?$/;
const SIGNAL_PATH = /\/@preact\/signals(?:-core|-react)?\//;

/** Where `mock()` for tests comes from (see `isMock`). */
const MOCK_MODULE = /^@nogql\/runtime\/testing$/;
const MOCK_PATH = /\/(?:@nogql\/runtime|packages\/runtime)\/(?:dist|src)\/testing\.(?:d\.)?ts$/;

/** `why` of a value whose error was reported where it comes from; reads stay quiet. */
const REPORTED = 'reported';
/** Argument names that cannot name a variable. */
const RESERVED = new Set(['break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'new', 'null', 'return', 'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield', 'let', 'static', 'await']);
/** The page parameter in the function compiled code passes to compute a page's variables. */
const PAGE_PARAM = '$nogql_param';

/** What a value that is still being resolved contributes to itself: nothing. */
const CYCLE: Value = Object.freeze({ targets: EMPTY.targets });

const NOTHING_PASSED: PassedValues = Object.freeze({
  values: new Map(),
  literal: new Set<number>(),
  open: new Set<number>(),
  restFrom: undefined,
});

/** Nothing is known about what is passed: a function handed over by reference. */
const UNKNOWN_PASSED: PassedValues = Object.freeze({ ...NOTHING_PASSED, restFrom: 0 });

/** Declarations in libraries and declaration files: code the compiler cannot see into. */
const isExternalPath = (path: string): boolean => path.includes('/node_modules/') || /\.d\.[cm]?ts$/.test(path);

const variableIn = (value: ArgValue): boolean =>
  value.kind === 'variable' ||
  (value.kind === 'list' && value.items.some(variableIn)) ||
  (value.kind === 'object' && value.fields.some(dependsOnVariable));

/** Whether an argument's value depends on a variable (a fragment argument, in a fragment). */
const dependsOnVariable = (argument: Argument): boolean => variableIn(argument.value);

/** A thunk that computes its value once. */
function memo<T>(get: () => T): () => T {
  let done = false;
  let value: T;
  return () => {
    if (!done) {
      value = get();
      done = true;
    }
    return value;
  };
}

/**
 * Identity of a node across the program. An analysis also looks at nodes of other
 * modules (declarations it follows), and nodes of two files can share a span.
 */
const fileIds = new Map<string, number>();
/** By source file object: reading `fileName` decodes it from the file's buffer each time. */
const fileIdOf = new WeakMap<Ast.SourceFile, number>();
const fileIdOfNode = (node: Ast.Node): number => {
  const file = node.getSourceFile();
  let id = fileIdOf.get(file);
  if (id === undefined) {
    const name = file.fileName;
    id = fileIds.get(name);
    if (id === undefined) fileIds.set(name, (id = fileIds.size));
    fileIdOf.set(file, id);
  }
  return id;
};
const keyOf = (node: Ast.Node): string => `${fileIdOfNode(node)}:${node.pos}:${node.end}:${node.kind}`;

/** Identities of a symbol's declarations, comparable between modules of one program. */
const declarationKeys = (symbol: Sync.Symbol): string[] =>
  symbol.declarations.map((declaration) => `${declaration.path}:${declaration.index}`);

/** The same node: nodes of two files can share a span. */
export const same = (a: Ast.Node | undefined, b: Ast.Node | undefined): boolean =>
  !!a && !!b && a.pos === b.pos && a.end === b.end && a.kind === b.kind && fileIdOfNode(a) === fileIdOfNode(b);

const within = (node: Ast.Node, container: Ast.Node): boolean =>
  node.pos >= container.pos && node.end <= container.end;

const constant = (text: string): ArgValue => ({ kind: 'constant', text });

const shortHash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 8);

/** Whether a field argument may be left out: nullable, or with a default. */
const isOptionalArgument = (arg: GraphQLArgument): boolean => !isNonNullType(arg.type) || arg.default !== undefined;

/** A non-null field whose arguments are all optional, read as a property: the field with no arguments (see codegen's `$Field`). */
const readableWithout = (field: GraphQLField<unknown, unknown>): boolean => isNonNullType(field.type) && field.args.every(isOptionalArgument);

/** A field argument's schema default, printed as GraphQL. */
function printDefault(arg: GraphQLArgument): string | undefined {
  if (arg.default?.literal) return print(arg.default.literal);
  const literal = arg.default && arg.default.value !== undefined ? valueToLiteral(arg.default.value, arg.type) : undefined;
  return literal && print(literal);
}

const graphqlName = (text: string): string => {
  const name = text.replace(/[^A-Za-z0-9_]/g, '_');
  return /^[0-9]/.test(name) ? `_${name}` : name;
};

/** Canonical text of what a spread passes; empty when it passes nothing of note. */
function passedKey(passed: PassedValues): string {
  if (!passed.values.size && !passed.open.size && passed.restFrom === undefined) return '';
  const values = [...passed.values]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => [key, value.kind === 'unknown' ? '?' : value]);
  return JSON.stringify([values, [...passed.open].sort(), passed.restFrom ?? null]);
}

function dedupeTargets(targets: readonly Target[]): readonly Target[] {
  if (targets.length < 2) return targets;
  // A late target wins over another one on the same selection: it drops conditions.
  const seen = new Map<SelectionSet, Target>();
  for (const target of targets) if (!seen.get(target.set)?.late) seen.set(target.set, target);
  return seen.size === targets.length ? targets : [...seen.values()];
}

function lateTargets(targets: readonly Target[]): readonly Target[] {
  return targets.map((target) => (target.late ? target : { ...target, late: true }));
}

/**
 * Leaves out what alternative guards do not decide: `a && b` or `a && !b` is `a`, and
 * `a` or `a && b` is `a`. Branches that read a field on every side then need no
 * `@include` (or a smaller one), so a document only changes when what may be read does.
 * Undefined when one alternative always holds. A guard dropped from `a && !b` keeps the
 * order of the alternative that tests `!b`: what follows it there was safe to evaluate
 * without `b` holding.
 */
function simplifyGuards(alternatives: readonly (readonly string[])[]): readonly (readonly string[])[] | undefined {
  const complement = (a: string, b: string) => (a.startsWith('!!(') && b === a.slice(1)) || (b.startsWith('!!(') && a === b.slice(1));
  let current = [...alternatives];
  for (let changed = true; changed; ) {
    changed = false;
    if (current.some((parts) => !parts.length)) return undefined;
    // `a` or `a && b`: the second adds nothing.
    const kept = current.filter((parts, index) => !current.some((other, at) =>
      at !== index && other.every((part) => parts.includes(part)) && (other.length < parts.length || at < index)));
    if (kept.length !== current.length) {
      current = kept;
      changed = true;
      continue;
    }
    // `a && b` or `a && !b`: `a`.
    for (let i = 0; i < current.length && !changed; i++) {
      for (let j = i + 1; j < current.length && !changed; j++) {
        const [left, right] = [current[i]!, current[j]!];
        if (left.length !== right.length) continue;
        const only = left.filter((part) => !right.includes(part));
        const other = right.filter((part) => !left.includes(part));
        if (only.length !== 1 || other.length !== 1 || !complement(only[0]!, other[0]!)) continue;
        const negative = only[0]!.startsWith('!!(') ? right : left;
        const merged = negative.filter((part) => part !== only[0] && part !== other[0]);
        current = [...current.filter((_, index) => index !== i && index !== j), merged];
        changed = true;
      }
    }
  }
  return current;
}

/** The edits not inside another one; those inside are already part of its text. */
function outermost(edits: readonly Edit[]): Edit[] {
  const inside = (edit: Edit, outer: Edit) =>
    outer !== edit && outer.start <= edit.start && edit.end <= outer.end && outer.end - outer.start > edit.end - edit.start;
  return edits.filter((edit) => !edits.some((outer) => inside(edit, outer)));
}

/** A call on a line that is not a read of schema data, for `nogql why` (see `callsIn`). */
export interface LineCall {
  start: number;
  end: number;
  /** Where its name starts. */
  at: number;
  text: string;
  /** An array method, a function of the project, or code outside it. */
  kind: 'array' | 'function' | 'library';
  /** Whether schema data goes in or comes out. */
  data: boolean;
  /** Whether the compiler follows the schema data it returns. */
  traced: boolean;
  /** What it does with schema data, in a sentence. */
  note: string;
}

/** Why data is lost at an expression (see `Lost`), for NOGQL1001. */
const LOSS_CAUSES: Record<Lost['cause'], (lost: Lost) => string> = {
  library: (lost) => `"${lost.callee}" is code the compiler does not see into, so it cannot tell what it returns`,
  array: (lost) => `".${lost.callee}()" is not an array method the compiler follows`,
  function: (lost) => `"${lost.callee}" returns data the compiler cannot trace back to what it is given or to its own query`,
  cast: () => 'a cast hides where the value comes from',
  key: () => 'the key does not name the property the compiler should follow',
  value: () => 'its value does not come from a query or a parameter the compiler can follow',
};

/** What to do about it. */
const LOSS_HELP: Record<Lost['cause'], (lost: Lost) => string> = {
  library: (lost) =>
    `Read the fields where the data is still traced and hand "${lost.callee}" those values (or a plain object of them), ` +
    'or transform the list with array methods the compiler follows: map, filter, flat, flatMap, slice, at, find, concat, a spread.',
  array: () => 'Use one the compiler follows (map, filter, flat, flatMap, slice, at, find, concat, reduce, a spread), or copy first: [...list].sort(...).',
  function: (lost) =>
    `Fix the error inside "${lost.callee}" (\`nogql check\` lists it), or have it return the data it is given or reads from its own query unchanged.`,
  cast: () => 'Remove the cast and type the value with the generated types (Todo, Query[\'todos\']).',
  key: () => 'Read the property by name, or type the key as the names it can be.',
  value: () => 'Pass the data in as a parameter, or read it from startQuery() where it is used.',
};

/** Module name used to prefix operation and fragment names, Relay style. */
export function moduleNameOf(file: string): string {
  let name = basename(file).replace(/\.[cm]?[jt]sx?$/, '');
  if (name === 'index') name = basename(dirname(file));
  return graphqlName(name.replace(/\..*$/, ''));
}

/** How far the uses of a reference may narrow its type: see `ModuleAnalysis.narrowingOf`. */
type Narrowing = 'none' | 'calls' | 'any';

export class ModuleAnalysis {
  readonly file: string;
  readonly moduleName: string;
  readonly operations: OperationIR[] = [];
  readonly fragments = new Map<string, FragmentIR>();
  /** Rewrites of field-with-arguments calls into reads of their response key; see `rewrites()` for all of them. */
  readonly edits: Edit[] = [];
  /** The handle of each `const` declared with `startQuery(definition, ...)` a helper is called on (see `definitionHelper`). */
  private readonly definitionHandles = new Map<string, string>();
  /** Helper arguments already compiled against a handle. */
  private readonly handledHelpers = new Set<string>();
  readonly diagnostics: Diagnostic[] = [];

  private readonly host: AnalysisHost;
  private readonly sourceFile: Ast.SourceFile;
  private readonly kind: typeof Ast.SyntaxKind;
  private readonly checker: Sync.Checker;
  private readonly schema: SchemaModel;
  private readonly facts: TypeFacts;

  private ran = false;
  private types = new Map<string, Sync.Type>();
  private signatures = new Map<string, Sync.Signature>();
  /** Whether the symbols of all callees were fetched (see `callersOf`). */
  private calleesFetched = false;
  private symbols = new Map<string, Sync.Symbol | null>();
  private values = new Map<string, Value>();
  /** `heldTypenames` by type id: lists and collections of the same types recur in a module. */
  private held = new Map<number, readonly string[]>();
  private resolving = new Set<string>();
  /** Bumped whenever a cycle cuts resolution short; values computed meanwhile are not cached. */
  private cycles = 0;
  private entries = new Map<string, Entry | null>();
  private operationsByCall = new Map<string, OperationIR | null>();
  private definitionUses = new Map<string, DefinitionUse | null>();
  /** Declarations holding a method taken off `connect(client)`, reported as NOGQL1120. */
  private takenMethods = new Set<string>();
  /** What each ad-hoc query's callback captures (see `adhocCaptures`). */
  private captures = new Map<string, Capture[]>();
  /** Schema data handed whole to a place typed `any` or `unknown` (see `checkSerialized`). */
  private serialized: { expression: Ast.Node; targets: readonly Target[] }[] = [];
  private operationMeta = new Map<OperationIR, OperationMeta>();
  /** Variables of mutation/subscription arguments, evaluated where they are written. */
  private inPlace = new Map<VariableDef, Ast.Node>();
  /** The expression a variable was first computed from, where there was one (see `variableOrigin`). */
  private variableNodes = new Map<VariableDef, Ast.Node>();
  private hoistable = new Map<string, boolean>();
  /** `startPages()` calls whose second function's destructured page parameter a variable reads (see `pageParamText`). */
  private nextBound = new Set<PagesMeta>();
  private aliasEdits = new Map<string, Edit>();
  private checkedReads = new Map<string, CheckedRead>();
  /**
   * Reads of fields whose arguments were rejected (NOGQL1002, NOGQL1003): the field is
   * not selected, and what is read from it would only repeat that error as NOGQL1001.
   */
  private rejectedFields = new Set<string>();
  /** Functions of `startPages()` rejected for their shape (NOGQL1063), by node key. */
  private rejectedPages = new Set<string>();
  /** Names the transform introduces, made unique in this module (see `binding`). */
  private bindings = new Map<string, string>();
  /** The source with its Unicode escapes decoded, for `binding`; computed once, when first needed. */
  private decoded: string | undefined;
  /** Whether the last `rewrites(..., true)` holds a receiver in `RECEIVER_BINDING`. */
  private holdsReceiver = false;
  private reported = new Set<string>();
  private functions: FnNode[] = [];
  /** Field reads that name a list for `insert.into` (see `listOptions`): not reads, nothing is selected for them. */
  private notReads = new Set<string>();
  /** Schema data handed to `remove` or `insert` whose key fields the runtime reads: selected where it comes from. */
  private keyReads: Ast.Node[] = [];
  /** Lists `insert.into` names with arguments known at runtime: read as usual, and named by the response key that gives. */
  private keyedReads: { access: Ast.Node; emit: (key: string | undefined, paths: readonly string[] | undefined) => void }[] = [];
  /** The function each fragment belongs to; its non-schema slots are fragment arguments. */
  private fragmentFns = new Map<FragmentIR, FnNode>();
  private guards = new Map<FragmentIR, Map<string, Guard>>();
  private passedCache = new Map<string, PassedValues>();
  /** Whether an object type has properties holding schema data, by type id. */
  private holding = new Map<number, boolean>();
  private setIds = new Map<SelectionSet, number>();
  private selectedExpected = new Set<string>();
  /** Whether a call may throw (see `callMayThrow`), by call. */
  private throwingCalls = new Map<string, boolean>();
  /** The guards each condition `conditionOf` builds tests, in the order they hold. */
  private conjuncts = new Map<string, readonly string[]>();
  /** NOGQL1001 diagnostics by the origin of the data they lost (see `groupUntraced`). */
  private untracedOrigins = new Map<Diagnostic, string>();
  /** The variable name of a guard (`!!(shown.value)` → `shown`), by its text. */
  private guardNames = new Map<string, string>();
  /** Where each guard is written (see `guardPart`), by its text. */
  private guardSites = new Map<string, { start: number; end: number }[]>();
  /** See `binaryOperators`. */
  private computedOperators: ReadonlyMap<number, string> | undefined;
  /** The guards each `@include` variable of an operation or argument of a fragment tests, where they are written (see `guardSourcesOf`). */
  private guardVariables = new Map<RootIR, Map<string, { start: number; end: number }[]>>();
  /** Where each guard of a fragment is written, by its key (see `guardOf`). */
  private fragmentGuardSites = new Map<FragmentIR, Map<string, { start: number; end: number }[]>>();
  /** Field write summaries of this module's functions, and those being computed (see `fieldWrites`). */
  private fieldSummaries = new Map<string, FieldWrites>();
  private fieldComputing = new Set<string>();
  /** Writes by property name in a function or module (see `fieldSitesIn`). */
  private fieldSites = new Map<string, { sites: readonly FieldSite[]; pending: ReadonlySet<string> }>();
  /** Whether a binding's object (`deep`: or anything in it) is only reached through the binding (see `contained`). */
  private containedBindings = new Map<string, boolean>();
  private staleWrites = new Map<string, StaleWrite | null>();
  /** The calls a function makes while it runs, by function (see `callsIn`). */
  private windowCalls = new Map<string, readonly { call: WindowCall; site: Ast.Node }[]>();
  /** Whether a local object never escaped, by declaration (see `neverEscaped`). */
  private escapes = new Map<string, boolean>();
  /** The paths below a local object that are assigned new objects, by declaration (see `neverEscaped`). */
  private replacedPaths = new Map<string, readonly (readonly string[])[]>();
  /** Whether running a function may call code out of sight, and those being answered (see `runsOpaque`). */
  private opaqueRuns = new Map<string, { opaque: boolean; handed: ReadonlySet<number> }>();
  private opaqueComputing = new Set<string>();
  /** Places of expressions, by node and path (see `placeOf`). */
  private places = new Map<string, Place | null>();
  /** Whether a property name (`value`, `peek`) is a member of a signal (see `isSignalMember`). */
  private signalMembers = new Map<string, boolean>();
  /** Declarations `readRoots` found, by key. */
  private rootDeclarations = new Map<string, Ast.Node>();
  private provenance = new Map<string, ReadProvenance>();
  /** Fields selected for structural types this module passes schema data to, for `why`. */
  readonly structural: StructuralSelection[] = [];
  /** Fixtures passed to fragment parameters (see `FixtureSite`). */
  readonly fixtures: FixtureSite[] = [];
  /** Argument expressions of the module and what each becomes, for `nogql why`. */
  readonly argumentSites: ArgumentSite[] = [];
  /** Names this module assigns to anywhere; bindings with other names are never written. */
  private writtenNames: Set<string> | undefined;
  private writes = new Map<string, readonly Write[]>();
  private summaries = new Map<string, readonly Returned[]>();
  /** Data of this module's own queries that functions return, by function and member path. */
  private ownReturns = new Map<string, Map<string, { path: readonly string[]; targets: Target[]; site: Ast.Node }>>();
  /** Consumer fragments: reads of data a called function's query fetches, by the function's name. */
  private consumers = new Map<FragmentIR, string>();
  /** Consumer fragments of what a definition returns. */
  private definitionConsumers = new Set<FragmentIR>();
  /** `ambientOf` by expression. */
  private ambientReads = new Map<string, AmbientRead | undefined>();
  /** Reader fragments of contexts that carry schema data, by the context's name (see `contextFragment`). */
  private contextReaders = new Map<FragmentIR, string>();
  /** Live queries of this module by the key of their declaration (see `liveOf`). */
  private lives = new Map<string, LiveQuery | null>();
  /** Reader fragments of live queries, with the name of the live query. */
  private liveReaders = new Map<FragmentIR, string>();
  /** Reader fragments of live queries and of other modules' computed signals, with the named function they are read in. */
  private signalReaders = new Map<FragmentIR, string | undefined>();
  private signalSiteMap: Map<string, SignalSite> | undefined;
  /** The member path of the context's value each reader fragment reads at, joined. */
  private contextReaderPaths = new Map<FragmentIR, string>();
  /** Contexts that carry schema data, by the key of their declaration (`null`: not one). */
  private dataContexts = new Map<string, DataContext | null>();
  private contextBaseNames: Map<string, string> | undefined;
  /** Functions of this module with no fragments of their own that are the child of `<Ctx.Consumer>` elements, by key. */
  private consumerFunctions: Map<string, Ast.Node[]> | undefined;
  private hookNames: ReadonlySet<string> | undefined;
  /** The imports compiled code adds for ambient values, by binding (see `ambientName`). */
  private ambientImported = new Map<string, { name: string; from: string; specifier: string }>();
  /** Consumer fragments of the whole of what `startQuery(definition, arg)` returned, directly or through hooks. */
  private wholeResults = new Set<FragmentIR>();
  /** Modules whose queries spread this module's consumer fragments. */
  readonly feeds = new Set<string>();
  private summarizing = new Set<string>();
  private callbacks = new Map<string, Callback | null>();
  private collected:
    | { accesses: Ast.Node[]; bindings: Ast.BindingElement[]; stores: Ast.BinaryExpression[]; calls: CallLike[]; flows: Ast.Node[]; casts: Ast.Node[] }
    | undefined;
  private erasures = new Map<string, string | null>();
  private preparing = false;
  private bases: Map<string, string> | undefined;
  private boundNames: Map<string, string> | undefined;
  private propertyOrdinals: Map<string, string> | undefined;
  private coercing: Set<number> | undefined;
  /** How far uses of each name or property path (`q.viewer`) may narrow it, by path: see `narrowingOf`. */
  private narrowings: Map<string, Narrowing> | undefined;
  /** Declared types of properties, by type id and name. */
  private propertyTypes = new Map<string, Sync.Type | null>();

  constructor(host: AnalysisHost, sourceFile: Ast.SourceFile) {
    this.host = host;
    this.sourceFile = sourceFile;
    this.file = sourceFile.fileName;
    this.moduleName = moduleNameOf(this.file);
    this.kind = host.backend.ast.SyntaxKind;
    this.checker = host.checker;
    this.schema = host.schema;
    this.facts = host.facts;
  }

  // ---------------------------------------------------------------------------
  // Checker access
  // ---------------------------------------------------------------------------

  private typeAt(node: Ast.Node): Sync.Type {
    const key = keyOf(node);
    let type = this.types.get(key);
    if (!type) {
      type = this.checker.getTypeAtLocation(node);
      this.types.set(key, type);
    }
    return type;
  }

  private prefetchTypes(nodes: readonly Ast.Node[]): void {
    const missing = nodes.filter((node) => !this.types.has(keyOf(node)));
    if (!missing.length) return;
    const types = this.checker.getTypeAtLocation(missing);
    missing.forEach((node, index) => this.types.set(keyOf(node), types[index]!));
  }

  /** The signature a call or JSX element resolves to. */
  private signatureOf(node: CallLike): Sync.Signature {
    const key = keyOf(node);
    let signature = this.signatures.get(key);
    if (!signature) {
      signature = this.checker.getResolvedSignature(node);
      this.signatures.set(key, signature);
    }
    return signature;
  }

  /** Resolves the signatures of many calls in one round trip to the checker. */
  private prefetchSignatures(nodes: readonly CallLike[]): void {
    const missing = nodes.filter((node) => !this.signatures.has(keyOf(node)));
    if (!missing.length) return;
    let signatures: Sync.Signature[];
    try {
      signatures = this.host.batch(missing.map((node) => this.checker.getResolvedSignature.gen(node)));
    } catch {
      // A prefetch only saves round trips: calls are asked one by one when needed.
      return;
    }
    missing.forEach((node, index) => this.signatures.set(keyOf(node), signatures[index]!));
  }

  /**
   * Prefetches the types of the receivers of property reads. Asking the checker for the
   * type of a reference makes it walk the control flow back from there, through every
   * condition and `?.` before it in the function, so on long expressions
   * (`[q.viewer?.name, q.viewer?.name, ...]`) the requests take time quadratic in their
   * number. Smaller batches do not help: the walk is per reference.
   *
   * Narrowing that can make a reference anything but part of its declared type takes a
   * type predicate, an assertion, `instanceof`, `in` or `typeof`, and each needs the
   * reference as an operand or argument somewhere; truthiness, equality and
   * discriminants only drop members of a union, and of a single object type leave it
   * as it is or make it `never` (where a read selects more than needed, never less).
   * So when no use of a name anywhere in the module could do more, every reference to
   * a variable or parameter whose declared type is one object type gets that type. On
   * a schema object, `a.b` gets the declared type of field `b` when that is one object
   * type or list, possibly null, and `a.b(args)` the return type of the generated
   * method (a call is not a reference: nothing narrows it, or reads off it). Everything
   * else is asked for as before.
   */
  private prefetchReceivers(nodes: readonly Ast.Node[]): void {
    const k = this.kind;
    const pending = nodes.filter((node) => !this.types.has(keyOf(node)));

    const names = pending.filter((node) => node.kind === k.Identifier && this.narrowingOf((node as Ast.Identifier).text) !== 'any');
    const symbols = names.length ? this.checker.getSymbolAtLocation(names) : [];
    const bySymbol = new Map<Sync.Symbol, Ast.Identifier[]>();
    names.forEach((node, index) => {
      const symbol = symbols[index];
      this.symbols.set(keyOf(node), symbol ?? null);
      if (!symbol) return;
      const references = bySymbol.get(symbol);
      if (references) references.push(node as Ast.Identifier);
      else bySymbol.set(symbol, [node as Ast.Identifier]);
    });
    const variables = [...bySymbol.keys()].filter((symbol) => this.isLocalBinding(symbol, bySymbol.get(symbol)![0]!.text));
    const declared = variables.length ? this.checker.getTypeOfSymbol(variables) : [];
    variables.forEach((symbol, index) => {
      const references = bySymbol.get(symbol)!;
      const type = declared[index]!;
      const { TypeFlags } = this.host.backend.sync;
      if (!(type.flags & TypeFlags.Object)) return;
      // Calling a method on it could narrow it through `this is ...`; generated methods do not.
      if (this.narrowingOf(references[0]!.text) === 'calls' && !this.facts.objectName(type)) return;
      for (const reference of references) this.types.set(keyOf(reference), type);
    });

    // Inner receivers first: each is part of the text of the ones around it.
    const members = pending
      .filter((node) => node.kind === k.PropertyAccessExpression || node.kind === k.CallExpression)
      .sort((a, b) => a.end - a.pos - (b.end - b.pos));
    for (const node of members) {
      const type = node.kind === k.CallExpression ? this.declaredCall(node as Ast.CallExpression) : this.declaredMember(node as Ast.PropertyAccessExpression);
      if (type) this.types.set(keyOf(node), type);
    }

    this.prefetchTypes(pending);
  }

  /** `a.b` on a schema object, when nothing narrows it: see `prefetchReceivers`. */
  private declaredMember(access: Ast.PropertyAccessExpression): Sync.Type | undefined {
    const k = this.kind;
    if (access.name.kind !== k.Identifier) return undefined;
    const receiver = this.types.get(keyOf(access.expression));
    if (!receiver) return undefined;
    let root: Ast.Node = access;
    while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression || this.isWrapper(root)) {
      root = (root as Ast.PropertyAccessExpression).expression;
    }
    // Off a call nothing is a reference; otherwise every use of the path counts.
    const path = root.kind === k.CallExpression ? undefined : this.pathOf(access);
    const narrowing = root.kind === k.CallExpression ? 'none' : path === undefined ? 'any' : this.narrowingOf(path);
    if (narrowing === 'any') return undefined;
    const type = this.declaredProperty(receiver, (access.name as Ast.Identifier).text);
    const value = type && this.withoutNullishType(type);
    if (!value || !(value.flags & this.host.backend.sync.TypeFlags.Object)) return undefined;
    // An array's `every` narrows it through `this is S[]`; generated methods narrow nothing.
    return narrowing === 'calls' && !this.facts.objectName(value) ? undefined : type;
  }

  /** `a.b(args)`, a field with arguments on a schema object: the generated method's return type. */
  private declaredCall(call: Ast.CallExpression): Sync.Type | undefined {
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    if (callee.kind !== k.PropertyAccessExpression || (callee as Ast.PropertyAccessExpression).name.kind !== k.Identifier) return undefined;
    const receiver = this.types.get(keyOf((callee as Ast.PropertyAccessExpression).expression));
    if (!receiver) return undefined;
    const method = this.declaredProperty(receiver, ((callee as Ast.PropertyAccessExpression).name as Ast.Identifier).text);
    if (!method) return undefined;
    const key = `call:${method.id}`;
    let type = this.propertyTypes.get(key);
    if (type === undefined) {
      const signatures = this.checker.getSignaturesOfType(method, this.host.backend.sync.SignatureKind.Call);
      const [only] = signatures;
      type = signatures.length === 1 && !only!.typeParameters?.length ? this.checker.getReturnTypeOfSignature(only!) : null;
      this.propertyTypes.set(key, type);
    }
    return type ?? undefined;
  }

  /** Whether a type is an array or a tuple, possibly null: its `length` is a number. Memoized. */
  private isListType(type: Sync.Type): boolean {
    const key = `list:${type.id}`;
    let list = this.propertyTypes.get(key);
    if (list === undefined) {
      const value = this.withoutNullishType(type);
      list = this.facts.isList(value) ? value : null;
      this.propertyTypes.set(key, list);
    }
    return list !== null;
  }

  /** A type without `null` and `undefined`, memoized. */
  private withoutNullishType(type: Sync.Type): Sync.Type {
    const key = `nonnull:${type.id}`;
    let found = this.propertyTypes.get(key);
    if (!found) {
      found = this.checker.getNonNullableType(type);
      this.propertyTypes.set(key, found);
    }
    return found;
  }

  /** A variable or parameter declared once, in this module, under `name`. */
  private isLocalBinding(symbol: Sync.Symbol, name: string): boolean {
    const k = this.kind;
    if (symbol.declarations.length !== 1) return false;
    const declaration = symbol.declarations[0]!.resolve();
    if (!declaration || declaration.getSourceFile().fileName !== this.file) return false;
    if (declaration.kind !== k.VariableDeclaration && declaration.kind !== k.Parameter && declaration.kind !== k.BindingElement) return false;
    const declared = (declaration as Ast.VariableDeclaration).name;
    return declared.kind === k.Identifier && (declared as Ast.Identifier).text === name;
  }

  /** The declared type of a property of a schema object type (or of one that may be null). */
  private declaredProperty(receiver: Sync.Type, name: string): Sync.Type | undefined {
    if (!this.facts.onlyObjects(receiver) || this.facts.direct(receiver).length !== 1) return undefined;
    const key = `${receiver.id}:${name}`;
    let type = this.propertyTypes.get(key);
    if (type === undefined) {
      type = this.checker.getTypeOfPropertyOfType(this.withoutNullishType(receiver), name) ?? null;
      this.propertyTypes.set(key, type);
    }
    return type ?? undefined;
  }

  /** `q`, `q.viewer`, `q['viewer']`: the reference an expression is, as the checker matches them. */
  private pathOf(node: Ast.Node): string | undefined {
    const k = this.kind;
    switch (node.kind) {
      case k.Identifier:
        return (node as Ast.Identifier).text;
      case k.ParenthesizedExpression:
      case k.NonNullExpression:
        return this.pathOf((node as Ast.ParenthesizedExpression).expression);
      case k.PropertyAccessExpression: {
        const access = node as Ast.PropertyAccessExpression;
        const base = access.name.kind === k.Identifier ? this.pathOf(access.expression) : undefined;
        return base === undefined ? undefined : `${base}.${(access.name as Ast.Identifier).text}`;
      }
      case k.ElementAccessExpression: {
        const access = node as Ast.ElementAccessExpression;
        const key = this.literalKey(access.argumentExpression);
        const base = key === undefined ? undefined : this.pathOf(access.expression);
        return base === undefined ? undefined : `${base}.${key}`;
      }
    }
    return undefined;
  }

  /**
   * How far the uses of a name or path anywhere in this module may narrow it: `none`
   * (only by dropping members of a union), `calls` (a method is called on it, which
   * may narrow it through `this is ...`), or `any`. Uses with the same text in
   * different scopes count together, which only errs towards `any`.
   */
  private narrowingOf(path: string): Narrowing {
    if (!this.narrowings) {
      const narrowings = new Map<string, Narrowing>();
      const order: Narrowing[] = ['none', 'calls', 'any'];
      const visit = (node: Ast.Node) => {
        const k = this.kind;
        if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
          const path = this.pathOf(node);
          const use = path === undefined ? undefined : this.useOf(node);
          if (path !== undefined && use) {
            const known = narrowings.get(path) ?? 'none';
            narrowings.set(path, order.indexOf(use) > order.indexOf(known) ? use : known);
          }
        }
        node.forEachChild(visit);
      };
      this.sourceFile.forEachChild(visit);
      this.narrowings = narrowings;
    }
    return this.narrowings.get(path) ?? 'none';
  }

  /** How one use of a reference may narrow it; `undefined` where it is not a reference (`x.name`'s `name`). */
  private useOf(node: Ast.Node): Narrowing | undefined {
    const k = this.kind;
    const parent = node.parent;
    if (!parent) return 'any';
    if (node.kind === k.Identifier) {
      // Names of members, properties, props, labels and types are not references.
      const named = [
        k.PropertyAccessExpression, k.PropertyAssignment, k.PropertySignature, k.PropertyDeclaration, k.MethodDeclaration,
        k.MethodSignature, k.GetAccessor, k.SetAccessor, k.EnumMember, k.JsxAttribute, k.FunctionDeclaration,
        k.FunctionExpression, k.ClassDeclaration, k.ClassExpression, k.InterfaceDeclaration, k.TypeAliasDeclaration, k.TypeParameter,
      ];
      if (named.includes(parent.kind) && (parent as Ast.PropertyAssignment).name === node) return undefined;
      if (parent.kind === k.BindingElement && (parent as Ast.BindingElement).propertyName === node) return undefined;
      const outside = [
        k.TypeReference, k.TypeQuery, k.QualifiedName, k.ExpressionWithTypeArguments, k.LabeledStatement, k.BreakStatement,
        k.ContinueStatement, k.ImportSpecifier, k.ExportSpecifier, k.ImportClause, k.NamespaceImport, k.ImportEqualsDeclaration,
      ];
      if (outside.includes(parent.kind)) return undefined;
    }
    let outer = node;
    while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
    const at = outer.parent!;
    const is = (child: Ast.Node | undefined) => child === outer;
    switch (at.kind) {
      case k.PropertyAccessExpression:
      case k.ElementAccessExpression: {
        if (!is((at as Ast.PropertyAccessExpression).expression)) return 'any';
        let call = at;
        while (call.parent && this.isWrapper(call.parent)) call = call.parent;
        const callee = call.parent && (call.parent.kind === k.CallExpression || call.parent.kind === k.TaggedTemplateExpression) &&
          (call.parent as Ast.CallExpression).expression === call;
        return callee ? 'calls' : 'none';
      }
      case k.CallExpression:
        // Calling a reference does not narrow it; passing it may.
        return is((at as Ast.CallExpression).expression) ? 'none' : 'any';
      case k.VariableDeclaration:
      case k.Parameter:
      case k.BindingElement:
        return is((at as Ast.VariableDeclaration).name) || (at.kind === k.VariableDeclaration && is((at as Ast.VariableDeclaration).initializer)) ? 'none' : 'any';
      case k.IfStatement:
      case k.WhileStatement:
      case k.DoStatement:
        return is((at as Ast.IfStatement).expression) ? 'none' : 'any';
      case k.PrefixUnaryExpression:
        return (at as Ast.PrefixUnaryExpression).operator === k.ExclamationToken ? 'none' : 'any';
      case k.BinaryExpression: {
        const operator = (at as Ast.BinaryExpression).operatorToken.kind;
        const filtering = [
          k.AmpersandAmpersandToken, k.BarBarToken, k.QuestionQuestionToken,
          k.EqualsEqualsEqualsToken, k.ExclamationEqualsEqualsToken, k.EqualsEqualsToken, k.ExclamationEqualsToken,
        ];
        return filtering.includes(operator) ? 'none' : 'any';
      }
      case k.PropertyAssignment:
        return is((at as Ast.PropertyAssignment).initializer) ? 'none' : 'any';
      case k.ArrowFunction:
        return is((at as Ast.ArrowFunction).body) ? 'none' : 'any';
      case k.ConditionalExpression:
      case k.JsxExpression:
      case k.ShorthandPropertyAssignment:
      case k.ArrayLiteralExpression:
      case k.SpreadElement:
      case k.SpreadAssignment:
      case k.ReturnStatement:
      case k.TemplateSpan:
      case k.AsExpression:
      case k.SatisfiesExpression:
      case k.ExpressionStatement:
        return 'none';
    }
    return 'any';
  }

  /**
   * Whether a value can only be a primitive, as far as its syntax and the receiver types
   * already fetched tell: literals, built-in scalar and enum fields read off schema
   * objects (`todo.text`, `user.avatar({ size: 24 })`), and arrays, conditionals and
   * operators over them. Such a value holds no schema data, so the checker is not asked
   * for its type: a request re-checks the whole expression, control flow included, and
   * on long expressions (`[q.viewer?.name, q.viewer?.name, ...]`) that is where most of
   * the time goes.
   */
  private primitiveOnly(expression: Ast.Node, depth = 0): boolean {
    const k = this.kind;
    if (depth > 32) return false;
    const node = expression;
    switch (node.kind) {
      case k.ParenthesizedExpression:
      case k.NonNullExpression:
        return this.primitiveOnly((node as Ast.ParenthesizedExpression).expression, depth + 1);
      case k.StringLiteral:
      case k.NumericLiteral:
      case k.BigIntLiteral:
      case k.NoSubstitutionTemplateLiteral:
      case k.TemplateExpression:
      case k.TrueKeyword:
      case k.FalseKeyword:
      case k.NullKeyword:
      case k.PrefixUnaryExpression:
      case k.PostfixUnaryExpression:
      case k.TypeOfExpression:
      case k.VoidExpression:
      case k.DeleteExpression:
        return true;
      case k.BinaryExpression: {
        const operator = (node as Ast.BinaryExpression).operatorToken.kind;
        // These give one of their operands back; every other operator makes a primitive.
        const passes = [
          k.AmpersandAmpersandToken, k.BarBarToken, k.QuestionQuestionToken, k.CommaToken, k.EqualsToken,
          k.AmpersandAmpersandEqualsToken, k.BarBarEqualsToken, k.QuestionQuestionEqualsToken,
        ];
        return !passes.includes(operator);
      }
      case k.ConditionalExpression: {
        const conditional = node as Ast.ConditionalExpression;
        return this.primitiveOnly(conditional.whenTrue, depth + 1) && this.primitiveOnly(conditional.whenFalse, depth + 1);
      }
      case k.ArrayLiteralExpression:
        return (node as Ast.ArrayLiteralExpression).elements.every(
          (element) => element.kind === k.OmittedExpression || (element.kind !== k.SpreadElement && this.primitiveOnly(element, depth + 1)),
        );
      case k.CallExpression: {
        // A field with arguments, called: `user.avatar({ size: 24 })`.
        let callee = (node as Ast.CallExpression).expression;
        while (this.isWrapper(callee)) callee = (callee as Ast.ParenthesizedExpression).expression;
        return this.primitiveField(callee, true);
      }
      case k.PropertyAccessExpression:
      case k.ElementAccessExpression:
        return this.primitiveField(node, false);
    }
    return false;
  }

  /** A built-in scalar or enum field read off values that are all schema objects. */
  private primitiveField(access: Ast.Node, called: boolean): boolean {
    const k = this.kind;
    if (access.kind !== k.PropertyAccessExpression && access.kind !== k.ElementAccessExpression) return false;
    const name = access.kind === k.PropertyAccessExpression
      ? (access as Ast.PropertyAccessExpression).name.text
      : this.literalKey((access as Ast.ElementAccessExpression).argumentExpression);
    // Only receiver types fetched already: asking for one is what this saves.
    const receiver = this.types.get(keyOf((access as Ast.PropertyAccessExpression).expression));
    if (name === 'length' && !called && receiver && this.isListType(receiver)) return true;
    if (name === undefined || !receiver || !this.facts.onlyObjects(receiver)) return false;
    return this.facts.direct(receiver).every((typename) => {
      const field = this.schema.field(typename, name);
      return !!field && !!field.args.length === called && this.schema.isPrimitiveField(field);
    });
  }

  private carriedAt(node: Ast.Node): readonly string[] {
    return this.facts.carried(this.typeAt(node));
  }

  private symbolAt(node: Ast.Node): Sync.Symbol | undefined {
    const key = keyOf(node);
    let symbol = this.symbols.get(key);
    if (symbol === undefined) {
      symbol =
        (node.parent && node.parent.kind === this.kind.ShorthandPropertyAssignment
          ? this.checker.getShorthandAssignmentValueSymbol(node.parent)
          : this.checker.getSymbolAtLocation(node)) ?? null;
      this.symbols.set(key, symbol);
    }
    return symbol ?? undefined;
  }

  /** Looks up the symbols of many names in one round trip (see `symbolAt`). */
  private prefetchSymbols(nodes: readonly Ast.Node[]): void {
    const k = this.kind;
    const missing = nodes.filter((node) =>
      node.kind === k.Identifier && !(node.parent && node.parent.kind === k.ShorthandPropertyAssignment) && !this.symbols.has(keyOf(node)));
    if (!missing.length) return;
    let symbols: (Sync.Symbol | undefined)[];
    try {
      symbols = this.checker.getSymbolAtLocation(missing);
    } catch {
      return; // looked up one by one when needed
    }
    missing.forEach((node, index) => this.symbols.set(keyOf(node), symbols[index] ?? null));
  }

  /** The name a callee or a value passed by reference is looked up by: `f` in `f`, `g` in `a.g`. */
  private nameNodeOf(expression: Ast.Node): Ast.Node | undefined {
    const node = this.skipOuter(expression);
    if (node.kind === this.kind.Identifier) return node;
    if (node.kind === this.kind.PropertyAccessExpression) return (node as Ast.PropertyAccessExpression).name;
    return undefined;
  }

  /** The variable a chain of member reads starts from: `todo` in `todo.author!.name`. */
  private rootOf(expression: Ast.Node): Ast.Node {
    let node = this.skipOuter(expression);
    while (node.kind === this.kind.PropertyAccessExpression || node.kind === this.kind.ElementAccessExpression) {
      node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    }
    return node;
  }

  private declarationOf(node: Ast.Node): Ast.Node | undefined {
    let symbol = this.symbolAt(node);
    if (!symbol) return undefined;
    if (symbol.flags & this.host.backend.sync.SymbolFlags.Alias) {
      symbol = this.facts.aliased(symbol);
    }
    const handle = symbol.valueDeclaration ?? symbol.declarations[0];
    return handle?.resolve();
  }

  // ---------------------------------------------------------------------------
  // Syntax helpers
  // ---------------------------------------------------------------------------

  /** Parentheses, `!`, `as`, `satisfies` and `<T>`: nothing at runtime but the expression inside (see `skipOuter`). */
  private isWrapper(node: Ast.Node): boolean {
    const k = this.kind;
    return node.kind === k.ParenthesizedExpression || node.kind === k.NonNullExpression || node.kind === k.AsExpression ||
      node.kind === k.SatisfiesExpression || node.kind === k.TypeAssertionExpression;
  }

  private skipOuter(node: Ast.Node): Ast.Node {
    const k = this.kind;
    for (;;) {
      switch (node.kind) {
        case k.ParenthesizedExpression:
        case k.NonNullExpression:
        case k.AsExpression:
        case k.SatisfiesExpression:
        case k.TypeAssertionExpression:
          node = (node as Ast.ParenthesizedExpression).expression;
          continue;
      }
      return node;
    }
  }

  private isFunctionLiteral(node: Ast.Node): node is Ast.ArrowFunction | Ast.FunctionExpression {
    return node.kind === this.kind.ArrowFunction || node.kind === this.kind.FunctionExpression;
  }

  private isFnNode(node: Ast.Node): node is FnNode {
    const k = this.kind;
    return (
      node.kind === k.FunctionDeclaration ||
      node.kind === k.FunctionExpression ||
      node.kind === k.ArrowFunction ||
      node.kind === k.MethodDeclaration
    );
  }

  private isFunctionBoundary(node: Ast.Node): boolean {
    const k = this.kind;
    return (
      this.isFnNode(node) ||
      node.kind === k.Constructor ||
      node.kind === k.GetAccessor ||
      node.kind === k.SetAccessor
    );
  }

  private isCallLike(node: Ast.Node): node is Ast.CallExpression | Ast.NewExpression {
    return node.kind === this.kind.CallExpression || node.kind === this.kind.NewExpression;
  }

  private text(node: Ast.Node): string {
    return this.sourceFile.text.slice(node.getStart(this.sourceFile), node.end);
  }

  /** The call a member access is the callee of, e.g. `x.todos` in `x.todos({ ... })`. */
  private callOf(access: Ast.Node): Ast.CallExpression | undefined {
    let node = access;
    let parent = node.parent;
    while (parent && this.isWrapper(parent)) {
      node = parent;
      parent = node.parent;
    }
    if (parent && parent.kind === this.kind.CallExpression && same((parent as Ast.CallExpression).expression, node)) {
      return parent as Ast.CallExpression;
    }
    return undefined;
  }

  private nameOfProperty(name: Ast.Node | undefined): string | undefined {
    if (!name) return undefined;
    const k = this.kind;
    if (name.kind === k.Identifier || name.kind === k.StringLiteral || name.kind === k.NoSubstitutionTemplateLiteral) {
      return (name as Ast.Identifier).text;
    }
    // `{ 1: x }` and `{ 0x1: x }` both name the property "1".
    if (name.kind === k.NumericLiteral) return String(Number((name as Ast.NumericLiteral).text));
    // `{ ['cb']: x }` is `{ cb: x }`, and so is `{ [key]: x }` with `const key = 'cb'`:
    // a key the checker types as one literal.
    if (name.kind === k.ComputedPropertyName) {
      const expression = this.skipOuter((name as Ast.ComputedPropertyName).expression);
      if (expression.kind === k.StringLiteral || expression.kind === k.NoSubstitutionTemplateLiteral || expression.kind === k.NumericLiteral) {
        return this.nameOfProperty(expression);
      }
      if (expression.kind === k.Identifier || expression.kind === k.PropertyAccessExpression) {
        const names = this.computedNames(expression);
        if (names?.length === 1) return names[0];
      }
    }
    return undefined;
  }

  /**
   * A member access as a callee or receiver is classified: `o.f`, `o?.f` and `o['f']`
   * (a literal key) are the same member `f` of `o`. A computed key has no name.
   */
  private calleeMember(node: Ast.Node): { receiver: Ast.Node; name: string | undefined; nameNode: Ast.Node } | undefined {
    const k = this.kind;
    const member = this.skipOuter(node);
    if (member.kind === k.PropertyAccessExpression) {
      const access = member as Ast.PropertyAccessExpression;
      return { receiver: this.skipOuter(access.expression), name: access.name.text, nameNode: access.name };
    }
    if (member.kind !== k.ElementAccessExpression) return undefined;
    const access = member as Ast.ElementAccessExpression;
    const key = this.skipOuter(access.argumentExpression);
    return { receiver: this.skipOuter(access.expression), name: this.literalKey(key), nameNode: key };
  }

  /** The names an access can read: its name, or each name its key's type allows. */
  private accessNames(access: Ast.Node): string[] {
    if (access.kind === this.kind.PropertyAccessExpression) return [(access as Ast.PropertyAccessExpression).name.text];
    return this.keysOf((access as Ast.ElementAccessExpression).argumentExpression, access, false) ?? [];
  }

  /** A key written as a literal: `x["name"]`, `x[0]`. */
  private literalKey(node: Ast.Node): string | undefined {
    const k = this.kind;
    node = this.skipOuter(node);
    if (node.kind === k.StringLiteral || node.kind === k.NoSubstitutionTemplateLiteral || node.kind === k.NumericLiteral) {
      return (node as Ast.StringLiteral).text;
    }
    return undefined;
  }

  /** Name a function goes by: its own, or that of the variable/property it is assigned to. */
  private functionName(fn: FnNode): string | undefined {
    const k = this.kind;
    if (fn.kind === k.MethodDeclaration) {
      const own = this.nameOfProperty(fn.name);
      const owner = fn.parent as Ast.ClassDeclaration;
      const className = owner && (owner.kind === k.ClassDeclaration || owner.kind === k.ClassExpression) ? owner.name?.text : undefined;
      return own && className ? `${className}_${own}` : own;
    }
    if (fn.kind !== k.ArrowFunction && fn.name) return fn.name.text;
    if (fn.kind === k.FunctionDeclaration) return this.moduleName;
    let node: Ast.Node = fn;
    for (let parent = node.parent; parent; node = parent, parent = node.parent) {
      switch (parent.kind) {
        case k.ParenthesizedExpression:
        case k.AsExpression:
        case k.SatisfiesExpression:
        case k.CallExpression:
          continue;
        case k.VariableDeclaration:
          return this.nameOfProperty((parent as Ast.VariableDeclaration).name);
        case k.PropertyAssignment:
        case k.PropertyDeclaration:
          return this.nameOfProperty((parent as Ast.PropertyAssignment).name);
        case k.ExportAssignment:
          return this.moduleName;
        case k.ReturnStatement: {
          // `get onSelect() { return (todo) => ... }`: the getter's name.
          let owner: Ast.Node | undefined = parent.parent;
          while (owner && !this.isFunctionBoundary(owner)) owner = owner.parent;
          return owner?.kind === k.GetAccessor ? this.nameOfProperty((owner as Ast.GetAccessorDeclaration).name) : undefined;
        }
      }
      return undefined;
    }
    return undefined;
  }

  private qualifiedName(name: string | undefined): string {
    const safe = name && graphqlName(name);
    return !safe || safe === this.moduleName ? this.moduleName : `${this.moduleName}_${safe}`;
  }

  /** Builds a diagnostic for a range of this module's source. */
  diagnostic(severity: Severity, code: string, start: number, end: number, message: string): Diagnostic {
    const position = this.sourceFile.getLineAndCharacterOfPosition(start);
    return enrich({ severity, code, message, file: this.file, start, end, line: position.line + 1, column: position.character + 1 });
  }

  private report(
    severity: Severity,
    code: string,
    node: Ast.Node,
    message: string,
    extra?: Pick<Diagnostic, 'fix' | 'related' | 'help'>,
  ): void {
    const start = node.getStart(this.sourceFile);
    const id = `${code}:${start}:${node.end}`;
    if (this.reported.has(id)) return;
    this.reported.add(id);
    this.diagnostics.push(Object.assign(this.diagnostic(severity, code, start, node.end, message), extra));
  }

  get sourceText(): string {
    return this.sourceFile.text;
  }

  /**
   * Where module-level declarations can be inserted without changing line numbers or
   * meaning: after the directive prologue ("use client"), and otherwise right before
   * the first statement, so a leading shebang or pragma comment such as
   * `@jsxImportSource` stays the first thing in the file.
   */
  get insertion(): { at: number; before: string; after: string } {
    const statements = this.sourceFile.statements;
    let prologue: Ast.Node | undefined;
    for (const statement of statements) {
      const expression = (statement as Ast.ExpressionStatement).expression;
      if (statement.kind !== this.kind.ExpressionStatement || expression.kind !== this.kind.StringLiteral) break;
      prologue = statement;
    }
    if (prologue) {
      // A directive may rely on semicolon insertion; code on the same line needs a real one.
      const terminated = this.sourceFile.text[prologue.end - 1] === ';';
      return { at: prologue.end, before: terminated ? ' ' : '; ', after: '' };
    }
    const first = statements[0];
    return { at: first ? first.getStart(this.sourceFile) : this.sourceFile.text.length, before: '', after: ' ' };
  }

  // ---------------------------------------------------------------------------
  // Phase 1: which functions own fragments
  // ---------------------------------------------------------------------------

  /**
   * Where a function literal handed to a call or JSX element (`todos.map(cb)`,
   * `renderItem={cb}`, a function as children) is called from. Undefined when it is
   * not handed over that way.
   */
  private callbackSite(fn: FnNode): {
    node: CallLike; index: number; name: string | undefined; path: readonly string[]; siblings: Ast.Node[]; receiver: Ast.Node | undefined;
    /** Passed by the name of the `const` that holds it (`todos.map(render)`). */
    named?: true;
  } | undefined {
    const k = this.kind;
    let node: Ast.Node = fn;
    let parent = node.parent;
    // `cond ? (a) => ... : (b) => ...`, `props.onSelect ?? ((todo) => ...)`: either may be the one passed.
    const passesOn = (outer: Ast.Node, inner: Ast.Node): boolean => {
      if (outer.kind === k.ParenthesizedExpression || outer.kind === k.AsExpression || outer.kind === k.SatisfiesExpression) return true;
      if (outer.kind === k.ConditionalExpression) return !same((outer as Ast.ConditionalExpression).condition, inner);
      if (outer.kind !== k.BinaryExpression) return false;
      const binary = outer as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      if (operator === k.AmpersandAmpersandToken) return same(binary.right, inner);
      return operator === k.QuestionQuestionToken || operator === k.BarBarToken;
    };
    while (parent && passesOn(parent, node)) {
      node = parent;
      parent = node.parent;
    }
    if (!parent) return undefined;
    // Held in objects and lists on the way (`columns={[{ cell: (row) => ... }]}`, or a
    // `const` of them passed once): the path to it from what is passed.
    const path: string[] = [];
    let own: Ast.Node[] = [];
    let named = false;
    for (let depth = 0; depth < 8; depth++) {
      if (parent.kind === k.PropertyAssignment && parent.parent?.kind === k.ObjectLiteralExpression &&
          same((parent as Ast.PropertyAssignment).initializer, node)) {
        const literal = parent.parent as Ast.ObjectLiteralExpression;
        const name = this.nameOfProperty((parent as Ast.PropertyAssignment).name);
        if (name === undefined) return undefined;
        if (!path.length) own = [...(this.objectProperties(literal) ?? [])].filter(([other]) => other !== name).map(([, value]) => value);
        path.unshift(name);
        node = literal;
      } else if (parent.kind === k.ArrayLiteralExpression && path.length) {
        path.unshift(ELEMENT);
        node = parent;
      } else if (parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, node)) {
        const passed = this.onlyUse(parent as Ast.VariableDeclaration);
        if (!passed) return undefined;
        named ||= !path.length;
        node = passed;
      } else if (path.length && (parent.kind === k.ParenthesizedExpression || parent.kind === k.AsExpression || parent.kind === k.SatisfiesExpression)) {
        node = parent;
      } else {
        break;
      }
      parent = node.parent;
      if (!parent) return undefined;
    }
    const fromCall = (call: CallLike, argument: Ast.Node) => {
      if (!this.isCallLike(call)) return undefined;
      const args = call.arguments ?? [];
      const index = args.findIndex((arg) => same(arg, argument));
      if (index < 0) return undefined;
      const callee = this.skipOuter(call.expression);
      const receiver =
        callee.kind === k.PropertyAccessExpression || callee.kind === k.ElementAccessExpression
          ? (callee as Ast.PropertyAccessExpression).expression
          : undefined;
      const siblings = [...own, ...args.filter((arg) => !same(arg, argument) && arg.kind !== k.SpreadElement)];
      return { node: call, index, name: path[0], path, siblings, receiver, ...(named ? { named: true as const } : {}) };
    };
    if (this.isCallLike(parent)) return fromCall(parent, node);
    if (parent.kind !== k.JsxExpression) return undefined;
    const holder = parent.parent;
    let element: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement;
    let name: string;
    if (holder?.kind === k.JsxAttribute) {
      const attribute = holder as Ast.JsxAttribute;
      if (attribute.name.kind !== k.Identifier) return undefined;
      name = (attribute.name as Ast.Identifier).text;
      element = attribute.parent.parent as Ast.JsxSelfClosingElement | Ast.JsxOpeningElement;
    } else if (holder?.kind === k.JsxElement && !path.length) {
      name = 'children';
      element = (holder as Ast.JsxElement).openingElement;
    } else {
      return undefined;
    }
    const siblings = [...own, ...[...this.jsxAttributes(element)].filter(([other]) => other !== name).map(([, value]) => value)];
    if (name !== 'children') siblings.push(...this.jsxChildren(element));
    return { node: element, index: 0, name, path: [name, ...path], siblings, receiver: undefined, ...(named ? { named: true as const } : {}) };
  }

  /**
   * Where a `const` is passed, when that is its one use besides its declaration: as an
   * argument or a JSX attribute, directly. Undefined otherwise, or when it is changed.
   */
  private onlyUse(variable: Ast.VariableDeclaration): Ast.Node | undefined {
    const k = this.kind;
    if (variable.name.kind !== k.Identifier || !this.isConstName(variable.name) || this.mutatedList(variable)) return undefined;
    const symbol = this.symbolAt(variable.name);
    if (!symbol) return undefined;
    const uses = this.checker.getReferencesToSymbolInFile(this.file, symbol)
      .map((handle) => handle.resolve())
      .filter((reference) => !reference || !same(reference, variable.name));
    if (uses.length !== 1 || !uses[0]) return undefined;
    let use: Ast.Node = uses[0];
    while (use.parent && (use.parent.kind === k.ParenthesizedExpression || use.parent.kind === k.AsExpression || use.parent.kind === k.SatisfiesExpression)) use = use.parent;
    const parent = use.parent;
    if (parent && this.isCallLike(parent) && (parent.arguments ?? []).some((arg) => same(arg, use))) return use;
    if (parent?.kind === k.JsxExpression && parent.parent?.kind === k.JsxAttribute) return use;
    return undefined;
  }

  /** A call or JSX element whose callee is declared outside the project, or cannot be told. */
  private isExternalCallLike(node: CallLike): boolean {
    const declaration = this.signatureOf(node).declaration;
    // The generated schema module only hands out what the runtime received.
    return !declaration || isExternalPath(declaration.path) || declaration.path === this.host.generatedPath;
  }

  /**
   * For a function literal handed to a call, where its parameters get their schema
   * data. A callee declared outside the project cannot make up schema data, so it can
   * only pass what it was given: the receiver (`todos` in `todos.map(cb)`) and, for
   * parameters it must be inferring, the other inputs. A project function can get data
   * from anywhere, unless its declared signature makes the callback's parameter a type
   * parameter (`<T>(items: T[], render: (item: T) => ...)`): then the data must come
   * from what is passed alongside the callback. Undefined when the function is not such
   * a callback or gets no schema data.
   */
  private callbackOf(fn: FnNode): Callback | undefined {
    if (!this.isFunctionLiteral(fn)) return undefined;
    const key = keyOf(fn);
    const known = this.callbacks.get(key);
    if (known !== undefined) return known ?? undefined;
    const callback = this.callbackOfUncached(fn);
    this.callbacks.set(key, callback ?? null);
    return callback;
  }

  private callbackOfUncached(fn: Ast.ArrowFunction | Ast.FunctionExpression): Callback | undefined {
    // The functions of `startPages()` get their data from its operation (see `resolveParameter`).
    if (this.pagesOf(fn) || this.watchOf(fn) || this.refetchFromOf(fn)) return undefined;
    // `const [run] = useAction(fn)`: `fn` is called through `run`, as a named function is.
    if (this.actionName(fn)) return undefined;
    const found = this.callbackSite(fn);
    if (!found) return undefined;
    const callback = this.callbackAt(fn, found);
    // A function passed by the name of its `const` (`edges.map(render)`) is followed like
    // one written there only when its data comes from what is passed alongside; otherwise
    // it owns a fragment, as a named function does.
    return found.named && !callback?.sources ? undefined : callback;
  }

  private callbackAt(fn: Ast.ArrowFunction | Ast.FunctionExpression, found: NonNullable<ReturnType<ModuleAnalysis['callbackSite']>>): Callback | undefined {
    this.prefetchTypes([...found.siblings, ...fn.parameters]);
    // A function passed alongside (`make={() => todo}`) passes on what it returns.
    const siblings = this.returnSources(found.siblings);
    const site = { ...found, siblings: typeof siblings === 'string' ? [] : siblings };
    const inputs = [...(site.receiver ? [site.receiver] : []), ...site.siblings];
    this.prefetchTypes(inputs);
    const carrying = (node: Ast.Node) => this.carriedAt(node).length > 0;
    const unseen = () => (typeof siblings === 'string' && fn.parameters.some((parameter) => carrying(parameter)) ? { why: siblings } : undefined);

    // A project component wrapped by a library (`memo(function Row() { ... })`) is that component.
    if (this.isExternalCallLike(site.node) && !this.calleeFunction(site.node)) {
      // A list of objects around the data (`Object.values({ a: { todo } })`) hands its items' data on too.
      const holding = (node: Ast.Node) => carrying(node) || this.heldTypenames(this.typeAt(node)).length > 0;
      // (An array method of a list of objects the code makes, `page`, hands its items on itself: see `resolveParameter`.)
      const sources = site.receiver && (carrying(site.receiver) || (holding(site.receiver) && !(this.isArrayCallback(fn) && this.resolve(site.receiver).page)))
        ? [site.receiver]
        : [];
      if (fn.parameters.some((parameter) => !parameter.type)) {
        const why = unseen();
        if (why) return why;
        sources.push(...site.siblings.filter(holding));
      }
      return sources.length ? { sources } : undefined;
    }

    // Parameters that get schema data, as a whole or as properties of an object.
    const receiving = fn.parameters
      .map((parameter, index) => ({ parameter, index, slots: this.carriedAt(parameter).length ? undefined : this.recordSlots(this.typeAt(parameter)) }))
      .filter(({ parameter, slots }) => !slots || slots.length || this.carriedAt(parameter).length);
    if (!receiving.length) return undefined;

    const target = this.calleeFunction(site.node);
    const declared = this.expectedAtPath({ node: site.node, fn: target, entry: undefined }, site.index, site.path, fn);
    const callable = declared && this.constraintOf(this.withoutNullish(declared));
    if (!callable || callable.flags & this.host.backend.sync.TypeFlags.TypeParameter) return undefined;
    const signatures = this.callSignaturesOf(callable);
    if (!signatures.length) return undefined;

    const callee = this.calleeText(site.node);
    let fixedCount = 0;
    let first: { parameter: Ast.ParameterDeclaration; fixed: string | true; expected: Sync.Type } | undefined;
    for (const { parameter, index, slots } of receiving) {
      for (const signature of signatures) {
        const expected = this.checker.getParameterType(signature, index);
        const names = slots?.map((slot) => slot.name);
        const fixed = names
          ? !this.isGenericData(expected) && names.find((name) => {
              const property = this.checker.getTypeOfPropertyOfType(this.withoutNullish(expected), name);
              return !property || !this.isGenericData(property);
            })
          : !this.isGenericData(expected);
        if (!fixed) continue;
        fixedCount++;
        first ??= { parameter, fixed, expected };
        break;
      }
    }
    if (first) {
      // A project function that calls it with data of fixed types: what it reads is
      // spread where that function calls it (see `spreadBinders`). When only some of its
      // parameters are, the others would get data from what is passed alongside, which
      // that function does not hand to it.
      if (target && fixedCount === receiving.length) {
        return { bound: { callee: target, node: site.node, index: site.index, path: site.path } };
      }
      const { parameter, fixed, expected } = first;
      const what = typeof fixed === 'string' ? `"${fixed}" of "${this.text(parameter.name)}"` : `"${this.text(parameter.name)}"`;
      return {
        why: target
          ? `"${callee}" declares ${what} as ${this.checker.typeToString(expected)}, and the other parameters of this function as type parameters, ` +
            `which it can only fill with data given to it here. Declare all of them with their types, or all of them generic`
          : `"${callee}" declares ${what} as ${this.checker.typeToString(expected)}, and its code is out of sight, so it may call this function ` +
            `with such data from anywhere. Call a function of this project whose code the compiler can see, declare only the fields this ` +
            `function reads (${this.pickHint(this.facts.direct(this.withoutNullish(expected))[0])}: those are selected where "${callee}" calls it), ` +
            `or make "${callee}" generic in it (<T>(items: T[], render: (item: T) => ...)) so it can only pass on data given to it here`,
      };
    }
    const why = unseen();
    if (why) return why;
    const sources = inputs.filter(carrying);
    if (!sources.length) {
      return {
        why:
          `nothing passed to "${callee}" alongside this function carries that data. Pass the data to the same call`,
      };
    }
    return { sources };
  }

  /**
   * What values handed to a call can pass on: each value itself, and for a function,
   * what it returns (`pick(fallback, () => todo)`), also when it is held in an object or
   * array literal (`wrap({ make: () => todo })`). Why not, when a function whose code is
   * out of sight may return schema data.
   */
  private returnSources(nodes: readonly Ast.Node[], depth = 0): Ast.Node[] | string {
    const k = this.kind;
    const out: Ast.Node[] = [];
    for (const node of nodes) {
      const inner = this.skipOuter(node);
      if (inner.kind === k.ObjectLiteralExpression || inner.kind === k.ArrayLiteralExpression || inner.kind === k.SpreadElement) {
        out.push(node);
        if (depth >= 4) continue;
        // The functions it holds, and the object and array literals that may hold more.
        const held = this.heldFunctions(inner);
        this.prefetchTypes(held);
        const functions = held.filter((value) => {
          const expression = this.skipOuter(value);
          return expression.kind === k.ObjectLiteralExpression || expression.kind === k.ArrayLiteralExpression ||
            this.isFnNode(expression) || this.callSignaturesOf(this.typeAt(value)).length > 0;
        });
        const nested = this.returnSources(functions, depth + 1);
        if (typeof nested === 'string') return nested;
        // What the literals themselves hold is already reached through `node`.
        out.push(...nested.filter((source) => !functions.includes(source)));
        continue;
      }
      if (inner.kind === k.MethodDeclaration) {
        out.push(...this.returnsOf(inner as Ast.MethodDeclaration));
        continue;
      }
      const literal = this.isFunctionLiteral(inner);
      const signatures = literal || this.isFieldValue(node) ? [] : this.callSignaturesOf(this.typeAt(node));
      if (!literal && !signatures.length) {
        out.push(node);
        continue;
      }
      const fn = literal ? inner : this.functionFromExpression(node);
      if (fn && fn.getSourceFile().fileName === this.file) {
        out.push(...this.returnsOf(fn));
        continue;
      }
      const returns = signatures.map((signature) => this.checker.getReturnTypeOfSignature(signature));
      if (returns.some((type) => this.facts.carried(type).length || this.typeHolds(type))) {
        return `"${this.text(node)}" is a function whose code the compiler cannot see, and what it returns is passed on here. ` +
          'Pass a function written inline, or one declared in this module';
      }
    }
    return out;
  }

  /**
   * A field whose arguments are all optional, read as a plain property (`query.todos`):
   * its type is the data and a function of the arguments (codegen's `$Field`), and as a
   * value it is the data. Passed on, it is not a function whose code is out of sight.
   */
  private isFieldValue(node: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(node);
    if (!(type.flags & TypeFlags.Intersection)) return false;
    return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => !this.callSignaturesOf(member).length && this.facts.carried(member).length > 0);
  }

  /** The values an object or array literal holds directly: elements, property values, methods. */
  private heldFunctions(literal: Ast.Node): Ast.Node[] {
    const k = this.kind;
    if (literal.kind === k.ArrayLiteralExpression) return [...(literal as Ast.ArrayLiteralExpression).elements];
    if (literal.kind === k.SpreadElement) return [(literal as Ast.SpreadElement).expression];
    return (literal as Ast.ObjectLiteralExpression).properties.flatMap((property): Ast.Node[] => {
      switch (property.kind) {
        case k.PropertyAssignment:
          return [(property as Ast.PropertyAssignment).initializer];
        case k.ShorthandPropertyAssignment:
          return [(property as Ast.ShorthandPropertyAssignment).name];
        case k.SpreadAssignment:
          return [(property as Ast.SpreadAssignment).expression];
        case k.MethodDeclaration:
          return [property];
        default:
          return [];
      }
    });
  }

  /** Call signatures of a function type, or of each function in a union (`ReactNode | ((item: T) => ReactNode)`). */
  private callSignaturesOf(type: Sync.Type): readonly Sync.Signature[] {
    const { TypeFlags, SignatureKind } = this.host.backend.sync;
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    return members.flatMap((member) => this.checker.getSignaturesOfType(member, SignatureKind.Call));
  }

  /** A declared type that can only hold data handed in as a type argument: `T`, `T[]`, `T | null`. */
  private isGenericData(type: Sync.Type, own?: ReadonlySet<number>): boolean {
    const { TypeFlags } = this.host.backend.sync;
    // With `own`, only the signature's own type parameters: one of a generic interface or
    // class (`get(): Row` of `Getter<Row>`) is what the object was made with, not what the call is given.
    if (type.flags & TypeFlags.TypeParameter) return !own || own.has(type.id);
    if (type.flags & TypeFlags.Union) {
      const members = (type as Sync.UnionOrIntersectionType).getTypes().filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
      return members.length > 0 && members.every((member) => this.isGenericData(member, own));
    }
    if (this.facts.isList(type)) {
      return this.checker.getTypeArguments(type as Sync.TypeReference).every((argument) => this.isGenericData(argument, own));
    }
    if (type.flags & TypeFlags.Conditional) {
      // `Awaited<T>`: what awaiting data handed in gives, as an async function returns it.
      const alias = type.getAliasSymbol();
      const [argument] = type.getAliasTypeArguments() ?? [];
      return alias?.name === 'Awaited' && alias.declarations.every((declaration) => isExternalPath(declaration.path)) &&
        !!argument && this.isGenericData(argument, own);
    }
    return false;
  }

  /** Whether a parameter is declared as one of its function's type parameters (`<T>(t: T)`), read from the syntax alone. */
  private typeParameterOf(fn: FnNode, parameter: Ast.ParameterDeclaration): boolean {
    const k = this.kind;
    const type = parameter.type;
    if (parameter.dotDotDotToken || !type || type.kind !== k.TypeReference) return false;
    const name = (type as Ast.TypeReferenceNode).typeName;
    if (name.kind !== k.Identifier || (type as Ast.TypeReferenceNode).typeArguments?.length) return false;
    return !!fn.typeParameters?.some((declared) => declared.name.text === (name as Ast.Identifier).text);
  }

  private calleeText(node: CallLike): string {
    return this.text(this.isCallLike(node) ? node.expression : node.tagName);
  }

  /** Properties of a plain props object type that hold schema data. */
  private recordSlots(type: Sync.Type): { name: string; carried: readonly string[] }[] {
    const { TypeFlags } = this.host.backend.sync;
    const base = this.checker.getNonNullableType(type);
    if (!(base.flags & (TypeFlags.Object | TypeFlags.Intersection))) return [];
    if (this.facts.isList(base) || this.facts.isDefinition(base) || this.facts.isApi(base)) return [];
    // Props types come from the project; skip the long tail of library types.
    const symbol = base.getSymbol();
    if (symbol && symbol.declarations.some((declaration) => declaration.path.includes('/node_modules/'))) return [];
    const properties = this.checker.getPropertiesOfType(base);
    if (!properties.length || properties.length > 64) return [];
    const types = this.checker.getTypeOfSymbol(properties);
    const slots: { name: string; carried: readonly string[] }[] = [];
    properties.forEach((property, index) => {
      const carried = this.facts.carried(types[index]!);
      if (carried.length) slots.push({ name: property.name, carried });
    });
    return slots;
  }

  /** The fragments a function owns, one per parameter slot that receives schema data. */
  entryOf(fn: FnNode): Entry | undefined {
    const key = keyOf(fn);
    let entry = this.entries.get(key);
    if (entry !== undefined) return entry ?? undefined;
    entry = null;
    this.entries.set(key, entry);

    const callback = fn.body ? this.callbackOf(fn) : undefined;
    if (!fn.body || this.pagesOf(fn) || this.watchOf(fn) || this.refetchFromOf(fn) || (callback && !callback.bound) || this.reducerOf(fn)) return undefined;
    const { TypeFlags } = this.host.backend.sync;
    const slots: Slot[] = [];
    let name: string | undefined;
    let prefix: string | undefined;
    const add = (index: number, path: readonly string[], label: string, carried: readonly string[], node: Ast.Node) => {
      if (prefix === undefined) {
        name ??= callback?.bound ? this.boundName(fn as Ast.ArrowFunction | Ast.FunctionExpression, callback.bound) : this.propertyOrdinal(fn) ?? this.functionName(fn) ?? this.actionName(fn);
        if (!name) return;
        prefix = callback?.bound ? name : this.qualifiedName(name);
      }
      const on = this.schema.typeConditionFor(carried);
      if (!on) {
        this.report('error', codes.typeCondition, node, `No GraphQL type covers ${carried.join(' | ')}, so "${label}" cannot become a fragment.`);
        return;
      }
      slots.push({ index, path, on, fragment: `${prefix}_${graphqlName(label)}` });
    };

    fn.parameters.forEach((parameter, index) => {
      if (parameter.dotDotDotToken) return;
      const paramName = parameter.name.kind === this.kind.Identifier ? (parameter.name as Ast.Identifier).text : undefined;
      if (paramName === 'this') return;
      const type = this.typeAt(parameter);
      const relevant = TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection | TypeFlags.TypeParameter;
      if (!(type.flags & relevant)) return;
      const carried = this.facts.carried(type);
      if (carried.length) {
        add(index, [], paramName ?? `arg${index}`, carried, parameter);
        return;
      }
      for (const slot of this.recordSlots(type)) add(index, [slot.name], slot.name, slot.carried, parameter);
    });

    if (!slots.length) return undefined;
    entry = { file: this.file, name: name!, slots };
    this.entries.set(key, entry);
    return entry;
  }

  /**
   * Name of a function literal handed to a project function that calls it:
   * `<Module>_<function>_<prop or callee>`, with an ordinal when the function hands over
   * more than one under that name. Only syntax goes into it.
   */
  private boundName(fn: Ast.ArrowFunction | Ast.FunctionExpression, bound: BoundSite): string {
    const bases = this.boundBases();
    return bases.get(keyOf(fn)) ?? `${this.qualifiedName(this.ownerName(fn))}_${graphqlName(bound.path[0] ?? this.calleeText(bound.node))}`;
  }

  /**
   * The name of a function literal or method written as a property (`{ cell: (todo) =>
   * ... }`, `{ cell(todo) { ... } }`) when another one before it in this module goes by the
   * same name: with an ordinal, `cell_2`, so the items of a list of them (`[{ cell: ... },
   * { cell: ... }]`) each own a fragment. Only syntax goes into it.
   */
  private propertyOrdinal(fn: FnNode): string | undefined {
    const k = this.kind;
    const named = (candidate: FnNode): string | undefined => {
      if (candidate.kind === k.MethodDeclaration && candidate.parameters.length && candidate.parent?.kind === k.ObjectLiteralExpression) return this.functionName(candidate);
      if (!this.isFunctionLiteral(candidate) || !candidate.parameters.length) return undefined;
      let node: Ast.Node = candidate;
      while (node.parent && (node.parent.kind === k.ParenthesizedExpression || node.parent.kind === k.AsExpression || node.parent.kind === k.SatisfiesExpression)) node = node.parent;
      return node.parent?.kind === k.PropertyAssignment ? this.functionName(candidate) : undefined;
    };
    const name = named(fn);
    if (name === undefined) return undefined;
    if (!this.propertyOrdinals) {
      this.propertyOrdinals = new Map();
      const counts = new Map<string, number>();
      this.prepare();
      for (const other of [...this.functions].sort((a, b) => a.pos - b.pos)) {
        const base = named(other);
        if (base === undefined) continue;
        const ordinal = (counts.get(base) ?? 0) + 1;
        counts.set(base, ordinal);
        if (ordinal > 1) this.propertyOrdinals.set(keyOf(other), `${base}_${ordinal}`);
      }
    }
    return this.propertyOrdinals.get(keyOf(fn));
  }

  /** The named function a node is in, or the module. */
  private ownerName(node: Ast.Node): string | undefined {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (!this.isFnNode(parent)) continue;
      const name = this.functionName(parent);
      if (name) return name;
    }
    return undefined;
  }

  /** `boundName` of every function literal handed to a call or JSX element, in source order. */
  private boundBases(): ReadonlyMap<string, string> {
    if (this.boundNames) return this.boundNames;
    const names = new Map<string, string>();
    const ordinals = new Map<string, number>();
    this.prepare();
    for (const fn of this.functions) {
      if (!this.isFunctionLiteral(fn)) continue;
      const site = this.callbackSite(fn);
      if (!site) continue;
      const base = `${this.qualifiedName(this.ownerName(fn))}_${graphqlName(site.name ?? this.calleeText(site.node))}`;
      const ordinal = (ordinals.get(base) ?? 0) + 1;
      ordinals.set(base, ordinal);
      names.set(keyOf(fn), ordinal > 1 ? `${base}_${ordinal}` : base);
    }
    return (this.boundNames = names);
  }

  /**
   * Whether a function's fragment is for a signal of the data (`{ todo }: { todo: ReadonlySignal<Todo | undefined> }`,
   * which reads `todo.value`): its fixture is `signal(mock<Todo>(...))`.
   */
  takesSignal(fragment: FragmentIR): boolean {
    const fn = this.fragmentFns.get(fragment);
    const slot = fn && this.entryOf(fn)?.slots.find((candidate) => candidate.fragment === fragment.name);
    const parameter = slot && fn.parameters[slot.index];
    if (!parameter) return false;
    let type = this.typeAt(parameter);
    for (const name of slot.path) {
      const property = this.checker.getPropertyOfType(this.checker.getNonNullableType(type), name);
      if (!property) return false;
      type = this.checker.getTypeOfSymbol(property);
    }
    return this.isSignalType(type);
  }

  private fragmentFor(fn: FnNode, slot: Slot): FragmentIR {
    let fragment = this.fragments.get(slot.fragment);
    if (!fragment) {
      fragment = {
        kind: 'fragment',
        name: slot.fragment,
        on: slot.on,
        file: this.file,
        set: createSelectionSet(slot.on),
        arguments: [],
        start: fn.getStart(this.sourceFile),
        end: fn.end,
      };
      this.fragments.set(slot.fragment, fragment);
      this.fragmentFns.set(fragment, fn);
    }
    return fragment;
  }

  private slotTarget(param: ParamPath): readonly Target[] {
    const entry = this.entryOf(param.fn);
    const slot = entry?.slots.find(
      (candidate) =>
        candidate.index === param.index &&
        candidate.path.length === param.path.length &&
        candidate.path.every((segment, index) => segment === param.path[index]),
    );
    if (!slot) return EMPTY.targets;
    const fragment = this.fragmentFor(param.fn, slot);
    return [{ set: fragment.set, root: fragment }];
  }

  // ---------------------------------------------------------------------------
  // Operations
  // ---------------------------------------------------------------------------

  /** Which entry point of the generated module a call calls (`startQuery`, `refetch`, ...), if any. */
  private generatedEntry(call: Ast.CallExpression): string | undefined {
    const callee = this.skipOuter(call.expression);
    const k = this.kind;
    let nameNode: Ast.Node;
    const member = this.calleeMember(callee);
    if (callee.kind === k.Identifier) nameNode = callee;
    else if (member?.name !== undefined) nameNode = member.nameNode;
    else return undefined;
    let symbol = this.symbolAt(nameNode);
    if (!symbol) return undefined;
    if (symbol.flags & this.host.backend.sync.SymbolFlags.Alias) symbol = this.facts.aliased(symbol);
    return symbol.declarations.some((declaration) => declaration.path === this.host.generatedPath) ? symbol.name : undefined;
  }

  /**
   * `executor.field(...)` where the receiver is the generated `$Mutation` /
   * `$Subscription` interface. Detected by type, so an executor passed around (as a
   * prop, say) still compiles.
   */
  private executorCall(call: Ast.CallExpression): ExecutorCall | undefined {
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    if (callee.kind !== k.PropertyAccessExpression && callee.kind !== k.ElementAccessExpression) return undefined;
    const receiver = (callee as Ast.PropertyAccessExpression).expression;
    const kind = this.facts.executorKind(this.typeAt(receiver));
    if (!kind) return undefined;
    const name =
      callee.kind === k.PropertyAccessExpression
        ? this.nameOfProperty((callee as Ast.PropertyAccessExpression).name)
        : this.executorKey((callee as Ast.ElementAccessExpression).argumentExpression);
    const root = kind === 'mutation' ? this.schema.mutationType : this.schema.subscriptionType;
    const field = name === undefined || !root ? undefined : this.schema.field(root, name);
    return field && { kind, field, receiver };
  }

  /**
   * The field an element access on an executor picks: `executor['field']`, or a key
   * the checker types as one string literal. The key is dropped from the compiled
   * call, so it must not have effects; anything else cannot become an operation.
   */
  private executorKey(key: Ast.Node): string | undefined {
    const k = this.kind;
    const node = this.skipOuter(key);
    if (node.kind === k.StringLiteral || node.kind === k.NoSubstitutionTemplateLiteral) return (node as Ast.StringLiteral).text;
    const type = this.typeAt(node);
    if (this.isEffectFree(node) && type.flags & this.host.backend.sync.TypeFlags.StringLiteral) {
      return (type as Sync.StringLiteralType).value;
    }
    this.report('error', codes.executorKey, key,
      `"${this.text(key)}" does not name one mutation or subscription field. Call the field by name, like ` +
      'executor.field({ ... }), or index with a constant (const field = \'name\'): every call site is compiled into one operation.');
    return undefined;
  }

  /** An expression that can be evaluated any number of times, or not at all: a name or a property chain. */
  private isEffectFree(expression: Ast.Node): boolean {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind === k.Identifier || node.kind === k.ThisKeyword) return true;
    return node.kind === k.PropertyAccessExpression && this.isEffectFree((node as Ast.PropertyAccessExpression).expression);
  }

  /**
   * An expression that dropping from the compiled code loses nothing: no calls,
   * assignments, updates, `delete`, `await` or `yield` anywhere in it.
   */
  private isPure(expression: Ast.Node): boolean {
    const k = this.kind;
    let pure = true;
    const visit = (node: Ast.Node) => {
      if (!pure) return;
      switch (node.kind) {
        case k.CallExpression:
        case k.NewExpression:
        case k.TaggedTemplateExpression:
        case k.DeleteExpression:
        case k.AwaitExpression:
        case k.YieldExpression:
        case k.PostfixUnaryExpression:
          pure = false;
          return;
        case k.PrefixUnaryExpression: {
          const operator = (node as Ast.PrefixUnaryExpression).operator;
          if (operator === k.PlusPlusToken || operator === k.MinusMinusToken) pure = false;
          break;
        }
        case k.BinaryExpression:
          if (this.isAssignment(node)) pure = false;
          break;
      }
      // Function literals in a key are values; their bodies do not run here.
      if (!this.isFunctionBoundary(node)) node.forEachChild(visit);
    };
    visit(expression);
    return pure;
  }

  private operationFor(call: Ast.CallExpression): OperationIR | undefined {
    const key = keyOf(call);
    let operation = this.operationsByCall.get(key);
    if (operation !== undefined) return operation ?? undefined;
    this.operationsByCall.set(key, null);
    const entry = this.schema.queryType ? this.generatedEntry(call) : undefined;
    if (entry === DEFINE_QUERY) return this.definitionOperation(call);
    // `startQuery(definition, arg)` runs the definition's operation.
    if (entry === START_QUERY && call.arguments[0] && this.facts.isDefinition(this.typeAt(call.arguments[0]))) {
      this.checkHookPlace(call, entry);
      return undefined;
    }
    if (entry === START_QUERY && call.arguments.length <= 1 && call.arguments[0]?.kind !== this.kind.SpreadElement) {
      operation = this.createOperation(call, 'query', 'Query', this.schema.queryType!);
      this.operationMeta.get(operation)!.options = call.arguments[0];
      this.checkHookPlace(call, entry);
      return operation;
    }
    if (entry === START_PAGES) {
      this.checkHookPlace(call, entry);
      return this.pagesOperation(call);
    }
    if (this.schema.queryType && this.isAdhocCall(call)) return this.adhocOperation(call);
    const executor = this.executorCall(call);
    return executor && this.executorOperation(call, executor);
  }

  private createOperation(
    call: Ast.CallExpression,
    type: OperationIR['operation'],
    suffix: string,
    rootType: string,
    executor?: ExecutorMeta,
    named?: string,
  ): OperationIR {
    let boundary: Ast.Node | undefined;
    let name: string | undefined = named;
    for (let node = call.parent; node; node = node.parent) {
      if (!this.isFunctionBoundary(node)) continue;
      boundary ??= node;
      if (!name && this.isFnNode(node)) name = this.functionName(node);
      if (name && boundary) break;
    }

    const base = this.qualifiedName(name) + suffix;
    let operationName = base;
    for (let index = 2; this.operations.some((other) => other.name === operationName); index++) {
      operationName = `${base}${index}`;
    }

    const operation: OperationIR = {
      kind: 'operation',
      operation: type,
      name: operationName,
      file: this.file,
      set: createSelectionSet(rootType),
      variables: [],
      start: call.getStart(this.sourceFile),
      end: call.end,
      argsStart: call.expression.end,
    };
    this.operations.push(operation);
    this.operationsByCall.set(keyOf(call), operation);
    this.operationMeta.set(operation, { call, callStart: operation.start, boundary, executor });
    return operation;
  }

  /** The name a function has of its own (a declaration's, or the variable it initializes); undefined for a callback. */
  private ownName(fn: Ast.Node): string | undefined {
    const k = this.kind;
    let name: string | undefined;
    if ((fn.kind === k.FunctionDeclaration || fn.kind === k.FunctionExpression) && (fn as Ast.FunctionDeclaration).name) {
      name = (fn as Ast.FunctionDeclaration).name!.text;
    } else if (fn.kind === k.MethodDeclaration) {
      name = this.nameOfProperty((fn as Ast.MethodDeclaration).name);
    } else if (fn.kind === k.ArrowFunction || fn.kind === k.FunctionExpression) {
      let holder: Ast.Node = fn;
      while (holder.parent && (holder.parent.kind === k.ParenthesizedExpression || holder.parent.kind === k.AsExpression ||
        holder.parent.kind === k.SatisfiesExpression)) holder = holder.parent;
      const declaration = holder.parent?.kind === k.VariableDeclaration ? (holder.parent as Ast.VariableDeclaration) : undefined;
      if (declaration?.name.kind === k.Identifier) name = (declaration.name as Ast.Identifier).text;
    }
    return name;
  }

  /** Whether a function's own name says it runs while rendering: a component's, or a hook's. */
  private rendersByName(name: string): boolean {
    return /^[A-Z]/.test(name) || /^use([A-Z0-9_$]|$)/.test(name);
  }

  /**
   * `startQuery()` and `startPages()` are hooks. In a named function that is neither a
   * component (a capitalized name) nor a hook (`use...`) and that this module calls
   * outside of rendering (in an event handler, an effect, at the top level), the call
   * compiles and then fails at runtime with an invalid hook call: said as a warning,
   * with what to use instead. Such a function called while rendering works, so it is
   * left alone, and so are callbacks.
   */
  private checkHookPlace(call: Ast.CallExpression, entry: string): void {
    const k = this.kind;
    let fn: Ast.Node | undefined = call.parent;
    while (fn && !this.isFunctionBoundary(fn)) fn = fn.parent;
    if (!fn) return;
    const name = this.ownName(fn);
    if (!name || this.rendersByName(name)) return;
    // Where this module calls it: outside of rendering when the call is at the top level, or
    // in a function without a name of its own (a handler) inside a component or hook.
    let outside: Ast.Node | undefined;
    const visit = (node: Ast.Node) => {
      if (outside) return;
      if (node.kind === k.CallExpression) {
        const callee = this.skipOuter((node as Ast.CallExpression).expression);
        if (callee.kind === k.Identifier && (callee as Ast.Identifier).text === name && same(this.declarationOf(callee) ?? callee, this.declaringNode(fn!))) {
          let around: Ast.Node | undefined = node.parent;
          while (around && !this.isFunctionBoundary(around)) around = around.parent;
          const caller = around && this.ownName(around);
          if (!around || (!caller && this.insideRendering(around))) outside = node;
        }
      }
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
    if (!outside) return;
    this.report('warning', codes.queryOutsideComponent, call,
      `${entry}() is a hook, and "${name}" is neither a component (a capitalized name) nor a hook (a name that starts with use), ` +
      `and it is called outside of rendering (${this.host.position(outside)}), where it fails at runtime with an invalid hook call. ` +
      `Rename it to use${name[0]!.toUpperCase()}${name.slice(1)} and call it while rendering; to load data outside of rendering, define ` +
      'the query with defineQuery() and run it with connect(client): api.fetch(definition, arg).');
  }

  /** The node a function's name is declared by: the variable for `const f = () => ...`. */
  private declaringNode(fn: Ast.Node): Ast.Node {
    let holder: Ast.Node = fn;
    while (holder.parent && (holder.parent.kind === this.kind.ParenthesizedExpression || holder.parent.kind === this.kind.AsExpression ||
      holder.parent.kind === this.kind.SatisfiesExpression)) holder = holder.parent;
    return holder.parent?.kind === this.kind.VariableDeclaration ? holder.parent : fn;
  }

  /** Whether a function without a name of its own is nested in a component or a hook (an event handler, an effect). */
  private insideRendering(fn: Ast.Node): boolean {
    for (let node = fn.parent; node; node = node.parent) {
      if (!this.isFunctionBoundary(node)) continue;
      const name = this.ownName(node);
      if (name) return this.rendersByName(name);
    }
    return false;
  }

  /**
   * `startPages(page, next)`: one query operation, run once per page. Named after the
   * binding it is assigned to (`const feed = ...` in `Feed` is `Feed_feedPagesQuery`),
   * so that two lists in one component get names of their own.
   */
  private pagesOperation(call: Ast.CallExpression): OperationIR | undefined {
    const k = this.kind;
    const all = call.arguments.map((arg) => this.skipOuter(arg));
    // `startPages(issue, (issue, after = null) => ..., next)`: schema data first, then the two functions.
    const source = all[0] && all[0].kind !== k.SpreadElement && !this.isFunctionLiteral(all[0]) && all[1] && this.isFunctionLiteral(all[1])
      ? call.arguments[0]!
      : undefined;
    const [page, next, options] = source ? all.slice(1) : all;
    const plain = !options || (options.kind !== this.kind.SpreadElement && !this.isFunctionLiteral(options));
    if (call.arguments.length > (source ? 4 : 3) || !plain || !page || !next || !this.isFunctionLiteral(page) || !this.isFunctionLiteral(next)) {
      this.report('error', codes.pagesCallbacks, call,
        `${START_PAGES}() takes two functions written inline: the page, (query, after = null) => query.field({ ..., after }), ` +
        'and the parameter of the page after one, (page, after) => ... or undefined. The compiler builds the query from the first one ' +
        'and computes its variables per page, so it has to see both. For a list that belongs to an entity, its data comes first: ' +
        `${START_PAGES}(issue, (issue, after = null) => issue.comments({ first: 10, after }), next).`);
      return undefined;
    }
    const shape = (fn: Ast.ArrowFunction | Ast.FunctionExpression, what: string): boolean => {
      const flags = fn.modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword) || (fn as Ast.FunctionExpression).asteriskToken;
      const rest = fn.parameters.find((parameter) => parameter.dotDotDotToken);
      if (!flags && !rest && fn.parameters.length <= 2) return true;
      this.rejectedPages.add(keyOf(fn));
      this.report('error', codes.pagesShape, rest ?? fn,
        `The ${what} of ${START_PAGES}() must be a plain function of at most two parameters, (query, after) for the page and ` +
        '(page, after) for the next parameter, without rest parameters, async or function*: it runs while rendering, once per page.');
      return false;
    };
    if (!shape(page, 'page function') || !shape(next, 'second function')) return undefined;

    let holder: Ast.Node = call;
    while (holder.parent && (holder.parent.kind === k.ParenthesizedExpression || holder.parent.kind === k.AsExpression ||
      holder.parent.kind === k.SatisfiesExpression || holder.parent.kind === k.NonNullExpression)) holder = holder.parent;
    const declaration = holder.parent?.kind === k.VariableDeclaration ? (holder.parent as Ast.VariableDeclaration) : undefined;
    const binding = declaration?.name.kind === k.Identifier ? `_${graphqlName((declaration.name as Ast.Identifier).text)}` : '';
    const operation = this.createOperation(call, 'query', `${binding}PagesQuery`, this.schema.queryType!);
    const nested = source ? { source, refetchFrom: this.refetchFromIn(options) } : undefined;
    this.operationMeta.get(operation)!.pages = { kind: 'pages', page, next, param: page.parameters[1], nested };
    return operation;
  }

  /** The `refetchFrom` function literal of a nested feed's options object. */
  private refetchFromIn(options: Ast.Node | undefined): Ast.ArrowFunction | Ast.FunctionExpression | undefined {
    const k = this.kind;
    if (!options || options.kind !== k.ObjectLiteralExpression) return undefined;
    for (const property of (options as Ast.ObjectLiteralExpression).properties) {
      if (property.kind !== k.PropertyAssignment || this.nameOfProperty((property as Ast.PropertyAssignment).name) !== 'refetchFrom') continue;
      const value = this.skipOuter((property as Ast.PropertyAssignment).initializer);
      return this.isFunctionLiteral(value) ? (value as Ast.ArrowFunction) : undefined;
    }
    return undefined;
  }

  /** The `refetchFrom` property of a nested feed's options, when it is not a function written there (reported). */
  private refetchFromProperty(options: Ast.Node | undefined): Ast.PropertyAssignment | undefined {
    const k = this.kind;
    if (!options || options.kind !== k.ObjectLiteralExpression) return undefined;
    return (options as Ast.ObjectLiteralExpression).properties.find((property) =>
      (property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment) &&
      this.nameOfProperty((property as Ast.PropertyAssignment).name) === 'refetchFrom') as Ast.PropertyAssignment | undefined;
  }

  /**
   * The refetch path of a nested feed, built once: none for the query root itself; the
   * call's `refetchFrom`; the config's `refetch` field for the type; `node(id:)` for a type
   * that implements Node. Reported at the call when there is none.
   */
  private nestedPath(operation: OperationIR, meta: PagesMeta): NestedPath | undefined {
    const nested = meta.nested!;
    if (nested.path !== undefined) return nested.path ?? undefined;
    nested.path = null;
    const built = this.buildNestedPath(operation, meta, nested);
    nested.path = built ?? null;
    if (built) {
      const parent = this.resolve(nested.source).targets[0]?.root.name ?? '';
      operation.feed = { path: built.path, keys: built.keys, type: built.type, via: built.via, parent };
    }
    return built;
  }

  private buildNestedPath(operation: OperationIR, meta: PagesMeta, nested: NestedMeta): NestedPath | undefined {
    const { source } = nested;
    const { call } = this.operationMeta.get(operation)!;
    const queryType = this.schema.queryType!;
    const value = this.resolve(source);
    const typenames = this.carriedAt(source);
    const text = this.text(source);
    const own = this.functionName(this.functionOf(call) as FnNode) ?? 'this function';
    if (!value.targets.length || !typenames.length) {
      if (value.why === REPORTED) return undefined;
      this.report('error', codes.pagesSource, source,
        `"${text}" is not schema data ${own} received, so ${START_PAGES}() cannot read its first page from the query it comes from. ` +
        `Pass a parameter or prop typed with a schema type (issue: Issue), data from ${START_QUERY}() in ${own}, or the query root; ` +
        `for a list of its own, leave it out: ${START_PAGES}((query, after = null) => query.field({ ..., after }), next).` +
        (value.why ? ` (${value.why})` : ''));
      return undefined;
    }
    // Its key becomes a variable of every later page: it must be known when the list starts.
    if (!this.canHoist(source, operation)) {
      this.report('error', codes.pagesSource, source,
        `"${text}" must be known where ${START_PAGES}() is called, because later pages are asked for with its key: pass a parameter ` +
        `of ${own}, or a const read from data before the call, without calling functions.`);
      return undefined;
    }
    if (value.targets.every((target) => target.root.kind === 'operation' && target.set === target.root.set && target.set.type === queryType)) {
      return { entity: operation.set, path: [], keys: [], type: queryType, via: 'root' };
    }
    const type = typenames.length === 1 ? typenames[0]! : this.schema.typeConditionFor(typenames);
    if (!type) {
      this.report('error', codes.pagesSource, source, `No GraphQL type covers ${typenames.join(' | ')}, the types "${text}" may be.`);
      return undefined;
    }
    const sourceText = this.hoistText(source);
    const entityIn = (set: SelectionSet): SelectionSet => {
      if (set.type === type) return set;
      let inline = set.inline.get(type);
      if (!inline) set.inline.set(type, (inline = createSelectionSet(type)));
      return inline;
    };
    const selectKeys = (keys: readonly string[], entity: SelectionSet) => {
      for (const key of keys) {
        this.selectField(value.targets, typenames, key, source);
        if (!entity.fields.has(key)) entity.fields.set(key, { key, name: key, args: [], set: undefined, cond: null });
      }
    };
    /** A root field taking the entity's key fields: `node(id: $id)`, `issue(number: $number)`. */
    const byKey = (name: string, via: string): NestedPath => {
      const field = this.schema.field(queryType, name)!;
      const args: Argument[] = field.args.map((arg) => ({
        name: arg.name,
        value: { kind: 'variable', name: this.addVariable(operation, arg.name, String(arg.type), `${sourceText}.${arg.name}`, source) },
      }));
      const key = args.length ? `${name}_${shortHash(printArguments(args))}` : name;
      let node = operation.set.fields.get(key);
      if (!node) operation.set.fields.set(key, (node = { key, name, args, set: createSelectionSet(this.schema.compositeFieldType(field)!), cond: null }));
      const entity = entityIn(node.set!);
      const keys = field.args.map((arg) => arg.name);
      selectKeys(keys, entity);
      return { entity, path: [key], keys, type, via };
    };

    if (nested.refetchFrom) return this.refetchFromPath(operation, nested.refetchFrom, type, entityIn, selectKeys);
    const property = this.refetchFromProperty(call.arguments[3]);
    if (property) {
      this.report('error', codes.refetchFromType, property,
        `Write refetchFrom as a function in the call, refetchFrom: (query) => query.field({ ... }), so the compiler can build the query of ` +
        'later pages from it.');
      return undefined;
    }
    const configured = this.host.refetchFieldOf(type);
    if (configured !== undefined) {
      const problem = refetchProblem(this.schema, type, configured);
      if (problem) {
        this.report('error', codes.refetchConfig, call, `The config's refetch: { ${type}: '${configured}' } does not fit the schema: ${problem}`);
        return undefined;
      }
      return byKey(configured, `config:${configured}`);
    }
    const node = this.schema.field(queryType, 'node');
    if (node && !refetchProblem(this.schema, type, 'node') && this.schema.possibleTypes(getNamedType(node.type).name).includes(typenames[0]!)) {
      return byKey('node', 'node');
    }
    const candidate = Object.values(this.schema.schema.getQueryType()!.getFields()).find((field) =>
      this.schema.possibleTypes(getNamedType(field.type).name).includes(type));
    const name = candidate?.name ?? graphqlName(type[0]!.toLowerCase() + type.slice(1));
    const args = candidate?.args.length ? `{ ${candidate.args.map((arg) => `${arg.name}: ${text}.${arg.name}`).join(', ')} }` : `{ ... }`;
    this.report('error', codes.nestedNoRefetchPath, call,
      `Later pages of this list are read from ${type} again by its key, and the compiler finds no way to: ${type} does not implement Node ` +
      `with a node(id:) query field, and the config names no field for it. Add one to nogql.config.ts, refetch: { ${type}: '${name}' } ` +
      `(a Query field that returns ${type} and takes its key fields as arguments), or give the call one, ` +
      `{ refetchFrom: (query) => query.${name}(${args}) }.`);
    return undefined;
  }

  /** The path `refetchFrom` returns: the entity of its type in the pages operation, with its key fields. */
  private refetchFromPath(
    operation: OperationIR,
    fn: Ast.ArrowFunction | Ast.FunctionExpression,
    type: string,
    entityIn: (set: SelectionSet) => SelectionSet,
    selectKeys: (keys: readonly string[], entity: SelectionSet) => void,
  ): NestedPath | undefined {
    const returned = this.union(this.returnsOf(fn));
    const sets = returned.targets.filter((target) => target.root === operation).map((target) => target.set);
    const set = sets.find((candidate) => this.schema.possibleTypes(candidate.type).includes(type) || candidate.type === type);
    if (!set) {
      const got = sets.length ? sets.map((candidate) => candidate.type).join(' | ') : 'nothing read from the query it is given';
      this.report('error', codes.refetchFromType, fn,
        `refetchFrom must return the ${type} the list belongs to, read from the query it is given, and returns ${got}. ` +
        `Read it by a root field: refetchFrom: (query) => query.${graphqlName(type[0]!.toLowerCase() + type.slice(1))}({ ... }).`);
      return undefined;
    }
    const entity = entityIn(set);
    const path = responsePath(operation.set, set);
    if (!path) return undefined;
    const keys = this.host.identityOf(type);
    selectKeys(keys, entity);
    return { entity, path, keys, type, via: 'refetchFrom' };
  }

  /**
   * The value an expression of a nested feed's page function has where page one is read
   * (any root but its pages operation): the page parameter at its default. Undefined for
   * any other expression; null when the default is not a constant (reported at the default).
   */
  private pageDefault(expression: Ast.Node, root: RootIR): { value: JsLiteral } | null | undefined {
    const k = this.kind;
    const names: string[] = [];
    let node = this.skipOuter(expression);
    while (node.kind === k.PropertyAccessExpression) {
      names.unshift((node as Ast.PropertyAccessExpression).name.text);
      node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    }
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (!declaration || (declaration.kind !== k.Parameter && declaration.kind !== k.BindingElement)) return undefined;
    let parameter: Ast.Node | undefined = declaration;
    const path: string[] = [];
    let plain = true;
    while (parameter && parameter.kind === k.BindingElement) {
      const element = parameter as Ast.BindingElement;
      if (element.parent.kind !== k.ObjectBindingPattern || element.initializer) plain = false;
      path.unshift(this.nameOfProperty((element.propertyName ?? element.name) as Ast.PropertyName) ?? '');
      parameter = element.parent.parent;
    }
    if (parameter?.kind !== k.Parameter) return undefined;
    const pages = this.pagesOf(parameter.parent);
    if (!pages || pages.role !== 0 || !pages.meta.nested || !same(pages.meta.param, parameter) || pages.operation === root) return undefined;
    if (!plain) return null;
    const initializer = (parameter as Ast.ParameterDeclaration).initializer;
    let value = initializer ? this.literalOf(initializer)?.value : undefined;
    for (const name of [...path, ...names]) {
      value = typeof value === 'object' && value !== null && !Array.isArray(value) && Object.hasOwn(value, name) ? (value as Record<string, JsLiteral>)[name] : undefined;
    }
    return value === undefined ? null : { value };
  }

  /** The page function of a nested feed an expression is in. */
  private nestedPageAround(expression: Ast.Node): PagesMeta | undefined {
    for (let node = expression.parent; node; node = node.parent) {
      if (!this.isFunctionLiteral(node)) continue;
      const pages = this.pagesOf(node);
      if (pages?.role === 0 && pages.meta.nested) return pages.meta;
    }
    return undefined;
  }

  /** The nested feed whose `refetchFrom` a function literal is. */
  private refetchFromOf(fn: Ast.Node): { operation: OperationIR; meta: PagesMeta } | undefined {
    const k = this.kind;
    if (!this.isFunctionLiteral(fn)) return undefined;
    let node: Ast.Node = fn;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const property = node.parent;
    if (property?.kind !== k.PropertyAssignment || this.nameOfProperty((property as Ast.PropertyAssignment).name) !== 'refetchFrom') return undefined;
    let options: Ast.Node = property.parent;
    while (options.parent && this.isWrapper(options.parent)) options = options.parent;
    const call = options.parent;
    if (call?.kind !== k.CallExpression || !(call as Ast.CallExpression).arguments.some((arg) => same(this.skipOuter(arg), this.skipOuter(options)))) return undefined;
    if (!this.collected && !this.preparing) this.prepare();
    const operation = this.operationFor(call as Ast.CallExpression);
    const meta = operation && this.operationMeta.get(operation)?.pages;
    return operation && meta?.nested && same(meta.nested.refetchFrom, fn) ? { operation, meta } : undefined;
  }

  /**
   * `export const issue = defineQuery((query, number: number) => query.issue({ number }))`:
   * the callback is the body of one query operation, named after the binding
   * (`issue_issueQuery` in `issue.ts` is `issueQuery`), and its argument is a page
   * parameter: what it computes becomes the variables, per argument. Readers anywhere in
   * the project add to it through consumer fragments, as callers of a hook do.
   */
  private definitionOperation(call: Ast.CallExpression): OperationIR | undefined {
    const k = this.kind;
    const callback = call.arguments[0] && this.skipOuter(call.arguments[0]);
    const declaration = this.definitionBinding(call);
    const name = declaration && (declaration.name as Ast.Identifier).text;
    if (call.arguments.length !== 1 || !callback || !this.isFunctionLiteral(callback)) {
      this.report('error', codes.definitionPlacement, call,
        `${DEFINE_QUERY}() takes one function written inline, (query, arg) => ...: the compiler builds the operation from its body ` +
        'and computes the variables from its argument, so it has to see the function itself.');
      return undefined;
    }
    if (!name || !this.isModuleLevel(declaration!)) {
      this.report('error', codes.definitionPlacement, call,
        `A definition is a module-level const: export const ${name ?? 'issue'} = ${DEFINE_QUERY}((query, arg) => ...). The binding names the ` +
        'operation, and every reader in the project finds it by that name; one made inside a function, a component or a factory ' +
        'would be a new definition each time it runs. Move it to the top level of a module and pass what changes as its argument.');
    }
    const async = callback.modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword) || (callback as Ast.FunctionExpression).asteriskToken;
    const rest = callback.parameters.find((parameter) => parameter.dotDotDotToken);
    if (async || rest || callback.parameters.length > 2) {
      this.report('error', codes.definitionShape, rest ?? callback.parameters[2] ?? callback,
        `The callback of ${DEFINE_QUERY}() takes the query and at most one argument, (query, arg) => ..., and returns synchronously. ` +
        'Pass several values as one object: (query, { owner, name }: { owner: string; name: string }) => query.repository({ owner, name }).');
    }
    const operation = this.createOperation(call, 'query', 'Query', this.schema.queryType!, undefined, name ?? this.ownerName(call));
    operation.definition = name ?? DEFINE_QUERY;
    operation.outsideRender = `the definition "${operation.definition}" runs outside components (api.preload, api.fetch, a route loader)`;
    this.operationMeta.get(operation)!.pages = { kind: 'definition', page: callback, next: undefined, param: callback.parameters[1], name };
    return operation;
  }

  /** The `const` a `defineQuery()` call initializes, through parentheses and `as`. */
  private definitionBinding(call: Ast.CallExpression): Ast.VariableDeclaration | undefined {
    const k = this.kind;
    let holder: Ast.Node = call;
    while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
    const declaration = holder.parent;
    if (declaration?.kind !== k.VariableDeclaration) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    return variable.name.kind === k.Identifier && this.isConstName(variable.name) ? variable : undefined;
  }

  /** Whether a variable is declared at the top level of its module. */
  private isModuleLevel(declaration: Ast.VariableDeclaration): boolean {
    const statement = declaration.parent?.parent;
    return statement?.kind === this.kind.VariableStatement && statement.parent?.kind === this.kind.SourceFile;
  }

  /** `api.query(callback)` on what `connect(client)` returned. */
  private isAdhocCall(call: Ast.CallExpression): boolean {
    const member = this.calleeMember(this.skipOuter(call.expression));
    return member?.name === 'query' && this.facts.isApi(this.typeAt(member.receiver));
  }

  /**
   * `api.query((query) => ...)`: an operation of its own, like a mutation call site.
   * Named after the binding it is assigned to, like a feed; the values the callback
   * captures are computed when the call runs.
   */
  private adhocOperation(call: Ast.CallExpression): OperationIR | undefined {
    const k = this.kind;
    const callback = call.arguments[0] && this.skipOuter(call.arguments[0]);
    if (!callback || !this.isFunctionLiteral(callback)) {
      this.report('error', codes.adhocCallback, call,
        'api.query() takes a function written inline, (query) => query.field(...): the call is compiled into an operation ' +
        'of its own, built from what the function reads.');
      return undefined;
    }
    const async = callback.modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword) || (callback as Ast.FunctionExpression).asteriskToken;
    if (async || callback.parameters.length > 1) {
      this.report('error', codes.adhocCallback, callback.parameters[1] ?? callback,
        'The function of api.query() takes the query root only and returns synchronously what it reads: (query) => query.todos({ limit }). ' +
        'Values it needs are captured from around the call, where they are evaluated when the call runs.');
    }
    let holder: Ast.Node = call;
    while (holder.parent && (this.isWrapper(holder.parent) || holder.parent.kind === k.AwaitExpression)) holder = holder.parent;
    const declaration = holder.parent?.kind === k.VariableDeclaration ? (holder.parent as Ast.VariableDeclaration) : undefined;
    const binding = declaration?.name.kind === k.Identifier ? `_${graphqlName((declaration.name as Ast.Identifier).text)}` : '';
    const operation = this.createOperation(call, 'query', `${binding}Query`, this.schema.queryType!);
    operation.outsideRender = 'api.query() computes its variables when it is called, outside rendering';
    this.operationMeta.get(operation)!.pages = { kind: 'adhoc', page: callback, next: undefined, param: undefined };
    return operation;
  }

  /**
   * The callback of the definition an expression names: a `const` initialized with
   * `defineQuery(...)`, by its name, through imports and namespace imports, or the call
   * itself. Undefined for anything else (a parameter, a property of an object).
   */
  definitionOf(expression: Ast.Node): (Ast.ArrowFunction | Ast.FunctionExpression) | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    let call: Ast.Node | undefined;
    if (node.kind === k.CallExpression) call = node;
    else {
      const name = node.kind === k.Identifier ? node : node.kind === k.PropertyAccessExpression ? (node as Ast.PropertyAccessExpression).name : undefined;
      const declaration = name && this.declarationOf(name);
      if (!declaration || declaration.kind !== k.VariableDeclaration) return undefined;
      const variable = declaration as Ast.VariableDeclaration;
      if (variable.name.kind !== k.Identifier || !this.isConstName(variable.name) || !variable.initializer) return undefined;
      call = this.skipOuter(variable.initializer);
    }
    if (call.kind !== k.CallExpression || this.generatedEntry(call as Ast.CallExpression) !== DEFINE_QUERY) return undefined;
    const callback = (call as Ast.CallExpression).arguments[0];
    const fn = callback && this.skipOuter(callback);
    return fn && this.isFunctionLiteral(fn) ? fn : undefined;
  }

  /**
   * How a call runs a definition: `startQuery(def, ...)`, or `preload`, `fetch` or
   * `watch` of what `connect(client)` returned. Undefined for any other call.
   */
  definitionUse(call: Ast.CallExpression): DefinitionUse | undefined {
    const key = keyOf(call);
    const known = this.definitionUses.get(key);
    if (known !== undefined) return known ?? undefined;
    const use = this.definitionUseUncached(call);
    this.definitionUses.set(key, use ?? null);
    return use;
  }

  private definitionUseUncached(call: Ast.CallExpression): DefinitionUse | undefined {
    const k = this.kind;
    const arg = call.arguments[0];
    if (!arg || arg.kind === k.SpreadElement || this.skipOuter(arg).kind === k.ObjectLiteralExpression) return undefined;
    const callee = this.skipOuter(call.expression);
    let kind: DefinitionUse['kind'] | undefined;
    const member = this.calleeMember(callee);
    if (member && (member.name === 'preload' || member.name === 'fetch' || member.name === 'watch' || member.name === LIVE)) {
      if (this.facts.isApi(this.typeAt(member.receiver))) kind = member.name === 'preload' ? 'preload' : member.name === LIVE ? 'live' : member.name;
    } else if ((callee.kind === k.Identifier || member) && this.generatedEntry(call) === START_QUERY && this.facts.isDefinition(this.typeAt(arg))) {
      kind = 'start';
    }
    return kind && { kind, arg, fn: this.definitionOf(arg) };
  }

  /**
   * A definition is run by its name: the compiler links what each reader reads into its
   * operation, so it has to know which definition a call runs. A preload reads nothing,
   * so any definition will do there. A watch listener is read like a callback written
   * where the data is: inline.
   */
  private checkDefinitionUses(calls: readonly CallLike[]): void {
    const k = this.kind;
    for (const call of calls) {
      if (call.kind !== k.CallExpression) continue;
      this.checkStream(call as Ast.CallExpression);
      const use = this.definitionUse(call as Ast.CallExpression);
      if (!use) continue;
      const entry = use.kind === 'start' ? `${START_QUERY}()` : `api.${use.kind}()`;
      if (!use.fn && !(use.kind === 'preload' && this.facts.isDefinition(this.typeAt(use.arg)))) {
        this.report('error', codes.notADefinition, use.arg,
          `${entry} runs a definition, and the compiler cannot tell which one "${this.text(use.arg)}" is, so what is read from its result ` +
          `would not be fetched. Pass a definition by its name, as it is declared or imported: export const todo = ${DEFINE_QUERY}(...), ` +
          `then ${use.kind === 'start' ? `${START_QUERY}(todo, id)` : `api.${use.kind}(todo, id)`}.`);
        continue;
      }
      if (use.kind === 'live') this.checkLive(call as Ast.CallExpression, use);
      if (use.kind !== 'watch') continue;
      const args = (call as Ast.CallExpression).arguments;
      const listener = args[args.length - 1];
      if (args.length >= 2 && listener && !this.isFunctionLiteral(this.skipOuter(listener))) {
        this.report('error', codes.watchListener, listener,
          `Write the listener of api.watch() inline, (state) => ..., so the compiler sees what it reads from state.data and fetches it.`);
      }
    }
  }

  /**
   * A subscription of `connect(client)` is read with `for await`, directly or through a
   * const: what the loop variable reads is selected. Iterated any other way (`.next()`,
   * passed on, returned), the events' fields could not be followed.
   */
  private checkStream(call: Ast.CallExpression): void {
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    if (callee.kind !== k.PropertyAccessExpression && callee.kind !== k.ElementAccessExpression) return;
    if (!this.facts.isStream(this.typeAt((callee as Ast.PropertyAccessExpression).expression))) return;
    const outer = (node: Ast.Node) => {
      while (node.parent && this.isWrapper(node.parent)) node = node.parent;
      return node;
    };
    const iterated = (node: Ast.Node) =>
      node.parent?.kind === k.ForOfStatement && !!(node.parent as Ast.ForOfStatement).awaitModifier && same((node.parent as Ast.ForOfStatement).expression, node);
    const node = outer(call);
    if (iterated(node)) return;
    const declaration = node.parent;
    let ok = false;
    if (declaration?.kind === k.VariableDeclaration && same((declaration as Ast.VariableDeclaration).initializer, node) && this.isConstName((declaration as Ast.VariableDeclaration).name)) {
      const name = (declaration as Ast.VariableDeclaration).name;
      ok = true;
      const visit = (child: Ast.Node): void => {
        if (!ok) return;
        if (child.kind === k.Identifier && !same(child, name) && same(this.declarationOf(child), declaration)) ok = iterated(outer(child));
        child.forEachChild(visit);
      };
      (this.functionOf(call) ?? this.sourceFile).forEachChild(visit);
    }
    if (ok) return;
    this.report('error', codes.streamUse, call,
      `Read the events of ${this.text(call.expression)}() with for await (const event of ...) { ... }: what the loop reads from each ` +
      'event is selected. Iterated another way (next(), passed on or returned), the compiler cannot follow the events, and their ' +
      'fields would not be fetched. Breaking out of the loop unsubscribes.');
  }

  /** Whether a function is the callback of a `defineQuery()` call, in any module. */
  private isDefinitionCallback(fn: FnNode): boolean {
    if (!this.isFunctionLiteral(fn)) return false;
    let node: Ast.Node = fn;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const call = node.parent;
    return call?.kind === this.kind.CallExpression && this.generatedEntry(call as Ast.CallExpression) === DEFINE_QUERY;
  }

  /** The `api.watch(def, arg, listener)` call a function literal is the listener of. */
  private watchOf(fn: Ast.Node): { call: Ast.CallExpression; use: DefinitionUse } | undefined {
    if (!this.isFunctionLiteral(fn)) return undefined;
    let node: Ast.Node = fn;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const call = node.parent;
    if (call?.kind !== this.kind.CallExpression) return undefined;
    const args = (call as Ast.CallExpression).arguments;
    if (!same(args[args.length - 1], node) || args.length < 2) return undefined;
    const use = this.definitionUse(call as Ast.CallExpression);
    return use?.kind === 'watch' ? { call: call as Ast.CallExpression, use } : undefined;
  }

  /** The `startPages()` operation a function is the page function (0) or second function (1) of. */
  private pagesOf(fn: Ast.Node): { operation: OperationIR; meta: PagesMeta; role: 0 | 1 } | undefined {
    if (!this.isFunctionLiteral(fn)) return undefined;
    let node: Ast.Node = fn;
    while (node.parent && (node.parent.kind === this.kind.ParenthesizedExpression || node.parent.kind === this.kind.AsExpression ||
      node.parent.kind === this.kind.SatisfiesExpression)) node = node.parent;
    const call = node.parent;
    if (!call || call.kind !== this.kind.CallExpression || !(call as Ast.CallExpression).arguments.some((arg) => same(arg, node))) return undefined;
    // Operations get their names in source order, whichever module asks first.
    if (!this.collected && !this.preparing) this.prepare();
    const operation = this.operationFor(call as Ast.CallExpression);
    const meta = operation && this.operationMeta.get(operation)?.pages;
    if (!operation || !meta) return undefined;
    if (same(meta.page, fn)) return { operation, meta, role: 0 };
    return same(meta.next, fn) ? { operation, meta, role: 1 } : undefined;
  }

  /**
   * A mutation or subscription: one operation per call site, selecting the one root
   * field that is called. Its arguments stay where they are written and become
   * variables; fields read from the result are added below the root field.
   */
  private executorOperation(call: Ast.CallExpression, executorCall: ExecutorCall): OperationIR {
    const { kind, field } = executorCall;
    const rootType = (kind === 'mutation' ? this.schema.mutationType : this.schema.subscriptionType)!;
    const suffix = `_${graphqlName(field.name)}${kind === 'mutation' ? 'Mutation' : 'Subscription'}`;
    const childType = this.schema.compositeFieldType(field);
    const executor: ExecutorMeta = {
      ...executorCall,
      args: field.args.length ? call.arguments[0] : undefined,
      passthrough: undefined,
      target: childType ? createSelectionSet(childType) : undefined,
    };
    const operation = this.createOperation(call, kind, suffix, rootType, executor);
    operation.outsideRender = `a ${kind} is sent where it is called, which may be outside rendering (an event handler)`;
    const spread = call.arguments.find((arg) => arg.kind === this.kind.SpreadElement);
    if (spread) {
      // The compiled call puts the artifact first and the variables in their own
      // position; a spread hides which of its values goes where.
      executor.args = undefined;
      this.report('error', codes.executorSpread, spread,
        `Pass the arguments of ${field.name}() one by one instead of spreading "${this.text(spread)}": ` +
        `${field.name}(${field.args.length ? 'args, ' : ''}${kind === 'subscription' ? 'reducer, ' : ''}options), ` +
        'leaving out what you do not need, so the compiler can see the arguments object and the options.');
    }

    let args: readonly Argument[] = [];
    const value = executor.args && this.skipOuter(executor.args);
    // Declared all the same, so the only error is the one above.
    if (spread) args = this.passthroughArguments(field, operation, executor, spread);
    else if (value && !(value.kind === this.kind.Identifier && (value as Ast.Identifier).text === 'undefined')) {
      if (this.isArgumentsLiteral(value)) {
        const printed = this.fieldArguments(field, call, operation);
        if (printed !== undefined) args = printed;
      } else {
        args = this.passthroughArguments(field, operation, executor, value);
      }
    }
    // A value that turns out `undefined` is left out of the variables; the variable
    // then needs the argument's default, or the server rejects a required one.
    for (const arg of args) {
      const fallback = arg.value.kind === 'variable' && printDefault(field.args.find((candidate) => candidate.name === arg.name)!);
      const variable = fallback && operation.variables.find((candidate) => candidate.name === (arg.value as { name: string }).name);
      if (variable) variable.default = fallback;
    }
    // The only root field, so it needs no alias: the runtime returns `data[field]`.
    operation.set.fields.set(field.name, { key: field.name, name: field.name, args, set: executor.target, cond: null });
    if (kind === 'subscription' && !spread) this.findReducer(call, executor);
    if (kind === 'mutation' && !spread) {
      const host = this.optimisticHost();
      const options = call.arguments[field.args.length ? 1 : 0];
      const read = readOptions(host, options, `${field.name}()`);
      if (read.optimistic) operation.optimistic = optimisticShape(host, field, read.optimistic, executor.target);
      const entities: NonNullable<OperationIR['entities']> = {};
      listOptions(this.listOptionsHost(host), field, read, entities);
      if (Object.keys(entities).length) operation.entities = entities;
    }
    return operation;
  }

  /** What `remove:` and `insert:` in the options of a mutation call are read with (see `listOptions`). */
  private listOptionsHost(host: OptimisticHost): ListOptionsHost {
    const { TypeFlags } = this.host.backend.sync;
    return {
      ...host,
      typeAt: (node) => this.typeAt(node),
      direct: (type) => this.facts.direct(type),
      carried: (type) => this.facts.carried(type),
      isFeed: (type) => {
        const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
        const present = members.filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined)));
        return present.length > 0 && present.every((member) => member.getSymbol()?.name === 'Pages');
      },
      constantArgument: (node, type) => this.literalArgument(node, type),
      responseKey: (name, args) => (args.length ? `${name}_${shortHash(printArguments(args))}` : name),
      start: (node) => node.getStart(this.sourceFile),
      edit: (start, end, text) => void this.edits.push({ start, end, text }),
      notRead: (access) => void this.notReads.add(keyOf(access)),
      readsKeys: (node) => void this.keyReads.push(node),
      keyOfRead: (access, emit) => void this.keyedReads.push({ access, emit }),
      firstCall: (node) => this.firstCall(node),
    };
  }

  /** An argument value that is a literal, or a constant the checker knows (`PAGE`, `PAGE + 1`): never a variable. */
  private literalArgument(expression: Ast.Node, type: GraphQLInputType): ArgValue | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    const nullable = getNullableType(type) as GraphQLInputType;
    switch (node.kind) {
      case k.NullKeyword:
        return constant('null');
      case k.TrueKeyword:
        return constant('true');
      case k.FalseKeyword:
        return constant('false');
      case k.ArrayLiteralExpression: {
        if (!isListType(nullable)) return undefined;
        const items = (node as Ast.ArrayLiteralExpression).elements.map((element) => this.literalArgument(element, nullable.ofType));
        return items.every((item) => item) ? { kind: 'list', items: items as ArgValue[] } : undefined;
      }
      case k.ObjectLiteralExpression: {
        if (!isInputObjectType(nullable)) return undefined;
        const fields = nullable.getFields();
        const pairs: Argument[] = [];
        for (const property of (node as Ast.ObjectLiteralExpression).properties) {
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : undefined;
          const printed = name !== undefined && fields[name] && value ? this.literalArgument(value, fields[name].type) : undefined;
          if (!printed) return undefined;
          pairs.push({ name: name!, value: printed });
        }
        return { kind: 'object', fields: pairs };
      }
    }
    return this.constantValue(node, type) ?? this.foldedValue(node, type);
  }

  private optimisticHost(): OptimisticHost {
    return {
      kind: this.kind,
      schema: this.schema,
      keyFieldsOf: (type) => this.host.identityOf(type),
      sync: this.host.backend.sync,
      checker: this.checker,
      batch: (requests) => this.host.batch(requests),
      typesOf: (nodes) => {
        this.prefetchTypes(nodes);
        return nodes.map((node) => this.typeAt(node));
      },
      skipOuter: (node) => this.skipOuter(node),
      nameOfProperty: (name) => this.nameOfProperty(name),
      text: (node) => this.text(node),
      report: (code, node, message) => this.report('error', code, node, message),
    };
  }

  /**
   * A subscription's reducer: the argument after the field's arguments, unless it is
   * the options object. Its events and what it returns are read like any other data,
   * so the compiler has to see the function.
   */
  private findReducer(call: Ast.CallExpression, executor: ExecutorMeta): void {
    const k = this.kind;
    const arg = call.arguments[executor.field.args.length ? 1 : 0];
    if (!arg || arg.kind === k.SpreadElement) return;
    const node = this.skipOuter(arg);
    if (node.kind === k.ObjectLiteralExpression) return;
    if (!this.isFunctionLiteral(node)) {
      const { SignatureKind } = this.host.backend.sync;
      const type = this.checker.getNonNullableType(this.typeAt(node));
      if (!this.checker.getSignaturesOfType(type, SignatureKind.Call).length) return; // options
    }
    executor.reducer = arg;
    executor.reducerFn = this.functionFromExpression(node);
    if (executor.reducerFn || (!executor.target && !this.carriedAt(call).length)) return;
    this.report('error', codes.reducerNotTraceable, arg,
      `Cannot see which function "${this.text(arg)}" is, so the fields its events and its result are read with are unknown. ` +
      'Pass the reducer as a function literal, or as the name of a function declared in your code.');
  }

  /** An object literal the compiler can see each argument of. */
  private isArgumentsLiteral(node: Ast.Node): boolean {
    const k = this.kind;
    return (
      node.kind === k.ObjectLiteralExpression &&
      (node as Ast.ObjectLiteralExpression).properties.every(
        (property) => property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment,
      )
    );
  }

  /**
   * Arguments passed as one object the compiler cannot see into (`mutation.addTodo(input)`,
   * as forms produce): every argument of the field becomes a variable of the same
   * name, read off the object once when the call runs (see `executorEdits`).
   */
  private passthroughArguments(
    field: GraphQLField<unknown, unknown>,
    operation: OperationIR,
    executor: ExecutorMeta,
    value: Ast.Node,
  ): Argument[] {
    executor.passthrough = new Map();
    const args: Argument[] = [];
    for (const arg of field.args) {
      const name = this.addVariable(operation, arg.name, String(arg.type), `(${this.text(value)}).${arg.name}`, value);
      executor.passthrough.set(operation.variables.find((variable) => variable.name === name)!, arg.name);
      args.push({ name: arg.name, value: { kind: 'variable', name } });
    }
    return args.sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  /**
   * What an executor call evaluates to: the root field's result, or for a subscription
   * with a reducer, whatever the reducer returns (the event, the previous value, or
   * other data entirely). Only where the call's type carries schema data.
   */
  private executorResult(call: Ast.CallExpression, operation: OperationIR): Value {
    const { target, reducerFn } = this.operationMeta.get(operation)!.executor!;
    const typenames = this.carriedAt(call);
    if (!typenames.length) return EMPTY;
    let targets: readonly Target[];
    if (reducerFn && reducerFn.getSourceFile().fileName === this.file) {
      targets = this.union(this.returnsOf(reducerFn)).targets;
    } else {
      // No reducer, or one declared in another module, which can only return the
      // events (and previous values) it is given.
      targets = target ? [{ set: target, root: operation }] : [];
    }
    targets = this.compatible(targets, typenames);
    return targets.length ? { targets } : EMPTY;
  }

  /** The subscription a reducer literal is passed to: `subscription.field(args, (previous, event) => ...)`. */
  private reducerOf(fn: FnNode): OperationIR | undefined {
    if (!this.isFunctionLiteral(fn)) return undefined;
    const k = this.kind;
    let node: Ast.Node = fn;
    while (
      node.parent &&
      (node.parent.kind === k.ParenthesizedExpression || node.parent.kind === k.AsExpression ||
        node.parent.kind === k.SatisfiesExpression || node.parent.kind === k.NonNullExpression ||
        node.parent.kind === k.TypeAssertionExpression)
    ) {
      node = node.parent;
    }
    const parent = node.parent;
    if (!parent || parent.kind !== k.CallExpression) return undefined;
    const operation = this.operationFor(parent as Ast.CallExpression);
    if (operation?.operation !== 'subscription') return undefined;
    return same(this.operationMeta.get(operation)!.executor!.reducer, node) ? operation : undefined;
  }

  /**
   * A reducer passed by reference (`subscription.todoAdded(args, appendTodo)`) is called
   * with events, so its fragments are spread on the subscription's result.
   */
  private spreadReducer(operation: OperationIR): void {
    const { call, executor } = this.operationMeta.get(operation)!;
    const fn = executor?.reducerFn;
    if (!fn || this.reducerOf(fn)) return;
    const entry = this.host.entryFor(fn);
    if (!entry) return;
    const events = executor.target ? [{ set: executor.target, root: operation }] : [];
    for (const slot of entry.slots) {
      if (slot.index > 1 || slot.path.length) continue;
      // The previous value is what the reducer returned before: what the call evaluates
      // to, which can include the reducer's own fragments (not spread into themselves).
      const targets = slot.index === 1 ? events : this.resolve(call).targets.filter((target) => target.root.name !== slot.fragment);
      this.addSpread(targets, slot, entry, executor.reducer!, undefined);
    }
  }

  /** Applies the rewrites that fall inside a range to the source text of that range. */
  private textWithEdits(start: number, end: number, edits: readonly Edit[]): string {
    let text = this.sourceFile.text.slice(start, end);
    const inside = outermost(edits.filter((edit) => edit.start >= start && edit.end <= end)).sort((a, b) => b.start - a.start);
    for (const edit of inside) text = text.slice(0, edit.start - start) + edit.text + text.slice(edit.end - start);
    return text;
  }

  /**
   * Rewrites `executor.field(args, ...rest)` into `executor(artifact, "field", variables, ...rest)`.
   * Argument values keep their place, so they run once, in source order, when the call does.
   */
  private executorEdits(operation: OperationIR, inner: readonly Edit[], linked: readonly VariableDef[]): Edit[] {
    const { call, executor } = this.operationMeta.get(operation)!;
    const { args, passthrough, receiver, field } = executor!;
    const source = (node: Ast.Node) => this.textWithEdits(node.getStart(this.sourceFile), node.end, inner);

    const entries: string[] = [];
    // The linked variables: the call's own, minus any linking found unused, plus those
    // the fragments spread on the result need. The latter are evaluated here too.
    for (const variable of linked) {
      if (passthrough?.has(variable)) continue;
      const node = this.inPlace.get(variable);
      entries.push(`${variable.name}: ${node ? source(node) : variable.expr}`);
    }
    let variables: string | undefined = entries.length ? `{ ${entries.join(', ')} }` : undefined;
    if (passthrough && args) {
      // Exactly the field's arguments, each read once: no extra keys reach the server,
      // and getters do not run again when urql hashes and serializes the variables.
      const chain = field.args.every(isOptionalArgument) ? '?.' : '.';
      const picks = [...passthrough].map(([variable, arg]) => `${variable.name}: $nogql${chain}${arg}`);
      const picked = `(($nogql) => ({ ${picks.join(', ')} }))(${source(args)})`;
      variables = entries.length ? `{ ...${picked}, ${entries.join(', ')} }` : picked;
    }

    const start = call.getStart(this.sourceFile);
    // `executor?.field(...)` keeps its chain: when the executor is absent, nothing runs.
    const callee = call.expression.kind === this.kind.NonNullExpression ? (call.expression as Ast.NonNullExpression).expression : call.expression;
    const optional = !!(callee as Ast.PropertyAccessExpression | Ast.ElementAccessExpression).questionDotToken;
    const head = `${source(receiver)}${optional ? '?.' : ''}(${this.artifactBinding(operation)}, ${JSON.stringify(field.name)}`;
    const first = call.arguments[0];
    if (!first) return [{ start, end: call.end, text: `${head}${variables ? `, ${variables}` : ''})` }];
    const firstStart = first.getStart(this.sourceFile);
    if (!args) return [{ start, end: firstStart, text: `${head}, ${variables ?? 'undefined'}, ` }];
    return [
      { start, end: firstStart, text: `${head}, ` },
      { start: firstStart, end: first.end, text: variables ?? 'undefined' },
    ];
  }

  // ---------------------------------------------------------------------------
  // Hoisting: expressions that become operation variables
  // ---------------------------------------------------------------------------

  /**
   * Whether an expression can be evaluated where the query starts: it must be free of
   * side effects (no calls or assignments) and only use bindings that exist by then,
   * and nothing may change it before the read, by the rule for an argument or a guard
   * (see `writtenAfter`).
   */
  private canHoist(expression: Ast.Node, operation: OperationIR, rule: WriteRule = 'argument'): boolean {
    if (this.isInPlace(expression, operation)) return true;
    const cacheKey = `${keyOf(expression)}@${operation.name}:${rule}`;
    let result = this.hoistable.get(cacheKey);
    if (result === undefined) {
      const meta = this.operationMeta.get(operation)!;
      // `api.query()` computes its variables when the call runs, before the callback reads
      // them. A read of its result after the call is as any other read after a query started.
      result = this.checkHoist(expression, meta) && (this.inAdhocCallback(expression, meta) || !this.writtenAfter(expression, meta, rule));
      this.hoistable.set(cacheKey, result);
    }
    return result;
  }

  /**
   * Arguments of a mutation or subscription call are evaluated where they are written,
   * once, when the call runs; nothing about them needs to be known earlier.
   */
  private isInPlace(expression: Ast.Node, operation: OperationIR): boolean {
    const args = this.operationMeta.get(operation)?.executor?.args;
    return !!args && within(expression, args);
  }

  /** Whether a node is inside the callback of an `api.query()` call. */
  private inAdhocCallback(node: Ast.Node, meta: OperationMeta): boolean {
    return meta.pages?.kind === 'adhoc' && within(node, meta.pages.page);
  }

  private checkHoist(node: Ast.Node, meta: OperationMeta): boolean {
    const k = this.kind;
    const all = (nodes: readonly (Ast.Node | undefined)[]) => nodes.every((child) => !child || this.checkHoist(child, meta));
    switch (node.kind) {
      case k.NumericLiteral:
      case k.BigIntLiteral:
      case k.StringLiteral:
      case k.NoSubstitutionTemplateLiteral:
      case k.TrueKeyword:
      case k.FalseKeyword:
      case k.NullKeyword:
        return true;
      case k.Identifier: {
        const declaration = this.declarationOf(node);
        if (!declaration) return true; // a global
        if (declaration.getSourceFile().fileName !== this.file) {
          // An imported `let` can be changed by its module at any time.
          return declaration.kind !== k.VariableDeclaration || this.isConstName((declaration as Ast.VariableDeclaration).name);
        }
        // `api.query()` computes its variables when the call runs: for what its callback
        // reads, anything around it will do. What code reads from the result afterwards
        // follows the rules below: `page.pageInfo.hasNextPage ? ... : ...` on its own result
        // is not known when the call runs.
        if (this.inAdhocCallback(node, meta)) return !within(declaration, meta.pages!.page);
        // A binding that is assigned again may not hold, where the query starts, what
        // the code reads later.
        const name = (declaration as Ast.VariableDeclaration).name;
        const binding = declaration.kind === k.VariableDeclaration || declaration.kind === k.BindingElement || declaration.kind === k.Parameter;
        if (binding && name && this.writesOf(name).length) return false;
        // In a page function, the page parameter is known for each page; its locals are not.
        // A definition's const locals computed from its argument are (see `argumentLocal`).
        if (meta.pages && within(declaration, meta.pages.page)) {
          if (meta.pages.param && within(declaration, meta.pages.param)) return true;
          const initializer = this.argumentLocal(declaration);
          return !!initializer && this.checkHoist(initializer, meta);
        }
        // In the second function, so is its parameter: the parameter of the page it reads,
        // with the default applied (a default of its own is not evaluated there).
        if (meta.pages?.next && within(declaration, meta.pages.next)) {
          const own = meta.pages.next.parameters[1];
          return !!meta.pages.param && !!own && within(declaration, own.name) && !this.hasDefaults(own);
        }
        if (meta.boundary && !within(declaration, meta.boundary)) return true;
        if (!meta.boundary && (declaration.kind === k.FunctionDeclaration || declaration.kind === k.ClassDeclaration)) return true;
        // A destructured binding has its value once the whole declaration around its
        // pattern has run: `const [first] = startQuery().todos()` ends after the call.
        let settled = declaration;
        while (settled.kind === k.BindingElement) settled = settled.parent.parent;
        return settled.end <= meta.callStart;
      }
      case k.PropertyAccessExpression:
        // A definition is computed from its argument: a property of anything else (a
        // signal's `value`, a store) can change without the definition knowing.
        // A member of a module-level `const` (`page.limit`) is evaluated when the definition runs.
        if (meta.pages?.kind === 'definition' && !this.readsArgument(node, meta.pages) && !this.moduleConstMember(node)) return false;
        return this.checkHoist((node as Ast.PropertyAccessExpression).expression, meta);
      case k.CallExpression: {
        // `count.peek()` reads the signal like `count.value`; any other call stays where it is.
        // A definition is computed from its argument: a signal elsewhere is state it does not see.
        const signal = this.signalRead(node);
        if (signal && meta.pages?.kind === 'definition' && !this.readsArgument(signal, meta.pages)) return false;
        // `useContext(Ctx)` of a module-level context reads the same where the query starts, in the same render.
        if (!signal) return !meta.pages && this.isModuleContextRead(node as Ast.CallExpression);
        return this.checkHoist(signal, meta);
      }
      case k.ElementAccessExpression: {
        const access = node as Ast.ElementAccessExpression;
        if (meta.pages?.kind === 'definition' && !this.readsArgument(node, meta.pages) && !this.moduleConstMember(node)) return false;
        return all([access.expression, access.argumentExpression]);
      }
      case k.ParenthesizedExpression:
      case k.NonNullExpression:
      case k.AsExpression:
      case k.SatisfiesExpression:
      case k.TypeAssertionExpression:
      case k.TypeOfExpression:
      case k.SpreadElement:
      case k.SpreadAssignment:
        return this.checkHoist((node as Ast.ParenthesizedExpression).expression, meta);
      case k.PrefixUnaryExpression: {
        const unary = node as Ast.PrefixUnaryExpression;
        if (unary.operator === k.PlusPlusToken || unary.operator === k.MinusMinusToken) return false;
        return this.checkHoist(unary.operand, meta);
      }
      case k.BinaryExpression: {
        const binary = node as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        if (operator >= k.FirstAssignment && operator <= k.LastAssignment) return false;
        return all([binary.left, binary.right]);
      }
      case k.ConditionalExpression: {
        const conditional = node as Ast.ConditionalExpression;
        return all([conditional.condition, conditional.whenTrue, conditional.whenFalse]);
      }
      case k.TemplateExpression:
        return all((node as Ast.TemplateExpression).templateSpans.map((span) => span.expression));
      case k.ArrayLiteralExpression:
        return all((node as Ast.ArrayLiteralExpression).elements);
      case k.ObjectLiteralExpression:
        return all((node as Ast.ObjectLiteralExpression).properties);
      case k.PropertyAssignment: {
        const property = node as Ast.PropertyAssignment;
        if (property.name.kind === k.ComputedPropertyName) return false;
        return this.checkHoist(property.initializer, meta);
      }
      case k.ShorthandPropertyAssignment:
        return this.checkHoist((node as Ast.ShorthandPropertyAssignment).name, meta);
    }
    return false;
  }

  /** `useContext(Ctx)` or `use(Ctx)` of a library, with `Ctx` a module-level context. */
  private isModuleContextRead(call: Ast.CallExpression): boolean {
    return call.arguments.length === 1 && !!this.contextHook(call) && !!this.contextBinding(call.arguments[0]!);
  }

  /** The first name in an expression that a definition cannot compute its variables from, for the message. */
  private foreignName(expression: Ast.Node, meta: PagesMeta): Ast.Node | undefined {
    const k = this.kind;
    let found: Ast.Node | undefined;
    const visit = (node: Ast.Node) => {
      if (found) return;
      const signal = this.signalRead(node);
      if (signal && !this.readsArgument(signal, meta)) {
        found = node;
        return;
      }
      if (node.kind === k.PropertyAccessExpression && !this.readsArgument(node, meta)) {
        found = node;
        return;
      }
      if (node.kind === k.Identifier && !(node.parent?.kind === k.PropertyAccessExpression && same((node.parent as Ast.PropertyAccessExpression).name, node))) {
        const declaration = this.declarationOf(node);
        if (declaration && !(meta.param && within(declaration, meta.param)) && !this.checkHoist(node, this.metaOfPages(meta))) found = node;
        return;
      }
      node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /** The operation meta whose `pages` is this. */
  private metaOfPages(pages: PagesMeta): OperationMeta {
    for (const meta of this.operationMeta.values()) if (meta.pages === pages) return meta;
    throw new Error('nogql: no operation for these pages');
  }

  /**
   * Whether a chain of property reads starts from a definition's argument, directly or
   * through a const local that holds such a chain (`const opts = p.opts; opts.limit`).
   */
  private readsArgument(access: Ast.Node, meta: PagesMeta): boolean {
    const root = this.rootOf(access);
    const declaration = root.kind === this.kind.Identifier ? this.declarationOf(root) : undefined;
    if (!declaration) return false;
    if (meta.param && within(declaration, meta.param)) return true;
    const initializer = this.argumentLocal(declaration);
    return !!initializer && this.rootOf(initializer).kind === this.kind.Identifier && !same(this.rootOf(initializer), root) &&
      this.readsArgument(initializer, meta);
  }

  /**
   * The initializer of a const local declared in a definition's callback, `const opts = p.opts`:
   * computed from the argument and module constants (see `checkHoist`), it is known where the
   * variables are computed too, which evaluate the initializer in its place (see `pageParamEdits`).
   */
  private argumentLocal(declaration: Ast.Node): Ast.Expression | undefined {
    const k = this.kind;
    if (declaration.kind !== k.VariableDeclaration) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier || !variable.initializer || !this.isConstName(variable.name)) return undefined;
    for (let node: Ast.Node | undefined = variable.parent; node; node = node.parent) {
      if (!this.isFunctionLiteral(node)) continue;
      if (!this.isDefinitionCallback(node as FnNode)) continue;
      return variable.initializer;
    }
    return undefined;
  }

  /** Whether a parameter has a default value, its own or one inside its destructuring. */
  private hasDefaults(parameter: Ast.ParameterDeclaration): boolean {
    const k = this.kind;
    if (parameter.initializer) return true;
    const visit = (node: Ast.Node): boolean => {
      if (node.kind !== k.ObjectBindingPattern && node.kind !== k.ArrayBindingPattern) return false;
      return (node as Ast.ObjectBindingPattern).elements.some((element) =>
        element.kind === k.BindingElement && (!!(element as Ast.BindingElement).initializer || visit((element as Ast.BindingElement).name!)));
    };
    return visit(parameter.name);
  }

  /**
   * What a name bound by a page parameter is called in the function computing a page's
   * variables (see `queryEdit`): it takes the parameter as `$nogql_param`, so that
   * a value of the component with the same name is not shadowed there. The second
   * function's parameter is the same value. Undefined for any other name.
   */
  private pageParamText(identifier: Ast.Node): string | undefined {
    const k = this.kind;
    const declaration = this.declarationOf(identifier);
    if (!declaration || (declaration.kind !== k.Parameter && declaration.kind !== k.BindingElement)) return undefined;
    let parameter: Ast.Node | undefined = declaration;
    while (parameter && parameter.kind !== k.Parameter) parameter = parameter.parent;
    const pages = parameter?.parent && this.pagesOf(parameter.parent);
    if (!pages?.meta.param) return undefined;
    const own = pages.role === 0 ? pages.meta.param : pages.meta.next?.parameters[1];
    if (!own || !same(own, parameter)) return undefined;
    if (own.name.kind === k.Identifier) return this.binding(PAGE_PARAM);
    if (pages.role === 1) this.nextBound.add(pages.meta);
    return this.binding(`${pages.role === 0 ? '$nogql_p_' : '$nogql_n_'}${(identifier as Ast.Identifier).text}`);
  }

  /** Edits that rename the names a page parameter binds within a range (see `pageParamText`). */
  private pageParamEdits(root: Ast.Node): Edit[] {
    const k = this.kind;
    const edits: Edit[] = [];
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.Identifier) {
        const parent = node.parent;
        // Property names are not references: `p.offset`, `{ offset: 1 }`, `{ offset: x } = ...`.
        if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, node)) return;
        if (parent?.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).name, node)) return;
        if (parent?.kind === k.BindingElement && (parent as Ast.BindingElement).propertyName && same((parent as Ast.BindingElement).propertyName!, node)) return;
        let renamed = this.pageParamText(node);
        if (renamed === undefined) {
          // A const local of a definition, computed from its argument: evaluated in its place.
          const declaration = parent?.kind === k.VariableDeclaration ? undefined : this.declarationOf(node);
          const initializer = declaration && !within(declaration, root) ? this.argumentLocal(declaration) : undefined;
          if (!initializer) return;
          renamed = `(${this.hoistText(initializer)})`;
        }
        const start = node.getStart(this.sourceFile);
        const text = (node as Ast.Identifier).text;
        // `{ offset }` keeps its key: `{ offset: $nogql_param }`.
        const shorthand = parent && !same(node, root) && (parent.kind === k.ShorthandPropertyAssignment ||
          (parent.kind === k.BindingElement && !(parent as Ast.BindingElement).propertyName &&
            !(parent as Ast.BindingElement).dotDotDotToken && parent.parent?.kind === k.ObjectBindingPattern));
        edits.push({ start, end: node.end, text: shorthand ? `${text}: ${renamed}` : renamed });
        return;
      }
      node.forEachChild(visit);
    };
    visit(root);
    return edits;
  }

  /** Source text of an expression evaluated where a page's variables are computed. */
  private hoistText(expression: Ast.Node): string {
    const edits = this.pageParamEdits(expression);
    if (!edits.length) return this.text(expression);
    return this.textWithEdits(expression.getStart(this.sourceFile), expression.end, edits);
  }

  /** A function literal passed to an array method (`todos.map(...)`), which runs it right away. */
  private isArrayCallback(fn: Ast.Node): boolean {
    const parent = fn.parent;
    if (!this.isFunctionLiteral(fn) || !parent || parent.kind !== this.kind.CallExpression) return false;
    const call = parent as Ast.CallExpression;
    const member = this.calleeMember(call.expression);
    if (!member || !call.arguments.some((arg) => same(arg, fn))) return false;
    const receiver = this.checker.getNonNullableType(this.typeAt(member.receiver));
    return this.facts.isList(receiver);
  }

  private addVariable(operation: OperationIR, hint: string, type: string, expr: string, node?: Ast.Node, fallback?: string): string {
    // A value written in a mutation's arguments runs exactly once where it is written,
    // so two equal texts (`uuid()`) are still two values.
    const inPlace = !!node && this.isInPlace(node, operation);
    const existing =
      !inPlace && operation.variables.find((variable) => variable.expr === expr && variable.type === type && variable.default === fallback);
    if (existing) return existing.name;
    const base = graphqlName(hint);
    let name = base;
    for (let suffix = 2; operation.variables.some((variable) => variable.name === name); suffix++) {
      name = `${base}_${suffix}`;
    }
    const variable: VariableDef = fallback === undefined ? { name, type, expr } : { name, type, expr, default: fallback };
    operation.variables.push(variable);
    if (node) this.variableNodes.set(variable, node);
    if (inPlace) this.inPlace.set(variable, node!);
    return name;
  }

  /** One guard as tested where the query starts, remembering the name its variable gets. */
  private guardPart(expression: Ast.Node, text: string, positive: boolean, nullish: boolean | undefined): string {
    const part = nullish ? `(${text}) == null` : `${positive ? '!!' : '!'}(${text})`;
    const name = nullish ? undefined : this.nameOfValue(expression);
    if (name !== undefined && !this.guardNames.has(part)) this.guardNames.set(part, `${positive ? '' : 'not_'}${name}`);
    const start = expression.getStart(this.sourceFile);
    let sites = this.guardSites.get(part);
    if (!sites) this.guardSites.set(part, (sites = []));
    if (!sites.some((site) => site.start === start)) sites.push({ start, end: expression.end });
    return part;
  }

  /**
   * Where the guards an `@include` variable of one of this module's operations, or a guard
   * argument of one of its fragments, tests are written, for `nogql why`. None for a
   * variable that is not a guard of the operation itself (one a fragment's guard becomes, linked).
   */
  guardSourcesOf(root: string, variable: string): readonly { start: number; end: number; text: string }[] {
    const ir = this.operations.find((candidate) => candidate.name === root) ?? this.fragments.get(root);
    const sites = ir && this.guardVariables.get(ir)?.get(variable);
    return (sites ?? []).map((site) => ({ ...site, text: this.sourceText.slice(site.start, site.end) }));
  }

  /** Remembers where a guard of a fragment is written (see `guardSourcesOf`). */
  private noteFragmentGuard(fragment: FragmentIR, key: string, node: Ast.Node): void {
    let byKey = this.fragmentGuardSites.get(fragment);
    if (!byKey) this.fragmentGuardSites.set(fragment, (byKey = new Map()));
    let sites = byKey.get(key);
    if (!sites) byKey.set(key, (sites = []));
    const start = node.getStart(this.sourceFile);
    if (!sites.some((site) => site.start === start)) sites.push({ start, end: node.end });
  }

  /** Records the guards a variable (an operation's) or argument (a fragment's) tests (see `guardSourcesOf`). */
  private noteGuardVariable(root: RootIR, name: string, sites: readonly { start: number; end: number }[]): void {
    let byName = this.guardVariables.get(root);
    if (!byName) this.guardVariables.set(root, (byName = new Map()));
    const known = byName.get(name) ?? [];
    for (const site of sites) if (!known.some((other) => other.start === site.start)) known.push(site);
    byName.set(name, known.sort((a, b) => a.start - b.start));
  }

  /**
   * The condition under which an access runs, as far as it can be decided where the
   * query starts. Guards that depend on later values are dropped, which only ever
   * widens the condition, so the data is there whenever the access happens.
   */
  private conditionOf(access: Ast.Node, root: RootIR): Condition {
    if (root.kind !== 'operation') return this.fragmentCondition(access, root);
    // Mutations and subscriptions start when they are called; there is no earlier
    // moment at which a guard could be decided.
    if (root.operation !== 'query') return null;
    const guards = this.guardsOnPath(access, root, false);
    // A guard that could throw where the query starts is dropped, which widens.
    const known = new Set<string>();
    const parts: string[] = [];
    const add = (expression: Ast.Node, positive: boolean, nullish: boolean | undefined): void => {
      // `a && b` holding is `a` and `b` holding (and `a || b` failing, both failing): one
      // guard each, so `if (a) if (b)` and `a && b &&` give the same condition.
      const inner = this.skipOuter(expression);
      const operator = inner.kind === this.kind.BinaryExpression ? (inner as Ast.BinaryExpression).operatorToken.kind : undefined;
      if (!nullish && operator === (positive ? this.kind.AmpersandAmpersandToken : this.kind.BarBarToken)) {
        add((inner as Ast.BinaryExpression).left, positive, nullish);
        add((inner as Ast.BinaryExpression).right, positive, nullish);
        return;
      }
      const text = this.totalText(expression, known);
      if (text === undefined) return;
      parts.push(this.guardPart(expression, text, positive, nullish));
      if (positive && !nullish) for (const ref of this.testedReferences(expression)) known.add(ref);
    };
    for (const { expression, positive, nullish } of guards?.hoisted ?? []) add(expression, positive, nullish);
    if (!parts.length) return null;
    const condition = parts.join(' && ');
    this.conjuncts.set(condition, parts);
    return new Set([condition]);
  }

  /**
   * A root field read under a guard that cannot be evaluated where the query starts is
   * fetched regardless (see `conditionOf`): the query is sent even when the guard is
   * false. Said as a warning when the guard could be computed before the query starts
   * (it uses nothing that exists only after: a call, say), with how.
   */
  private checkRootGuard(access: Ast.Node, operation: OperationIR, field: string): void {
    if (operation.operation !== 'query' || field === '__typename') return;
    const blocked = this.guardsOnPath(access, operation, false)?.blocked;
    if (!blocked) return;
    const meta = this.operationMeta.get(operation)!;
    // A guard on query data, or on values computed after the query starts, cannot move before it;
    // one that is written after the start must not (its value at the read is what counts). What
    // can move is a call of values that exist when the query starts.
    let movable = true;
    let call = false;
    const visit = (node: Ast.Node) => {
      if (!movable) return;
      if (node.kind === this.kind.CallExpression || node.kind === this.kind.NewExpression) call = true;
      if (node.kind === this.kind.Identifier) {
        const declaration = this.declarationOf(node);
        if (declaration && declaration.getSourceFile().fileName === this.file && meta.boundary && within(declaration, meta.boundary) &&
          declaration.end > meta.callStart) movable = false;
      }
      if (!this.isFunctionBoundary(node)) node.forEachChild(visit);
    };
    visit(blocked);
    if (!movable || !call) return;
    const guard = this.text(blocked);
    this.report('warning', codes.rootGuardNotDecided, blocked,
      `"${guard}" cannot be decided when the query starts, so "${field}" is fetched regardless: ${operation.name} is sent even when ` +
      `it is false. Assign it to a const before ${START_QUERY}() (const ok = ${guard};) and test that, so the query sends nothing ` +
      'when no root field is read.');
  }

  /**
   * The guards on the way from an access up to the function that starts the query,
   * outermost first: branches of `if`, `?:`, `&&`, `||` and `??`, and early exits
   * before it (`if (!user) return null;`). `hoisted` are those that can be evaluated
   * where the query starts; `blocked` is the first that cannot. `unmodeled` is the
   * outermost statement that decides whether the access runs in a way that is not a
   * guard: a loop, `try`, a `switch` case, an exit after the query starts that is not
   * an `if` of its own. A guard is only as good as the moment it runs, and code in a
   * nested function may run long after the query started, so unless
   * `throughFunctions` is set only array callbacks are seen through; undefined when
   * the walk cannot reach that function.
   */
  private guardsOnPath(
    access: Ast.Node,
    operation: OperationIR,
    throughFunctions: boolean,
  ): { hoisted: HoistedGuard[]; blocked: Ast.Node | undefined; unmodeled: Ast.Node | undefined; before: Ast.Node[] } | undefined {
    const meta = this.operationMeta.get(operation)!;
    const k = this.kind;
    const hoisted: HoistedGuard[] = [];
    let blocked: Ast.Node | undefined;
    let unmodeled: Ast.Node | undefined;
    const before: Ast.Node[] = [];
    const guard = (expression: Ast.Node, positive: boolean, nullish?: true) => {
      // `if (!user) return` guards on `user`.
      expression = this.skipOuter(expression);
      while (!nullish && expression.kind === k.PrefixUnaryExpression && (expression as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) {
        positive = !positive;
        expression = this.skipOuter((expression as Ast.PrefixUnaryExpression).operand);
      }
      if (this.canHoist(expression, operation, 'guard')) hoisted.push(nullish ? { expression, positive, nullish } : { expression, positive });
      else blocked = expression; // the outermost one, since the walk goes outwards
    };

    let child = access;
    let node = access.parent;
    for (; node && !same(node, meta.boundary) && !same(node, meta.pages?.page) && !same(node, meta.pages?.next); child = node, node = node.parent) {
      if (this.isFunctionBoundary(node) && !this.isArrayCallback(node) && !throughFunctions) return undefined;
      if (node.kind === k.IfStatement) {
        const statement = node as Ast.IfStatement;
        if (same(child, statement.thenStatement)) guard(statement.expression, true);
        else if (same(child, statement.elseStatement)) guard(statement.expression, false);
      } else if (node.kind === k.ConditionalExpression) {
        const conditional = node as Ast.ConditionalExpression;
        if (same(child, conditional.whenTrue)) guard(conditional.condition, true);
        else if (same(child, conditional.whenFalse)) guard(conditional.condition, false);
      } else if (node.kind === k.BinaryExpression) {
        const binary = node as Ast.BinaryExpression;
        if (same(child, binary.right)) {
          if (binary.operatorToken.kind === k.AmpersandAmpersandToken) guard(binary.left, true);
          else if (binary.operatorToken.kind === k.BarBarToken) guard(binary.left, false);
          else if (binary.operatorToken.kind === k.QuestionQuestionToken) guard(binary.left, true, true);
        }
      } else if (node.kind === k.Block || node.kind === k.SourceFile) {
        // Statements before this one that leave early: `if (!user) return null;`. The
        // closest is pushed first, so that after reversing they read in source order.
        const exits: Ast.IfStatement[] = [];
        for (const statement of (node as Ast.Block).statements) {
          if (same(statement, child)) break;
          const conditional = statement as Ast.IfStatement;
          if (statement.kind === k.IfStatement && !conditional.elseStatement && this.exits(conditional.thenStatement)) exits.push(conditional);
          // Exits that ran before the query started did not stop it from starting.
          else if (statement.end > meta.callStart && this.mayLeave(statement)) unmodeled = statement;
          if (statement.end > meta.callStart) before.push(statement);
        }
        for (const exit of exits.reverse()) guard(exit.expression, false);
      } else if (this.isConditionalStatement(node, child)) {
        unmodeled = node;
      }
    }
    // Reads outside the function that starts the query cannot be tied to its guards.
    if (meta.boundary && !node) return undefined;
    return { hoisted: hoisted.reverse(), blocked, unmodeled, before };
  }

  /**
   * The first of the statements run between the query start and a read (see
   * `guardsOnPath`) with a call that may throw: an assertion function (`asserts x`), or
   * a project function that throws, directly or through the functions it calls. A value
   * that can throw must not run before it: where the call throws, the source never
   * gets to the value.
   */
  private throwingCallIn(statements: readonly Ast.Node[]): Ast.Node | undefined {
    const k = this.kind;
    // A property read runs a getter, an assignment a setter: asked of the checker at once.
    const members: Ast.Node[] = [];
    const collect = (node: Ast.Node) => {
      if (this.isFunctionBoundary(node)) return;
      if (node.kind === k.PropertyAccessExpression) members.push((node as Ast.PropertyAccessExpression).name);
      node.forEachChild(collect);
    };
    for (const statement of statements) collect(statement);
    this.prefetchSymbols(members);
    return statements.find((statement) => {
      let found = false;
      const visit = (node: Ast.Node) => {
        if (found || this.isFunctionBoundary(node)) return;
        if ((node.kind === k.CallExpression || node.kind === k.NewExpression) && this.callMayThrow(node as Ast.CallExpression, 0)) found = true;
        else if (node.kind === k.PropertyAccessExpression && this.accessorMayThrow(node as Ast.PropertyAccessExpression, 0)) found = true;
        else node.forEachChild(visit);
      };
      visit(statement);
      return found;
    });
  }

  /** Whether a property read or assignment runs a getter or setter of the project that may throw, like a call. */
  private accessorMayThrow(access: Ast.PropertyAccessExpression, depth: number): boolean {
    const k = this.kind;
    const symbol = this.symbolAt(access.name);
    if (!symbol || !(symbol.flags & this.host.backend.sync.SymbolFlags.Accessor)) return false;
    let parent: Ast.Node = access;
    while (parent.parent && this.isWrapper(parent.parent)) parent = parent.parent;
    const assigned = !!parent.parent && this.isAssignment(parent.parent) && same(parent.parent.left, parent);
    const read = !assigned || (parent.parent as Ast.BinaryExpression).operatorToken.kind !== k.EqualsToken;
    for (const handle of symbol.declarations) {
      if (isExternalPath(handle.path)) continue;
      if (!(handle.kind === k.GetAccessor ? read : handle.kind === k.SetAccessor && assigned)) continue;
      const accessor = handle.resolve() as Ast.AccessorDeclaration | undefined;
      if (accessor?.body && this.bodyMayThrow(accessor.body, depth)) return true;
    }
    return false;
  }

  /** Whether code may throw: a `throw`, or a call, getter or setter that may. */
  private bodyMayThrow(body: Ast.Node, depth: number): boolean {
    const k = this.kind;
    if (depth >= 4) return false;
    let throws = false;
    const visit = (node: Ast.Node) => {
      if (throws || this.isFunctionBoundary(node)) return;
      if (node.kind === k.ThrowStatement) throws = true;
      else if ((node.kind === k.CallExpression || node.kind === k.NewExpression) && this.callMayThrow(node as Ast.CallExpression, depth + 1)) throws = true;
      else node.forEachChild(visit);
    };
    body.forEachChild(visit);
    return throws;
  }

  private callMayThrow(call: Ast.CallExpression, depth: number): boolean {
    const k = this.kind;
    const key = keyOf(call);
    const known = this.throwingCalls.get(key);
    if (known !== undefined) return known;
    this.throwingCalls.set(key, false); // recursion: what the cycle adds is found by its first call
    let throws = false;
    const signature = this.signatureOf(call);
    const handle = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
    const declaration = handle?.resolve() as Ast.SignatureDeclaration | undefined;
    // `asserts x`, `asserts x is T`: it throws where `x` does not hold.
    const predicate = declaration?.type;
    if (predicate?.kind === k.TypePredicate && (predicate as Ast.TypePredicateNode).assertsModifier) throws = true;
    else if (declaration && handle && !isExternalPath(handle.path) && depth < 4) {
      const fn = this.isFnNode(declaration) ? this.implementationOf(declaration) : declaration.kind === k.Constructor ? declaration : undefined;
      throws = !!fn?.body && this.bodyMayThrow(fn.body, depth);
    }
    this.throwingCalls.set(key, throws);
    return throws;
  }

  /**
   * Whether `child` of `node` runs only under a condition that is not a guard: the
   * body of a loop, a `switch` case, a `try` block (what throws there is caught) or
   * `catch` clause, a labeled statement (it can be left with `break`).
   */
  private isConditionalStatement(node: Ast.Node, child: Ast.Node): boolean {
    const k = this.kind;
    switch (node.kind) {
      case k.ForStatement:
        return !same((node as Ast.ForStatement).initializer, child);
      case k.ForOfStatement:
      case k.ForInStatement:
        return same((node as Ast.ForOfStatement).statement, child);
      case k.WhileStatement:
      case k.DoStatement:
      case k.CaseClause:
      case k.DefaultClause:
      case k.CatchClause:
      case k.LabeledStatement:
        return true;
      case k.TryStatement:
        return same((node as Ast.TryStatement).tryBlock, child);
    }
    return false;
  }

  /**
   * Whether a statement may leave the code after it unrun: it returns, throws, or
   * breaks out of or continues a loop around it.
   */
  private mayLeave(statement: Ast.Node): boolean {
    const k = this.kind;
    let found = false;
    const visit = (node: Ast.Node, loops: number, switches: number) => {
      if (found || this.isFunctionBoundary(node)) return;
      switch (node.kind) {
        case k.ReturnStatement:
        case k.ThrowStatement:
          found = true;
          return;
        case k.BreakStatement:
        case k.ContinueStatement: {
          // One without a label leaves the innermost loop (or, for `break`, switch) in the statement.
          const jump = node as Ast.BreakStatement;
          const inside = node.kind === k.BreakStatement ? loops + switches : loops;
          if (jump.label || !inside) found = true;
          return;
        }
      }
      const loop = node.kind === k.ForStatement || node.kind === k.ForOfStatement || node.kind === k.ForInStatement ||
        node.kind === k.WhileStatement || node.kind === k.DoStatement;
      node.forEachChild((inner) => visit(inner, loops + (loop ? 1 : 0), switches + (node.kind === k.SwitchStatement ? 1 : 0)));
    };
    visit(statement, 0, 0);
    return found;
  }

  /** Whether a statement always returns or throws. */
  private exits(statement: Ast.Node): boolean {
    const k = this.kind;
    if (statement.kind === k.ReturnStatement || statement.kind === k.ThrowStatement) return true;
    if (statement.kind !== k.Block) return false;
    const last = (statement as Ast.Block).statements.at(-1);
    return !!last && this.exits(last);
  }

  /**
   * Whether evaluating an expression early can throw: it reads a property of
   * something whose declared type admits null or undefined (`p.opts.limit`), which the
   * code where it is written may only do because a guard ruled that out.
   */
  private mayThrow(expression: Ast.Node): boolean {
    const k = this.kind;
    let found = false;
    const visit = (node: Ast.Node) => {
      if (found) return;
      if (
        (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) &&
        !(node as Ast.PropertyAccessExpression).questionDotToken &&
        this.mayBeNullish((node as Ast.PropertyAccessExpression).expression)
      ) {
        found = true;
        return;
      }
      node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /**
   * Whether evaluating an expression can throw other than by reading a property of
   * null or undefined: `in` or `instanceof` on the wrong operand, a bigint divided by
   * zero (or raised to a negative power), a symbol converted to a string or a number.
   * Operands are taken at the types they are declared with, before any narrowing, and
   * one whose type says nothing (`any`, a type parameter) may be anything.
   */
  private throwsOtherwise(expression: Ast.Node): boolean {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const loose = TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter | TypeFlags.IndexedAccess | TypeFlags.Conditional;
    const bigint = TypeFlags.BigInt | TypeFlags.BigIntLiteral | loose;
    const symbol = TypeFlags.ESSymbol | TypeFlags.UniqueESSymbol | loose;
    const checks: { node: Ast.Node; flags: number }[] = [];
    // `in` needs an object on its right: what `typeof x === 'object'` (and `x &&`) to its left proved.
    const objects = new Map<string, number>();
    const truthy = new Map<string, number>();
    const ins: { node: Ast.Node; object: boolean; truthy: boolean }[] = [];
    let found = false;
    const visit = (node: Ast.Node) => {
      if (found || this.isFunctionBoundary(node)) return;
      if (node.kind === k.BinaryExpression) {
        const binary = node as Ast.BinaryExpression;
        switch (binary.operatorToken.kind) {
          case k.AmpersandAmpersandToken: {
            visit(binary.left);
            const proved = [...this.typeofObjectReferences(binary.left)];
            const present = [...this.testedReferences(binary.left)];
            for (const ref of proved) objects.set(ref, (objects.get(ref) ?? 0) + 1);
            for (const ref of present) truthy.set(ref, (truthy.get(ref) ?? 0) + 1);
            visit(binary.right);
            for (const ref of proved) objects.set(ref, objects.get(ref)! - 1);
            for (const ref of present) truthy.set(ref, truthy.get(ref)! - 1);
            return;
          }
          case k.InKeyword: {
            const right = this.skipOuter(binary.right);
            const ref = right.kind === k.Identifier || right.kind === k.PropertyAccessExpression ? this.referenceText(right) : undefined;
            ins.push({ node: right, object: !!ref && !!objects.get(ref), truthy: !!ref && !!truthy.get(ref) });
            break;
          }
          case k.InstanceOfKeyword:
            found = true;
            return;
          case k.SlashToken:
          case k.PercentToken:
          case k.AsteriskAsteriskToken:
            // A bigint literal divisor (`n / 2n`) is not zero, and one as exponent not negative.
            checks.push({ node: binary.left, flags: this.skipOuter(binary.right).kind === k.BigIntLiteral && !/^0+n$/.test(this.text(binary.right).replace(/[\s()_]/g, '')) ? symbol : bigint | symbol });
            if (this.skipOuter(binary.right).kind !== k.BigIntLiteral) checks.push({ node: binary.right, flags: bigint | symbol });
            break;
          case k.PlusToken:
          case k.MinusToken:
          case k.AsteriskToken:
          case k.LessThanLessThanToken:
          case k.GreaterThanGreaterThanToken:
          case k.GreaterThanGreaterThanGreaterThanToken:
          case k.AmpersandToken:
          case k.BarToken:
          case k.CaretToken:
          case k.LessThanToken:
          case k.LessThanEqualsToken:
          case k.GreaterThanToken:
          case k.GreaterThanEqualsToken:
            checks.push({ node: binary.left, flags: symbol }, { node: binary.right, flags: symbol });
            break;
        }
      } else if (node.kind === k.PrefixUnaryExpression) {
        const unary = node as Ast.PrefixUnaryExpression;
        if (unary.operator === k.PlusToken) checks.push({ node: unary.operand, flags: bigint | symbol });
        else if (unary.operator === k.MinusToken || unary.operator === k.TildeToken) checks.push({ node: unary.operand, flags: symbol });
      } else if (node.kind === k.TemplateExpression) {
        for (const span of (node as Ast.TemplateExpression).templateSpans) checks.push({ node: span.expression, flags: symbol });
      }
      node.forEachChild(visit);
    };
    visit(expression);
    if (found) return true;
    if (!checks.length && !ins.length) return false;
    this.prefetchTypes([...checks, ...ins].map(({ node }) => this.skipOuter(node)));
    const membersOf = (types: readonly Sync.Type[]) =>
      types.flatMap((type) => (type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type]));
    if (ins.some(({ node, object, truthy }) => {
      const types = this.declaredTypes(node);
      if (!types) return true;
      return membersOf(types).some((member) => {
        if (member.flags & (TypeFlags.Object | TypeFlags.NonPrimitive | TypeFlags.Intersection)) return false;
        // `typeof x === 'object'` holds for null too: that takes `x` being truthy.
        if (member.flags & TypeFlags.Null) return !(object && truthy);
        if (member.flags & (loose | TypeFlags.Undefined | TypeFlags.Void)) return !(object && truthy);
        return !object;
      });
    })) return true;
    return checks.some(({ node, flags }) => {
      const types = this.declaredTypes(node);
      return !types || membersOf(types).some((member) => !!(member.flags & flags));
    });
  }

  /** References `typeof x === 'object'` (or `'function'`) proves are objects or null, through `&&`. */
  private typeofObjectReferences(expression: Ast.Node): Set<string> {
    const k = this.kind;
    const out = new Set<string>();
    const visit = (node: Ast.Node) => {
      node = this.skipOuter(node);
      if (node.kind !== k.BinaryExpression) return;
      const binary = node as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      if (operator === k.AmpersandAmpersandToken) {
        visit(binary.left);
        visit(binary.right);
        return;
      }
      if (operator !== k.EqualsEqualsEqualsToken && operator !== k.EqualsEqualsToken) return;
      for (const [left, right] of [[binary.left, binary.right], [binary.right, binary.left]] as const) {
        const test = this.skipOuter(left);
        const kind = this.skipOuter(right);
        if (test.kind !== k.TypeOfExpression || (kind.kind !== k.StringLiteral && kind.kind !== k.NoSubstitutionTemplateLiteral)) continue;
        if ((kind as Ast.StringLiteral).text !== 'object' && (kind as Ast.StringLiteral).text !== 'function') continue;
        const operand = this.skipOuter((test as Ast.TypeOfExpression).expression);
        if (operand.kind === k.Identifier || operand.kind === k.PropertyAccessExpression) out.add(this.referenceText(operand));
      }
    };
    visit(expression);
    return out;
  }

  /**
   * The types an expression may evaluate to as the code declares them, before any
   * narrowing: a reference's declared type, a literal key's property, an index
   * signature's values, either branch of a conditional or operand of `||`, `??`, `&&`.
   * Undefined when the declarations say nothing (it may be anything).
   */
  private declaredTypes(expression: Ast.Node): Sync.Type[] | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    switch (node.kind) {
      case k.Identifier:
      case k.PropertyAccessExpression: {
        const type = this.declaredType(node);
        return type && [type];
      }
      case k.ElementAccessExpression: {
        const access = node as Ast.ElementAccessExpression;
        const base = this.declaredTypes(access.expression);
        if (!base) return undefined;
        const key = this.literalKey(access.argumentExpression);
        const { IndexKind } = this.host.backend.sync;
        const out: Sync.Type[] = [];
        for (const type of base) {
          const object = this.checker.getNonNullableType(type);
          const member = key !== undefined ? this.checker.getTypeOfPropertyOfType(object, key) : undefined;
          const found = member ?? this.checker.getIndexTypeOfType(object, IndexKind.Number) ?? this.checker.getIndexTypeOfType(object, IndexKind.String);
          if (!found) return undefined;
          out.push(found);
        }
        return out;
      }
      case k.ConditionalExpression: {
        const conditional = node as Ast.ConditionalExpression;
        const whenTrue = this.declaredTypes(conditional.whenTrue);
        const whenFalse = whenTrue && this.declaredTypes(conditional.whenFalse);
        return whenTrue && whenFalse && [...whenTrue, ...whenFalse];
      }
      case k.BinaryExpression: {
        const binary = node as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        if (operator === k.CommaToken) return this.declaredTypes(binary.right);
        if (operator === k.BarBarToken || operator === k.QuestionQuestionToken || operator === k.AmpersandAmpersandToken) {
          const left = this.declaredTypes(binary.left);
          const right = left && this.declaredTypes(binary.right);
          return left && right && [...left, ...right];
        }
        break;
      }
    }
    return [this.typeAt(node)];
  }

  /**
   * Source text that evaluates an expression where the operation starts. One that may
   * throw there is wrapped in the guards it is written under: `p.opts ? q.todos({
   * limit: p.opts.limit }) : []` hoists `p.opts ? p.opts.limit : undefined`. Undefined
   * when such a guard cannot be evaluated there (reported when `report` is set).
   * `guarded` is set when the value may be undefined there although the code reading
   * the field can rely on it (the guard narrowed it).
   */
  private hoistedText(expression: Ast.Node, operation: OperationIR, report: boolean): { text: string; guarded: boolean } | undefined {
    const text = this.text(expression);
    if (this.isInPlace(expression, operation)) return { text, guarded: false };
    const otherwise = this.throwsOtherwise(expression);
    if (!otherwise && !this.mayThrow(expression)) return { text: this.hoistText(expression), guarded: this.mayBeNullish(this.skipOuter(expression)) };
    const where = operation.operation === 'query' ? `query starts (${START_QUERY}() runs)` : `${operation.operation} is sent`;
    // What narrows the value in the source (an early exit, a `switch`, a type guard) has
    // not run yet where it is computed: optional chaining keeps it from throwing there.
    // Anything else that throws has to be kept from running by the guards themselves.
    const safe = this.totalText(expression, new Set(), true);
    const guards = safe === undefined ? undefined : this.guardsOnPath(expression, operation, true);
    const thrower = otherwise && guards && !guards.unmodeled ? this.throwingCallIn(guards.before) : undefined;
    if (safe === undefined || (otherwise && (!guards || guards.unmodeled || thrower))) {
      if (report) {
        const unmodeled = guards?.unmodeled ?? thrower;
        this.report('error', codes.guardNotHoistable, expression,
          `"${text}" can throw when it is evaluated before the code around it has run, where the ${where}` +
          (unmodeled ? `, and whether it runs depends on "${this.text(unmodeled).split('\n')[0]!.replace(/\s*\{$/, '')}", which the query cannot evaluate there. ` : '. ') +
          'Compute the value with property reads only, guard the read with values known when the query starts (if, ?:, &&, ||, ??), or pass the value in from a parent.');
      }
      return undefined;
    }
    if (!guards) return { text: safe, guarded: true };
    const blocked = guards.blocked ?? guards.hoisted.find(({ expression: guard }) => this.guardText(guard) === undefined)?.expression;
    if (blocked) {
      if (report) {
        this.report('error', codes.guardNotHoistable, expression,
          `"${text}" is only safe to evaluate when "${this.text(blocked)}" holds, but that is not known when the ` +
          `${where}, where the value is needed. Guard it with values declared before that point, or pass the value in from a parent.`);
      }
      return undefined;
    }
    if (!guards.hoisted.length) return { text: safe, guarded: !otherwise || safe !== this.hoistText(expression) || this.mayBeNullish(this.skipOuter(expression)) };
    // References the guards test before the value is computed are not nullish there.
    const known = new Set<string>();
    for (const { expression: guard, positive, nullish } of guards.hoisted) {
      if (positive && !nullish) for (const ref of this.testedReferences(guard)) known.add(ref);
    }
    const value = this.totalText(expression, known, true) ?? safe;
    const condition = guards.hoisted
      .map(({ expression: guard, positive, nullish }) => {
        const inner = this.guardText(guard)!;
        const simple = /^[\w$.?]+$/.test(inner);
        if (nullish) return `${simple ? inner : `(${inner})`} == null`;
        return positive ? (simple ? inner : `(${inner})`) : `!${simple ? inner : `(${inner})`}`;
      })
      .join(' && ');
    return { text: `${condition} ? ${/^[\w$.?]+$/.test(value) ? value : `(${value})`} : undefined`, guarded: true };
  }

  // ---------------------------------------------------------------------------
  // Fragment arguments: parameters of a fragment function that are not schema data
  // ---------------------------------------------------------------------------

  /**
   * The parameter slot of `fn` an expression purely refers to: the parameter itself, a
   * binding destructured from it, or a property path off it (`props.comments`).
   */
  private slotOf(expression: Ast.Node, fn: FnNode): ParamPath | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind !== k.Identifier && node.kind !== k.PropertyAccessExpression) return undefined;
    const param = this.resolve(node).param;
    if (!param || !same(param.fn, fn)) return undefined;
    // A slot the function assigns to no longer holds what the caller passed.
    return this.reassignedIn(fn, node) ? undefined : param;
  }

  /** `props.x` as written, without whitespace, comments or optional chaining. */
  private referenceText(node: Ast.Node): string {
    return this.text(node).replace(/\/\*[\s\S]*?\*\/|\/\/.*$|\s+/gm, '').replace(/\?\./g, '.');
  }

  /**
   * The value a `let` was last assigned before `at`, when every way to `at` runs that
   * assignment: a statement `x = value` in a block `at` is in, before it, with no other
   * assignment of `x` in between, no loop around `at` that the assignment is outside of,
   * and no assignment of `x` in another function (which may run at any time).
   */
  private assignedBefore(declaration: Ast.VariableDeclaration, at: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    const name = declaration.name;
    if (name.kind !== k.Identifier || this.isConstName(name) || declaration.getSourceFile() !== this.sourceFile) return undefined;
    const writes = this.writesOf(name);
    if (!writes.length) return undefined;
    const home = this.functionOf(at);
    const nodes = writes.map((write) => (write.kind === 'element' ? write.source : write.kind === 'member' ? write.at : write.node));
    if (nodes.some((node) => !same(this.functionOf(node), home))) return undefined;
    let found: { statement: Ast.Node; value: Ast.Node } | undefined;
    for (const write of writes) {
      if (write.kind !== 'value') continue;
      const assignment = write.node.parent;
      const statement = assignment?.parent;
      if (!assignment || !this.isAssignment(assignment) || assignment.operatorToken.kind !== k.EqualsToken || statement?.kind !== k.ExpressionStatement) continue;
      const block = statement.parent;
      if (!block || statement.end > at.pos || !within(at, block) || (found && found.statement.end > statement.end)) continue;
      found = { statement, value: write.node };
    }
    if (!found) return undefined;
    const { statement } = found;
    // Another assignment between the two, or a loop around `at` inside the block.
    if (nodes.some((node) => node.pos >= statement.end && node.end <= at.pos)) return undefined;
    for (let node = at.parent; node && !same(node, statement.parent); node = node.parent) {
      if (node.kind === k.ForStatement || node.kind === k.ForInStatement || node.kind === k.ForOfStatement || node.kind === k.WhileStatement ||
          node.kind === k.DoStatement) return undefined;
    }
    return found.value;
  }

  /** The function a node is in (undefined: the module). */
  private functionOf(node: Ast.Node): Ast.Node | undefined {
    for (let parent = node.parent; parent; parent = parent.parent) if (this.isFunctionBoundary(parent)) return parent;
    return undefined;
  }

  /** The name a call's callee is known by: `f` in `f()`, `m` in `o.m()` and `o['m']()`. */
  private calleeName(call: Ast.CallExpression | Ast.NewExpression): Ast.Node | undefined {
    const callee = this.skipOuter(call.expression);
    if (callee.kind === this.kind.Identifier) return callee;
    const member = this.calleeMember(callee);
    return member?.name === undefined ? undefined : member.nameNode;
  }

  /**
   * The function a declaration runs, with its code: the function itself, the
   * implementation of an overload signature, or the function a variable or property
   * is initialized with.
   */
  private implementationOf(declaration: Ast.Node): FnNode | undefined {
    const k = this.kind;
    // A constructor runs like a function of its parameters (see `callWrites` of `new C(p)`).
    if (declaration.kind === k.Constructor) return (declaration as Ast.ConstructorDeclaration).body ? (declaration as unknown as FnNode) : undefined;
    if (declaration.kind === k.ClassDeclaration || declaration.kind === k.ClassExpression) {
      const own = (declaration as Ast.ClassDeclaration).members.find((member) => member.kind === k.Constructor && (member as Ast.ConstructorDeclaration).body);
      return own as FnNode | undefined;
    }
    if (this.isFnNode(declaration)) {
      if (declaration.body) return declaration;
      if (declaration.kind !== k.FunctionDeclaration && declaration.kind !== k.MethodDeclaration) return undefined;
      // Overloads: the implementation is the declaration of the same name with a body, next to them.
      const name = declaration.name && this.nameOfProperty(declaration.name);
      let found: FnNode | undefined;
      declaration.parent?.forEachChild((sibling) => {
        if (found || sibling.kind !== declaration.kind || !(sibling as FnNode).body) return;
        const other = (sibling as Ast.FunctionDeclaration).name;
        if (name !== undefined && other && this.nameOfProperty(other) === name) found = sibling as FnNode;
      });
      return found;
    }
    if (declaration.kind === k.PropertyAssignment || declaration.kind === k.PropertyDeclaration) {
      const initializer = (declaration as Ast.PropertyAssignment).initializer;
      return initializer ? this.functionFromExpression(initializer) : undefined;
    }
    return this.functionFromDeclaration(declaration);
  }

  /**
   * The project functions, with their code, a call may run: those the callee's name
   * is declared as (each of a union's members), or the one its signature resolves to.
   * Empty for code out of sight.
   */
  private calleeBodies(call: Ast.CallExpression | Ast.NewExpression): FnNode[] {
    const symbol = this.calleeTarget(call.expression)?.symbol;
    const declarations = (symbol?.declarations ?? []).filter((handle) => !isExternalPath(handle.path));
    if (symbol && !declarations.length) return [];
    const out: FnNode[] = [];
    for (const handle of declarations) {
      const fn = handle.resolve() && this.implementationOf(handle.resolve()!);
      if (fn && !out.some((other) => same(other, fn))) out.push(fn);
    }
    if (out.length) return out;
    // A property or parameter that holds a function: the signature knows which.
    const signature = this.signatureOf(call);
    const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
    if (!declaration || isExternalPath(declaration.path)) return [];
    const fn = declaration.resolve() && this.implementationOf(declaration.resolve()!);
    return fn ? [fn] : [];
  }

  /**
   * The project functions an expression may evaluate to: a function written there, one
   * a binding or property holds, either branch of a conditional, what a project
   * function called there returns, a function a library wrapper is given.
   */
  private functionsOf(expression: Ast.Node, depth = 0): FnNode[] {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (this.isFunctionLiteral(node) || (this.isFnNode(node) && node.body)) return [node];
    if (depth > 4) return [];
    if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      return [...this.functionsOf(conditional.whenTrue, depth + 1), ...this.functionsOf(conditional.whenFalse, depth + 1)];
    }
    if (node.kind === k.BinaryExpression) {
      const binary = node as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      if (operator === k.QuestionQuestionToken || operator === k.BarBarToken) return [...this.functionsOf(binary.left, depth + 1), ...this.functionsOf(binary.right, depth + 1)];
      if (operator === k.AmpersandAmpersandToken) return this.functionsOf(binary.right, depth + 1);
      return [];
    }
    if (node.kind === k.CallExpression) {
      // `visit(p, makeBump())`: what the function called returns.
      const bodies = this.calleeBodies(node as Ast.CallExpression);
      if (!bodies.length) {
        const wrapped = this.functionFromExpression(node);
        return wrapped ? [wrapped] : [];
      }
      return bodies.flatMap((body) => (this.returnedExpressions(body) ?? []).flatMap((value) => this.functionsOf(value, depth + 1)));
    }
    if (node.kind !== k.Identifier && node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) return [];
    const member = this.calleeMember(node);
    if (member?.name !== undefined) {
      const held = this.propertyValues(member.receiver, member.name);
      if (held.values.length) return held.values.flatMap((value) => this.functionsOf(value, depth + 1));
    }
    if (node.kind === k.ElementAccessExpression) return [];
    const fn = this.functionFromExpression(node);
    return fn ? [fn] : [];
  }

  /** Whether a value may be an array: a list type, or a union with one (`string[] | number[]`). */
  private mayBeList(node: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.checker.getNonNullableType(this.typeAt(node));
    if (!(type.flags & TypeFlags.Union)) return this.facts.isList(type);
    return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.facts.isList(member));
  }


  /**
   * Whether a write of a function may happen after the call returns: in an async
   * function, after its first `await` (or inside a loop around it); in a generator,
   * anywhere, since its body runs as it is iterated.
   */
  private afterSuspension(fn: FnNode, at: Ast.Node | undefined): boolean {
    const k = this.kind;
    if ((fn as Ast.FunctionDeclaration).asteriskToken) return true;
    const async = (fn as Ast.FunctionDeclaration).modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword);
    if (!async || !fn.body) return false;
    let first: Ast.Node | undefined;
    const find = (node: Ast.Node): void => {
      if (first || this.isFunctionBoundary(node)) return;
      if (node.kind === k.AwaitExpression || (node.kind === k.ForOfStatement && (node as Ast.ForOfStatement).awaitModifier)) {
        first = node;
        return;
      }
      node.forEachChild(find);
    };
    fn.body.forEachChild(find);
    if (!first) return false;
    if (!at || at.pos >= first.pos) return true;
    const loops = [k.ForStatement, k.ForOfStatement, k.ForInStatement, k.WhileStatement, k.DoStatement];
    for (let node = at.parent; node && !same(node, fn); node = node.parent) if (loops.includes(node.kind) && within(first, node)) return true;
    return false;
  }

  /** The longest references (`p.opts.n`) in an expression, each once. */
  private referencesIn(expression: Ast.Node): Ast.Node[] {
    const k = this.kind;
    const out: Ast.Node[] = [];
    const visit = (node: Ast.Node) => {
      if (node.kind === k.Identifier) {
        const parent = node.parent;
        // The name in `a.name` is not a reference of its own.
        if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, node)) return;
        let chain: Ast.Node = node;
        for (;;) {
          const outer = chain.parent;
          if (!outer || !within(outer, expression)) break;
          const isBase = (outer.kind === k.PropertyAccessExpression || outer.kind === k.ElementAccessExpression) &&
            same((outer as Ast.PropertyAccessExpression).expression, chain);
          if (!isBase && !this.isWrapper(outer)) break;
          chain = outer;
        }
        out.push(chain);
        return;
      }
      node.forEachChild(visit);
    };
    visit(expression);
    return out;
  }

  // ---------------------------------------------------------------------------
  // The write rule. An argument is computed where the query starts. A write between
  // that and the read that the compiler can see lands on the very value read is an
  // error (must-alias); what it cannot see, the development check catches at the read.
  // A guard is widened by any write that may reach it (may-alias), never rejected.
  // ---------------------------------------------------------------------------

  /**
   * A write that changes, between the start of the query and the read, what a hoisted
   * expression reads. For an argument (see `argumentWrite`): a write the compiler can
   * see lands on the value read, or on the way to it. For a guard (see `guardWrite`): a
   * write that may, which widens the guard. Writes count after the query starts in the
   * function that starts it, in a function made there that may run before the read,
   * and in what calls there run (see `inWindow`).
   */
  private writtenAfter(expression: Ast.Node, meta: OperationMeta, rule: WriteRule): StaleWrite | undefined {
    const key = `${keyOf(expression)}@${meta.callStart}:${rule}${meta.render ? ':render' : ''}`;
    const known = this.staleWrites.get(key);
    if (known !== undefined) return known ?? undefined;
    let found: StaleWrite | undefined;
    for (const reference of this.referencesIn(expression)) {
      found = rule === 'argument' ? this.argumentWrite(reference, meta) : this.guardWrite(reference, meta);
      if (found) break;
    }
    this.staleWrites.set(key, found ?? null);
    return found;
  }

  /**
   * A write the compiler can see lands on what an argument reads (must-alias): at the
   * same place (see `placeOf`), on a property on the way to the value read, or inside
   * it. A write to another object, or to one the compiler cannot name, is not: the
   * development check compares the value at the read with the one sent.
   */
  private argumentWrite(reference: Ast.Node, meta: OperationMeta): StaleWrite | undefined {
    return this.writeOf(reference, reference, meta) ?? this.computedWrite(reference, reference, meta, new Set());
  }

  /**
   * A write in the window of `reference` that lands on what `target` reads: `reference`
   * itself, or a signal a computed read there is computed from (see `computedWrite`).
   */
  private writeOf(target: Ast.Node, reference: Ast.Node, meta: OperationMeta): StaleWrite | undefined {
    // A value with no property on the way or inside (a number) no field write changes.
    const names = this.namesRead(target);
    if (!names.names.size && !names.index && !names.any) return undefined;
    // Most functions write nothing after the query starts: then where the value is does not matter.
    const sites = this.windowSites(this.readRoots(target), meta.boundary).filter((site) => !site.binding && !site.assumed);
    if (!sites.length) return undefined;
    const read = this.readPlace(target);
    if (!read) return undefined;
    const once = this.readOnce(reference, meta);
    let inside: PropertyNames | undefined;
    for (const site of sites) {
      const written = this.sitePlace(site);
      if (!written || written.root !== read.root) continue;
      const name = this.pathWritten(written.path, site.names, read.path, () => (inside ??= this.namesInside(target)));
      if (name === undefined || !this.inWindow(site, reference, meta, once, 'argument')) continue;
      // Some elements only (`rows[index]`, a write under a condition in a callback of
      // `map`): maybe not the one read, which the development check compares at the read.
      const shared = Math.min(written.path.length, read.path.length);
      if (written.path.slice(0, shared).some((step, index) => step === '*' || read.path[index] === '*') && this.partialWrite(site)) continue;
      return { reference, site, name, ...(same(target, reference) ? {} : { through: target }) };
    }
    return undefined;
  }

  /** The place a reference reads; for `count.peek()`, the signal's `value`, which it returns. */
  private readPlace(reference: Ast.Node): Place | undefined {
    const node = this.skipOuter(reference);
    if (node.kind === this.kind.PropertyAccessExpression && node.parent?.kind === this.kind.CallExpression && this.signalRead(node.parent)) {
      return this.placeOf((node as Ast.PropertyAccessExpression).expression, ['value']);
    }
    return this.placeOf(reference);
  }

  /**
   * A write that lands on a signal a computed signal read by `target` is computed from:
   * `const total = computed(() => a.value + b.value)`, then `a.value = 6` before the read
   * of `total.value` changes what it reads (must-alias, through the computed's body, and
   * through computeds it reads in turn). Only where the body is in sight: a computed made
   * out of sight is the development check's, which compares the value at the read.
   */
  private computedWrite(reference: Ast.Node, target: Ast.Node, meta: OperationMeta, seen: Set<string>): StaleWrite | undefined {
    const body = this.computedBody(target);
    if (!body || seen.has(keyOf(body)) || seen.size > 16) return undefined;
    seen.add(keyOf(body));
    for (const dependency of this.referencesIn(body)) {
      const found = this.writeOf(dependency, reference, meta) ?? this.computedWrite(reference, dependency, meta, seen);
      if (found) return found;
    }
    return undefined;
  }

  /**
   * The body of the computed signal a read is of (`total.value`, `total.peek()` with
   * `const total = computed(() => ...)` or `useComputed(() => ...)`, in sight), or undefined.
   */
  private computedBody(read: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    const node = this.skipOuter(read);
    if (node.kind !== k.PropertyAccessExpression || !this.isSignalMember((node as Ast.PropertyAccessExpression).name)) return undefined;
    const receiver = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    if (receiver.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(receiver);
    if (!declaration || declaration.kind !== k.VariableDeclaration) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier || !this.isConstName(variable.name) || !variable.initializer) return undefined;
    const call = this.skipOuter(variable.initializer);
    if (call.kind !== k.CallExpression) return undefined;
    const callee = this.nameNodeOf((call as Ast.CallExpression).expression);
    if (!callee || (this.text(callee) !== 'computed' && this.text(callee) !== 'useComputed')) return undefined;
    const fn = (call as Ast.CallExpression).arguments[0];
    const literal = fn && this.skipOuter(fn);
    return literal && this.isFunctionLiteral(literal) ? (literal as FnNode).body : undefined;
  }

  /**
   * A write that may change what a guard reads (may-alias): a property with a name the
   * read depends on, on an object the compiler cannot prove is another (see `differs`).
   * How the two came to share an object does not matter, only the name.
   */
  private guardWrite(reference: Ast.Node, meta: OperationMeta): StaleWrite | undefined {
    const read = this.namesRead(reference);
    if (!read.names.size && !read.index && !read.any) return undefined;
    const roots = this.readRoots(reference);
    const once = this.readOnce(reference, meta);
    for (const site of this.windowSites(roots, meta.boundary)) {
      if (site.binding) continue;
      const name = this.overlap(site.names, read);
      if (name === undefined || !this.inWindow(site, reference, meta, once, 'guard')) continue;
      if (site.receiver && this.differs(site.receiver, site.path ?? [], { roots, at: site.site, boundary: meta.boundary, start: meta.callStart })) continue;
      return { reference, site, name };
    }
    return this.opaqueCall(reference, meta, roots, once);
  }

  /**
   * A call in the window of a guard that the compiler cannot prove leaves what the guard
   * reads alone, which widens it: one of a function it cannot see (a bound function, a
   * function held in a prop or made by another call), unless every object the guard reads
   * is a local that never escaped; or one of a library that is handed one of them. Calls
   * of the project's functions are followed (their writes are sites); those of the
   * language's built-ins, of hooks, and of the generated module are known.
   */
  private opaqueCall(reference: Ast.Node, meta: OperationMeta, roots: ReadonlySet<string>, once: boolean): StaleWrite | undefined {
    const boundary = meta.boundary;
    if (!boundary) return undefined;
    const calls = this.windowCallsIn(boundary);
    if (!calls.length) return undefined;
    let local: boolean | undefined;
    for (const { call, site } of calls) {
      if (call.pos < meta.callStart || within(call, meta.call)) continue;
      const pseudo: FieldSite = { names: ANY_NAMES, at: call, site };
      if (!this.inWindow(pseudo, reference, meta, once, 'guard')) continue;
      const verdict = this.callLeaves(call, roots);
      if (verdict === 'leaves') continue;
      if (verdict === 'opaque') {
        // Every object on the way to the value read, not only the first (`local.settings.on`).
        local ??= (() => {
          const { root, steps } = this.chainOf(reference);
          const first = root.kind === this.kind.Identifier ? this.declarationOf(root) : undefined;
          return [...roots].every((key) => {
            const declaration = this.rootDeclarations.get(key);
            return this.neverEscaped(declaration, boundary, first && same(first, declaration!) ? steps : []);
          });
        })();
        if (local) continue;
      }
      return { reference, site: pseudo, name: '*' };
    }
    return undefined;
  }

  /**
   * The calls `fn` makes while it runs (see `WindowCall`), with where each runs: in it, or
   * in a callback a call there runs right away (see `opaqueCall`).
   */
  private windowCallsIn(fn: Ast.Node): readonly { call: WindowCall; site: Ast.Node }[] {
    const key = keyOf(fn);
    const known = this.windowCalls.get(key);
    if (known) return known;
    const k = this.kind;
    const out: { call: WindowCall; site: Ast.Node }[] = [];
    const accesses: { call: WindowCall; site: Ast.Node }[] = [];
    const visit = (node: Ast.Node, site: Ast.Node | undefined) => {
      if (!same(node, fn)) {
        if (this.isFunctionBoundary(node)) {
          const now = this.runsNow(node);
          if (!now || now === 'never') return;
          node.forEachChild((child) => visit(child, site ?? now));
          return;
        }
        if (node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) {
          // Defining a class runs its decorators, its `extends` expression, computed member
          // names, static initializers and static blocks; its methods run on its instances.
          for (const part of this.classDefinitionParts(node as Ast.ClassLikeDeclaration)) visit(part, site);
          return;
        }
      }
      if (node.kind === k.CallExpression || node.kind === k.NewExpression || node.kind === k.TaggedTemplateExpression || node.kind === k.ForOfStatement ||
          node.kind === k.SpreadElement || this.implicitRun(node)) {
        out.push({ call: node as WindowCall, site: site ?? node });
      } else if (node.kind === k.PropertyAccessExpression) {
        accesses.push({ call: node as Ast.PropertyAccessExpression, site: site ?? node });
      }
      node.forEachChild((child) => visit(child, site));
    };
    visit(fn, undefined);
    // A getter or setter of the project runs where its property is read or written.
    this.prefetchSymbols(accesses.map(({ call }) => (call as Ast.PropertyAccessExpression).name));
    const { SymbolFlags } = this.host.backend.sync;
    for (const access of accesses) {
      const symbol = this.symbolAt((access.call as Ast.PropertyAccessExpression).name);
      if (symbol && symbol.flags & SymbolFlags.Accessor && symbol.declarations.some((handle) => !isExternalPath(handle.path))) out.push(access);
    }
    out.sort((a, b) => a.call.pos - b.call.pos);
    this.windowCalls.set(key, out);
    return out;
  }

  /**
   * What a call does to the objects of `roots`: `leaves` them alone (a function the
   * compiler follows and that calls nothing out of sight, see `followedOpaque`, a
   * built-in of the language, a hook, the generated module, a library function not
   * handed one), `touches` them (a library function handed one), or is `opaque` (a
   * function it cannot see, which may hold any of them). `any` for roots the caller does
   * not know (see `runsOpaque`): a library function handed any object touches.
   */
  private callLeaves(
    call: WindowCall,
    roots: ReadonlySet<string> | 'any',
    owner?: FnNode,
    depth = 0,
    pending?: Set<string>,
    handed?: Set<number>,
  ): 'leaves' | 'touches' | 'opaque' {
    const k = this.kind;
    if (this.implicitRun(call)) return this.implicitLeaves(call, owner, depth, pending);
    if (call.kind === k.ForOfStatement) return this.iterationLeaves((call as Ast.ForOfStatement).expression);
    if (call.kind === k.SpreadElement) return this.iterationLeaves((call as Ast.SpreadElement).expression);
    if (call.kind === k.PropertyAccessExpression) return this.accessorLeaves(call as Ast.PropertyAccessExpression, owner, depth, pending, roots, handed);
    if (call.kind === k.CallExpression && this.generatedEntry(call as Ast.CallExpression)) return 'leaves';
    // A tagged template calls its tag with the strings and the values.
    const tagged = call.kind === k.TaggedTemplateExpression ? call as Ast.TaggedTemplateExpression : undefined;
    const callee = tagged ? tagged.tag : (call as Ast.CallExpression).expression;
    const args: readonly Ast.Node[] = tagged
      ? tagged.template.kind === k.TemplateExpression ? (tagged.template as Ast.TemplateExpression).templateSpans.map((span) => span.expression) : []
      : (call as Ast.CallExpression).arguments ?? [];
    const target = this.calleeTarget(callee);
    const handles = target?.symbol?.declarations ?? [];
    if (handles.some((handle) => handle.path === this.host.generatedPath)) return 'leaves';
    // `super(...)` and `new C(...)` of project classes: their constructors and field initializers run.
    const made = call.kind === k.NewExpression ? this.classesOf(this.skipOuter(callee))
      : this.skipOuter(callee).kind === k.SuperKeyword ? this.baseClassesOf(call) : undefined;
    if (made?.length) return this.constructedOpaque(made, args, owner, depth, pending, roots, handed) ? 'opaque' : 'leaves';
    const invoked = tagged ? undefined : this.invokedBy(call as Ast.CallExpression);
    const bodies = tagged ? this.functionsOf(callee) : invoked ? this.functionsOf(invoked.fn) : this.calleeBodies(call as Ast.CallExpression);
    // The tag gets the strings first: what it calls of its arguments is not known.
    if (bodies.length) return this.followedOpaque(bodies, tagged ? undefined : invoked ? invoked.args : args, owner, depth, pending, roots, handed) ? 'opaque' : 'leaves';
    // `f.call(self, ...)` of a function out of sight: as a call of it.
    const handled = invoked ? this.calleeTarget(invoked.fn)?.symbol?.declarations ?? [] : handles;
    if (!handled.length || !handled.every((handle) => isExternalPath(handle.path))) return 'opaque';
    if (handled.every((handle) => /[\\/]lib\.[\w.]+\.d\.ts$/.test(handle.path))) return this.builtinLeaves(callee, args);
    if (invoked) return 'opaque';
    if (/^use[A-Z]/.test(target!.symbol!.name)) return 'leaves';
    // A library function sees what it is given: an object of `roots`, or something holding one.
    const given = [...args, ...(target?.receiver ? [target.receiver] : [])];
    return given.some((value) => this.handsOn(value, roots, owner, handed)) ? 'touches' : 'leaves';
  }

  /**
   * Code the language runs at a node without a call written there, which may be the
   * program's: a coercion of an operand to a primitive (`+v`, `v + ''`, `v < 1`, `v == 1`,
   * `${v}`, `o[v]`, `v++`, which run `valueOf`, `toString` or `Symbol.toPrimitive`), `await`
   * (a thenable's `then`), `instanceof` (`Symbol.hasInstance`), array destructuring and
   * `yield*` (an iterator), a decorator, and a `using` declaration (`Symbol.dispose`).
   * Judged by `implicitLeaves`.
   */
  private implicitRun(node: Ast.Node): boolean {
    const k = this.kind;
    switch (node.kind) {
      case k.PrefixUnaryExpression: {
        const operator = (node as Ast.PrefixUnaryExpression).operator;
        return operator === k.PlusToken || operator === k.MinusToken || operator === k.TildeToken || operator === k.PlusPlusToken || operator === k.MinusMinusToken;
      }
      case k.PostfixUnaryExpression:
      case k.AwaitExpression:
      case k.Decorator:
        return true;
      case k.BinaryExpression:
        return this.coercingOperators().has((node as Ast.BinaryExpression).operatorToken.kind) || (node as Ast.BinaryExpression).operatorToken.kind === k.InstanceOfKeyword ||
          (node as Ast.BinaryExpression).operatorToken.kind === k.InKeyword ||
          // `[a] = it`: a destructuring assignment iterates.
          ((node as Ast.BinaryExpression).operatorToken.kind === k.EqualsToken && this.skipOuter((node as Ast.BinaryExpression).left).kind === k.ArrayLiteralExpression);
      case k.TemplateExpression:
        return node.parent?.kind !== k.TaggedTemplateExpression;
      case k.ElementAccessExpression:
        return this.literalKey((node as Ast.ElementAccessExpression).argumentExpression) === undefined;
      case k.YieldExpression:
        return !!(node as Ast.YieldExpression).asteriskToken;
      case k.VariableDeclaration: {
        const variable = node as Ast.VariableDeclaration;
        const using = !!node.parent && !!(node.parent.flags & this.host.backend.ast.NodeFlags.Using);
        return using || (variable.name.kind === k.ArrayBindingPattern && !!variable.initializer);
      }
      default:
        return false;
    }
  }

  /** Operators that convert their operands to primitives, which may run `valueOf` or `toString` of an object. */
  private coercingOperators(): ReadonlySet<number> {
    if (this.coercing) return this.coercing;
    const k = this.kind;
    return (this.coercing = new Set<number>([
      k.PlusToken, k.MinusToken, k.AsteriskToken, k.SlashToken, k.PercentToken, k.AsteriskAsteriskToken,
      k.AmpersandToken, k.BarToken, k.CaretToken, k.LessThanLessThanToken, k.GreaterThanGreaterThanToken, k.GreaterThanGreaterThanGreaterThanToken,
      k.LessThanToken, k.GreaterThanToken, k.LessThanEqualsToken, k.GreaterThanEqualsToken, k.EqualsEqualsToken, k.ExclamationEqualsToken,
      k.PlusEqualsToken, k.MinusEqualsToken, k.AsteriskEqualsToken, k.SlashEqualsToken, k.PercentEqualsToken, k.AsteriskAsteriskEqualsToken,
      k.AmpersandEqualsToken, k.BarEqualsToken, k.CaretEqualsToken, k.LessThanLessThanEqualsToken, k.GreaterThanGreaterThanEqualsToken,
      k.GreaterThanGreaterThanGreaterThanEqualsToken,
    ]));
  }

  /** What code `implicitRun` names runs: the language's own (`leaves`), or code that may be the program's (`opaque`). */
  private implicitLeaves(node: Ast.Node, owner: FnNode | undefined, depth: number, pending: Set<string> | undefined): 'leaves' | 'opaque' {
    const k = this.kind;
    const verdict = (runs: boolean) => (runs ? 'opaque' : 'leaves');
    switch (node.kind) {
      case k.PrefixUnaryExpression:
        return verdict(this.coercionRuns((node as Ast.PrefixUnaryExpression).operand));
      case k.PostfixUnaryExpression:
        return verdict(this.coercionRuns((node as Ast.PostfixUnaryExpression).operand));
      case k.TemplateExpression:
        return verdict((node as Ast.TemplateExpression).templateSpans.some((span) => this.coercionRuns(span.expression)));
      case k.ElementAccessExpression:
        return verdict(this.coercionRuns((node as Ast.ElementAccessExpression).argumentExpression));
      case k.YieldExpression:
        return (node as Ast.YieldExpression).expression ? this.iterationLeaves((node as Ast.YieldExpression).expression!) : 'leaves';
      case k.AwaitExpression:
        return verdict(this.awaitRuns((node as Ast.AwaitExpression).expression));
      case k.Decorator: {
        // `@dec` calls `dec` with the class; `@dec(x)` is a call of its own, and calls what it returns.
        const expression = this.skipOuter((node as Ast.Decorator).expression);
        const bodies = expression.kind === k.CallExpression ? [] : this.functionsOf(expression);
        return bodies.length && !this.followedOpaque(bodies, undefined, owner, depth, pending) ? 'leaves' : 'opaque';
      }
      case k.VariableDeclaration: {
        const variable = node as Ast.VariableDeclaration;
        // Disposal runs `Symbol.dispose` of what it holds when the block is left.
        if (node.parent && node.parent.flags & this.host.backend.ast.NodeFlags.Using) return 'opaque';
        return this.iterationLeaves(variable.initializer!);
      }
      case k.BinaryExpression: {
        const binary = node as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        if (operator === k.EqualsToken) return this.iterationLeaves(binary.right);
        if (operator === k.InstanceOfKeyword) return verdict(this.hasInstanceRuns(binary.right));
        if (operator === k.InKeyword) return verdict(this.coercionRuns(binary.left));
        if (operator === k.EqualsEqualsToken || operator === k.ExclamationEqualsToken) {
          // Against `null` or `undefined`, nothing is converted.
          const nullish = (side: Ast.Node) => {
            const value = this.skipOuter(side);
            return value.kind === k.NullKeyword || (value.kind === k.Identifier && (value as Ast.Identifier).text === 'undefined');
          };
          if (nullish(binary.left) || nullish(binary.right)) return 'leaves';
        }
        return verdict(this.coercionRuns(binary.left) || this.coercionRuns(binary.right));
      }
      default:
        return 'opaque';
    }
  }

  /**
   * Whether converting a value to a primitive may run the program's code (`valueOf`,
   * `toString`, `Symbol.toPrimitive`, `toJSON` for `JSON.stringify`): not for a primitive
   * by type, nor for a literal written there without such a method, nor for an object of
   * a type the language declares (a `Date`, a list of primitives), whose methods are the
   * language's own. Any other object may be the program's.
   */
  private coercionRuns(expression: Ast.Node, depth = 0): boolean {
    const k = this.kind;
    if (depth > 4) return true;
    const node = this.skipOuter(expression);
    switch (node.kind) {
      case k.NumericLiteral: case k.BigIntLiteral: case k.StringLiteral: case k.NoSubstitutionTemplateLiteral:
      case k.TrueKeyword: case k.FalseKeyword: case k.NullKeyword: case k.RegularExpressionLiteral:
      case k.ArrowFunction: case k.FunctionExpression:
        return false;
      case k.TemplateExpression:
        // Its own spans are judged where they are.
        return false;
      case k.ArrayLiteralExpression:
        return (node as Ast.ArrayLiteralExpression).elements.some((element) => element.kind === k.SpreadElement || this.coercionRuns(element, depth + 1));
      case k.ObjectLiteralExpression:
        return (node as Ast.ObjectLiteralExpression).properties.some((property) => {
          if (property.kind === k.SpreadAssignment) return true;
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          if (name === undefined || COERCION_METHODS.has(name)) return true;
          if (property.kind === k.PropertyAssignment) return this.coercionRuns((property as Ast.PropertyAssignment).initializer, depth + 1);
          if (property.kind === k.ShorthandPropertyAssignment) return this.coercionRuns((property as Ast.ShorthandPropertyAssignment).name, depth + 1);
          return property.kind !== k.MethodDeclaration;
        });
    }
    return this.typeCoercionRuns(this.typeAt(node), 0);
  }

  /** `coercionRuns` by type: a primitive, or an object of a type the language declares (and lists of them), runs nothing of the program's. */
  private typeCoercionRuns(type: Sync.Type, depth: number): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (depth > 4) return true;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.typeCoercionRuns(member, depth + 1));
    if (!this.mayBeObject(type)) return false;
    if (!(type.flags & TypeFlags.Object)) return true;
    if (this.facts.isList(type)) {
      return this.checker.getTypeArguments(type as Sync.TypeReference).some((element) => this.typeCoercionRuns(element, depth + 1));
    }
    // A function converts with `Function.prototype.toString`, unless it has a method of its own.
    const symbol = type.getSymbol();
    const handles = symbol?.declarations ?? [];
    const builtin = handles.length > 0 && handles.every((handle) => /[\\/]lib\.[\w.]+\.d\.ts$/.test(handle.path));
    return !builtin;
  }

  /** Whether `await` of a value may run the program's code: a thenable that is no promise of the language. */
  private awaitRuns(expression: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.checker.getNonNullableType(this.typeAt(this.skipOuter(expression)));
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    return members.some((member) => {
      if (!this.mayBeObject(member)) return false;
      const symbol = member.getSymbol();
      return !(symbol?.name === 'Promise' && symbol.declarations.every((handle) => /[\\/]lib\.[\w.]+\.d\.ts$/.test(handle.path)));
    });
  }

  /**
   * Whether `x instanceof C` may run the program's code: `C` is a class of the project
   * with a static `[Symbol.hasInstance]` (or extends one), or a value out of sight. A
   * class the language declares (`Error`) runs its own.
   */
  private hasInstanceRuns(constructor: Ast.Node): boolean {
    const k = this.kind;
    const classes = this.classesOf(this.skipOuter(constructor));
    if (classes.length) {
      const own = classes.some((made) => made.members.some((member) => {
        const name = (member as Ast.MethodDeclaration).name;
        return !!name && name.kind === k.ComputedPropertyName && /hasInstance/.test(this.foreignText(name));
      }));
      const base = (classes.at(-1)!.heritageClauses?.find((clause) => clause.token === k.ExtendsKeyword)?.types[0] as Ast.ExpressionWithTypeArguments | undefined)?.expression;
      return own || (!!base && this.hasInstanceRuns(base));
    }
    const handles = this.calleeTarget(constructor)?.symbol?.declarations ?? [];
    return !handles.length || !handles.every((handle) => /[\\/]lib\.[\w.]+\.d\.ts$/.test(handle.path));
  }

  /**
   * What a built-in of the language runs of what it is handed: the iterator of an
   * iterable (`Array.from(it)`, `new Set(it)`, `Promise.all(it)`, `Object.fromEntries(it)`,
   * see `iterationLeaves`), or a conversion to a primitive (`String(v)`, `Math.max(v)`,
   * `JSON.stringify(v)`, see `coercionRuns`). Any other built-in runs nothing of the program's.
   */
  private builtinLeaves(callee: Ast.Node, args: readonly Ast.Node[]): 'leaves' | 'opaque' {
    const k = this.kind;
    const node = this.skipOuter(callee);
    const name = node.kind === k.Identifier ? (node as Ast.Identifier).text
      : node.kind === k.PropertyAccessExpression ? (node as Ast.PropertyAccessExpression).name.text : undefined;
    const owner = node.kind === k.PropertyAccessExpression ? this.skipOuter((node as Ast.PropertyAccessExpression).expression) : undefined;
    const ownerName = owner?.kind === k.Identifier ? (owner as Ast.Identifier).text : undefined;
    const qualified = ownerName ? `${ownerName}.${name}` : name;
    if (qualified === undefined) return 'leaves';
    const values = args.map((arg) => (arg.kind === k.SpreadElement ? (arg as Ast.SpreadElement).expression : arg));
    if (ITERATING_BUILTINS.has(qualified)) {
      const first = values[0];
      return first && this.iterationLeaves(first) === 'opaque' ? 'opaque' : 'leaves';
    }
    if (COERCING_BUILTINS.has(qualified) || ownerName === 'Math') {
      return values.some((value) => this.coercionRuns(value)) ? 'opaque' : 'leaves';
    }
    return 'leaves';
  }

  /** What defining a class runs (see `windowCallsIn`): decorators, the `extends` expression, computed names, static initializers and blocks. */
  private classDefinitionParts(node: Ast.ClassLikeDeclaration): Ast.Node[] {
    const k = this.kind;
    const out: Ast.Node[] = [];
    const decorators = (member: Ast.Node) => ((member as { modifiers?: readonly Ast.Node[] }).modifiers ?? []).filter((modifier) => modifier.kind === k.Decorator);
    out.push(...decorators(node));
    for (const clause of node.heritageClauses ?? []) {
      if (clause.token === k.ExtendsKeyword) out.push(...clause.types.map((type) => (type as Ast.ExpressionWithTypeArguments).expression));
    }
    for (const member of node.members) {
      out.push(...decorators(member));
      const name = (member as Ast.PropertyDeclaration).name;
      if (name?.kind === k.ComputedPropertyName) out.push((name as Ast.ComputedPropertyName).expression);
      const isStatic = !!(member as Ast.PropertyDeclaration).modifiers?.some((modifier) => modifier.kind === k.StaticKeyword);
      if (member.kind === k.PropertyDeclaration && isStatic && (member as Ast.PropertyDeclaration).initializer) out.push((member as Ast.PropertyDeclaration).initializer!);
      if (member.kind === k.ClassStaticBlockDeclaration) out.push((member as Ast.ClassStaticBlockDeclaration).body);
    }
    return out;
  }

  /**
   * Whether handing `value` to code that may change it may change what a guard reads:
   * it is, or holds, an object of `roots` (a declaration's key). For `any` (a function
   * followed for its callers, see `runsOpaque`), any object, except one under a parameter
   * of `owner`, which is recorded in `handed` for each caller to check against what it
   * passes there: the same rule at the call site and inside what it calls.
   */
  private handsOn(value: Ast.Node, roots: ReadonlySet<string> | 'any', owner: FnNode | undefined, handed: Set<number> | undefined): boolean {
    const k = this.kind;
    for (const chain of this.referencesIn(value)) {
      if (!this.mayBeObject(this.typeAt(chain))) continue;
      const root = this.rootOf(chain);
      if (roots === 'any') {
        const param = owner && handed ? this.ownParamPath(root, owner) : undefined;
        if (!param) return true;
        handed!.add(param.index);
        continue;
      }
      const declaration = root.kind === k.Identifier ? this.declarationOf(root) : undefined;
      if (declaration && roots.has(keyOf(declaration))) return true;
    }
    return false;
  }

  /**
   * What a `for...of` or a spread runs as it iterates: nothing out of sight over a list,
   * a string, a `Map` or a `Set`, or what a call there returns (the call is judged itself,
   * and a generator it makes runs its body there); else an iterator made elsewhere, which
   * may run anything (a generator's body).
   */
  private iterationLeaves(expression: Ast.Node): 'leaves' | 'opaque' {
    const { TypeFlags } = this.host.backend.sync;
    const iterated = this.skipOuter(expression);
    if (iterated.kind === this.kind.CallExpression || iterated.kind === this.kind.ArrayLiteralExpression) return 'leaves';
    const type = this.checker.getNonNullableType(this.typeAt(iterated));
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const plain = (member: Sync.Type) => !!(member.flags & TypeFlags.StringLike) || this.facts.isList(member) ||
      ['Map', 'Set', 'ReadonlyMap', 'ReadonlySet'].includes(member.getSymbol()?.name ?? '');
    return members.every(plain) ? 'leaves' : 'opaque';
  }

  /**
   * What reading or writing a property a project getter or setter handles runs: the
   * getter, or the setter with the value assigned (see `followedOpaque`).
   */
  private accessorLeaves(
    access: Ast.PropertyAccessExpression, owner: FnNode | undefined, depth: number, pending: Set<string> | undefined,
    roots: ReadonlySet<string> | 'any' = 'any', handed?: Set<number>,
  ): 'leaves' | 'opaque' {
    const k = this.kind;
    const parent = access.parent;
    const assigned = parent && this.isAssignment(parent) && same(parent.left, access) ? parent : undefined;
    const kinds = assigned ? (assigned.operatorToken.kind === k.EqualsToken ? [k.SetAccessor] : [k.GetAccessor, k.SetAccessor]) : [k.GetAccessor];
    const bodies = (this.symbolAt(access.name)?.declarations ?? [])
      .filter((handle) => kinds.includes(handle.kind) && !isExternalPath(handle.path))
      .flatMap((handle) => {
        const accessor = handle.resolve() as FnNode | undefined;
        return accessor?.body ? [accessor] : [];
      });
    return this.followedOpaque(bodies, assigned ? [assigned.right] : [], owner, depth, pending, roots, handed) ? 'opaque' : 'leaves';
  }

  /**
   * Whether a call of project functions (`bodies`, with `args`; undefined: not known)
   * may run code the compiler cannot see: in what they run (see `runsOpaque`), or a
   * callback they call right away (`FieldWrites.callsNow`) that the call hands them and
   * that is out of sight. A callback held in a parameter of `owner` is for the callers
   * of `owner` to check: `owner` calls it right away too.
   */
  private followedOpaque(
    bodies: readonly FnNode[], args: readonly Ast.Node[] | undefined, owner: FnNode | undefined, depth: number, pending: Set<string> | undefined,
    roots: ReadonlySet<string> | 'any' = 'any', handed?: Set<number>,
  ): boolean {
    const k = this.kind;
    const runs = (fn: FnNode) => {
      const answer = this.host.opaqueFor(fn, depth + 1);
      for (const key of answer.pending ?? []) pending?.add(key);
      return answer.opaque;
    };
    for (const body of bodies) {
      if (runs(body)) return true;
      // What it hands a library of its parameters: what this call passes there (see `handsOn`).
      for (const index of this.host.opaqueFor(body, depth + 1).handed ?? []) {
        if (!args || args.slice(0, index + 1).some((arg) => arg.kind === k.SpreadElement)) return true;
        const arg = args[index];
        if (arg && this.handsOn(arg, roots, owner, handed)) return true;
      }
      for (const { index, path } of this.host.fieldWritesFor(body).callsNow) {
        if (!args || args.slice(0, index + 1).some((arg) => arg.kind === k.SpreadElement)) return true;
        let value: Ast.Node | undefined = args[index];
        for (const step of path) {
          const literal: Ast.Node | undefined = value && this.skipOuter(value);
          if (literal?.kind !== k.ObjectLiteralExpression) return true;
          const properties = (literal as Ast.ObjectLiteralExpression).properties;
          if (properties.some((property) => property.kind === k.SpreadAssignment || this.nameOfProperty((property as Ast.PropertyAssignment).name) === undefined)) return true;
          const property = properties.findLast((candidate) => this.nameOfProperty((candidate as Ast.PropertyAssignment).name) === step);
          value = !property ? undefined
            : property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
            : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
            : property.kind === k.MethodDeclaration ? property : undefined;
          if (!value) break;
        }
        if (!value) continue;
        const node = this.skipOuter(value);
        // Written there, it runs where it is passed: its calls are the caller's own (see `windowCallsIn`).
        if (this.isFunctionLiteral(node) || node.kind === k.MethodDeclaration) continue;
        if (owner && !path.length) {
          const param = this.paramPathOf(node);
          if (param && same(param.fn, owner)) continue;
        }
        const fns = this.functionsOf(node);
        // A function out of sight, or one that calls what it is given, with what this call cannot tell.
        if (!fns.length || fns.some((fn) => runs(fn) || this.host.fieldWritesFor(fn).callsNow.length > 0)) return true;
      }
    }
    return false;
  }

  /** The project classes `super(...)` in a constructor runs: the base class and those it extends. */
  private baseClassesOf(call: WindowCall): Ast.ClassLikeDeclaration[] {
    const k = this.kind;
    let node: Ast.Node | undefined = call.parent;
    while (node && node.kind !== k.ClassDeclaration && node.kind !== k.ClassExpression) node = node.parent;
    const heritage = (node as Ast.ClassLikeDeclaration | undefined)?.heritageClauses?.find((clause) => clause.token === k.ExtendsKeyword);
    const base = (heritage?.types[0] as Ast.ExpressionWithTypeArguments | undefined)?.expression;
    return base ? this.classesOf(base) : [];
  }

  /**
   * Whether making an instance of project classes (a class and those it extends) may run
   * code the compiler cannot see: in a field initializer of any, or in the first
   * constructor written, which gets the arguments.
   */
  private constructedOpaque(
    classes: readonly Ast.ClassLikeDeclaration[], args: readonly Ast.Node[], owner: FnNode | undefined, depth: number, pending: Set<string> | undefined,
    roots: ReadonlySet<string> | 'any' = 'any', handed?: Set<number>,
  ): boolean {
    const k = this.kind;
    // A class declared only (`declare class`), or one that extends a library class: its constructor is out of sight.
    const ambient = (made: Ast.ClassLikeDeclaration) => made.getSourceFile().isDeclarationFile || !!made.modifiers?.some((modifier) => modifier.kind === k.DeclareKeyword);
    if (classes.some(ambient)) return true;
    const base = (classes.at(-1)!.heritageClauses?.find((clause) => clause.token === k.ExtendsKeyword)?.types[0] as Ast.ExpressionWithTypeArguments | undefined)?.expression;
    if (base) {
      const handles = this.calleeTarget(base)?.symbol?.declarations ?? [];
      if (!handles.length || !handles.every((handle) => /[\\/]lib\.[\w.]+\.d\.ts$/.test(handle.path))) return true;
    }
    for (const made of classes) {
      const answer = this.host.opaqueFor(made as unknown as FnNode, depth + 1);
      for (const key of answer.pending ?? []) pending?.add(key);
      if (answer.opaque) return true;
    }
    const constructor = classes.flatMap((made) => made.members.filter((member) => member.kind === k.Constructor && (member as Ast.ConstructorDeclaration).body))[0];
    return !!constructor && this.followedOpaque([constructor as unknown as FnNode], args, owner, depth, pending, roots, handed);
  }

  /**
   * Whether running a function of this module may call code the compiler cannot see
   * into (see `callLeaves`), in its body, in callbacks it runs right away, or in what
   * they call, followed as deep as `OPAQUE_DEPTH`. A callback it is handed and calls
   * right away is for each of its callers to check (see `followedOpaque`). For a class,
   * its field initializers.
   */
  runsOpaque(fn: FnNode, depth: number): OpaqueRun {
    const k = this.kind;
    const key = keyOf(fn);
    const known = this.opaqueRuns.get(key);
    if (known !== undefined) return known;
    if (depth > OPAQUE_DEPTH) return { opaque: true, pending: new Set(['depth']) };
    // Recursion: what it calls is being answered further up; until then, it may hand any parameter on.
    const parameters = (fn as Ast.Node).kind === k.ClassDeclaration || (fn as Ast.Node).kind === k.ClassExpression ? [] : fn.parameters ?? [];
    if (this.opaqueComputing.has(key)) return { opaque: false, pending: new Set([key]), handed: new Set(parameters.map((_, index) => index)) };
    this.opaqueComputing.add(key);
    const pending = new Set<string>();
    const handed = new Set<number>();
    try {
      let opaque = false;
      const node = fn as Ast.Node;
      if (node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) {
        for (const member of (node as Ast.ClassLikeDeclaration).members) {
          if (member.kind !== k.PropertyDeclaration || !(member as Ast.PropertyDeclaration).initializer) continue;
          if ((member as Ast.PropertyDeclaration).modifiers?.some((modifier) => modifier.kind === k.StaticKeyword)) continue;
          opaque = this.windowCallsIn(member).some(({ call }) => this.callLeaves(call, 'any', undefined, depth, pending) !== 'leaves');
          if (opaque) break;
        }
      } else {
        const callsNow = this.fieldWrites(fn).callsNow;
        opaque = this.windowCallsIn(fn).some(({ call }) => {
          if (call.kind === k.CallExpression) {
            // A callback of its own it calls right away: its callers check what they hand it.
            const callee = this.skipOuter((call as Ast.CallExpression).expression);
            const own = this.ownParamPath(callee, fn);
            if (own && callsNow.some((entry) => entry.index === own.index && entry.path.join('\0') === own.path.join('\0'))) return false;
          }
          return this.callLeaves(call, 'any', fn, depth, pending, handed) !== 'leaves';
        });
      }
      pending.delete(key);
      const answer = { opaque, handed };
      if (!pending.size) this.opaqueRuns.set(key, answer);
      return { ...answer, ...(pending.size ? { pending } : {}) };
    } finally {
      this.opaqueComputing.delete(key);
    }
  }

  /**
   * Whether a local object (`const o = { ... }` in `boundary`) never escaped: every use is
   * a property of it read or written there, never the object (or one inside it) handed on,
   * stored, returned, or used in a function made there. With `path` (the names read below
   * it, `settings.on`), the objects on the way must be made in its literal too, never
   * replaced, and each name read a property it holds, not a getter: an object held
   * elsewhere, or what a getter reads, may change as anything else may.
   */
  private neverEscaped(declaration: Ast.Node | undefined, boundary: Ast.Node, path: readonly string[] = []): boolean {
    const k = this.kind;
    if (!declaration || declaration.kind !== k.VariableDeclaration) return false;
    const key = keyOf(declaration);
    const known = this.escapes.get(key);
    if (known !== undefined) return !known && this.ownedPath(declaration as Ast.VariableDeclaration, path);
    const variable = declaration as Ast.VariableDeclaration;
    const initializer = variable.initializer && this.skipOuter(variable.initializer);
    let escaped = !initializer || (initializer.kind !== k.ObjectLiteralExpression && initializer.kind !== k.ArrayLiteralExpression) ||
      variable.name.kind !== k.Identifier || !same(this.functionOf(declaration), boundary);
    const symbol = escaped ? undefined : this.symbolAt(variable.name);
    if (!escaped && !symbol) escaped = true;
    const replaced: string[][] = [];
    if (!escaped) {
      for (const handle of this.checker.getReferencesToSymbolInFile(this.file, symbol!)) {
        const use = handle.resolve();
        if (!use || same(use, variable.name)) continue;
        if (!same(this.functionOf(use), boundary)) { escaped = true; break; }
        let top: Ast.Node = use;
        while (top.parent && (top.parent.kind === k.PropertyAccessExpression || top.parent.kind === k.ElementAccessExpression) &&
          same((top.parent as Ast.PropertyAccessExpression).expression, top)) top = top.parent;
        if (same(top, use)) { escaped = true; break; }
        const parent = top.parent;
        const written = parent && this.isAssignment(parent) && same(parent.left, top);
        const called = parent?.kind === k.CallExpression && same((parent as Ast.CallExpression).expression, top);
        if (called || (!written && this.mayBeObject(this.typeAt(top)))) { escaped = true; break; }
        if (written) replaced.push(this.chainOf(top).steps);
      }
    }
    this.escapes.set(key, escaped);
    this.replacedPaths.set(key, replaced);
    return !escaped && this.ownedPath(variable, path);
  }

  /**
   * Whether each name of `path` read below a local object is a property its literal
   * holds (not a getter), with an object made in the literal at each step on the way
   * (`{ settings: { on } }`, not `{ settings }`), and no write puts another there.
   */
  private ownedPath(variable: Ast.VariableDeclaration, path: readonly string[]): boolean {
    const k = this.kind;
    let value = this.skipOuter(variable.initializer!);
    for (const [index, step] of path.entries()) {
      let next: Ast.Node | undefined;
      if (value.kind === k.ObjectLiteralExpression) {
        const properties = (value as Ast.ObjectLiteralExpression).properties;
        // A spread or a name not written may be the one: what it holds is not known.
        if (properties.some((property) => property.kind === k.SpreadAssignment || this.nameOfProperty((property as Ast.PropertyAssignment).name) === undefined)) return false;
        const property = properties.findLast((candidate) => this.nameOfProperty((candidate as Ast.PropertyAssignment).name) === step);
        if (property && property.kind !== k.PropertyAssignment && property.kind !== k.ShorthandPropertyAssignment) return false;
        next = property?.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : property;
        if (!property && index < path.length - 1) return false;
      } else if (value.kind === k.ArrayLiteralExpression && INDEX_NAME.test(step)) {
        const elements = (value as Ast.ArrayLiteralExpression).elements;
        if (elements.slice(0, Number(step) + 1).some((element) => element.kind === k.SpreadElement)) return false;
        next = elements[Number(step)];
      } else if (index < path.length - 1) {
        return false;
      }
      if (index === path.length - 1) break;
      if (!next || next.kind === k.ShorthandPropertyAssignment) return false;
      value = this.skipOuter(next);
      if (value.kind !== k.ObjectLiteralExpression && value.kind !== k.ArrayLiteralExpression) return false;
    }
    // `o.settings = other`: from then on, an object held elsewhere.
    const objects = path.slice(0, -1);
    const replaced = this.replacedPaths.get(keyOf(variable)) ?? [];
    return !replaced.some((steps) => steps.length <= objects.length && steps.every((step, index) => step === '*' || step === objects[index]));
  }

  /** Whether a reference is read in the function that starts the query, once (not in a loop or a function made there). */
  private readOnce(reference: Ast.Node, meta: OperationMeta): boolean {
    const boundary = meta.boundary;
    return !!boundary && same(this.functionOf(reference), boundary) && !this.inLoop(reference, boundary);
  }

  /**
   * Whether a write may run between the start of the query and `reference`: not before
   * the start, nor, for a reference read once, after it or on a way out of the function
   * before it; a function made there runs before the read only if it is used before it.
   */
  private inWindow(site: FieldSite, reference: Ast.Node, meta: OperationMeta, once: boolean, rule: WriteRule): boolean {
    const boundary = meta.boundary;
    if (site.resumes && this.resumesAfter(site.resumes, reference)) return false;
    const owner = this.functionOf(site.site);
    const inside = owner ? same(owner, boundary) : !boundary;
    // For a fragment's own function (see `ambientWritten`), what runs after rendering is not in the window.
    // Writes elsewhere in the module run there only through a call, which is a site of its own.
    if (meta.render && boundary && (!within(site.site, boundary) || this.runsAfterRender(site.at, boundary))) return false;
    if (inside && !site.later) {
      if (site.site.pos < meta.callStart) return false;
      if (once && (site.site.pos >= reference.end || this.exclusive(site.site, reference, boundary!))) return false;
      // Leaving what the read is in, and every loop around it, holds on any round of a loop.
      if (boundary && same(this.functionOf(reference), boundary) && this.leavesBefore(site.site, reference, boundary)) return false;
    }
    // A write in an event handler or an effect runs after rendering, so after a read made
    // while rendering: a guard read there is decided by then, as for a call there (see
    // `windowCallsIn`). A signal written there renders the component again, which starts
    // the query again with the new value; an argument of anything else stays an error.
    if (!inside && boundary && (rule === 'guard' || this.isSignalWrite(site)) && this.inRender(reference, boundary) && this.runsAfterRender(site.site, boundary)) return false;
    return inside || !once || !this.unusedBefore(site.site, boundary!, reference, rule);
  }

  /**
   * Whether a write reaches only some of the elements or properties its place names with
   * `*`: through a key the compiler cannot name that is not the key of a `for...in` or
   * `for...of` loop (`rows[index]`), or under a condition in the callback or loop that
   * runs it for each element (`map((row, j) => { if (j > 0) row.n++; })`).
   */
  private partialWrite(site: FieldSite): boolean {
    const k = this.kind;
    const at = site.at;
    const written = this.isAssignment(at) ? at.left
      : at.kind === k.PrefixUnaryExpression || at.kind === k.PostfixUnaryExpression ? (at as Ast.PrefixUnaryExpression).operand
      : at.kind === k.DeleteExpression ? (at as Ast.DeleteExpression).expression
      : undefined;
    if (!written) return false;
    for (let node = this.skipOuter(written); ; ) {
      if (node.kind === k.ElementAccessExpression) {
        const key = this.skipOuter((node as Ast.ElementAccessExpression).argumentExpression);
        if (this.literalKey(key) === undefined) {
          const declaration = key.kind === k.Identifier ? this.declarationOf(key) : undefined;
          const loop = declaration?.parent?.parent;
          const each = declaration?.kind === k.VariableDeclaration && (loop?.kind === k.ForInStatement || loop?.kind === k.ForOfStatement);
          if (!each) return true;
        }
        node = this.skipOuter((node as Ast.ElementAccessExpression).expression);
      } else if (node.kind === k.PropertyAccessExpression || node.kind === k.NonNullExpression) {
        node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
      } else break;
    }
    // A condition between the write and the function or loop that runs it per element.
    let child: Ast.Node = at;
    for (let node = at.parent; node && !same(node, site.site); child = node, node = node.parent) {
      if (this.isFunctionBoundary(node) || node.kind === k.ForOfStatement || node.kind === k.ForInStatement) return false;
      if (node.kind === k.IfStatement && !same((node as Ast.IfStatement).expression, child)) return true;
      if (node.kind === k.ConditionalExpression && !same((node as Ast.ConditionalExpression).condition, child)) return true;
      if (node.kind === k.CaseClause || node.kind === k.DefaultClause || node.kind === k.CatchClause) return true;
      if (node.kind === k.BinaryExpression && same((node as Ast.BinaryExpression).right, child)) {
        const operator = (node as Ast.BinaryExpression).operatorToken.kind;
        if (operator === k.AmpersandAmpersandToken || operator === k.BarBarToken || operator === k.QuestionQuestionToken) return true;
      }
    }
    return false;
  }

  /**
   * Whether `site` and `reference` are on two branches of one choice, so that one run of
   * the function never runs both: the two sides of an `if` or of a conditional (`c ? a : b`).
   */
  private exclusive(site: Ast.Node, reference: Ast.Node, boundary: Ast.Node): boolean {
    const k = this.kind;
    for (let node = site.parent; node && !same(node, boundary); node = node.parent) {
      if (!within(reference, node)) continue;
      if (node.kind === k.IfStatement) {
        const { thenStatement, elseStatement } = node as Ast.IfStatement;
        if (!elseStatement) return false;
        return (within(site, thenStatement) && within(reference, elseStatement)) || (within(site, elseStatement) && within(reference, thenStatement));
      }
      if (node.kind === k.ConditionalExpression) {
        const { whenTrue, whenFalse } = node as Ast.ConditionalExpression;
        return (within(site, whenTrue) && within(reference, whenFalse)) || (within(site, whenFalse) && within(reference, whenTrue));
      }
      return false;
    }
    return false;
  }

  /**
   * Whether every way on from `site` leaves the function before `reference`: `site` is
   * in a block that `reference` is not in, and a `return` or `throw` follows it at the
   * block's own level, or a `break` out of a statement that holds `reference` and no
   * loop around it (one out of a statement that does not hold it goes on after that
   * statement, as if `site` were its last). Not past a `continue`, which goes round
   * again, nor inside a `try`, whose `finally` or `catch` may still read.
   */
  private leavesBefore(site: Ast.Node, reference: Ast.Node, boundary: Ast.Node): boolean {
    const k = this.kind;
    for (let node = site.parent; node && !same(node, boundary); node = node.parent) {
      if (node.kind !== k.TryStatement) continue;
      // A write in `finally` runs as the `try` is left: when every way out of its block
      // and its `catch` leaves the function, it is followed by nothing but that; else it
      // goes on after the `try` statement.
      const statement = node as Ast.TryStatement;
      if (!statement.finallyBlock || !within(site, statement.finallyBlock) || within(reference, node)) return false;
      const leaves = (block: Ast.Block | undefined) =>
        !!block && block.statements.some((child) => child.kind === k.ReturnStatement || child.kind === k.ThrowStatement);
      if (leaves(statement.tryBlock) && (!statement.catchClause || leaves(statement.catchClause.block))) return true;
      return this.leavesBefore(node, reference, boundary);
    }
    let child = site;
    for (let parent = site.parent; parent && !same(parent, boundary); child = parent, parent = parent.parent) {
      if (within(reference, parent)) return false;
      if (parent.kind !== k.Block && parent.kind !== k.CaseClause && parent.kind !== k.DefaultClause) continue;
      const statements = (parent as Ast.Block).statements;
      const at = statements.findIndex((statement) => same(statement, child));
      if (at < 0) continue;
      const jump = statements.slice(at).find((statement) => statement.kind === k.ReturnStatement || statement.kind === k.ThrowStatement ||
        statement.kind === k.BreakStatement || statement.kind === k.ContinueStatement);
      if (!jump) continue;
      if (jump.kind === k.ReturnStatement || jump.kind === k.ThrowStatement) return true;
      const target = jump.kind === k.BreakStatement ? this.breakTarget(jump as Ast.BreakStatement) : undefined;
      if (!target) return false;
      if (within(reference, target)) return !this.inLoop(target, boundary);
      // On after the statement it leaves, as if `site` were its last.
      parent = target;
    }
    return false;
  }

  /** The statement a `break` leaves: the one with its label, or the innermost loop or `switch` around it. */
  private breakTarget(jump: Ast.BreakStatement): Ast.Node | undefined {
    const k = this.kind;
    const label = jump.label?.text;
    for (let node = jump.parent; node && !this.isFunctionBoundary(node); node = node.parent) {
      if (label !== undefined) {
        if (node.kind === k.LabeledStatement && (node as Ast.LabeledStatement).label.text === label) return node;
      } else if (node.kind === k.ForStatement || node.kind === k.ForInStatement || node.kind === k.ForOfStatement ||
        node.kind === k.WhileStatement || node.kind === k.DoStatement || node.kind === k.SwitchStatement) {
        return node;
      }
    }
    return undefined;
  }

  /** Where a write lands (see `placeOf`), or undefined: on an object the compiler cannot name. */
  private sitePlace(site: FieldSite): Place | undefined {
    if (site.place) return site.place;
    return site.receiver ? this.placeOf(site.receiver, site.path ?? []) : undefined;
  }

  /**
   * The name a write of `names` at `written` changes of the value read at `read`, both
   * below the same root (`*`: one the compiler cannot name), or undefined. On the way
   * to the read it changes the next step (`p.o = x` for `p.o.n`); at or below the value
   * read, a name inside it (`inside`: those of its type).
   */
  private pathWritten(written: readonly string[], names: PropertyNames, read: readonly string[], inside: () => PropertyNames): string | undefined {
    const shared = Math.min(written.length, read.length);
    for (let index = 0; index < shared; index++) {
      const step = written[index]!;
      const other = read[index]!;
      if (step !== other && step !== '*' && other !== '*') return undefined;
    }
    if (written.length < read.length) {
      const step = read[written.length]!;
      return this.overlap(names, step === '*' ? ANY_NAMES : this.named(step));
    }
    return this.overlap(names, inside());
  }

  /** The names inside a value read, when it is an object: the variable sends all of it. */
  private namesInside(reference: Ast.Node): PropertyNames {
    const type = this.typeAt(this.skipOuter(reference));
    return this.mayBeObject(type) ? this.facts.deepNames(type) : NO_NAMES;
  }

  /**
   * Whether `fn` changes what `reference` (`x`, `props.x`) holds, by the rule for an
   * argument (see `argumentWrite`), anywhere in it: the value is what the caller passed
   * when the function starts.
   */
  private reassignedIn(fn: FnNode, reference: Ast.Node): boolean {
    if (!fn.body) return false;
    const node = this.skipOuter(reference);
    const sites = this.fieldSitesIn(fn).sites;
    if (!sites.length) return false;
    const roots = this.readRoots(node);
    let read: Place | null | undefined;
    let inside: PropertyNames | undefined;
    for (const site of sites) {
      if (site.binding) {
        const declaration = this.declarationOf(site.binding);
        if (declaration && roots.has(keyOf(declaration))) return true;
        continue;
      }
      if (site.assumed) continue;
      read ??= this.placeOf(node) ?? null;
      const written = read && this.sitePlace(site);
      if (!read || !written || written.root !== read.root) continue;
      if (this.pathWritten(written.path, site.names, read.path, () => (inside ??= this.namesInside(node))) !== undefined) return true;
    }
    return false;
  }

  /** What `writtenAfter` says about a write that makes an argument stale, for messages. */
  private describeStale(stale: StaleWrite): string {
    const { reference, site, name, through } = stale;
    const runs = site.inner ? ` (it runs ${site.inner})` : '';
    const what = name === '*' ? 'a property it does not name' : `"${name}"`;
    // `count.peek` is read by calling it.
    const called = (node: Ast.Node) =>
      node.parent?.kind === this.kind.CallExpression && same((node.parent as Ast.CallExpression).expression, node) ? node.parent : node;
    const changes = through ? `"${this.text(through)}", which "${this.text(called(reference))}" is computed from,` : `"${this.text(called(reference))}"`;
    return `\`${this.codeLine(site.at)}\` at line ${this.lineOf(site.at)}${runs} changes ${changes} after that ` +
      `(it writes ${what}), so the value sent would be stale where it is read. ` +
      'Compute the final value first, pass it in as it should be sent, or change a copy ({ ...x }) instead.';
  }

  // ---------------------------------------------------------------------------
  // Places: which object an expression reaches, where the compiler can tell for certain
  // ---------------------------------------------------------------------------

  /**
   * The place of the value at `path` below an expression (see `Place`), following only
   * names that cannot hold another object: a binding never assigned again, through what
   * it was declared with; a destructured binding; a member of a literal; what a project
   * function returns of a parameter; what a built-in returns of its receiver or target.
   * Undefined: a new object, or one the compiler cannot name.
   */
  private placeOf(expression: Ast.Node, path: readonly string[] = [], depth = 0): Place | undefined {
    if (depth > 12) return undefined;
    const key = `${keyOf(expression)}|${path.join('\0')}`;
    const known = this.places.get(key);
    if (known !== undefined) return known ?? undefined;
    const found = this.findPlace(expression, path, depth);
    this.places.set(key, found ?? null);
    return found;
  }

  private findPlace(expression: Ast.Node, path: readonly string[], depth: number): Place | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    switch (node.kind) {
      case k.PropertyAccessExpression: {
        const access = node as Ast.PropertyAccessExpression;
        return this.placeOf(access.expression, [access.name.text, ...path], depth + 1);
      }
      case k.ElementAccessExpression: {
        const access = node as Ast.ElementAccessExpression;
        return this.placeOf(access.expression, [this.literalKey(access.argumentExpression) ?? '*', ...path], depth + 1);
      }
      case k.ThisKeyword: {
        // An arrow's `this` is its maker's; a class field's, the instance's.
        let owner = this.functionOf(node);
        while (owner && owner.kind === k.ArrowFunction) {
          if (owner.parent?.kind === k.PropertyDeclaration) return { root: `this:${keyOf(owner.parent.parent!)}`, path };
          owner = this.functionOf(owner);
        }
        return owner ? { root: `this:${keyOf(owner)}`, path } : undefined;
      }
      case k.ObjectLiteralExpression:
      case k.ArrayLiteralExpression:
        return path.length ? this.literalPlace(node, path, depth) : undefined;
      case k.CallExpression:
        return this.returnedPlace(node as Ast.CallExpression, path, depth);
      case k.Identifier:
        return this.bindingPlace(node as Ast.Identifier, path, depth);
    }
    return undefined;
  }

  /** A binding's place: its own, or, for one never assigned again, that of what it was declared with. */
  private bindingPlace(identifier: Ast.Identifier, path: readonly string[], depth: number): Place | undefined {
    const k = this.kind;
    const declaration = this.declarationOf(identifier);
    if (!declaration) return undefined;
    const own: Place = { root: keyOf(declaration), path };
    this.rootDeclarations.set(own.root, declaration);
    if (declaration.kind !== k.VariableDeclaration && declaration.kind !== k.BindingElement && declaration.kind !== k.Parameter) return own;
    const name = (declaration as Ast.VariableDeclaration).name;
    // Assigned again: which object it holds at the write depends on the way there.
    if (name.kind !== k.Identifier) return own;
    // A parameter of another module's function, as it is when the function starts.
    if (declaration.kind === k.Parameter && declaration.getSourceFile().fileName !== this.file) return own;
    if (!this.isConstName(name) && (declaration.getSourceFile().fileName !== this.file || this.writesOf(name).length)) return undefined;
    if (declaration.kind === k.Parameter) return this.elementPlace(declaration as Ast.ParameterDeclaration, path, depth) ?? own;
    if (declaration.kind === k.BindingElement) return this.patternPlace(declaration as Ast.BindingElement, path, depth) ?? own;
    return this.declaredPlace(declaration as Ast.VariableDeclaration, path, depth) ?? own;
  }

  /** What a variable holds: what it is declared with, or, for a `for...of` variable, an element of the list. */
  private declaredPlace(variable: Ast.VariableDeclaration, path: readonly string[], depth: number): Place | undefined {
    const k = this.kind;
    if (variable.initializer) return this.placeOf(variable.initializer, path, depth + 1);
    const loop = variable.parent?.parent;
    if (loop?.kind !== k.ForOfStatement || (loop as Ast.ForOfStatement).awaitModifier) return undefined;
    const list = (loop as Ast.ForOfStatement).expression;
    return this.mayBeList(list) ? this.placeOf(list, ['*', ...path], depth + 1) : undefined;
  }

  /** What the element parameter of an array method's callback holds: an element of the list (`items.forEach((item) => ...)`). */
  private elementPlace(parameter: Ast.ParameterDeclaration, path: readonly string[], depth: number): Place | undefined {
    const k = this.kind;
    let fn: Ast.Node = parameter.parent;
    if (!this.isFunctionLiteral(fn)) return undefined;
    while (fn.parent && this.isWrapper(fn.parent)) fn = fn.parent;
    const call = fn.parent;
    if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).arguments[0], fn)) return undefined;
    const member = this.calleeMember((call as Ast.CallExpression).expression);
    if (!member || !ARRAY_CALLBACKS.has(member.name ?? '') || !this.isListValue(member.receiver)) return undefined;
    const index = (parameter.parent as FnNode).parameters.findIndex((other) => same(other, parameter));
    const element = member.name!.startsWith('reduce') ? index === 1 : member.name === 'sort' || member.name === 'toSorted' ? index <= 1 : index === 0;
    return element ? this.placeOf(member.receiver, ['*', ...path], depth + 1) : undefined;
  }

  /** The place of what a destructured binding holds: through the pattern, at what it destructures. */
  private patternPlace(element: Ast.BindingElement, path: readonly string[], depth: number): Place | undefined {
    const k = this.kind;
    const full = [...path];
    let node: Ast.Node = element;
    while (node.kind === k.BindingElement) {
      const binding = node as Ast.BindingElement;
      // A default may stand in for what is there.
      if (binding.initializer) return undefined;
      const pattern = binding.parent;
      if (pattern.kind === k.ObjectBindingPattern) {
        if (binding.dotDotDotToken) {
          // `...rest`: a new object with the other properties of the same object.
          const elements = (pattern as Ast.ObjectBindingPattern).elements;
          if (!full.length || elements.some((other) => !other.dotDotDotToken && this.nameOfProperty(other.propertyName ?? other.name) === full[0])) return undefined;
        } else {
          const name = this.nameOfProperty(binding.propertyName ?? binding.name);
          if (name === undefined) return undefined;
          full.unshift(name);
        }
      } else {
        const index = (pattern as Ast.ArrayBindingPattern).elements.findIndex((other) => same(other, binding));
        if (binding.dotDotDotToken) {
          // `...rest`: a new list of the elements from `index` on.
          const head = full[0];
          if (head === undefined || (head !== '*' && !INDEX_NAME.test(head))) return undefined;
          if (head !== '*') full[0] = String(index + Number(head));
        } else full.unshift(String(index));
      }
      node = pattern.parent;
    }
    if (node.kind === k.Parameter) {
      this.rootDeclarations.set(keyOf(node), node);
      return this.elementPlace(node as Ast.ParameterDeclaration, full, depth) ?? { root: keyOf(node), path: full };
    }
    return node.kind === k.VariableDeclaration ? this.declaredPlace(node as Ast.VariableDeclaration, full, depth) : undefined;
  }

  /** What is at `path` in a literal: a member it was made with, or what it spreads there. */
  private literalPlace(literal: Ast.Node, path: readonly string[], depth: number): Place | undefined {
    const k = this.kind;
    const head = path[0]!;
    const rest = path.slice(1);
    if (head === '*') return undefined;
    if (literal.kind === k.ArrayLiteralExpression) {
      if (!INDEX_NAME.test(head)) return undefined;
      const elements = (literal as Ast.ArrayLiteralExpression).elements;
      const index = Number(head);
      const spread = elements.findIndex((element) => element.kind === k.SpreadElement);
      if (spread < 0 || index < spread) {
        const element = elements[index];
        return element && element.kind !== k.OmittedExpression ? this.placeOf(element, rest, depth + 1) : undefined;
      }
      // `[a, ...list]`: from the spread on, element `n` is the list's `n - spread`, when nothing follows it.
      if (spread !== elements.length - 1) return undefined;
      return this.placeOf((elements[spread] as Ast.SpreadElement).expression, [String(index - spread), ...rest], depth + 1);
    }
    // The last property that may give `head` its value; a spread only when nothing before it may.
    let found: { value: Ast.Node | undefined; spread?: true } | undefined;
    for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
      if (property.kind === k.SpreadAssignment) {
        found = found ? { value: undefined } : { value: (property as Ast.SpreadAssignment).expression, spread: true };
        continue;
      }
      const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
      if (name === undefined) found = { value: undefined };
      else if (name === head) {
        found = {
          value: property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
            : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
            : undefined,
        };
      }
    }
    if (!found?.value) return undefined;
    return found.spread ? this.placeOf(found.value, path, depth + 1) : this.placeOf(found.value, rest, depth + 1);
  }

  /**
   * The place of what a call returns, when it is something it was given: a built-in's
   * receiver (`list.sort()`) or target (`Object.assign(x, ...)`), the parameter a
   * project function returns (or a module-level object it returns).
   */
  private returnedPlace(call: Ast.CallExpression, path: readonly string[], depth: number): Place | undefined {
    const k = this.kind;
    const target = this.calleeTarget(call.expression);
    if (!target) return undefined;
    const handle = target.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
    if (!handle || isExternalPath(handle.path)) {
      const owner = target.receiver?.kind === k.Identifier ? (target.receiver as Ast.Identifier).text : undefined;
      if (owner === 'Object' && RETURNS_TARGET.has(target.text) && call.arguments[0]) return this.placeOf(call.arguments[0], path, depth + 1);
      if (target.receiver && RETURNS_RECEIVER.has(target.text) && (this.mayBeList(target.receiver) || this.isCollection(target.receiver))) {
        return this.placeOf(target.receiver, path, depth + 1);
      }
      // `list.at(0)` is `list[0]`.
      const index = target.text === 'at' && call.arguments.length === 1 ? this.literalKey(call.arguments[0]!) : undefined;
      if (target.receiver && index !== undefined && INDEX_NAME.test(index) && this.mayBeList(target.receiver)) {
        return this.placeOf(target.receiver, [index, ...path], depth + 1);
      }
      return undefined;
    }
    const callees = this.calleeBodies(call);
    const fn = callees.length === 1 ? callees[0]! : undefined;
    const returned = fn && this.returnedExpressions(fn);
    if (!fn || returned?.length !== 1) return undefined;
    const inner = this.placeOf(returned[0]!, path, depth + 1);
    const declaration = inner && this.rootDeclarations.get(inner.root);
    if (!inner || !declaration) return undefined;
    // A binding from outside the function (a module's, or one it closes over) is the same at every call.
    if (declaration.kind !== k.Parameter || !same(declaration.parent, fn)) return within(declaration, fn) ? undefined : inner;
    const index = fn.parameters.findIndex((parameter) => same(parameter, declaration));
    const args = call.arguments;
    if (index < 0 || (declaration as Ast.ParameterDeclaration).dotDotDotToken || !args[index] || args.slice(0, index + 1).some((arg) => arg.kind === k.SpreadElement)) {
      return undefined;
    }
    return this.placeOf(args[index]!, inner.path, depth + 1);
  }

  /** The first line of a node's code, shortened, for messages. */
  /** The first line of a node of any module, shortened, for messages. */
  private foreignText(node: Ast.Node): string {
    const source = node.getSourceFile();
    const first = source.text.slice(node.getStart(source), node.end).split('\n')[0]!.trim();
    return first.length > 60 ? `${first.slice(0, 57)}...` : first;
  }

  private codeLine(node: Ast.Node): string {
    const first = this.text(node).split('\n')[0]!.trim();
    return first.length > 60 ? `${first.slice(0, 57)}...` : first;
  }

  /**
   * The writes that may run between the start of a query and a read: those of the
   * function that starts it, and for a binding declared outside it, those of the
   * function or module that declares it.
   */
  private windowSites(roots: ReadonlySet<string>, boundary: Ast.Node | undefined): readonly FieldSite[] {
    const region = boundary ?? this.sourceFile;
    const own = this.fieldSitesIn(region).sites;
    if (!boundary) return own;
    const scopes: Ast.Node[] = [];
    for (const root of roots) {
      const declaration = this.rootDeclarations.get(root);
      if (!declaration) continue;
      const scope = declaration.getSourceFile().fileName !== this.file ? this.sourceFile : this.scopeNode(declaration);
      if (!same(scope, boundary) && within(boundary, scope) && !scopes.some((other) => same(other, scope))) scopes.push(scope);
    }
    if (!scopes.length) return own;
    return [...own, ...scopes.flatMap((scope) => this.fieldSitesIn(scope, boundary).sites)];
  }

  /** The function a declaration is local to, or its module. */
  private scopeNode(declaration: Ast.Node): Ast.Node {
    let scope: Ast.Node = declaration;
    while (scope.parent && !this.isFunctionBoundary(scope.parent)) scope = scope.parent;
    return scope.parent ?? scope;
  }

  /** Whether a node is in a loop inside `boundary`, so that it may run again after what follows it. */
  private inLoop(node: Ast.Node, boundary: Ast.Node): boolean {
    const k = this.kind;
    for (let parent = node.parent; parent && !same(parent, boundary); parent = parent.parent) {
      if (parent.kind === k.ForStatement || parent.kind === k.ForInStatement || parent.kind === k.ForOfStatement ||
          parent.kind === k.WhileStatement || parent.kind === k.DoStatement) return true;
    }
    return false;
  }

  /**
   * Whether the function made in `boundary` that `site` is in cannot have run by the
   * time of `read`: it is not used before it (`const onClick = () => ...` handed out in
   * what is returned), so nothing can call it in between.
   */
  private unusedBefore(site: Ast.Node, boundary: Ast.Node, read: Ast.Node, rule: WriteRule): boolean {
    const k = this.kind;
    let top: Ast.Node | undefined;
    for (let node = site.parent; node && !same(node, boundary); node = node.parent) {
      // A class's methods run on its instances, wherever they are.
      if (node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) return false;
      if (this.isFunctionBoundary(node)) top = node;
    }
    if (!top) return false;
    let holder: Ast.Node = top;
    while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
    // `el.onclick = () => ...`: assigning a function does not run it. For an argument, what
    // may run it later is out of sight, for the development check; a guard stays wary.
    const assigned = holder.parent && this.isAssignment(holder.parent) && same(holder.parent.right, holder) &&
      holder.parent.operatorToken.kind === k.EqualsToken && this.skipOuter(holder.parent.left).kind !== k.Identifier;
    if (assigned && rule === 'argument') return true;
    const variable = holder.parent?.kind === k.VariableDeclaration && same((holder.parent as Ast.VariableDeclaration).initializer, holder)
      ? holder.parent as Ast.VariableDeclaration
      : undefined;
    const name = top.kind === k.FunctionDeclaration ? (top as Ast.FunctionDeclaration).name
      : variable && variable.name.kind === k.Identifier && this.isConstName(variable.name) ? variable.name
      : undefined;
    if (!name) return top.pos >= read.end && !variable;
    const symbol = this.symbolAt(name);
    if (!symbol) return false;
    return this.checker.getReferencesToSymbolInFile(this.file, symbol).every((handle) => {
      const reference = handle.resolve();
      return !reference || same(reference, name) || (reference.pos >= read.end && same(this.functionOf(reference), boundary));
    });
  }

  /** Whether a write is an assignment to a signal's value (`count.value = 1`, `count.value++`). */
  private isSignalWrite(site: FieldSite): boolean {
    const k = this.kind;
    if (!site.receiver || site.inner) return false;
    const at = site.at;
    const written = this.isAssignment(at) ? at.left
      : at.kind === k.PrefixUnaryExpression || at.kind === k.PostfixUnaryExpression ? (at as Ast.PrefixUnaryExpression).operand
      : undefined;
    const target = written && this.skipOuter(written);
    return !!target && target.kind === k.PropertyAccessExpression && same((target as Ast.PropertyAccessExpression).expression, site.receiver) &&
      this.isSignalMember((target as Ast.PropertyAccessExpression).name);
  }

  /** Whether `node` runs while `boundary` renders: in it, or in callbacks called right away there. */
  private inRender(node: Ast.Node, boundary: Ast.Node): boolean {
    for (let parent = node.parent; parent && !same(parent, boundary); parent = parent.parent) {
      if (this.isFunctionBoundary(parent)) {
        const now = this.runsNow(parent);
        if (!now || now === 'never') return false;
      }
    }
    return true;
  }

  /**
   * Whether the function made in `boundary` that `site` is in only runs after rendering:
   * it is given to JSX (`onClick={() => ...}`: an element calls it on an event, a child
   * component when it renders, after `boundary` returned) or to an effect, directly, in
   * `useCallback`, or through a `const` used only there.
   */
  private runsAfterRender(site: Ast.Node, boundary: Ast.Node): boolean {
    const k = this.kind;
    let top: Ast.Node | undefined;
    for (let node = site.parent; node && !same(node, boundary); node = node.parent) {
      if (node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) return false;
      if (this.isFunctionBoundary(node)) top = node;
    }
    if (!top || !this.isFnNode(top)) return false;
    const handedOut = (value: Ast.Node): Ast.Node | undefined => {
      let holder = value;
      while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
      const parent = holder.parent;
      if (parent?.kind === k.JsxExpression && parent.parent?.kind === k.JsxAttribute) return parent;
      if (parent?.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], holder)) {
        const hook = this.hookName((parent as Ast.CallExpression).expression) ?? '';
        if (EFFECT_HOOKS.has(hook)) return parent;
        if (hook === 'useCallback') return handedOut(parent);
      }
      return undefined;
    };
    if (handedOut(top)) return true;
    // `const onClick = () => ...` (or `useCallback(...)`), used only where it is handed out.
    let value: Ast.Node = top;
    if (top.kind !== k.FunctionDeclaration) {
      let holder: Ast.Node = top;
      while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
      const call = holder.parent;
      if (call?.kind === k.CallExpression && same((call as Ast.CallExpression).arguments[0], holder) &&
          this.hookName((call as Ast.CallExpression).expression) === 'useCallback') value = call;
    }
    const name = top.kind === k.FunctionDeclaration ? (top as Ast.FunctionDeclaration).name : this.variableHolding(value);
    if (!name) return false;
    const symbol = this.symbolAt(name);
    if (!symbol) return false;
    const references = this.checker.getReferencesToSymbolInFile(this.file, symbol).map((handle) => handle.resolve());
    return references.every((reference) => !!reference && (same(reference, name) || !!handedOut(reference)));
  }

  /** The `const` name a value is the whole initializer of (`const f = value`), if any. */
  private variableHolding(value: Ast.Node): Ast.Identifier | undefined {
    const k = this.kind;
    let holder = value;
    while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
    const variable = holder.parent;
    if (variable?.kind !== k.VariableDeclaration || !same((variable as Ast.VariableDeclaration).initializer, holder)) return undefined;
    const name = (variable as Ast.VariableDeclaration).name;
    return name.kind === k.Identifier && this.isConstName(name) ? name as Ast.Identifier : undefined;
  }

  /**
   * The property names a reference depends on: each name on its way (`p.opts.size`
   * reads `opts` and `size`), and every name inside the value when it is an object.
   */
  private namesRead(reference: Ast.Node): PropertyNames {
    const k = this.kind;
    const names = new Set<string>();
    let index = false;
    let any = false;
    let node = this.skipOuter(reference);
    let value = node;
    // `count.peek`: what it returns is the signal's `value`.
    if (node.kind === k.PropertyAccessExpression && node.parent?.kind === k.CallExpression && this.signalRead(node.parent)) {
      names.add('value');
      value = node.parent;
      node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    }
    while (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
      if (node.kind === k.PropertyAccessExpression) names.add((node as Ast.PropertyAccessExpression).name.text);
      else {
        const access = node as Ast.ElementAccessExpression;
        const key = this.literalKey(access.argumentExpression);
        const keys = key !== undefined ? [key] : this.computedNames(access.argumentExpression);
        if (keys) for (const name of keys) names.add(name);
        else if (this.mayBeList(access.expression)) index = true;
        else any = true;
      }
      node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    }
    const type = this.typeAt(value);
    if (this.mayBeObject(type)) {
      const inside = this.facts.deepNames(type);
      for (const name of inside.names) names.add(name);
      index ||= !!inside.index;
      any ||= !!inside.any;
    }
    return { names, ...(index ? { index } : {}), ...(any ? { any } : {}) };
  }

  /**
   * The declarations a reference starts from, and those of the `const`s it is another
   * name for (`const { o } = p` starts from `p` too): the read reaches their objects, so
   * none of them is ever another object.
   */
  private readRoots(reference: Ast.Node): ReadonlySet<string> {
    const k = this.kind;
    const out = new Set<string>();
    const visit = (node: Ast.Node, depth: number) => {
      const root = this.rootOf(node);
      if (root.kind !== k.Identifier || depth > 8) return;
      const declaration = this.declarationOf(root);
      if (!declaration || out.has(keyOf(declaration))) return;
      out.add(keyOf(declaration));
      this.rootDeclarations.set(keyOf(declaration), declaration);
      let variable: Ast.Node | undefined = declaration;
      while (variable && (variable.kind === k.BindingElement || variable.kind === k.ObjectBindingPattern || variable.kind === k.ArrayBindingPattern)) {
        variable = variable.parent;
      }
      const initializer = variable?.kind === k.VariableDeclaration ? (variable as Ast.VariableDeclaration).initializer : undefined;
      if (initializer) visit(initializer, depth + 1);
    };
    visit(reference, 0);
    return out;
  }

  /** A name both sides have (`*`: one the compiler cannot name), or undefined when a write cannot change the read. */
  private overlap(write: PropertyNames, read: PropertyNames): string | undefined {
    const reads = read.names.size > 0 || !!read.index || !!read.any;
    if (write.any && reads) return '*';
    for (const name of write.names) {
      if (read.any || read.names.has(name) || (read.index && INDEX_NAME.test(name))) return name;
      // A list's length and its elements change each other: `length = 1` drops `[1]`, `[2] = x` makes `length` 3.
      if (name === 'length' && (read.index || [...read.names].some((other) => INDEX_NAME.test(other)))) return name;
      if (INDEX_NAME.test(name) && read.names.has('length')) return name;
    }
    if (write.index) {
      if (read.any || read.index) return '*';
      for (const name of read.names) if (INDEX_NAME.test(name)) return name;
    }
    return undefined;
  }

  private named(...names: (string | undefined)[]): PropertyNames {
    return { names: new Set(names.filter((name) => name !== undefined)) };
  }

  private unionNames(a: PropertyNames, b: PropertyNames): PropertyNames {
    const index = !!a.index || !!b.index;
    const any = !!a.any || !!b.any;
    return { names: new Set([...a.names, ...b.names]), ...(index ? { index } : {}), ...(any ? { any } : {}) };
  }

  /** The names an element write (`x[key] = ...`) may write. */
  private keyNames(key: Ast.Node, receiver: Ast.Node): PropertyNames {
    const { TypeFlags } = this.host.backend.sync;
    const list = this.mayBeList(receiver);
    const literal = this.literalKey(key);
    if (literal !== undefined) return this.named(literal, list && INDEX_NAME.test(literal) ? 'length' : undefined);
    const names = this.computedNames(key);
    if (names) return this.named(...names, list ? 'length' : undefined);
    return list && this.typeAt(this.skipOuter(key)).flags & TypeFlags.NumberLike ? LIST_NAMES : ANY_NAMES;
  }

  /** The names a value has of its own, which `Object.assign` copies onto its target. */
  private ownNames(source: Ast.Node): PropertyNames {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const node = this.skipOuter(source);
    if (node.kind === k.ObjectLiteralExpression) {
      let out = NO_NAMES;
      for (const property of (node as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.SpreadAssignment) out = this.unionNames(out, this.ownNames((property as Ast.SpreadAssignment).expression));
        else {
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          const computed = name === undefined && (property as Ast.PropertyAssignment).name?.kind === k.ComputedPropertyName
            ? this.computedNames(((property as Ast.PropertyAssignment).name as Ast.ComputedPropertyName).expression)
            : undefined;
          out = this.unionNames(out, name !== undefined ? this.named(name) : computed ? this.named(...computed) : ANY_NAMES);
        }
      }
      return out;
    }
    const type = this.checker.getNonNullableType(this.typeAt(node));
    if (this.facts.isList(type)) return LIST_NAMES;
    if (!(type.flags & TypeFlags.Object) || this.checker.getIndexInfosOfType(type).length) return type.flags & TypeFlags.Primitive ? NO_NAMES : ANY_NAMES;
    return this.named(...this.checker.getPropertiesOfType(type).map((property) => property.name));
  }

  /** The names a built-in that changes its first argument writes (`Object.assign`, `Reflect.set`, ...). */
  private mutatorNames(name: string, args: readonly Ast.Node[]): PropertyNames {
    const k = this.kind;
    if (args.some((arg) => arg.kind === k.SpreadElement)) return ANY_NAMES;
    if (name === 'assign') return args.slice(1).reduce((names, source) => this.unionNames(names, this.ownNames(source)), NO_NAMES);
    if (name === 'defineProperties') return args[1] ? this.ownNames(args[1]) : ANY_NAMES;
    if ((name === 'defineProperty' || name === 'set' || name === 'deleteProperty') && args[1]) {
      const literal = this.literalKey(args[1]);
      const names = literal !== undefined ? [literal] : this.computedNames(args[1]);
      return names ? this.named(...names) : ANY_NAMES;
    }
    // `setPrototypeOf` changes what every inherited name reads.
    return ANY_NAMES;
  }

  /**
   * The writes code in `container` makes, by property name (functions made in it
   * included, `skip` left out): assignments, updates, `delete`, destructuring
   * assignments, built-ins that change their argument, array mutators, and what calls
   * of project functions, getters and setters write (see `fieldWrites`). `pending` names
   * the summaries used before they were complete: the answer is not kept then.
   */
  private fieldSitesIn(container: Ast.Node, skip?: Ast.Node): { sites: readonly FieldSite[]; pending: ReadonlySet<string> } {
    const key = skip ? `${keyOf(container)}-${keyOf(skip)}` : keyOf(container);
    const known = this.fieldSites.get(key);
    if (known) return known;
    const k = this.kind;
    const sites: FieldSite[] = [];
    const pending = new Set<string>();
    const calls: { call: Ast.CallExpression | Ast.NewExpression; site: Ast.Node | undefined; later: boolean }[] = [];
    const accessors: { access: Ast.PropertyAccessExpression; value: Ast.Node | undefined; site: Ast.Node | undefined; later: boolean }[] = [];
    const stored: { value: Ast.Node; at: Ast.Node }[] = [];
    const add = (names: PropertyNames, receiver: Ast.Node | undefined, at: Ast.Node, site: Ast.Node | undefined, later: boolean, extra: Partial<FieldSite> = {}) => {
      sites.push({ names, ...(receiver ? { receiver } : {}), at, site: site ?? at, ...(later ? { later } : {}), ...extra });
    };
    const target = (node: Ast.Node, at: Ast.Node, site: Ast.Node | undefined, later: boolean): void => {
      node = this.skipOuter(node);
      if (node.kind === k.PropertyAccessExpression) {
        const access = node as Ast.PropertyAccessExpression;
        add(this.named(access.name.text), access.expression, at, site, later);
      } else if (node.kind === k.ElementAccessExpression) {
        const access = node as Ast.ElementAccessExpression;
        add(this.keyNames(access.argumentExpression, access.expression), access.expression, at, site, later);
      } else if (node.kind === k.Identifier) {
        sites.push({ names: NO_NAMES, binding: node, at, site: site ?? at, ...(later ? { later } : {}) });
      } else if (node.kind === k.ObjectLiteralExpression) {
        for (const property of (node as Ast.ObjectLiteralExpression).properties) {
          if (property.kind === k.PropertyAssignment) target((property as Ast.PropertyAssignment).initializer, at, site, later);
          else if (property.kind === k.ShorthandPropertyAssignment) target((property as Ast.ShorthandPropertyAssignment).name, at, site, later);
          else if (property.kind === k.SpreadAssignment) target((property as Ast.SpreadAssignment).expression, at, site, later);
        }
      } else if (node.kind === k.ArrayLiteralExpression) {
        for (const element of (node as Ast.ArrayLiteralExpression).elements) {
          if (element.kind === k.SpreadElement) target((element as Ast.SpreadElement).expression, at, site, later);
          else if (element.kind !== k.OmittedExpression) target(element, at, site, later);
        }
      } else if (this.isAssignment(node) && node.operatorToken.kind === k.EqualsToken) {
        target(node.left, at, site, later); // `[x.n = 1] = list`: the default
      }
    };
    const visit = (node: Ast.Node, site: Ast.Node | undefined, later: boolean): void => {
      if (skip && same(node, skip)) return;
      if (!same(node, container)) {
        if (this.isFunctionBoundary(node)) {
          // A callback a call runs right away runs where the call is; any other function, whenever it is called.
          const now = this.runsNow(node);
          if (now === 'never') return;
          node.forEachChild((child) => visit(child, now ? site ?? now : undefined, later));
          return;
        }
        if (node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) {
          node.forEachChild((child) => visit(child, undefined, true));
          return;
        }
      }
      if (this.isAssignment(node)) {
        target(node.left, node, site, later);
        const left = this.skipOuter(node.left);
        if (left.kind === k.PropertyAccessExpression) accessors.push({ access: left as Ast.PropertyAccessExpression, value: node.right, site, later });
        // A function stored by name may be called by anything that reaches it.
        const right = this.skipOuter(node.right);
        if (left.kind !== k.Identifier && (right.kind === k.Identifier || right.kind === k.PropertyAccessExpression)) stored.push({ value: right, at: node });
      } else if (node.kind === k.PrefixUnaryExpression || node.kind === k.PostfixUnaryExpression) {
        const unary = node as Ast.PrefixUnaryExpression;
        if (unary.operator === k.PlusPlusToken || unary.operator === k.MinusMinusToken) target(unary.operand, node, site, later);
      } else if (node.kind === k.DeleteExpression) {
        target((node as Ast.DeleteExpression).expression, node, site, later);
      } else if (node.kind === k.ForOfStatement || node.kind === k.ForInStatement) {
        const initializer = (node as Ast.ForOfStatement).initializer;
        if (initializer.kind !== k.VariableDeclarationList) target(initializer, node, site, later);
      } else if (node.kind === k.CallExpression || node.kind === k.NewExpression) {
        calls.push({ call: node as Ast.CallExpression, site, later });
      } else if (node.kind === k.PropertyAccessExpression) {
        // A getter runs when it is read.
        const parent = node.parent;
        const written = parent && this.isAssignment(parent) && same(parent.left, node) && parent.operatorToken.kind === k.EqualsToken;
        if (!written) accessors.push({ access: node as Ast.PropertyAccessExpression, value: undefined, site, later });
      }
      node.forEachChild((child) => visit(child, site, later));
    };
    visit(container, undefined, false);
    this.prefetchSymbols([
      ...calls.flatMap(({ call }) => (this.calleeName(call) ? [this.calleeName(call)!] : [])),
      ...accessors.map(({ access }) => access.name),
    ]);
    const { SymbolFlags } = this.host.backend.sync;
    for (const { access, value, site, later } of accessors) {
      const symbol = this.symbolAt(access.name);
      if (!symbol || !(symbol.flags & SymbolFlags.Accessor)) continue;
      const kind = value ? k.SetAccessor : k.GetAccessor;
      for (const handle of symbol.declarations) {
        if (handle.kind !== kind || isExternalPath(handle.path)) continue;
        const accessor = handle.resolve() as FnNode | undefined;
        if (!accessor?.body) continue;
        this.summaryWrites(accessor, access, access.expression, value ? [value] : [], site, later, false, pending, add);
      }
    }
    for (const { call, site, later } of calls) this.callWrites(call, site, later, pending, add);
    for (const { value, at } of stored) for (const fn of this.functionsOf(value)) this.handedWrites(fn, at, undefined, true, pending, add);
    sites.sort((a, b) => a.at.pos - b.at.pos);
    const out = { sites, pending };
    if (!pending.size) this.fieldSites.set(key, out);
    return out;
  }

  /**
   * Whether a function is a callback a call runs right away, and which call: one an
   * array method is given, one called where it is written, or one a project function
   * calls before it returns (see `FieldWrites.callsNow`). `never` for a method of an
   * object literal that a later property of the same name replaces.
   */
  private runsNow(fn: Ast.Node): Ast.Node | 'never' | undefined {
    const k = this.kind;
    if (!this.isFunctionLiteral(fn) && fn.kind !== k.MethodDeclaration) return undefined;
    const path: string[] = [];
    let node: Ast.Node = fn;
    for (let depth = 0; depth < 8; depth++) {
      let parent = node.parent;
      while (parent && this.isWrapper(parent)) {
        node = parent;
        parent = node.parent;
      }
      if (!parent) return undefined;
      const method = same(node, fn) && fn.kind === k.MethodDeclaration && parent.kind === k.ObjectLiteralExpression;
      if (method || (parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, node))) {
        const property = method ? node : parent;
        const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
        if (name === undefined) return undefined;
        const literal = property.parent as Ast.ObjectLiteralExpression;
        if (this.replacedAfter(literal, property, name)) return 'never';
        path.unshift(name);
        node = literal;
        continue;
      }
      if (parent.kind === k.SpreadAssignment) {
        const outer = parent.parent as Ast.ObjectLiteralExpression;
        if (path.length && this.replacedAfter(outer, parent, path[0]!)) return 'never';
        node = outer;
        continue;
      }
      if (parent.kind !== k.CallExpression && parent.kind !== k.NewExpression) return undefined;
      const call = parent as Ast.CallExpression;
      if (same(call.expression, node)) return path.length ? undefined : call;
      const args = call.arguments ?? [];
      const index = args.findIndex((arg) => same(arg, node));
      if (index < 0 || args.slice(0, index).some((arg) => arg.kind === k.SpreadElement)) return undefined;
      if (!path.length) {
        const member = this.calleeMember(call.expression);
        if (member && ARRAY_CALLBACKS.has(member.name ?? '') && this.isListValue(member.receiver)) return call;
      }
      const callees = this.calleeBodies(call);
      const now = callees.length > 0 && callees.every((callee) =>
        this.host.fieldWritesFor(callee).callsNow.some((entry) => entry.index === index && entry.path.join('\0') === path.join('\0')));
      return now ? call : undefined;
    }
    return undefined;
  }

  /** Whether a property of an object literal is replaced by a later one of the same name. */
  private replacedAfter(literal: Ast.ObjectLiteralExpression, property: Ast.Node, name: string): boolean {
    const k = this.kind;
    let after = false;
    for (const other of literal.properties) {
      if (same(other, property)) after = true;
      else if (after && other.kind !== k.SpreadAssignment && this.nameOfProperty((other as Ast.PropertyAssignment).name) === name) return true;
    }
    return false;
  }

  /** The writes a call makes: a built-in's on its argument or the array, a project function's (see `fieldWrites`). */
  private callWrites(
    call: Ast.CallExpression | Ast.NewExpression,
    site: Ast.Node | undefined,
    later: boolean,
    pending: Set<string>,
    add: (names: PropertyNames, receiver: Ast.Node | undefined, at: Ast.Node, site: Ast.Node | undefined, later: boolean, extra?: Partial<FieldSite>) => void,
  ): void {
    const k = this.kind;
    const args = call.arguments ?? [];
    const callee = this.skipOuter(call.expression);
    const target = this.calleeTarget(callee);
    if (target?.receiver) {
      const name = target.text;
      const owner = this.calleeTarget(target.receiver);
      const mutators = owner?.text === 'Object' ? OBJECT_MUTATORS : owner?.text === 'Reflect' ? REFLECT_MUTATORS : undefined;
      if (owner && mutators?.has(name) && args[0]) {
        const handle = owner.symbol && (owner.symbol.valueDeclaration ?? owner.symbol.declarations[0]);
        if (!handle || isExternalPath(handle.path)) {
          add(this.mutatorNames(name, args), args[0], call, site, later);
          return;
        }
      }
      const builtin = (() => {
        const handle = target.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
        return !handle || isExternalPath(handle.path);
      })();
      if (builtin && ARRAY_MUTATORS.has(name) && this.mayBeList(target.receiver)) {
        add(LIST_NAMES, target.receiver, call, site, later);
        return;
      }
      if (builtin && COLLECTION_MUTATORS.has(name) && this.isCollection(target.receiver)) {
        add(this.named('size'), target.receiver, call, site, later);
        return;
      }
    }
    // `f.call(self, ...args)`, `f.apply(self, args)`, `Reflect.apply(f, self, args)`: `f` runs.
    const invoked = this.invokedBy(call);
    if (invoked) {
      for (const fn of this.functionsOf(invoked.fn)) {
        this.summaryWrites(fn, call, invoked.self, invoked.args ?? [], site, later, false, pending, add, !invoked.args);
      }
      return;
    }
    const self = call.kind === k.NewExpression ? undefined : target?.receiver;
    const callees = this.calleeBodies(call);
    for (const fn of callees) this.summaryWrites(fn, call, self, args, site, later, call.kind === k.NewExpression, pending, add);
    // `new C()` also runs the field initializers of `C` and of the classes it extends.
    if (call.kind === k.NewExpression) {
      for (const made of this.classesOf(callee)) this.summaryWrites(made as unknown as FnNode, call, undefined, [], site, later, true, pending, add);
    }
    // Functions handed to the call by name (those written here are visited where they
    // are) run when it calls them, with objects this module cannot name: right away for
    // an array method or a project function that calls them before it returns, else at
    // any time.
    const member = this.calleeMember(callee);
    const arrayMethod = !!member && ARRAY_CALLBACKS.has(member.name ?? '') && this.isListValue(member.receiver);
    args.forEach((arg, index) => {
      const held = this.skipOuter(arg.kind === k.SpreadElement ? (arg as Ast.SpreadElement).expression : arg);
      const values: Ast.Node[] = held.kind === k.ObjectLiteralExpression
        ? (held as Ast.ObjectLiteralExpression).properties.flatMap((property): Ast.Node[] =>
          property.kind === k.PropertyAssignment ? [(property as Ast.PropertyAssignment).initializer]
            : property.kind === k.ShorthandPropertyAssignment ? [(property as Ast.ShorthandPropertyAssignment).name] : [])
        : [held];
      for (const value of values) {
        const node = this.skipOuter(value);
        if (node.kind !== k.Identifier && node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) continue;
        const now = same(value, held) && arg.kind !== k.SpreadElement && (arrayMethod || (callees.length > 0 && callees.every((fn) =>
          this.host.fieldWritesFor(fn).callsNow.some((entry) => entry.index === index && !entry.path.length))));
        // `items.forEach(bump)`: what it writes of its element parameter lands on the list's elements.
        const elements = arrayMethod && index === 0 && now ? this.placeOf(member!.receiver, ['*']) : undefined;
        const param = member?.name?.startsWith('reduce') ? 1 : 0;
        for (const fn of this.functionsOf(node)) {
          this.handedWrites(fn, call, site, later || !now, pending, add);
          if (!elements) continue;
          for (const write of this.host.fieldWritesFor(fn).writes) {
            const target = write.target;
            if (write.assumed || !target || !('param' in target) || target.param !== param || target.rest) continue;
            add(write.names, undefined, call, site, later || !!write.later, { inner: write.text, place: { root: elements.root, path: [...elements.path, ...target.path] } });
          }
        }
      }
    });
  }

  /** The writes of a function handed on as a value, which runs with objects this module cannot name. */
  private handedWrites(
    fn: FnNode,
    at: Ast.Node,
    site: Ast.Node | undefined,
    later: boolean,
    pending: Set<string>,
    add: (names: PropertyNames, receiver: Ast.Node | undefined, at: Ast.Node, site: Ast.Node | undefined, later: boolean, extra?: Partial<FieldSite>) => void,
  ): void {
    const summary = this.host.fieldWritesFor(fn);
    for (const key of summary.pending ?? []) pending.add(key);
    for (const write of summary.writes) {
      const place = write.target && 'binding' in write.target ? { place: { root: write.target.binding, path: write.target.path } } : {};
      add(write.names, undefined, at, site, later || !!write.later, { inner: write.text, ...place });
    }
  }

  /**
   * The function a built-in runs for a call, with `this` and the arguments it is given:
   * `f.call(self, ...args)`; for `f.apply(self, list)` and `Reflect.apply(f, self, list)`
   * the arguments are not known (undefined).
   */
  private invokedBy(call: Ast.CallExpression | Ast.NewExpression): { fn: Ast.Node; self: Ast.Node | undefined; args: readonly Ast.Node[] | undefined } | undefined {
    const k = this.kind;
    if (call.kind !== k.CallExpression) return undefined;
    const member = this.calleeMember(call.expression);
    if (!member || (member.name !== 'call' && member.name !== 'apply')) return undefined;
    const target = this.calleeTarget(call.expression);
    const handle = target?.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
    if (handle && !isExternalPath(handle.path)) return undefined;
    const args = call.arguments ?? [];
    if (member.receiver.kind === k.Identifier && (member.receiver as Ast.Identifier).text === 'Reflect') {
      return member.name === 'apply' && args[0] ? { fn: args[0], self: args[1], args: undefined } : undefined;
    }
    return member.name === 'call' ? { fn: member.receiver, self: args[0], args: args.slice(1) } : { fn: member.receiver, self: args[0], args: undefined };
  }

  /** The project classes `new` makes an instance of: the class, and those it extends. */
  private classesOf(callee: Ast.Node): Ast.ClassLikeDeclaration[] {
    const k = this.kind;
    const out: Ast.ClassLikeDeclaration[] = [];
    let node: Ast.Node | undefined = callee;
    for (let depth = 0; node && depth < 8; depth++) {
      const symbol: Sync.Symbol | undefined = this.calleeTarget(node)?.symbol;
      const handle: Sync.Symbol['declarations'][number] | undefined = symbol?.declarations.find((declaration) => declaration.kind === k.ClassDeclaration || declaration.kind === k.ClassExpression);
      const declaration: Ast.ClassLikeDeclaration | undefined = handle && !isExternalPath(handle.path) ? handle.resolve() as Ast.ClassLikeDeclaration | undefined : undefined;
      if (!declaration || out.some((other) => same(other, declaration))) break;
      out.push(declaration);
      const heritage: Ast.HeritageClause | undefined = declaration.heritageClauses?.find((clause) => clause.token === k.ExtendsKeyword);
      node = (heritage?.types[0] as Ast.ExpressionWithTypeArguments | undefined)?.expression;
    }
    return out;
  }

  /** Whether a value may be a `Map` or `Set`, whose `size` its methods change. */
  private isCollection(node: Ast.Node): boolean {
    const symbol = this.checker.getNonNullableType(this.typeAt(node)).getSymbol();
    return !!symbol && ['Map', 'Set', 'WeakMap', 'WeakSet'].includes(symbol.name);
  }

  /**
   * The writes of a project function run at `at` (a call, or a getter or setter of
   * `access`), on the objects it is handed: what it writes under a parameter lands on
   * the argument, under `this` on `self` (nothing for a new object), anything else on
   * an object this module cannot name.
   */
  private summaryWrites(
    fn: FnNode,
    at: Ast.Node,
    self: Ast.Node | undefined,
    args: readonly Ast.Node[],
    site: Ast.Node | undefined,
    later: boolean,
    made: boolean,
    pending: Set<string>,
    add: (names: PropertyNames, receiver: Ast.Node | undefined, at: Ast.Node, site: Ast.Node | undefined, later: boolean, extra?: Partial<FieldSite>) => void,
    unknownArgs = false,
  ): void {
    const k = this.kind;
    const summary = this.host.fieldWritesFor(fn);
    for (const key of summary.pending ?? []) pending.add(key);
    if (!summary.writes.length) return;
    // An async function's writes after its first `await` happen when it resumes, unless the caller waits for it here.
    let awaited: Ast.Node = at;
    while (awaited.parent && this.isWrapper(awaited.parent)) awaited = awaited.parent;
    const waits = awaited.parent?.kind === k.AwaitExpression;
    const resumes = !(fn as Ast.FunctionExpression).asteriskToken && !!fn.modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword);
    for (const write of summary.writes) {
      const afterwards = !!write.later && !waits;
      const extra: Partial<FieldSite> = { inner: write.text, ...(afterwards && resumes ? { resumes: at } : {}), ...(write.assumed ? { assumed: true as const } : {}) };
      const when = later || afterwards;
      const target = write.target;
      if (!target) add(write.names, undefined, at, site, when, extra);
      else if ('binding' in target) add(write.names, undefined, at, site, when, { ...extra, place: { root: target.binding, path: target.path } });
      else if ('self' in target) {
        if (made) continue; // `new C()`: `this` is the new object
        if (self) add(write.names, self, at, site, when, { ...extra, path: target.self });
      } else if (unknownArgs) {
        add(write.names, undefined, at, site, when, extra);
      } else {
        for (const { receiver, path } of this.argumentsFor(fn, args, target)) add(write.names, receiver, at, site, when, { ...extra, path });
      }
    }
  }

  /** The arguments a parameter write lands on, with the path below each (`*`: an element of a spread list). */
  private argumentsFor(
    fn: FnNode,
    passed: readonly Ast.Node[],
    target: { readonly param: number; readonly path: readonly string[]; readonly rest?: true },
  ): { receiver: Ast.Node | undefined; path: readonly string[] }[] {
    const k = this.kind;
    const args = passed.flatMap((arg) => {
      if (arg.kind !== k.SpreadElement) return [arg];
      const list = this.skipOuter((arg as Ast.SpreadElement).expression);
      const elements = list.kind === k.ArrayLiteralExpression ? (list as Ast.ArrayLiteralExpression).elements : undefined;
      return elements && !elements.some((element) => element.kind === k.SpreadElement || element.kind === k.OmittedExpression) ? [...elements] : [arg];
    });
    const spread = args.findIndex((arg) => arg.kind === k.SpreadElement);
    const out: { receiver: Ast.Node | undefined; path: readonly string[] }[] = [];
    const last = target.rest ? Math.max(args.length - 1, target.param) : target.param;
    for (let index = target.param; index <= last; index++) {
      // From a spread on, positions are not counted: any argument from there may be it.
      if (spread >= 0 && index >= spread) {
        for (const arg of args.slice(spread)) {
          out.push(arg.kind === k.SpreadElement ? { receiver: (arg as Ast.SpreadElement).expression, path: ['*', ...target.path] } : { receiver: arg, path: target.path });
        }
        break;
      }
      const arg = args[index];
      if (arg) out.push({ receiver: arg, path: target.path });
      else if (!target.rest) {
        // Not passed: the parameter's default, made for this call when it is a literal.
        const initializer = fn.parameters[index]?.initializer;
        const made = initializer && [k.ObjectLiteralExpression, k.ArrayLiteralExpression, k.NewExpression].includes(this.skipOuter(initializer).kind);
        if (initializer && !made) out.push({ receiver: undefined, path: target.path });
      }
    }
    return out;
  }

  /**
   * What a function of this module writes, as its callers see it (see `FieldWrites`):
   * each write of its own and of what it calls, on an object it did not make itself,
   * by the parameter or `this` it is under where it can tell.
   */
  fieldWrites(fn: FnNode): FieldWrites {
    const k = this.kind;
    const key = keyOf(fn);
    const known = this.fieldSummaries.get(key);
    if (known) return known;
    if ((fn as Ast.Node).kind === k.ClassDeclaration || (fn as Ast.Node).kind === k.ClassExpression) {
      return this.initializerWrites(fn as unknown as Ast.ClassLikeDeclaration);
    }
    if (this.fieldComputing.has(key)) {
      // Recursion: until its summary is done, assume it writes any name under each object
      // it is passed and `this`; its other writes are found by the summary being computed.
      const later = this.mayRunLater(fn) ? { later: true as const } : {};
      const text = `\`${this.functionName(fn) ?? 'a function'}(...)\` at ${this.host.position(fn)}`;
      const writes: FieldWrite[] = fn.parameters.map((parameter, param) => ({
        names: ANY_NAMES,
        target: { param, path: [], ...(parameter.dotDotDotToken ? { rest: true as const } : {}) },
        ...later,
        text,
        assumed: true,
      }));
      writes.push({ names: ANY_NAMES, target: { self: [] }, ...later, text, assumed: true });
      return { writes, callsNow: [], pending: new Set([key]) };
    }
    this.fieldComputing.add(key);
    try {
      const { sites, pending: used } = this.fieldSitesIn(fn);
      const pending = new Set(used);
      pending.delete(key);
      const merged = new Map<string, FieldWrite>();
      for (const site of sites) {
        // Assigning a binding changes no object (see `checkHoist` for the binding itself).
        if (site.binding) continue;
        const later = !!site.later || !same(this.functionOf(site.site), fn) || this.afterSuspension(fn, site.site) ||
          !!(fn as Ast.FunctionDeclaration).asteriskToken;
        const target = this.writeTarget(fn, site, later);
        if (target === 'new') continue;
        const id = JSON.stringify([target ?? null, later, !!site.assumed]);
        const before = merged.get(id);
        if (before) {
          merged.set(id, { ...before, names: this.unionNames(before.names, site.names) });
          continue;
        }
        const text = site.inner ?? `\`${this.codeLine(site.at)}\` at ${this.host.position(site.at)}`;
        merged.set(id, { names: site.names, ...(target ? { target } : {}), ...(later ? { later: true as const } : {}), text, ...(site.assumed ? { assumed: true as const } : {}) });
      }
      const out: FieldWrites = { writes: [...merged.values()], callsNow: this.callsNowIn(fn), ...(pending.size ? { pending } : {}) };
      if (!pending.size) this.fieldSummaries.set(key, out);
      return out;
    } finally {
      this.fieldComputing.delete(key);
    }
  }

  /**
   * What the field initializers of a class write when `new` makes an instance: writes
   * under `this` are of the new object; any other lands on an object callers cannot name.
   */
  private initializerWrites(declaration: Ast.ClassLikeDeclaration): FieldWrites {
    const k = this.kind;
    const key = keyOf(declaration);
    const outer = this.functionOf(declaration);
    const pending = new Set<string>();
    const merged = new Map<string, FieldWrite>();
    for (const member of declaration.members) {
      const initializer = member.kind === k.PropertyDeclaration ? (member as Ast.PropertyDeclaration).initializer : undefined;
      if (!initializer || (member as Ast.PropertyDeclaration).modifiers?.some((modifier) => modifier.kind === k.StaticKeyword)) continue;
      const found = this.fieldSitesIn(member);
      for (const used of found.pending) pending.add(used);
      for (const site of found.sites) {
        if (site.binding) continue;
        const home = this.functionOf(site.site);
        const later = !!site.later || !(home ? same(home, outer) : !outer);
        if (site.receiver) {
          const { root } = this.chainOf(site.receiver);
          const owner = root.kind === k.ThisKeyword ? this.functionOf(root) : undefined;
          const self = root.kind === k.ThisKeyword && (owner ? same(owner, outer) || owner.parent?.kind === k.PropertyDeclaration : !outer);
          if (self || this.differs(site.receiver, site.path ?? [], { roots: NO_ROOTS, at: site.site })) continue;
        }
        const id = String(later);
        const before = merged.get(id);
        if (before) merged.set(id, { ...before, names: this.unionNames(before.names, site.names) });
        else merged.set(id, { names: site.names, ...(later ? { later: true as const } : {}), text: site.inner ?? `\`${this.codeLine(site.at)}\` at ${this.host.position(site.at)}` });
      }
    }
    const out: FieldWrites = { writes: [...merged.values()], callsNow: [], ...(pending.size ? { pending } : {}) };
    if (!pending.size) this.fieldSummaries.set(key, out);
    return out;
  }

  /** Whether code of a function may run after it returns: it suspends, is a generator, or makes functions or classes. */
  private mayRunLater(fn: FnNode): boolean {
    const k = this.kind;
    if ((fn as Ast.FunctionDeclaration).asteriskToken || fn.modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword)) return true;
    let found = false;
    const visit = (node: Ast.Node) => {
      if (found) return;
      if (this.isFunctionBoundary(node) || node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) found = true;
      else node.forEachChild(visit);
    };
    fn.body?.forEachChild(visit);
    return found;
  }

  /**
   * The object a write in `fn` lands on, as its callers can name it: under a parameter,
   * under `this`, `new` for one `fn` makes itself (see `differs`), or undefined.
   */
  private writeTarget(fn: FnNode, site: FieldSite, later: boolean): FieldWrite['target'] | 'new' {
    const k = this.kind;
    if (!site.receiver) return site.place && { binding: site.place.root, path: site.place.path };
    const path = site.path ?? [];
    const context: DiffersContext = later ? { roots: NO_ROOTS, at: site.site } : { roots: NO_ROOTS, at: site.site, boundary: fn, start: fn.pos };
    if (this.differs(site.receiver, path, context)) return 'new';
    const { root, steps } = this.chainOf(site.receiver);
    const full = [...steps, ...path];
    if (root.kind === k.ThisKeyword) {
      let owner = this.functionOf(root);
      while (owner && owner.kind === k.ArrowFunction && owner.parent?.kind !== k.PropertyDeclaration) owner = this.functionOf(owner);
      // An arrow's `this` is its maker's, unless it is a class field (then the instance).
      const receives = fn.kind !== k.ArrowFunction || fn.parent?.kind === k.PropertyDeclaration;
      return owner && same(owner, fn) && receives ? { self: full } : undefined;
    }
    if (root.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(root);
    if (declaration?.kind === k.Parameter && (declaration as Ast.ParameterDeclaration).dotDotDotToken && same(declaration.parent, fn)) {
      // A rest parameter: element `n` is argument `index + n`; the list itself is new.
      const index = fn.parameters.findIndex((parameter) => same(parameter, declaration));
      const head = full[0];
      if (head === undefined || (head !== '*' && !INDEX_NAME.test(head))) return 'new';
      return head === '*' ? { param: index, path: full.slice(1), rest: true } : { param: index + Number(head), path: full.slice(1) };
    }
    const param = this.paramPathOf(root);
    if (param && same(param.fn, fn)) return { param: param.index, path: [...param.path, ...full] };
    // Under a parameter through another name, or a module-level object its callers name the same way.
    const place = this.placeOf(site.receiver, path);
    const held = place && this.rootDeclarations.get(place.root);
    if (!place || !held) return undefined;
    if (held.kind === k.Parameter) {
      const index = fn.parameters.findIndex((parameter) => same(parameter, held));
      if (index < 0) return undefined;
      if (!(held as Ast.ParameterDeclaration).dotDotDotToken) return { param: index, path: place.path };
      // A rest parameter: element `n` is argument `index + n`.
      const [head, ...rest] = place.path;
      if (head === '*') return { param: index, path: rest, rest: true };
      return head !== undefined && INDEX_NAME.test(head) ? { param: index + Number(head), path: rest } : undefined;
    }
    return this.scopeNode(held).kind === k.SourceFile ? { binding: place.root, path: place.path } : undefined;
  }

  /** The node a chain of member reads starts from, and the names read from it (`*` for a key that is not a literal). */
  private chainOf(expression: Ast.Node): { root: Ast.Node; steps: string[] } {
    const k = this.kind;
    const steps: string[] = [];
    let node = this.skipOuter(expression);
    while (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
      steps.unshift(node.kind === k.PropertyAccessExpression
        ? (node as Ast.PropertyAccessExpression).name.text
        : this.literalKey((node as Ast.ElementAccessExpression).argumentExpression) ?? '*');
      node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    }
    return { root: node, steps };
  }

  /**
   * The parameters (and paths into them) a function calls before it returns: directly,
   * or by handing them to an array method or a project function that does.
   */
  private callsNowIn(fn: FnNode): { index: number; path: readonly string[] }[] {
    const k = this.kind;
    if (!fn.body || (fn as Ast.FunctionDeclaration).asteriskToken) return [];
    const out: { index: number; path: readonly string[] }[] = [];
    const slot = (expression: Ast.Node) => {
      const node = this.skipOuter(expression);
      if (node.kind !== k.Identifier && node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) return undefined;
      return this.ownParamPath(node, fn);
    };
    const visit = (node: Ast.Node) => {
      if (this.isFunctionBoundary(node)) return;
      if (node.kind === k.CallExpression && !this.afterSuspension(fn, node)) {
        const call = node as Ast.CallExpression;
        const own = slot(call.expression);
        if (own) out.push(own);
        call.arguments.forEach((arg, index) => {
          const passed = slot(arg);
          if (!passed) return;
          const member = this.calleeMember(call.expression);
          const now = (member && ARRAY_CALLBACKS.has(member.name ?? '') && this.isListValue(member.receiver)) || (() => {
            const callees = this.calleeBodies(call);
            return callees.length > 0 && callees.every((callee) => this.host.fieldWritesFor(callee).callsNow.some((entry) => entry.index === index && !entry.path.length));
          })();
          if (now) out.push(passed);
        });
      }
      node.forEachChild(visit);
    };
    fn.body.forEachChild(visit);
    return out;
  }

  /**
   * Whether the object at `path` below `node` (where the write is) is provably another
   * than any a read reaches: one made after the read value was taken (a literal, `new`,
   * a copy a built-in makes: the container only, and what is inside it only when it
   * was made new too), or one made earlier that no other code can reach (see
   * `contained`). A declaration the read starts from never is.
   */
  private differs(node: Ast.Node, path: readonly string[], context: DiffersContext, depth = 0): boolean {
    const k = this.kind;
    if (depth > 12) return false;
    const value = this.skipOuter(node);
    switch (value.kind) {
      case k.ObjectLiteralExpression:
      case k.ArrayLiteralExpression:
        return !path.length || this.memberDiffers(value, path, context, depth);
      case k.ArrowFunction:
      case k.FunctionExpression:
      case k.ClassExpression:
      case k.RegularExpressionLiteral:
        return !path.length;
      case k.NewExpression:
        return !path.length && !this.constructorReturns(value as Ast.NewExpression);
      case k.ConditionalExpression: {
        const conditional = value as Ast.ConditionalExpression;
        return this.differs(conditional.whenTrue, path, context, depth + 1) && this.differs(conditional.whenFalse, path, context, depth + 1);
      }
      case k.CallExpression:
        return this.copyDiffers(value as Ast.CallExpression, path, context, depth);
      case k.PropertyAccessExpression: {
        const access = value as Ast.PropertyAccessExpression;
        return this.differs(access.expression, [access.name.text, ...path], context, depth + 1);
      }
      case k.ElementAccessExpression: {
        const access = value as Ast.ElementAccessExpression;
        return this.differs(access.expression, [this.literalKey(access.argumentExpression) ?? '*', ...path], context, depth + 1);
      }
      case k.Identifier:
        return this.bindingDiffers(value as Ast.Identifier, path, context, depth);
    }
    return false;
  }

  /** What is at `path` in a literal, made when the literal is. */
  private memberDiffers(literal: Ast.Node, path: readonly string[], context: DiffersContext, depth: number): boolean {
    const k = this.kind;
    const [head, ...rest] = path;
    if (literal.kind === k.ArrayLiteralExpression) {
      const elements = (literal as Ast.ArrayLiteralExpression).elements;
      const fresh = (element: Ast.Node | undefined) =>
        !!element && element.kind !== k.SpreadElement && element.kind !== k.OmittedExpression && this.differs(element, rest, context, depth + 1);
      if (head === '*') return elements.every(fresh);
      if (!INDEX_NAME.test(head!)) return false;
      const index = Number(head);
      return !elements.slice(0, index).some((element) => element.kind === k.SpreadElement) && fresh(elements[index]);
    }
    if (head === '*') return false;
    let value: Ast.Node | undefined;
    let method = false;
    for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
      // A spread or a computed key after the property may replace it.
      const name = property.kind === k.SpreadAssignment ? undefined : this.nameOfProperty((property as Ast.PropertyAssignment).name);
      if (name === undefined) {
        value = undefined;
        continue;
      }
      if (name !== head) continue;
      method = property.kind === k.MethodDeclaration;
      value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
        : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
        : method ? property
        : undefined;
    }
    if (!value) return false;
    return method ? !rest.length : this.differs(value, rest, context, depth + 1);
  }

  /** Whether a project constructor `new` runs may return another object than the new one. */
  private constructorReturns(call: Ast.NewExpression): boolean {
    const k = this.kind;
    return this.calleeBodies(call).some((fn) => {
      let returns = false;
      const visit = (node: Ast.Node) => {
        if (returns || this.isFunctionBoundary(node)) return;
        if (node.kind === k.ReturnStatement && (node as Ast.ReturnStatement).expression) returns = true;
        else node.forEachChild(visit);
      };
      fn.body?.forEachChild(visit);
      return returns;
    });
  }

  /** What a call of a built-in that copies makes new (see `copyOf`). */
  private copyDiffers(call: Ast.CallExpression, path: readonly string[], context: DiffersContext, depth: number): boolean {
    const copy = this.copyOf(call);
    if (!copy) return false;
    if (copy.kind === 'deep') return true;
    if (copy.kind === 'assign') return !path.length && this.differs(call.arguments[0]!, [], context, depth + 1);
    if (!path.length) return true;
    if (copy.kind === 'entries') return path.length === 1;
    if (copy.kind === 'with') {
      return path[0] === copy.index && !!copy.value && this.differs(copy.value, path.slice(1), context, depth + 1);
    }
    if (copy.kind === 'map' && (path[0] === '*' || INDEX_NAME.test(path[0]!))) {
      const returned = copy.callback && this.returnedExpressions(copy.callback);
      return !!returned?.length && returned.every((expression) => this.differs(expression, path.slice(1), context, depth + 1));
    }
    return false;
  }

  /**
   * A built-in that returns a new object or list: `deep` copies everything in it
   * (`structuredClone`, `JSON.parse`); `entries` makes each `[key, value]` pair new too;
   * `with` puts the value given at its index; `map` holds what its callback returns;
   * `assign` returns its target; any other makes only the container.
   */
  private copyOf(call: Ast.CallExpression):
    | { kind: 'deep' | 'entries' | 'container' | 'assign' }
    | { kind: 'with'; index: string | undefined; value: Ast.Node | undefined }
    | { kind: 'map'; callback: FnNode | undefined }
    | undefined {
    const k = this.kind;
    const target = this.calleeTarget(call.expression);
    if (!target) return undefined;
    const handle = target.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
    if (handle && !isExternalPath(handle.path)) return undefined;
    const name = target.text;
    if (!target.receiver) return name === 'structuredClone' ? { kind: 'deep' } : undefined;
    const owner = target.receiver.kind === k.Identifier ? (target.receiver as Ast.Identifier).text : undefined;
    if (owner === 'JSON') return name === 'parse' ? { kind: 'deep' } : undefined;
    if (owner === 'Object') {
      if (name === 'entries') return { kind: 'entries' };
      if (name === 'assign') return call.arguments[0] ? { kind: 'assign' } : undefined;
      return OBJECT_COPIES.has(name) ? { kind: 'container' } : undefined;
    }
    if (owner === 'Array') return name === 'from' || name === 'of' ? { kind: 'container' } : undefined;
    if (owner === 'Map') return name === 'groupBy' ? { kind: 'container' } : undefined;
    if (this.mayBeList(target.receiver)) {
      if (name === 'with') return { kind: 'with', index: call.arguments[0] && this.literalKey(call.arguments[0]), value: call.arguments[1] };
      if (name === 'map') {
        const callback = call.arguments[0] && this.skipOuter(call.arguments[0]);
        return { kind: 'map', callback: callback && this.isFunctionLiteral(callback) ? callback as FnNode : undefined };
      }
      if (LIST_COPIES.has(name)) return { kind: 'container' };
    }
    if (name === 'split' && this.typeAt(target.receiver).flags & this.host.backend.sync.TypeFlags.StringLike) return { kind: 'container' };
    return undefined;
  }

  /**
   * Whether a binding holds another object at `path` when the write runs: what it was
   * declared or last assigned with, made after the read value was taken or reached by
   * no other code, and for a path into it, reached by no other code and not replaced.
   */
  private bindingDiffers(identifier: Ast.Identifier, path: readonly string[], context: DiffersContext, depth: number): boolean {
    const k = this.kind;
    const declaration = this.declarationOf(identifier);
    if (!declaration || declaration.getSourceFile().fileName !== this.file || context.roots.has(keyOf(declaration))) return false;
    if (declaration.kind === k.BindingElement) {
      // `const { ...rest } = x`, `const [...rest] = x`: a new object or list of what x holds.
      const element = declaration as Ast.BindingElement;
      if (!element.dotDotDotToken || path.length || !element.name || !this.isConstName(element.name)) return false;
      return this.madeAfterStart(element, context) || this.contained(element, false);
    }
    if (declaration.kind !== k.VariableDeclaration) return false;
    const variable = declaration as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier) return false;
    const value = this.isConstName(variable.name)
      ? variable.initializer
      : this.assignedBefore(variable, context.at) ?? (this.writesOf(variable.name).length ? undefined : variable.initializer);
    if (!value) return false;
    const held = this.skipOuter(value);
    // Another name: whatever that one holds.
    if (held.kind === k.Identifier || held.kind === k.PropertyAccessExpression || held.kind === k.ElementAccessExpression) {
      return this.differs(held, path, context, depth + 1);
    }
    if (!this.differs(held, path, context, depth + 1)) return false;
    if (path.length) return this.contained(variable, true) && !this.memberWritten(variable, path);
    return this.madeAfterStart(held, context) || this.contained(variable, false);
  }

  /**
   * Whether an object made at `node` was made after the read value was taken: after
   * the start, in the function that starts the query; or in the run of a function that
   * also writes it and cannot pause in between.
   */
  private madeAfterStart(node: Ast.Node, context: DiffersContext): boolean {
    const k = this.kind;
    const home = this.functionOf(node);
    if (context.start !== undefined && (home ? same(home, context.boundary) : !context.boundary)) return node.pos >= context.start;
    if (!home || !same(home, this.functionOf(context.at))) return false;
    const pauses = !!(home as Ast.FunctionDeclaration).asteriskToken || !!(home as FnNode).modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword);
    return !pauses && !(context.boundary && within(context.boundary, home));
  }

  /**
   * Whether the object a binding holds (`deep`: and everything in it) is reached only
   * through the binding: the binding is not exported, and each use of it reads or
   * writes a property, tests it, copies it or changes it with a built-in, without
   * handing it (or, for `deep`, anything in it) to other code.
   */
  private contained(declaration: Ast.VariableDeclaration | Ast.BindingElement, deep: boolean): boolean {
    const k = this.kind;
    const key = `${keyOf(declaration)}:${deep}`;
    const known = this.containedBindings.get(key);
    if (known !== undefined) return known;
    let result = false;
    const name = declaration.name;
    if (name && name.kind === k.Identifier && declaration.getSourceFile().fileName === this.file) {
      let statement: Ast.Node | undefined = declaration;
      while (statement && statement.kind !== k.VariableStatement && !this.isFunctionBoundary(statement)) statement = statement.parent;
      const exported = statement?.kind === k.VariableStatement &&
        !!(statement as Ast.VariableStatement).modifiers?.some((modifier) => modifier.kind === k.ExportKeyword);
      const symbol = exported ? undefined : this.symbolAt(name);
      result = !!symbol && this.checker.getReferencesToSymbolInFile(this.file, symbol).every((handle) => {
        const reference = handle.resolve();
        return !reference || same(reference, name) || this.keepsInside(reference, deep);
      });
    }
    this.containedBindings.set(key, result);
    return result;
  }

  /** Whether a use of a binding keeps its object (`deep`: and what it holds) from other code (see `contained`). */
  private keepsInside(reference: Ast.Node, deep: boolean): boolean {
    const k = this.kind;
    let node = reference;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const parent = node.parent;
    if (!parent) return false;
    // Assigned another value: the binding changes, not the object.
    if (this.isAssignment(parent) && same(parent.left, node)) return true;
    if ((parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression) && same((parent as Ast.PropertyAccessExpression).expression, node)) {
      if (!deep) {
        const call = this.callOf(parent);
        return !call || this.builtinKeeps(call, parent, false);
      }
      let end: Ast.Node = parent;
      for (;;) {
        let up = end.parent;
        while (up && this.isWrapper(up)) {
          end = up;
          up = end.parent;
        }
        if (up && (up.kind === k.PropertyAccessExpression || up.kind === k.ElementAccessExpression) && same((up as Ast.PropertyAccessExpression).expression, end)) {
          end = up;
          continue;
        }
        break;
      }
      const outer = end.parent;
      if (outer && this.isAssignment(outer) && same(outer.left, end)) return true;
      if (outer && (outer.kind === k.DeleteExpression ||
          ((outer.kind === k.PrefixUnaryExpression || outer.kind === k.PostfixUnaryExpression) &&
            ((outer as Ast.PrefixUnaryExpression).operator === k.PlusPlusToken || (outer as Ast.PrefixUnaryExpression).operator === k.MinusMinusToken)))) return true;
      const call = this.callOf(end);
      if (call) return this.builtinKeeps(call, end, true);
      return !this.mayBeObject(this.typeAt(end)) || this.onlyTested(end);
    }
    if (parent.kind === k.SpreadElement || parent.kind === k.SpreadAssignment) return !deep;
    if (parent.kind === k.ForOfStatement && same((parent as Ast.ForOfStatement).expression, node)) return !deep;
    if (parent.kind === k.ForInStatement && same((parent as Ast.ForInStatement).expression, node)) return true;
    if ((parent.kind === k.CallExpression || parent.kind === k.NewExpression) && !same((parent as Ast.CallExpression).expression, node)) {
      const call = parent as Ast.CallExpression;
      const index = (call.arguments ?? []).findIndex((arg) => same(arg, node));
      const target = this.calleeTarget(call.expression);
      const handle = target?.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
      if (!target || index < 0 || (handle && !isExternalPath(handle.path))) return false;
      const owner = target.receiver?.kind === k.Identifier ? (target.receiver as Ast.Identifier).text : undefined;
      if (!owner) return target.text === 'structuredClone';
      if (owner === 'JSON') return target.text === 'stringify';
      if (owner !== 'Object' && owner !== 'Reflect') return false;
      if (index === 0 && (OBJECT_MUTATORS.has(target.text) || REFLECT_MUTATORS.has(target.text))) return this.resultUnused(call);
      if (owner === 'Object' && target.text === 'assign') return !deep;
      if (owner === 'Object' && (target.text === 'keys' || target.text === 'getOwnPropertyNames')) return true;
      if (owner === 'Object' && (target.text === 'values' || target.text === 'entries')) return !deep;
      return false;
    }
    return this.onlyTested(node);
  }

  /** Whether a method call of a built-in on a contained object keeps it (`deep`: and what it holds) inside (see `keepsInside`). */
  private builtinKeeps(call: Ast.CallExpression, access: Ast.Node, deep: boolean): boolean {
    const k = this.kind;
    const target = this.calleeTarget(access);
    const handle = target?.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
    // A method of the project may keep `this` anywhere.
    if (!target || !handle || !isExternalPath(handle.path)) return false;
    const unused = this.resultUnused(call);
    if (!unused && RETURNS_RECEIVER.has(target.text)) return false;
    // What it returns may be something the object holds.
    if (deep && !unused && this.mayBeObject(this.typeAt(call))) return false;
    // Callbacks are handed what it holds, and an array method's the array itself (their last parameter).
    const most = target.text.startsWith('reduce') ? 3 : 2;
    return (call.arguments ?? []).every((arg) => {
      const value = this.skipOuter(arg);
      if (this.isFunctionLiteral(value)) return !deep && value.parameters.length <= most;
      return !this.callSignaturesOf(this.typeAt(value)).length;
    });
  }

  /** Whether a call's value is thrown away (`list.sort();`, `void x.push(1)`). */
  private resultUnused(call: Ast.Node): boolean {
    let node = call;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const parent = node.parent;
    return !!parent && (parent.kind === this.kind.ExpressionStatement || parent.kind === this.kind.VoidExpression);
  }

  /** Whether a value is only tested (`!x`, `x === y`, `typeof x`, `if (x)`), not handed on. */
  private onlyTested(node: Ast.Node): boolean {
    const k = this.kind;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const parent = node.parent;
    if (!parent) return false;
    if (parent.kind === k.PrefixUnaryExpression && (parent as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) return true;
    if (parent.kind === k.TypeOfExpression) return true;
    if (parent.kind === k.BinaryExpression) {
      const binary = parent as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      if ([k.EqualsEqualsEqualsToken, k.ExclamationEqualsEqualsToken, k.EqualsEqualsToken, k.ExclamationEqualsToken, k.InstanceOfKeyword].includes(operator)) return true;
      return operator === k.InKeyword && same(binary.right, node);
    }
    if (parent.kind === k.IfStatement || parent.kind === k.WhileStatement || parent.kind === k.DoStatement) return same((parent as Ast.IfStatement).expression, node);
    if (parent.kind === k.ConditionalExpression) return same((parent as Ast.ConditionalExpression).condition, node);
    return false;
  }

  /**
   * Whether code in a binding's scope writes a name on the way to `path` in its object
   * (`c.x = other` for `c.x.y`), so that what is there may not be what it was made with.
   */
  private memberWritten(declaration: Ast.VariableDeclaration, path: readonly string[]): boolean {
    const k = this.kind;
    const name = declaration.name as Ast.Identifier;
    for (const site of this.fieldSitesIn(this.scopeNode(declaration)).sites) {
      if (!site.receiver) continue;
      const { root, steps } = this.chainOf(site.receiver);
      if (root.kind !== k.Identifier || (root as Ast.Identifier).text !== name.text || !same(this.declarationOf(root), declaration)) continue;
      const full = [...steps, ...(site.path ?? [])];
      if (full.length >= path.length) continue;
      if (!full.every((step, index) => step === '*' || path[index] === '*' || step === path[index])) continue;
      const next = path[full.length]!;
      if (next === '*' || this.overlap(site.names, { names: new Set([next]) }) !== undefined) return true;
    }
    return false;
  }

  /**
   * Whether what an async function called (not awaited) at `call` writes after it first
   * suspends can only happen after `read`: both are in the same function, which cannot
   * suspend between the two (no `await` or `yield` after the call and before the read,
   * nor in a loop around the read), so the caller reaches the read before the called
   * function resumes.
   */
  private resumesAfter(call: Ast.Node, read: Ast.Node): boolean {
    const k = this.kind;
    const home = this.functionOf(call);
    if (!home || !same(this.functionOf(read), home) || call.end > read.getStart(this.sourceFile)) return false;
    const loops = new Set<number>([k.ForStatement, k.ForInStatement, k.ForOfStatement, k.WhileStatement, k.DoStatement]);
    const around: Ast.Node[] = [];
    for (let node = read.parent; node && !same(node, home); node = node.parent) if (loops.has(node.kind)) around.push(node);
    let suspends = false;
    const visit = (node: Ast.Node): void => {
      if (suspends || (this.isFunctionBoundary(node) && !same(node, home))) return;
      const suspension = node.kind === k.AwaitExpression || node.kind === k.YieldExpression ||
        (node.kind === k.ForOfStatement && !!(node as Ast.ForOfStatement).awaitModifier);
      const start = node.getStart(this.sourceFile);
      if (suspension && ((start > call.end && start < read.getStart(this.sourceFile)) || around.some((loop) => within(node, loop)))) {
        suspends = true;
        return;
      }
      node.forEachChild(visit);
    };
    home.forEachChild(visit);
    return !suspends;
  }

  private mayBeObject(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.mayBeObject(member));
    const objectLike = TypeFlags.Object | TypeFlags.Intersection | TypeFlags.TypeParameter | TypeFlags.Any |
      TypeFlags.Unknown | TypeFlags.NonPrimitive | TypeFlags.IndexedAccess | TypeFlags.Conditional | TypeFlags.Substitution;
    return !!(type.flags & objectLike);
  }

  /** The name callers know a slot by, which also names its fragment argument. */
  private slotLabel(param: ParamPath): string {
    if (param.path.length) return graphqlName(param.path.join('_'));
    const name = param.fn.parameters[param.index]?.name;
    return name && name.kind === this.kind.Identifier ? graphqlName((name as Ast.Identifier).text) : `arg${param.index}`;
  }

  /**
   * The defaults a slot reference gets on its way from the parameter, one per level of
   * its path: `function f({ a: { b = 1 } = {} })` gives `b` none, `{}` and 1. Followed
   * through `const` aliases (`const c = b`). Undefined when the way cannot be followed.
   */
  private slotDefaults(expression: Ast.Node, depth = 0): SlotDefault[] | undefined {
    if (depth > 16) return undefined;
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind === k.PropertyAccessExpression) {
      const base = this.slotDefaults((node as Ast.PropertyAccessExpression).expression, depth + 1);
      return base && [...base, NO_DEFAULT];
    }
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (!declaration) return undefined;
    if (declaration.kind === k.Parameter) return [this.defaultOf((declaration as Ast.ParameterDeclaration).initializer)];
    if (declaration.kind === k.BindingElement) return this.elementDefaults(declaration as Ast.BindingElement, depth + 1);
    if (declaration.kind === k.VariableDeclaration) {
      const initializer = (declaration as Ast.VariableDeclaration).initializer;
      return initializer && this.slotDefaults(initializer, depth + 1);
    }
    return undefined;
  }

  private elementDefaults(element: Ast.BindingElement, depth: number): SlotDefault[] | undefined {
    const k = this.kind;
    const pattern = element.parent;
    const owner = pattern.parent;
    if (pattern.kind !== k.ObjectBindingPattern || element.dotDotDotToken || depth > 16) return undefined;
    let base: SlotDefault[] | undefined;
    if (owner.kind === k.Parameter) base = [this.defaultOf((owner as Ast.ParameterDeclaration).initializer)];
    else if (owner.kind === k.BindingElement) base = this.elementDefaults(owner as Ast.BindingElement, depth + 1);
    else if (owner.kind === k.VariableDeclaration) {
      const initializer = (owner as Ast.VariableDeclaration).initializer;
      base = initializer && this.slotDefaults(initializer, depth + 1);
    }
    return base && [...base, this.defaultOf(element.initializer)];
  }

  private defaultOf(initializer: Ast.Node | undefined): SlotDefault {
    if (!initializer) return NO_DEFAULT;
    const literal = this.literalOf(initializer);
    if (!literal) return { kind: 'dynamic', text: this.text(initializer) };
    return literal.value === undefined ? NO_DEFAULT : { kind: 'literal', value: literal.value };
  }

  /** `slotDefaults`, or a default nobody can know where the way cannot be followed. */
  private defaultsOf(expression: Ast.Node, param: ParamPath): SlotDefaults {
    // A member of an arguments object (`todo.comments(options)` for `options.first`): one level deeper, without a default of its own.
    const written = this.slotDefaults(expression);
    const defaults = written && written.length === param.path.length ? [...written, NO_DEFAULT] : written;
    if (defaults && defaults.length === param.path.length + 1) return defaults;
    const unknown: SlotDefault = { kind: 'dynamic', text: this.text(expression) };
    return Array.from({ length: param.path.length + 1 }, () => unknown);
  }

  /**
   * The JavaScript value of an expression that is known at compile time: literals,
   * arrays and objects of literals, and anything the checker types as a single literal
   * (`const SHOW = true`). `{ value: undefined }` is a known `undefined`.
   */
  private literalOf(expression: Ast.Node): { value: JsLiteral | undefined } | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    switch (node.kind) {
      case k.NullKeyword:
        return { value: null };
      case k.TrueKeyword:
        return { value: true };
      case k.FalseKeyword:
        return { value: false };
      case k.NumericLiteral:
        return { value: Number((node as Ast.NumericLiteral).text) };
      case k.StringLiteral:
      case k.NoSubstitutionTemplateLiteral:
        return { value: (node as Ast.StringLiteral).text };
      case k.PrefixUnaryExpression: {
        const unary = node as Ast.PrefixUnaryExpression;
        if (unary.operator === k.MinusToken && unary.operand.kind === k.NumericLiteral) {
          return { value: -Number((unary.operand as Ast.NumericLiteral).text) };
        }
        break;
      }
      case k.Identifier:
        if ((node as Ast.Identifier).text === 'undefined') return { value: undefined };
        break;
      case k.ArrayLiteralExpression: {
        const items: JsLiteral[] = [];
        for (const element of (node as Ast.ArrayLiteralExpression).elements) {
          if (element.kind === k.SpreadElement || element.kind === k.OmittedExpression) return undefined;
          const item = this.literalOf(element);
          if (!item) return undefined;
          items.push(item.value ?? null);
        }
        return { value: items };
      }
      case k.ObjectLiteralExpression: {
        const fields: Record<string, JsLiteral> = {};
        for (const property of (node as Ast.ObjectLiteralExpression).properties) {
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          let value: Ast.Node | undefined;
          if (property.kind === k.PropertyAssignment) value = (property as Ast.PropertyAssignment).initializer;
          else if (property.kind === k.ShorthandPropertyAssignment) value = (property as Ast.ShorthandPropertyAssignment).name;
          if (name === undefined || !value) return undefined;
          const field = this.literalOf(value);
          if (!field) return undefined;
          if (field.value !== undefined) fields[name] = field.value;
        }
        return { value: fields };
      }
    }
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(node);
    if (type.flags & TypeFlags.NumberLiteral) return { value: (type as Sync.NumberLiteralType).value };
    if (type.flags & TypeFlags.StringLiteral) return { value: (type as Sync.StringLiteralType).value };
    if (type.flags & TypeFlags.BooleanLiteral) return { value: (type as Sync.BooleanLiteralType).value };
    if (type.flags & TypeFlags.Null) return { value: null };
    if (type.flags & TypeFlags.Undefined) return { value: undefined };
    return undefined;
  }

  private argumentName(fragment: FragmentIR, base: string): string {
    let name = base;
    for (let suffix = 2; fragment.arguments.some((arg) => arg.name === name); suffix++) name = `${base}_${suffix}`;
    return name;
  }

  /** A slot used inside field arguments: `todo.comments({ first: comments })`. */
  private valueArgument(fragment: FragmentIR, param: ParamPath, expression: Ast.Node, type: GraphQLInputType): ArgValue | undefined {
    const label = this.slotLabel(param);
    const defaults = this.defaultsOf(expression, param);
    const fallback = defaults.at(-1)!;
    if (fallback.kind === 'dynamic') {
      this.report('error', codes.dynamicInFragment, expression,
        `"${label}" cannot be a fragment argument because its default value (${fallback.text}) is not a literal. ` +
        'Use a literal default, or compute the value in the parent and pass it in.');
      return undefined;
    }
    let defaultValue: ArgValue | undefined;
    if (fallback.kind === 'literal') {
      defaultValue = literalToValue(fallback.value, type);
      if (!defaultValue) {
        this.report('error', codes.dynamicInFragment, expression,
          `The default value of "${label}" is not a valid ${String(type)}, so it cannot be a fragment argument.`);
        return undefined;
      }
    }
    const slot: ArgSlot = { index: param.index, path: param.path };
    const key = slotKey(slot);
    const printedType = String(type);
    // One argument per slot and GraphQL type, so every use type-checks in GraphQL too.
    const existing = fragment.arguments.find(
      (arg) => arg.use === 'value' && !arg.computed && arg.type === printedType && slotKey(arg.slot) === key,
    );
    if (existing) {
      if (defaultsKey(existing.defaults) !== defaultsKey(defaults)) {
        this.report('error', codes.dynamicInFragment, expression,
          `"${label}" is read with different default values in ${fragment.name}. Give it one default.`);
        return undefined;
      }
      return { kind: 'variable', name: existing.name };
    }
    const name = this.argumentName(fragment, label);
    fragment.arguments.push({ name, slot, use: 'value', type: printedType, default: defaultValue, defaults });
    return { kind: 'variable', name };
  }

  /**
   * A field argument computed from the function's props with operators that run none of
   * the program's code (`size: n * 2`, `big ? 64 : 32`): a fragment argument whose value
   * each spread computes from what it passes for those props (see `link.ts`). Undefined
   * when the expression reads no prop; the first part that is something else otherwise.
   */
  private computedArgument(
    fragment: FragmentIR, fn: FnNode, expression: Ast.Node, type: GraphQLInputType, path: readonly string[],
  ): ArgValue | { fail: Ast.Node; prop: string; ambient?: true } | undefined {
    const over = this.computedOver(fn, expression);
    if (!over || !('computed' in over)) return over;
    const { computed } = over;
    const printedType = String(type);
    const key = computedKey(computed);
    const existing = fragment.arguments.find((arg) => arg.computed && arg.type === printedType && computedKey(arg.computed) === key);
    if (existing) return { kind: 'variable', name: existing.name };
    const name = this.argumentName(fragment, graphqlName(path[path.length - 1]!));
    fragment.arguments.push({ name, slot: computed.leaves[0]!.slot, use: 'value', type: printedType, default: undefined, defaults: computed.leaves[0]!.defaults, computed });
    return { kind: 'variable', name };
  }

  /**
   * An expression as a computation over the props of `fn` (see `ComputedArgument`), or
   * the first part of it that cannot be one; undefined when it reads no prop.
   */
  private computedOver(fn: FnNode, expression: Ast.Node): { computed: ComputedArgument } | { fail: Ast.Node; prop: string; ambient?: true } | undefined {
    const leaves: { slot: ArgSlot; defaults: SlotDefaults; label: string; node: Ast.Node }[] = [];
    const template: (string | number)[] = [];
    let failed: { fail: Ast.Node; ambient?: true } | undefined;
    const fail = (node: Ast.Node, ambient?: true): false => {
      failed ??= ambient ? { fail: node, ambient } : { fail: node };
      return false;
    };
    const k = this.kind;
    // An operand that is itself an operation is written in parentheses; a name or literal is not.
    const compound = (node: Ast.Node) => {
      let inner = this.skipOuter(node);
      while (inner.kind === k.ParenthesizedExpression) inner = this.skipOuter((inner as Ast.ParenthesizedExpression).expression);
      return inner.kind === k.BinaryExpression || inner.kind === k.ConditionalExpression || inner.kind === k.PrefixUnaryExpression;
    };
    const operand = (node: Ast.Node, depth: number): boolean => {
      if (!compound(node)) return visit(node, depth);
      template.push('(');
      if (!visit(node, depth)) return false;
      template.push(')');
      return true;
    };
    const visit = (expression: Ast.Node, depth: number): boolean => {
      if (depth > 32) return fail(expression);
      const node = this.skipOuter(expression);
      if (node.kind === k.ParenthesizedExpression) return visit((node as Ast.ParenthesizedExpression).expression, depth + 1);
      const literal = this.isLiteralish(node) || node.kind === k.PrefixUnaryExpression || node.kind === k.BinaryExpression || node.kind === k.TemplateExpression
        ? undefined : this.fold(node, 0);
      if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression) {
        const param = this.slotOf(node, fn);
        if (param) {
          const defaults = this.defaultsOf(node, param);
          // A prop holding an object converts with the program's code (`valueOf`, `toString`).
          const leafType = this.typeAt(node);
          if (defaults.some((each) => each.kind === 'dynamic') || this.mayBeObject(leafType)) return fail(node);
          const slot: ArgSlot = { index: param.index, path: param.path };
          let index = leaves.findIndex((leaf) => slotKey(leaf.slot) === slotKey(slot) && defaultsKey(leaf.defaults) === defaultsKey(defaults));
          if (index < 0) index = leaves.push({ slot, defaults, label: this.referenceText(node), node }) - 1;
          template.push(index);
          return true;
        }
        if (node.kind === k.Identifier && (node as Ast.Identifier).text === 'undefined' && !this.declarationOf(node)) {
          template.push('undefined');
          return true;
        }
        if (literal !== undefined) {
          template.push(atomicText(JSON.stringify(literal)));
          return true;
        }
        const ambient = this.ambientOf(node);
        return fail(node, ambient && !('fail' in ambient) ? true : undefined);
      }
      switch (node.kind) {
        case k.NumericLiteral:
          template.push(atomicText(String(Number((node as Ast.NumericLiteral).text))));
          return true;
        case k.StringLiteral:
        case k.NoSubstitutionTemplateLiteral:
          template.push(JSON.stringify((node as Ast.StringLiteral).text));
          return true;
        case k.TrueKeyword:
          template.push('true');
          return true;
        case k.FalseKeyword:
          template.push('false');
          return true;
        case k.NullKeyword:
          template.push('null');
          return true;
        case k.PrefixUnaryExpression: {
          const unary = node as Ast.PrefixUnaryExpression;
          const operator = unary.operator === k.MinusToken ? '-' : unary.operator === k.PlusToken ? '+'
            : unary.operator === k.ExclamationToken ? '!' : unary.operator === k.TildeToken ? '~' : undefined;
          if (!operator) return fail(node);
          template.push(operator);
          return operand(unary.operand, depth + 1);
        }
        case k.BinaryExpression: {
          const binary = node as Ast.BinaryExpression;
          const operator = this.binaryOperators().get(binary.operatorToken.kind as number);
          if (!operator) return fail(node);
          if (!operand(binary.left, depth + 1)) return false;
          template.push(` ${operator} `);
          return operand(binary.right, depth + 1);
        }
        case k.ConditionalExpression: {
          const conditional = node as Ast.ConditionalExpression;
          if (!operand(conditional.condition, depth + 1)) return false;
          template.push(' ? ');
          if (!operand(conditional.whenTrue, depth + 1)) return false;
          template.push(' : ');
          return operand(conditional.whenFalse, depth + 1);
        }
        case k.TemplateExpression: {
          // `${n}px` converts as "" + n does for the primitives leaves are.
          const written = node as Ast.TemplateExpression;
          template.push(`(${JSON.stringify(written.head.text)}`);
          for (const span of written.templateSpans) {
            template.push(' + ');
            if (!operand(span.expression, depth + 1)) return false;
            template.push(` + ${JSON.stringify(span.literal.text)}`);
          }
          template.push(')');
          return true;
        }
      }
      if (literal !== undefined) {
        template.push(atomicText(JSON.stringify(literal)));
        return true;
      }
      return fail(node);
    };
    const complete = visit(expression, 0);
    // A prop after the part that failed: named all the same.
    if (!complete && !leaves.length) {
      const prop = this.referencesIn(expression).find((reference) => this.slotOf(reference, fn));
      return prop && failed ? { ...failed, prop: this.referenceText(prop) } : undefined;
    }
    if (!leaves.length) return undefined;
    if (!complete) return failed && { ...failed, prop: leaves[0]!.label };
    // Adjacent texts joined, so the same computation is one key however it was visited.
    const joined: (string | number)[] = [];
    for (const part of template) {
      if (typeof part === 'string' && typeof joined.at(-1) === 'string') joined[joined.length - 1] += part;
      else joined.push(part);
    }
    return { computed: { template: joined, leaves: leaves.map(({ slot, defaults, label }) => ({ slot, defaults, label })) } };
  }

  /** The binary operators of a computed argument (see `computedArgument`), by token kind: none runs the program's code on primitives. */
  private binaryOperators(): ReadonlyMap<number, string> {
    if (this.computedOperators) return this.computedOperators;
    const k = this.kind;
    const pairs: [number, string][] = [
      [k.PlusToken, '+'], [k.MinusToken, '-'], [k.AsteriskToken, '*'], [k.SlashToken, '/'], [k.PercentToken, '%'], [k.AsteriskAsteriskToken, '**'],
      [k.LessThanToken, '<'], [k.GreaterThanToken, '>'], [k.LessThanEqualsToken, '<='], [k.GreaterThanEqualsToken, '>='],
      [k.EqualsEqualsToken, '=='], [k.ExclamationEqualsToken, '!='], [k.EqualsEqualsEqualsToken, '==='], [k.ExclamationEqualsEqualsToken, '!=='],
      [k.AmpersandAmpersandToken, '&&'], [k.BarBarToken, '||'], [k.QuestionQuestionToken, '??'],
      [k.AmpersandToken, '&'], [k.BarToken, '|'], [k.CaretToken, '^'], [k.LessThanLessThanToken, '<<'], [k.GreaterThanGreaterThanToken, '>>'],
      [k.GreaterThanGreaterThanGreaterThanToken, '>>>'],
    ];
    return (this.computedOperators = new Map(pairs));
  }

  /**
   * Like `conditionOf` for a fragment: the innermost guard on the path from the access
   * up to the fragment function that is one of the function's own parameter slots.
   * Guards on anything else (query data, local state) are dropped, which widens.
   */
  private fragmentCondition(access: Ast.Node, fragment: FragmentIR): Condition {
    // What a hook's caller, a context's reader or a definition's reader reads: a fragment of
    // no function, where only a condition every query can compute for itself is a guard.
    const fn = this.fragmentFns.get(fragment);
    if (!fn && !this.consumers.has(fragment)) return null;
    const k = this.kind;
    let child = access;
    for (let node = access.parent; node && !(fn && same(node, fn)); child = node, node = node.parent) {
      if (this.isFunctionBoundary(node) && !this.isArrayCallback(node)) return null;
      let guard: string | undefined;
      if (node.kind === k.IfStatement) {
        const statement = node as Ast.IfStatement;
        if (same(child, statement.thenStatement)) guard = this.guardOf(fragment, fn, statement.expression, true);
        else if (same(child, statement.elseStatement)) guard = this.guardOf(fragment, fn, statement.expression, false);
      } else if (node.kind === k.ConditionalExpression) {
        const conditional = node as Ast.ConditionalExpression;
        if (same(child, conditional.whenTrue)) guard = this.guardOf(fragment, fn, conditional.condition, true);
        else if (same(child, conditional.whenFalse)) guard = this.guardOf(fragment, fn, conditional.condition, false);
      } else if (node.kind === k.BinaryExpression) {
        const binary = node as Ast.BinaryExpression;
        if (same(child, binary.right)) {
          if (binary.operatorToken.kind === k.AmpersandAmpersandToken) guard = this.guardOf(fragment, fn, binary.left, true);
          else if (binary.operatorToken.kind === k.BarBarToken) guard = this.guardOf(fragment, fn, binary.left, false);
        }
      } else if (node.kind === k.Block) {
        // An exit before it: `if (!detailed) return null;` holds the rest of the block behind `detailed`.
        for (const statement of (node as Ast.Block).statements) {
          if (same(statement, child)) break;
          const exit = this.exitTest(statement);
          if (exit) guard = this.guardOf(fragment, fn, exit, false) ?? guard;
        }
      }
      if (guard) return new Set([guard]);
    }
    return null;
  }

  /** `if (test) return ...;` or `throw`, with no `else`: the test of an exit, after which the rest of the block runs only when it is false. */
  private exitTest(statement: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    if (statement.kind !== k.IfStatement || (statement as Ast.IfStatement).elseStatement) return undefined;
    let then: Ast.Node = (statement as Ast.IfStatement).thenStatement;
    if (then.kind === k.Block && (then as Ast.Block).statements.length === 1) then = (then as Ast.Block).statements[0]!;
    return then.kind === k.ReturnStatement || then.kind === k.ThrowStatement ? (statement as Ast.IfStatement).expression : undefined;
  }

  /** Registers the guard argument an expression stands for, if it is one. */
  private guardOf(fragment: FragmentIR, fn: FnNode | undefined, expression: Ast.Node, positive: boolean): string | undefined {
    const k = this.kind;
    let node = this.skipOuter(expression);
    while (node.kind === k.PrefixUnaryExpression && (node as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) {
      positive = !positive;
      node = this.skipOuter((node as Ast.PrefixUnaryExpression).operand);
    }
    if (node.kind === k.BinaryExpression) {
      // `a && b` being true means both are; `a || b` being false means both are.
      const binary = node as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      if ((positive && operator === k.AmpersandAmpersandToken) || (!positive && operator === k.BarBarToken)) {
        return this.guardOf(fragment, fn, binary.right, positive) ?? this.guardOf(fragment, fn, binary.left, positive);
      }
      return undefined;
    }
    const param = fn && this.slotOf(node, fn);
    if (!param) return this.ambientGuard(fragment, node, positive);
    const defaults = this.defaultsOf(node, param);
    if (defaults.at(-1)!.kind === 'dynamic') return undefined;
    const use: ArgUse = positive ? 'guard' : 'not';
    const slot: ArgSlot = { index: param.index, path: param.path };
    const key = `${use}:${slotKey(slot)}`;
    this.noteFragmentGuard(fragment, key, expression);
    let guards = this.guards.get(fragment);
    if (!guards) this.guards.set(fragment, (guards = new Map()));
    const existing = guards.get(key);
    if (!existing) guards.set(key, { slot, use, label: this.slotLabel(param), defaults });
    else if (existing.defaults && defaultsKey(existing.defaults) !== defaultsKey(defaults)) existing.defaults = undefined;
    return key;
  }

  /**
   * A guard on an ambient value (`currency.value === 'EUR' && ...`): an `@include` every
   * operation computes for itself. Undefined (which widens) for anything else, and for a
   * context read of a definition's data, which cannot read one.
   */
  private ambientGuard(fragment: FragmentIR, node: Ast.Node, positive: boolean): string | undefined {
    const read = this.ambientOf(node);
    if (!read || 'fail' in read) return undefined;
    // A live query's own signals (`current.loading.value`) are not values its operation can
    // be started with: they change with its answer. A read behind them is selected regardless.
    if (this.readsLive(node, 0)) return undefined;
    if (read.contexts.length && this.definitionConsumers.has(fragment)) return undefined;
    const key = `ambient:${positive}:${ambientKey({ ...read, type: 'Boolean!' })}`;
    this.noteFragmentGuard(fragment, key, node);
    let guards = this.guards.get(fragment);
    if (!guards) this.guards.set(fragment, (guards = new Map()));
    if (!guards.has(key)) {
      guards.set(key, { slot: { index: -1, path: [] }, use: positive ? 'guard' : 'not', label: '', defaults: [], ambient: { read, node, positive } });
    }
    return key;
  }

  private guardArgument(fragment: FragmentIR, guard: Guard, defaults: SlotDefaults): string {
    const key = slotKey(guard.slot);
    const existing = fragment.arguments.find((arg) => arg.use === guard.use && slotKey(arg.slot) === key);
    if (existing) return existing.name;
    const hasValue = fragment.arguments.some((arg) => arg.use === 'value' && slotKey(arg.slot) === key);
    const base = guard.use === 'not' ? `not_${guard.label}` : hasValue ? `has_${guard.label}` : guard.label;
    const name = this.argumentName(fragment, base);
    const leaf = defaults.at(-1)!;
    const value = leaf.kind === 'literal' && truthy(leaf.value);
    const fallback = constant(String(guard.use === 'guard' ? value : !value));
    fragment.arguments.push({ name, slot: guard.slot, use: guard.use, type: 'Boolean!', default: fallback, defaults });
    return name;
  }

  /** Turns guards into `@include` arguments once all reads of a fragment are known. */
  private finalizeFragment(fragment: FragmentIR): void {
    const guards = this.guards.get(fragment);
    const argument = (cond: Condition): string | undefined => {
      const name = guardArgument(cond);
      if (name !== undefined) this.noteGuardVariable(fragment, name, this.fragmentGuardSites.get(fragment)?.get([...cond!][0]!) ?? []);
      return name;
    };
    const guardArgument = (cond: Condition): string | undefined => {
      // A field carries one guard argument; reads behind different guards widen.
      if (!cond || cond.size !== 1 || !guards) return undefined;
      const guard = guards.get([...cond][0]!);
      if (guard?.ambient) {
        const { read, node, positive } = guard.ambient;
        if (this.ambientWritten(node, fragment)) return undefined;
        const template = joinParts([positive ? '!!(' : '!(', ...read.template, ')']);
        const text = `${positive ? '!!' : '!'}(${this.text(node)})`;
        return this.ambientArgument(fragment, { ...read, template }, node, 'Boolean!', (positive ? '' : 'not_') + (this.nameOfValue(node) ?? 'shown'), text, true);
      }
      if (!guard || !guard.defaults) return undefined;
      return this.guardArgument(fragment, guard, guard.defaults);
    };
    const keyed = this.keyedFields(fragment.set, []);
    walkSelectionSets(fragment.set, (set) => {
      for (const field of set.fields.values()) field.include = keyed.get(set)?.has(field.key) ? undefined : argument(field.cond);
      for (const spread of set.spreads.values()) spread.include = argument(spread.cond);
    });
  }

  /**
   * Whether code at `site` runs while the root's function runs: not in a nested
   * function (other than an array callback) that may run later, when a guard evaluated
   * as the query starts can have a different outcome.
   */
  private isTimely(site: Ast.Node, root: RootIR): boolean {
    const boundary = root.kind === 'operation' ? this.operationMeta.get(root)?.boundary : this.fragmentFns.get(root);
    if (boundary && !within(site, boundary)) return false;
    // The functions of `startPages()` run once per page, with what the page was requested with.
    const pages = root.kind === 'operation' ? this.operationMeta.get(root)?.pages : undefined;
    for (let node = site.parent; node && !same(node, boundary) && !same(node, pages?.page) && !same(node, pages?.next); node = node.parent) {
      if (this.isFunctionBoundary(node) && !this.isArrayCallback(node)) return false;
    }
    return true;
  }

  private unknownPassed(reason: 'late' | 'local' | 'spread' | 'computed' | 'written' | 'throws' | 'definition', node: Ast.Node): Extract<PassedValue, { kind: 'unknown' }> {
    return { kind: 'unknown', reason, text: this.text(node), start: node.getStart(this.sourceFile), end: node.end };
  }

  /**
   * The guards on the way from a call up to the function that starts the query, for
   * values the call passes that are hoisted to where the query starts: the ones that
   * can be hoisted as well, as one condition, and whether any other might be about
   * the value (a guard on query data cannot be: the value is read before the data).
   */
  private hoistContext(site: Ast.Node, operation: OperationIR): { when: string | undefined; unsure: boolean; unmodeled: boolean; before?: Ast.Node[] } {
    const meta = this.operationMeta.get(operation)!;
    const k = this.kind;
    // One group per guard, innermost first; within a guard, the source's operand order,
    // since an earlier operand can be what makes a later one safe (`p.opts && p.opts.size > 0`).
    const groups: { node: Ast.Node; positive: boolean; nullish?: true }[][] = [];
    let unsure = false;
    let unmodeled = false;
    const before: Ast.Node[] = [];
    const atom = (expression: Ast.Node, positive: boolean, parts: { node: Ast.Node; positive: boolean; nullish?: true }[]): void => {
      let node = this.skipOuter(expression);
      while (node.kind === k.PrefixUnaryExpression && (node as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) {
        positive = !positive;
        node = this.skipOuter((node as Ast.PrefixUnaryExpression).operand);
      }
      if (node.kind === k.BinaryExpression) {
        // `a && b` being true means both are; `a || b` being false means both are.
        const binary = node as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        if ((positive && operator === k.AmpersandAmpersandToken) || (!positive && operator === k.BarBarToken)) {
          atom(binary.left, positive, parts);
          atom(binary.right, positive, parts);
          return;
        }
      }
      if (this.canHoist(node, operation, 'guard')) parts.push({ node, positive });
      else if (!this.isQueryData(node)) unsure = true;
    };
    const guard = (expression: Ast.Node, positive: boolean) => {
      const parts: { node: Ast.Node; positive: boolean }[] = [];
      atom(expression, positive, parts);
      groups.push(parts);
    };
    let child = site;
    let node = site.parent;
    for (; node && !same(node, meta.boundary) && !same(node, meta.pages?.page) && !same(node, meta.pages?.next); child = node, node = node.parent) {
      if (this.isFunctionBoundary(node) && !this.isArrayCallback(node)) return { when: undefined, unsure: true, unmodeled: true };
      if (node.kind === k.IfStatement) {
        const statement = node as Ast.IfStatement;
        if (same(child, statement.thenStatement)) guard(statement.expression, true);
        else if (same(child, statement.elseStatement)) guard(statement.expression, false);
      } else if (node.kind === k.ConditionalExpression) {
        const conditional = node as Ast.ConditionalExpression;
        if (same(child, conditional.whenTrue)) guard(conditional.condition, true);
        else if (same(child, conditional.whenFalse)) guard(conditional.condition, false);
      } else if (node.kind === k.BinaryExpression) {
        const binary = node as Ast.BinaryExpression;
        if (same(child, binary.right)) {
          if (binary.operatorToken.kind === k.AmpersandAmpersandToken) guard(binary.left, true);
          else if (binary.operatorToken.kind === k.BarBarToken) guard(binary.left, false);
          else if (binary.operatorToken.kind === k.QuestionQuestionToken) {
            const left = this.skipOuter(binary.left);
            if (this.canHoist(left, operation, 'guard')) groups.push([{ node: left, positive: true, nullish: true }]);
            else unsure = true;
          }
        }
      } else if (node.kind === k.Block || node.kind === k.SourceFile) {
        // A way out after the query starts is not part of `when`.
        for (const statement of (node as Ast.Block).statements) {
          if (same(statement, child)) break;
          if (statement.end > meta.callStart && this.mayLeave(statement)) unmodeled = true;
          if (statement.end > meta.callStart) before.push(statement);
        }
      } else if (this.isConditionalStatement(node, child)) {
        unmodeled = true;
      }
    }
    if (meta.boundary && !node) unsure = true;
    // Outermost first; what an earlier operand proves present is not made optional later.
    const known = new Set<string>();
    const parts: string[] = [];
    for (const { node: guarded, positive, nullish } of groups.reverse().flat()) {
      const text = this.totalText(guarded, known);
      if (text === undefined) {
        unsure = true;
        continue;
      }
      parts.push(this.guardPart(guarded, text, positive, nullish));
      if (positive && !nullish) for (const ref of this.testedReferences(guarded)) known.add(ref);
    }
    return { when: parts.length ? parts.join(' && ') : undefined, unsure, unmodeled, before };
  }

  /**
   * Source text of a guard evaluated where the query starts, made unable to throw:
   * there it runs before the narrowing the source relies on (an early exit, a `switch`,
   * a type guard), so `p.on` becomes `p?.on`. Wherever the source evaluates the guard
   * without throwing both agree; where the source would not get that far, the read it
   * guards does not happen either. Undefined when it can throw some other way.
   */
  private guardText(expression: Ast.Node): string | undefined {
    return this.totalText(expression);
  }

  /** Whether every name a guard reads holds schema data, which no hoisted value reads. */
  private isQueryData(expression: Ast.Node): boolean {
    const k = this.kind;
    let names = 0;
    let other = false;
    const visit = (node: Ast.Node) => {
      if (other) return;
      if (node.kind === k.Identifier) {
        const parent = node.parent;
        if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, node)) return;
        names++;
        if (!this.resolve(node).targets.length) other = true;
        return;
      }
      if (this.isCallLike(node) || this.isFunctionBoundary(node)) other = true;
      else node.forEachChild(visit);
    };
    visit(expression);
    return names > 0 && !other;
  }

  /**
   * Source text of a value hoisted to where the query starts that does not throw
   * there, though the code passing it may only run behind a guard (`p && <C s={p.s} />`):
   * member accesses on a base that may be nullish by its declared type become
   * optional. Wherever the original does not throw, both evaluate the same. Undefined
   * when the expression can throw in another way (see `throwsOtherwise`), unless
   * `otherwise` says the caller keeps it from running where it would.
   */
  private totalText(expression: Ast.Node, tested: ReadonlySet<string> = new Set(), otherwise = false): string | undefined {
    const k = this.kind;
    if (!otherwise && this.throwsOtherwise(expression)) return undefined;
    const edits: Edit[] = [];
    const known = new Set(tested);
    let throws = false;
    const visit = (node: Ast.Node) => {
      if (node.kind === k.BinaryExpression) {
        const binary = node as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        visit(binary.left);
        // `a && a.b`: the right operand only runs once the left one held.
        const added = operator === k.AmpersandAmpersandToken ? [...this.testedReferences(binary.left)].filter((ref) => !known.has(ref)) : [];
        for (const ref of added) known.add(ref);
        visit(binary.right);
        for (const ref of added) known.delete(ref);
        return;
      }
      node.forEachChild(visit);
      if (node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) return;
      const access = node as Ast.PropertyAccessExpression;
      const base = access.expression;
      const shortened = edits.some((edit) => edit.start >= base.pos && edit.end <= base.end);
      if (!shortened && (!this.mayBeNullish(base) || known.has(this.referenceText(base)))) return;
      const at = this.tokenAfter(base.end, node.kind === k.PropertyAccessExpression ? '.' : '[');
      if (at === undefined) {
        throws = true;
        return;
      }
      if (access.questionDotToken) return;
      edits.push(node.kind === k.PropertyAccessExpression ? { start: at, end: at, text: '?' } : { start: at, end: at, text: '?.' });
    };
    visit(expression);
    if (throws) return undefined;
    return this.textWithEdits(expression.getStart(this.sourceFile), expression.end, [...edits, ...this.pageParamEdits(expression)]);
  }

  /** References an expression being truthy proves present: `a` and `a.b` in `a && a.b`. */
  private testedReferences(expression: Ast.Node): Set<string> {
    const k = this.kind;
    const out = new Set<string>();
    const visit = (node: Ast.Node) => {
      node = this.skipOuter(node);
      if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.AmpersandAmpersandToken) {
        visit((node as Ast.BinaryExpression).left);
        visit((node as Ast.BinaryExpression).right);
      } else if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression) {
        out.add(this.referenceText(node));
      }
    };
    visit(expression);
    return out;
  }

  /** Position of `char` after `from`, past whitespace and comments only. */
  private tokenAfter(from: number, char: string): number | undefined {
    const text = this.sourceFile.text;
    let at = from;
    while (at < text.length) {
      if (/\s/.test(text[at]!)) at++;
      else if (text.startsWith('//', at)) at = text.indexOf('\n', at) < 0 ? text.length : text.indexOf('\n', at);
      else if (text.startsWith('/*', at)) at = text.indexOf('*/', at) < 0 ? text.length : text.indexOf('*/', at) + 2;
      else if (text.startsWith('?.', at)) return at + 1;
      else return text[at] === char ? at : undefined;
    }
    return undefined;
  }

  /** Whether an expression may be null or undefined by the types it is declared with. */
  private mayBeNullish(expression: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.declaredType(expression);
    if (!type) return true;
    const nullish = TypeFlags.Undefined | TypeFlags.Null | TypeFlags.Void | TypeFlags.Any | TypeFlags.Unknown;
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    return members.some((member) => !!(member.flags & (nullish | TypeFlags.TypeParameter)));
  }

  /** The type an expression has before narrowing: guards do not hold where the query starts. */
  private declaredType(expression: Ast.Node): Sync.Type | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind === k.Identifier) {
      const symbol = this.symbolAt(node);
      return symbol && this.checker.getTypeOfSymbol(symbol);
    }
    if (node.kind === k.PropertyAccessExpression) {
      const access = node as Ast.PropertyAccessExpression;
      const base = this.declaredType(access.expression);
      return base && this.checker.getTypeOfPropertyOfType(this.checker.getNonNullableType(base), access.name.text);
    }
    if (node.kind === k.ElementAccessExpression) return undefined;
    return this.typeAt(node);
  }

  /** Classifies what a caller passes for one slot, in the caller's own root. */
  private classifyPassed(
    expression: Ast.Node,
    root: RootIR,
    timely: boolean,
    context?: { when: string | undefined; unsure: boolean; unmodeled: boolean; before?: Ast.Node[] },
  ): PassedValue | undefined {
    const node = this.skipOuter(expression);
    const literal = this.literalOf(node);
    if (literal) return literal.value === undefined ? undefined : { kind: 'literal', value: literal.value };
    if (root.kind === 'operation') {
      // Before `canHoist`, which rules out reassigned bindings too but says less.
      if (this.reassignedBinding(node) || this.writtenAfter(node, this.operationMeta.get(root)!, 'argument')) return this.unknownPassed('written', node);
      if (!this.canHoist(node, root)) return this.unknownPassed('late', node);
      // A value that can throw other than on a missing object only runs where its guards hold.
      const otherwise = this.throwsOtherwise(node);
      const total = this.totalText(node, new Set(), true);
      if (total === undefined || (otherwise && (!context || context.unsure || context.unmodeled || this.throwingCallIn(context.before ?? [])))) {
        return this.unknownPassed('throws', node);
      }
      const expr = otherwise && context?.when ? `${context.when} ? ${/^[\w$.?]+$/.test(total) ? total : `(${total})`} : undefined` : total;
      const text = this.text(node);
      const plain = this.hoistText(node);
      const hint = /^[\w$.]+$/.test(text) ? text.split('.').pop() : undefined;
      let when = context?.when;
      // A value that may be missing where the query starts although no guard on the way
      // says so was narrowed by something else (an early exit): it is only used where
      // it is there.
      if (when === undefined && !context?.unsure && (expr !== plain || this.mayBeNullish(node))) {
        when = `${/^[\w$.?]+$/.test(expr) ? expr : `(${expr})`} != null`;
      }
      return { kind: 'hoist', expr, hint, timely, when, unsure: context?.unsure ?? false };
    }
    const fn = this.fragmentFns.get(root);
    const param = fn && this.slotOf(node, fn);
    if (!param) {
      // Read from a live query: what it reads is computed where the live query runs.
      const live = this.liveReaders.get(root as FragmentIR);
      if (live) return { ...this.unknownPassed('local', node), live } as PassedValue;
      // Read from what a definition returns: its query starts with the definition's argument and nothing else.
      const definition = this.definitionConsumers.has(root) ? this.consumers.get(root) : undefined;
      if (definition !== undefined) return { ...this.unknownPassed('definition', node), definition };
      // Computed from this function's own props (`n={count + 1}`): computed again by whoever spreads it.
      const over = fn ? this.computedOver(fn, node) : undefined;
      if (over && 'computed' in over) return { kind: 'computed', computed: over.computed, timely };
      return this.unknownPassed('local', node);
    }
    const slot: ArgSlot = { index: param.index, path: param.path };
    return { kind: 'slot', slot, label: this.slotLabel(param), defaults: this.defaultsOf(node, param), timely };
  }

  /**
   * What a call passes for each parameter slot of the callee that is not schema data,
   * classified in the root the spread lands in. Linking matches these against the
   * arguments the callee's fragments turn out to have.
   */
  private passedValues(node: CallLike, entry: Entry, root: RootIR): PassedValues {
    const cacheKey = `${keyOf(node)}@${root.kind}:${root.name}`;
    const cached = this.passedCache.get(cacheKey);
    if (cached) return cached;
    const k = this.kind;
    const values = new Map<string, PassedValue>();
    const literal = new Set<number>();
    const open = new Set<number>();
    let restFrom: number | undefined;
    const timely = this.isTimely(node, root);
    const context = root.kind === 'operation' ? this.hoistContext(node, root) : undefined;
    const isSchemaSlot = (index: number, name?: string) =>
      entry.slots.some((slot) =>
        slot.index === index && (name === undefined ? !slot.path.length : slot.path.length === 1 && slot.path[0] === name));

    // Properties of an object: JSX attributes or an object literal argument, in order,
    // the later winning as in JavaScript. A spread, or a computed key the compiler
    // cannot name, may override any property before it and supply any not listed.
    const properties = (index: number, list: readonly Ast.Node[], read: (property: Ast.Node) => PropertyEntry | undefined) => {
      literal.add(index);
      const entries = list.map(read);
      this.prefetchTypes(entries.flatMap((entry) => (entry?.kind === 'property' && entry.value ? [this.skipOuter(entry.value)] : [])));
      // Names listed so far, and where: a later override is reported at the property.
      const listed = new Map<string, Ast.Node>();
      entries.forEach((entry, position) => {
        if (!entry) return;
        const node = list[position]!;
        if (entry.kind === 'spread') {
          open.add(index);
          const reason = node.kind === k.SpreadAssignment || node.kind === k.JsxSpreadAttribute ? 'spread' : 'computed';
          for (const [name, at] of listed) {
            // Points at the property overridden; a computed key's message quotes the key.
            const unknown = this.unknownPassed(reason, at) as Extract<PassedValue, { kind: 'unknown' }>;
            values.set(passedValueKey(index, name), reason === 'computed' ? { ...unknown, text: this.text(node) } : unknown);
          }
          return;
        }
        const names = entry.kind === 'property' ? [entry.name] : entry.names;
        for (const name of names) {
          if (isSchemaSlot(index, name)) continue;
          listed.set(name, node);
          const key = passedValueKey(index, name);
          if (entry.kind === 'computed') values.set(key, this.unknownPassed('computed', node));
          else if (!entry.value) values.set(key, { kind: 'literal', value: true });
          else {
            const value = this.classifyPassed(entry.value, root, timely, context);
            if (value) values.set(key, value);
            else values.delete(key);
          }
        }
      });
    };

    if (!this.isCallLike(node)) {
      properties(0, node.attributes.properties, (attribute) => {
        if (attribute.kind === k.JsxSpreadAttribute) return { kind: 'spread' };
        if (attribute.kind !== k.JsxAttribute) return undefined;
        const { name, initializer } = attribute as Ast.JsxAttribute;
        if (name.kind !== k.Identifier || (name as Ast.Identifier).text === 'key') return undefined;
        const text = (name as Ast.Identifier).text;
        if (initializer && initializer.kind === k.JsxExpression) {
          const expression = (initializer as Ast.JsxExpression).expression;
          return expression ? { kind: 'property', name: text, value: expression } : undefined;
        }
        // A bare attribute is `true`; `attr="text"` is a string literal.
        return { kind: 'property', name: text, value: initializer };
      });
      // Children are a prop too, but not one the compiler can see as a value.
      const element = node.parent as Ast.JsxElement;
      if (node.kind === k.JsxOpeningElement && element.children.length && !isSchemaSlot(0, 'children')) {
        values.set(passedValueKey(0, 'children'), this.unknownPassed('local', element));
      }
    } else {
      const args = node.arguments ?? [];
      this.prefetchTypes(args.map((arg) => this.skipOuter(arg)));
      for (let index = 0; index < args.length; index++) {
        const arg = args[index]!;
        if (arg.kind === k.SpreadElement) {
          restFrom = index;
          break;
        }
        if (isSchemaSlot(index)) continue;
        const value = this.classifyPassed(arg, root, timely, context);
        if (value) values.set(passedValueKey(index), value);
        const object = this.skipOuter(arg);
        if (object.kind !== k.ObjectLiteralExpression) continue;
        properties(index, (object as Ast.ObjectLiteralExpression).properties, (property) => {
          if (property.kind === k.SpreadAssignment) return { kind: 'spread' };
          const key = (property as Ast.PropertyAssignment).name;
          let name = this.nameOfProperty(key);
          if (name === undefined && key && key.kind === k.ComputedPropertyName) {
            const names = this.computedNames((key as Ast.ComputedPropertyName).expression);
            if (!names) return { kind: 'spread' };
            if (names.length !== 1) return { kind: 'computed', names };
            name = names[0]!;
          }
          if (name === undefined) return { kind: 'spread' };
          if (property.kind === k.PropertyAssignment) return { kind: 'property', name, value: (property as Ast.PropertyAssignment).initializer };
          if (property.kind === k.ShorthandPropertyAssignment) {
            return { kind: 'property', name, value: (property as Ast.ShorthandPropertyAssignment).name };
          }
          return { kind: 'property', name, value: property }; // a method or accessor: never a literal, so unknown
        });
      }
    }

    const passed: PassedValues = { values, literal, open, restFrom };
    this.passedCache.set(cacheKey, passed);
    return passed;
  }

  /**
   * The property names a computed key can evaluate to, from its type: one for a
   * literal (`['n']`), several for a union of literals; undefined when it can be any.
   */
  private computedNames(expression: Ast.Node): string[] | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(this.skipOuter(expression));
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const names: string[] = [];
    for (const member of members) {
      if (member.flags & TypeFlags.StringLiteral) names.push((member as Sync.StringLiteralType).value);
      else if (member.flags & TypeFlags.NumberLiteral) names.push(String((member as Sync.NumberLiteralType).value));
      else return undefined;
    }
    return names.length ? names : undefined;
  }

  // ---------------------------------------------------------------------------
  // Arguments
  // ---------------------------------------------------------------------------

  /** A value the checker knows exactly (`const PAGE = 5`) is as good as a literal. */
  private constantValue(expression: Ast.Node, type: GraphQLInputType): ArgValue | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const nullable = getNullableType(type) as GraphQLInputType;
    if (isListType(nullable) || isInputObjectType(nullable)) return undefined;
    const known = this.typeAt(expression);
    if (known.flags & TypeFlags.NumberLiteral) return constant(String((known as Sync.NumberLiteralType).value));
    if (known.flags & TypeFlags.StringLiteral) {
      const value = (known as Sync.StringLiteralType).value;
      return constant(isEnumType(nullable) ? value : JSON.stringify(value));
    }
    return undefined;
  }

  /**
   * Arithmetic and string concatenation over literals and constants (`PAGE + 1`,
   * `` `%${PREFIX}%` ``), printed as the literal it always evaluates to. Undefined when it
   * is anything else, or when the result is not a value of the argument's type: then it
   * stays a variable, which gets the same value at runtime.
   */
  private foldedValue(expression: Ast.Node, type: GraphQLInputType): ArgValue | undefined {
    const nullable = getNullableType(type) as GraphQLInputType;
    if (!isScalarType(nullable) && !isEnumType(nullable)) return undefined;
    const value = this.fold(expression, 0);
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return undefined;
      const scalar = nullable.name;
      if (scalar === 'Float' || scalar === 'ID' || (scalar === 'Int' && Number.isInteger(value) && Math.abs(value) < 2 ** 31)) {
        return constant(String(value));
      }
      return undefined;
    }
    if (typeof value !== 'string') return undefined;
    if (isEnumType(nullable)) return nullable.getValue(value) ? constant(value) : undefined;
    return nullable.name === 'String' || nullable.name === 'ID' ? constant(JSON.stringify(value)) : undefined;
  }

  /** The value of an expression made of literals, constants, `+ - * / %` and templates. */
  private fold(expression: Ast.Node, depth: number): string | number | undefined {
    const k = this.kind;
    if (depth > 16) return undefined;
    const node = this.skipOuter(expression);
    switch (node.kind) {
      case k.NumericLiteral:
        return Number((node as Ast.NumericLiteral).text);
      case k.StringLiteral:
      case k.NoSubstitutionTemplateLiteral:
        return (node as Ast.StringLiteral).text;
      case k.PrefixUnaryExpression: {
        const unary = node as Ast.PrefixUnaryExpression;
        const operand = this.fold(unary.operand, depth + 1);
        if (typeof operand !== 'number') return undefined;
        if (unary.operator === k.MinusToken) return -operand;
        return unary.operator === k.PlusToken ? operand : undefined;
      }
      case k.TemplateExpression: {
        const template = node as Ast.TemplateExpression;
        let text = template.head.text;
        for (const span of template.templateSpans) {
          const part = this.fold(span.expression, depth + 1);
          if (part === undefined) return undefined;
          text += String(part) + span.literal.text;
        }
        return text;
      }
      case k.BinaryExpression: {
        const binary = node as Ast.BinaryExpression;
        const left = this.fold(binary.left, depth + 1);
        const right = left === undefined ? undefined : this.fold(binary.right, depth + 1);
        if (left === undefined || right === undefined) return undefined;
        const operator = binary.operatorToken.kind;
        if (operator === k.PlusToken) return typeof left === 'string' || typeof right === 'string' ? String(left) + String(right) : left + right;
        if (typeof left !== 'number' || typeof right !== 'number') return undefined;
        if (operator === k.MinusToken) return left - right;
        if (operator === k.AsteriskToken) return left * right;
        if (operator === k.SlashToken) return left / right;
        if (operator === k.PercentToken) return left % right;
        return undefined;
      }
      case k.Identifier: {
        // A constant: what its initializer folds to, or the literal type it is declared with.
        const declaration = this.declarationOf(node);
        if (declaration?.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)) {
          const variable = declaration as Ast.VariableDeclaration;
          if (variable.name.kind === k.Identifier && variable.initializer) {
            const folded = this.fold(variable.initializer, depth + 1);
            if (folded !== undefined) return folded;
          }
        }
        const { TypeFlags } = this.host.backend.sync;
        const known = this.typeAt(node);
        if (known.flags & TypeFlags.NumberLiteral) return (known as Sync.NumberLiteralType).value;
        if (known.flags & TypeFlags.StringLiteral) return (known as Sync.StringLiteralType).value;
        return undefined;
      }
    }
    return undefined;
  }

  private dynamicValue(expression: Ast.Node, type: GraphQLInputType, path: readonly string[], root: RootIR, member?: string): ArgValue | undefined {
    const hint = path[path.length - 1]!;
    // A nested feed's page parameter where page one is read: its default, written into the parent's document.
    const page = this.pageDefault(expression, root);
    if (page !== undefined) {
      const printed = page ? literalToValue(page.value, type) : undefined;
      if (printed?.kind === 'constant') this.recordArgument(expression, root, path, { literal: printed.text });
      return printed;
    }
    // Inlining drops the expression, so only one that cannot have effects (`next()` typed 'fixed' can).
    // (A member of an arguments object, `member`, is a variable read from it: see `argumentsOfObject`.)
    const constant = member !== undefined ? undefined : (this.isEffectFree(expression) ? this.constantValue(expression, type) : undefined) ?? this.foldedValue(expression, type);
    if (constant !== undefined) {
      if (constant.kind === 'constant') this.recordArgument(expression, root, path, { literal: constant.text });
      return constant;
    }
    if (root.kind !== 'operation') {
      const hook = this.consumers.get(root);
      // A value every operation computes for itself needs no argument: see `ambientOf`.
      const ambient = member === undefined ? this.ambientOf(expression) : undefined;
      if (ambient && 'fail' in ambient) {
        this.report('error', codes.ambientContext, ambient.fail.node, ambient.fail.message);
        return undefined;
      }
      if (ambient) {
        if (hook !== undefined && this.definitionConsumers.has(root) && ambient.contexts.length) {
          this.ambientContextOutside(expression, ambient, hook);
          return undefined;
        }
        if (this.ambientWritten(expression, root)) return undefined;
        const name = this.ambientArgument(root, ambient, expression, String(type), this.variableHint(expression, path));
        this.recordAmbientArgument(expression, root, path, name);
        return { kind: 'variable', name };
      }
      const context = this.contextReaders.get(root);
      if (context !== undefined) {
        this.report('error', codes.dynamicInFragment, expression,
          `"${this.text(expression)}" is not a constant, and the fields read from ${context} are added to the query of every provider ` +
          'of it, which starts before this value is known. Read the field where the provided data comes from and put the result in ' +
          'the context\'s value, or use a value every query can compute for itself: a module-level const, a module-level signal\'s ' +
          'value, useContext() of a module-level context.');
        return undefined;
      }
      if (hook !== undefined && this.definitionConsumers.has(root)) {
        this.report('error', codes.dynamicInFragment, expression,
          `"${this.text(expression)}" is not a constant, and the definition "${hook}" starts its query before it is known: reads of ` +
          'what a definition returns take constant arguments only. Make the value part of the definition\'s argument, ' +
          `(query, arg) => ..., read the field with it there, and pass it where the definition runs: startQuery(${hook}, arg).`);
        return undefined;
      }
      if (hook !== undefined) {
        this.report('error', codes.dynamicInFragment, expression,
          `"${this.text(expression)}" is not a constant, and "${hook}" starts the query this data comes from before it is known. ` +
          `Move the argument into "${hook}" (read the field there, with the value passed to it as a parameter) and return the result. ` +
          'A value every query can compute for itself is fine here: a module-level const, a module-level signal\'s value, useContext() of a module-level context.');
        return undefined;
      }
      const fn = this.fragmentFns.get(root);
      const param = fn && this.slotOf(expression, fn);
      if (param) return this.valueArgument(root, member === undefined ? param : { ...param, path: [...param.path, member] }, expression, type);
      const owner = (fn && this.functionName(fn)) ?? 'this function';
      const reference = this.skipOuter(expression);
      const around = this.nestedPageAround(expression);
      // Schema data from outside the page function is NOGQL1170, reported once by checkNested.
      if (around && this.foreignDataIn(expression, around).length) return undefined;
      if (around) {
        this.report('error', codes.nestedCapture, expression,
          `"${this.text(expression)}" is not something the parent can supply, and the first page of this list is part of the parent's ` +
          `query: values the page function captures are what a fragment argument may be, props of ${owner}, literals, or values every ` +
          `query computes for itself. A list filtered by local state is its own query: ${START_PAGES}((query, after = null) => …).`);
        return undefined;
      }
      if (fn && (reference.kind === this.kind.Identifier || reference.kind === this.kind.PropertyAccessExpression) &&
          same(this.resolve(reference).param?.fn, fn)) {
        this.report('error', codes.dynamicInFragment, expression,
          `"${this.text(expression)}" is a parameter of ${owner}, but ${owner} assigns to it or changes it through an alias, so it may not ` +
          'hold what the caller passed when the query starts. Read the parameter without changing it, or compute the value in the parent and pass it in.');
        return undefined;
      }
      const values = 'A value every query can compute for itself needs no prop: a module-level const, a module-level signal ' +
        '(currency.value), useContext(Ctx) of a module-level context, and operators over them, without other calls.';
      // Computed from props (`n * 2`): a fragment argument each spread computes.
      const computed = fn && member === undefined ? this.computedArgument(root, fn, expression, type, path) : undefined;
      if (computed && 'kind' in computed) return computed;
      if (computed) {
        const part = this.text(computed.fail);
        const isProp = !!fn && !!this.slotOf(computed.fail, fn);
        const failed = this.skipOuter(computed.fail);
        const call = failed.kind === this.kind.CallExpression || failed.kind === this.kind.NewExpression
          ? `the call ${this.text((failed as Ast.CallExpression).expression)}()` : undefined;
        const why = computed.ambient
          ? `"${part}", a value every query computes for itself: a field argument in a fragment is computed from props and literals, or ` +
            `from such values, not from both. Pass "${part}" in as a prop of ${owner} too, or compute the value in the parent and pass the result as a prop.`
          : `${isProp ? `"${part}", a prop holding an object or with a default that is not a literal` : call ?? `"${part}"`}, which the query cannot ` +
            'compute where the fragment is spread: a value computed from props may use primitive props (with literal defaults, if any), ' +
            'literals, constants, and the operators that run no code of the program (arithmetic, comparison, logical, ?:, ??, template ' +
            `literals), not calls, locals or other values. Compute the value in the parent and pass the result as a prop of ${owner}.`;
        this.report('error', codes.dynamicInFragment, computed.fail,
          `"${this.text(expression)}" computes a value from the prop "${computed.prop}" of ${owner} with ${why}`);
        return undefined;
      }
      // Which part is the problem: something other than a prop (a local, a call).
      const leaf = this.unknownLeaf(expression, fn);
      const part = leaf && !same(this.skipOuter(leaf.node), this.skipOuter(expression)) ? `"${this.text(leaf.node)}" in ` : '';
      this.report('error', codes.dynamicInFragment, leaf && part ? leaf.node : expression,
        `${part}"${this.text(expression)}" is neither a constant nor a parameter of ${owner}, so the query cannot know it when it starts. ` +
        `Pass it in as a prop (a parameter of ${owner}), or compute it in the parent and pass the result. ${values}`);
      return undefined;
    }
    // A context read of the component's own, after the query starts (`const settings = useContext(Ctx)`): read again where it starts.
    const ownContext = !this.canHoist(expression, root) ? this.ownContextValue(expression, root) : undefined;
    if (ownContext) {
      const name = this.addAmbientVariable(root, ownContext, expression, String(type), this.variableHint(expression, path));
      this.recordArgument(expression, root, path, { variable: name });
      return { kind: 'variable', name };
    }
    if (!this.canHoist(expression, root)) {
      const written = this.writtenAfter(expression, this.operationMeta.get(root)!, 'argument');
      const imported = this.importedLet(expression);
      const change = imported
        ? ` "${imported}" is a \`let\` its module can change at any time. Export it as a const, or read it into a const before the query starts.`
        : written && ` ${this.describeStale(written)}`;
      // A write that makes the value stale is what to change: the error is there, and the argument is related.
      const stale = !imported && written ? written.site.at : undefined;
      const at = stale ?? expression;
      const extra = stale && {
        related: [this.host.locate(this.file, expression.getStart(this.sourceFile), expression.end, `the argument "${this.text(expression)}" it makes stale`)],
      };
      const pages = this.operationMeta.get(root)!.pages;
      // A call is never moved to where the query starts, whatever it calls: that is the
      // reason to give, not what its callee is bound to.
      const call = root.operation === 'query' ? this.firstCall(expression) : undefined;
      if (root.operation !== 'query') this.notKnownWhenSent(expression, root, change, at, extra);
      else if (call) this.callNotHoisted(expression, call, hint, !!pages);
      else if (pages?.kind === 'definition') this.definitionReads(expression, pages);
      else if (pages?.kind === 'adhoc') {
        this.report('error', codes.notHoistable, expression,
          `"${this.text(expression)}" must be known when api.query() is called: use values from around the call, and property reads ` +
          'of them, without calling functions or declaring variables in the function it is given.');
      } else if (pages) {
        const param = pages.param ? `the page parameter ("${this.text(pages.param.name)}"), ` : '';
        this.report('error', codes.notHoistable, at,
          `"${this.text(expression)}" must be known when a page is requested, before the page function runs: use ${param}values ` +
          `declared before ${START_PAGES}(), and property reads of them, without calling functions or declaring variables in the ` +
          `page function.${change ?? ''}`, extra);
      } else {
        const reassigned = this.reassignedBinding(expression);
        this.report('error', codes.notHoistable, reassigned ? expression : at,
          `"${this.text(expression)}" must be known when ${START_QUERY}() runs: use values declared before the query starts, without calling functions` +
          (reassigned
            ? `, and bindings that are never assigned again ("${reassigned.text}" is; declare it with const, or compute the final value before ${START_QUERY}()).`
            : change ? `.${change}` : '.'), reassigned ? undefined : extra);
      }
      return undefined;
    }
    const whole = this.hoistedText(expression, root, true);
    if (!whole) return undefined;
    const hoisted = member === undefined ? whole : { ...whole, text: `${/^[\w$.]+$/.test(whole.text) ? whole.text : `(${whole.text})`}.${member}` };
    const named = member ?? this.variableHint(expression, path);
    if (!hoisted.guarded || !isNonNullType(type)) {
      const name = this.addVariable(root, named, String(type), hoisted.text, expression);
      this.recordArgument(expression, root, path, { variable: name });
      return { kind: 'variable', name };
    }
    // When the guard does not hold the value is undefined and nothing reads the field,
    // but a required variable must still be given: it falls back to a placeholder.
    const value = placeholderFor(type);
    const printed = value === undefined ? undefined : literalToValue(value, type);
    const placeholder = printed?.kind === 'constant' ? printed.text : undefined;
    if (placeholder === undefined) {
      this.report('error', codes.guardNotHoistable, expression,
        `"${this.text(expression)}" is only known when its guard holds, and ${String(type)} has no value to send otherwise. ` +
        'Move the read into a child component that receives the value as a prop.');
      return undefined;
    }
    // `null` would be sent as is (and rejected); `undefined` leaves the variable out.
    const text = `${/^[\w$.]+$/.test(hoisted.text) ? hoisted.text : `(${hoisted.text})`} ?? undefined`;
    const name = this.addVariable(root, named, String(type.ofType), text, expression, placeholder);
    this.recordArgument(expression, root, path, { variable: name });
    return { kind: 'variable', name };
  }

  /**
   * The name of the variable an argument value becomes: that of the expression when it
   * is a plain name or member (`continent`, `props.continent`, a signal's `.value`),
   * else the path of input fields it is written at (`filter_continent_eq`).
   */
  private variableHint(expression: Ast.Node, path: readonly string[]): string {
    return this.nameOfValue(expression) ?? path.join('_');
  }

  private recordArgument(expression: Ast.Node, root: RootIR, path: readonly string[], value: { literal: string } | { variable: string }): void {
    const node = this.skipOuter(expression);
    const start = node.getStart(this.sourceFile), end = node.end;
    if (this.argumentSites.some((site) => site.start === start && site.end === end && site.root.name === root.name)) return;
    const site: ArgumentSite = { start, end, root: { kind: root.kind, name: root.name }, argument: path.join('.') };
    if ('literal' in value) site.literal = value.literal;
    else {
      const variable = (root as OperationIR).variables.find((candidate) => candidate.name === value.variable)!;
      site.variable = { name: variable.name, type: variable.type, expr: variable.expr };
    }
    this.argumentSites.push(site);
  }

  /** `nogql why` on an ambient value: the fragment's variable, and where every operation computes it. */
  private recordAmbientArgument(expression: Ast.Node, root: FragmentIR, path: readonly string[], name: string): void {
    const node = this.skipOuter(expression);
    const start = node.getStart(this.sourceFile), end = node.end;
    if (this.argumentSites.some((site) => site.start === start && site.end === end && site.root.name === root.name)) return;
    const value = root.ambient!.find((each) => each.name === name)!;
    this.argumentSites.push({ start, end, root: { kind: root.kind, name: root.name }, argument: path.join('.'), ambient: { name, type: value.type, expr: value.expr } });
  }

  /** The argument expressions within a range, innermost first. */
  argumentsIn(start: number, end: number): ArgumentSite[] {
    return this.argumentSites.filter((site) => site.start <= end && site.end >= start).sort((a, b) => a.end - a.start - (b.end - b.start));
  }

  /** The name a plain name or member reads (`continent`, `props.continent`, `shown.value`). */
  private nameOfValue(expression: Ast.Node): string | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    const signal = this.signalRead(node);
    if (signal) return this.nameOfValue(signal);
    if (node.kind === k.Identifier) return (node as Ast.Identifier).text;
    if (node.kind === k.PropertyAccessExpression) {
      const name = (node as Ast.PropertyAccessExpression).name;
      return name.kind === k.Identifier ? (name as Ast.Identifier).text : undefined;
    }
    return undefined;
  }

  /** NOGQL1092: a definition reads `expression`, which is neither its argument nor a module constant. */
  /**
   * A member of a module-level `const` of the project (`page.limit`, `SIZES['large']`), not
   * a signal's value: the same object wherever it is read, like the const itself.
   */
  private moduleConstMember(node: Ast.Node): boolean {
    const k = this.kind;
    let current = this.skipOuter(node);
    while (current.kind === k.PropertyAccessExpression || current.kind === k.ElementAccessExpression) {
      if (current.kind === k.PropertyAccessExpression) {
        if (this.isSignalMember((current as Ast.PropertyAccessExpression).name)) return false;
      } else if (this.literalKey((current as Ast.ElementAccessExpression).argumentExpression) === undefined) return false;
      current = this.skipOuter((current as Ast.PropertyAccessExpression).expression);
    }
    if (current.kind !== k.Identifier) return false;
    const declaration = this.declarationOf(current);
    if (declaration?.kind !== k.VariableDeclaration || isExternalPath(declaration.getSourceFile().fileName)) return false;
    const variable = declaration as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier || !this.isConstName(variable.name) || !this.isModuleLevel(variable)) return false;
    // One its module writes to is a store: it may hold something else when the definition runs again.
    if (variable.getSourceFile().fileName !== this.file) return true;
    const root = keyOf(variable);
    return !this.fieldSitesIn(this.sourceFile).sites.some((site) => !site.binding && this.sitePlace(site)?.root === root);
  }

  private definitionReads(expression: Ast.Node, pages: PagesMeta): void {
    const foreign = this.foreignName(expression, pages);
    const named = foreign && this.text(foreign);
    const arg = pages.param ? `its argument ("${this.text(pages.param.name)}")` : 'an argument';
    // A signal's value is named after the signal (`limit.value`: `limit`).
    const signal = this.signalRead(expression) ? expression : foreign && this.signalRead(foreign) ? foreign : undefined;
    const key = (signal && this.nameOfValue(signal)) || (/[A-Za-z_$][\w$]*$/.exec(named ?? '')?.[0] ?? 'value');
    this.report('error', codes.definitionReads, expression,
      `"${this.text(expression)}" must be known when the definition "${pages.name ?? DEFINE_QUERY}" runs, from ${arg} and module constants alone` +
      (named ? `, and "${named}" is neither` : '') + '. A definition runs outside components, so state, signals and stores are not ' +
      `there to read: pass the value as the argument, (query, { ${key} }) => ..., and give it where the ` +
      `definition is run: startQuery(definition, { ${key} }), api.preload(definition, { ${key} }). Without function calls.`);
  }

  /**
   * An ambient value used in a fragment's field arguments or guards: a variable of the
   * fragment that each operation including it binds to one of its own (see `link.ts`).
   */
  /**
   * An argument of the query a component starts that reads a context of its own after
   * the start (through a `const`, say): a value every query computes for itself, so it is
   * computed again where the query starts, like a fragment's. Not for pages, whose later
   * pages are requested outside rendering, nor when something writes it after the start.
   */
  private ownContextValue(expression: Ast.Node, root: OperationIR): AmbientValueRead | undefined {
    const meta = this.operationMeta.get(root)!;
    if (root.operation !== 'query' || meta.pages) return undefined;
    const read = this.ambientOf(expression);
    if (!read || 'fail' in read || !read.contexts.length) return undefined;
    return this.writtenAfter(expression, meta, 'argument') ? undefined : read;
  }

  /** An operation variable computed from an ambient value (see `ambientVariables`). */
  private addAmbientVariable(operation: OperationIR, read: AmbientValueRead, expression: Ast.Node, type: string, hint: string): string {
    const key = ambientKey({ template: read.template, bindings: read.bindings, type });
    const existing = operation.variables.find((variable) => variable.ambient && ambientKey({ ...variable.ambient, type: variable.type }) === key);
    if (existing) return existing.name;
    const base = graphqlName(hint);
    let name = base;
    for (let suffix = 2; operation.variables.some((variable) => variable.name === name); suffix++) name = `${base}_${suffix}`;
    const node = this.skipOuter(expression);
    const { template, bindings, contexts, contextKeys } = read;
    const variable: VariableDef = {
      name, type, expr: this.text(expression),
      ambient: { template, bindings, contexts, contextKeys, file: this.file, start: node.getStart(this.sourceFile), end: node.end },
    };
    operation.variables.push(variable);
    this.variableNodes.set(variable, expression);
    return name;
  }

  /**
   * NOGQL1004 at a write, in the function a fragment belongs to, that runs while it
   * renders and before an ambient value of it is read (`CFG.size = 64; user.avatar({ size:
   * CFG.size })`): every query including the fragment computes the value where it
   * starts, before this function runs, so it would send the value from before the write.
   * Writes in event handlers and effects run after rendering, and are not counted.
   */
  private ambientWritten(expression: Ast.Node, root: FragmentIR): boolean {
    const fn = this.fragmentFns.get(root);
    const boundary = fn && within(expression, fn) ? fn : this.functionOf(expression);
    if (!boundary) return false;
    const meta: OperationMeta = { call: expression as Ast.CallExpression, callStart: boundary.pos, boundary, render: true };
    const written = this.writtenAfter(expression, meta, 'argument');
    if (!written) return false;
    const owner = (fn && this.functionName(fn)) ?? 'this component';
    this.report('error', codes.notHoistable, written.site.at,
      `"${this.text(expression)}" is computed where each query including ${owner} starts, before ${owner} renders, but ` +
      `${this.describeStale(written)}`,
      { related: [this.host.locate(this.file, expression.getStart(this.sourceFile), expression.end, `the read of "${this.text(expression)}" it makes stale`)] });
    return true;
  }

  private ambientArgument(root: FragmentIR, read: AmbientValueRead, expression: Ast.Node, type: string, hint: string, expr = this.text(expression), guard = false): string {
    const ambient = (root.ambient ??= []);
    const key = ambientKey({ template: read.template, bindings: read.bindings, type });
    const existing = ambient.find((value) => ambientKey(value) === key);
    if (existing) return existing.name;
    const base = `ambient_${graphqlName(hint)}`;
    let name = base;
    for (let suffix = 2; ambient.some((value) => value.name === name); suffix++) name = `${base}_${suffix}`;
    const node = this.skipOuter(expression);
    ambient.push({
      name,
      type,
      text: this.text(expression),
      expr,
      hint,
      template: read.template,
      bindings: read.bindings,
      contexts: read.contexts,
      contextKeys: read.contextKeys,
      ...(read.lives.length ? { lives: read.lives } : {}),
      ...(guard ? { guard } : {}),
      file: this.file,
      start: node.getStart(this.sourceFile),
      end: node.end,
      ...this.ambientPlaces(node),
    });
    return name;
  }

  /** The module-level values an ambient value reads (see `AmbientValue.places`). */
  private ambientPlaces(expression: Ast.Node): { places?: readonly AmbientPlace[] } {
    const places: AmbientPlace[] = [];
    for (const reference of this.referencesIn(expression)) {
      const place = this.readPlace(reference);
      const binding = place && this.moduleBindingKey(place);
      if (binding) places.push({ binding, path: place.path });
    }
    return places.length ? { places } : {};
  }

  /** The binding a place starts from, when it is a module-level `const` (by `ambientBindingKey`). */
  private moduleBindingKey(place: Place): string | undefined {
    const k = this.kind;
    const declaration = this.rootDeclarations.get(place.root);
    if (declaration?.kind !== k.VariableDeclaration || declaration.parent?.parent?.parent?.kind !== k.SourceFile) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier) return undefined;
    const binding = this.moduleBinding(variable.name as Ast.Identifier, variable);
    return binding && ambientBindingKey(binding);
  }

  /**
   * The writes to module-level values `root`'s function does while it renders, after its
   * query starts (for an operation) and, for a site called right away, before `site`:
   * what a fragment spread there would read of them was computed before (see
   * `SpreadNode.writes`). Writes in event handlers and effects run after rendering.
   */
  private writesBefore(site: Ast.Node, root: RootIR): AmbientWrite[] {
    const meta = root.kind === 'operation' ? this.operationMeta.get(root) : undefined;
    const boundary = meta ? meta.boundary : root.kind === 'fragment' ? this.fragmentFns.get(root) : undefined;
    if (!boundary || !within(site, boundary)) return [];
    const from = meta ? meta.callStart : boundary.pos;
    // An element renders after the function returns: every write while it renders comes before.
    const k = this.kind;
    let element = false;
    for (let node: Ast.Node | undefined = site; node && !same(node, boundary) && !this.isFunctionBoundary(node); node = node.parent) {
      if (node.kind === k.JsxSelfClosingElement || node.kind === k.JsxOpeningElement || node.kind === k.JsxElement) { element = true; break; }
    }
    const out: AmbientWrite[] = [];
    for (const write of this.fieldSitesIn(boundary).sites) {
      if (write.binding || write.assumed || write.later || !within(write.site, boundary) || write.site.pos < from) continue;
      if (meta && within(write.site, meta.call)) continue;
      if (!element && write.site.pos >= site.pos) continue;
      if (this.runsAfterRender(write.at, boundary)) continue;
      const place = this.sitePlace(write);
      const binding = place && this.moduleBindingKey(place);
      if (!binding) continue;
      out.push({
        binding, path: place.path, names: write.names.any || write.names.index ? '*' : [...write.names.names],
        text: this.codeLine(write.at) + (write.inner ? ` (it runs ${write.inner})` : ''),
        start: write.at.getStart(this.sourceFile), end: write.at.end,
      });
    }
    return out;
  }

  /**
   * The context providers a call or JSX element is rendered inside: in the function it is
   * written in (callbacks included), and, where the compiler can see it, in what renders
   * it there: a project function it is handed to (`wrap(element)`), a component it is
   * the children of (`<Layout>{element}</Layout>`), also through a `const` holding it.
   * `<Ctx.Provider value>` and `<Ctx value>` of a module-level context (see
   * `checkProviders` in link.ts).
   */
  private providersAround(site: Ast.Node, depth = 0): ProviderSite[] {
    const k = this.kind;
    const out: ProviderSite[] = [];
    const add = (more: readonly ProviderSite[]) => {
      for (const provider of more) if (!out.some((other) => other.start === provider.start && other.file === provider.file)) out.push(provider);
    };
    const source = site.getSourceFile();
    for (let node = site.parent, child: Ast.Node = site; node; child = node, node = node.parent) {
      if (node.kind === k.FunctionDeclaration || node.kind === k.MethodDeclaration || node.kind === k.SourceFile) break;
      // A function literal is a callback rendered where it is written (`items.map(...)`, a render prop); a `const` holding one is a component.
      if ((node.kind === k.ArrowFunction || node.kind === k.FunctionExpression) && node.parent?.kind === k.VariableDeclaration) break;
      if (depth < 4 && node.kind === k.VariableDeclaration && same((node as Ast.VariableDeclaration).initializer, child)) {
        // Rendered where the `const` holding it is used.
        const name = (node as Ast.VariableDeclaration).name;
        if (name.kind === k.Identifier && this.isConstName(name)) for (const use of this.usesOf(name as Ast.Identifier)) add(this.providersAround(use, depth + 1));
        break;
      }
      if (depth < 4 && node.kind === k.CallExpression) {
        const index = (node as Ast.CallExpression).arguments.findIndex((arg) => same(arg, child));
        if (index >= 0) for (const fn of this.calleeBodies(node as Ast.CallExpression)) add(this.providersOfParameter(fn, index, false, depth + 1));
        continue;
      }
      if (node.kind !== k.JsxElement || same(child, (node as Ast.JsxElement).openingElement) || same(child, (node as Ast.JsxElement).closingElement)) continue;
      const opening = (node as Ast.JsxElement).openingElement;
      const hasValue = opening.attributes.properties.some((attribute) =>
        attribute.kind === k.JsxAttribute && (attribute as Ast.JsxAttribute).name.kind === k.Identifier && ((attribute as Ast.JsxAttribute).name as Ast.Identifier).text === 'value');
      let tag = this.skipOuter(opening.tagName);
      if (!hasValue) {
        // A component it is the children of, which renders them inside a provider.
        const component = depth < 4 && (tag.kind !== k.Identifier || /^[A-Z]/.test((tag as Ast.Identifier).text));
        const fn = component ? this.functionFromExpression(tag) : undefined;
        if (fn) add(this.providersOfParameter(fn, 0, true, depth + 1));
        continue;
      }
      if (tag.kind === k.PropertyAccessExpression && (tag as Ast.PropertyAccessExpression).name.text === 'Provider') tag = (tag as Ast.PropertyAccessExpression).expression;
      const context = this.contextBinding(tag);
      if (context) {
        add([{
          context: ambientBindingKey(context), name: context.local, start: opening.getStart(source), end: opening.end,
          ...(source.fileName !== this.file ? { file: source.fileName } : {}),
        }]);
      }
    }
    return out;
  }

  /** The providers a function renders a parameter inside (its `children`, for a component): see `providersAround`. */
  private providersOfParameter(fn: FnNode, index: number, children: boolean, depth: number): ProviderSite[] {
    const k = this.kind;
    const parameter = fn.parameters[index];
    if (!parameter || !fn.body) return [];
    const sites: Ast.Node[] = [];
    if (children && parameter.name.kind === k.ObjectBindingPattern) {
      for (const element of (parameter.name as Ast.ObjectBindingPattern).elements) {
        const name = element.name;
        if (name?.kind !== k.Identifier) continue;
        const key = element.propertyName ? this.nameOfProperty(element.propertyName) : (name as Ast.Identifier).text;
        if (key === 'children') sites.push(...this.usesOf(name as Ast.Identifier));
      }
    } else if (parameter.name.kind === k.Identifier) {
      for (const use of this.usesOf(parameter.name as Ast.Identifier)) {
        if (!children) sites.push(use);
        else if (use.parent?.kind === k.PropertyAccessExpression && (use.parent as Ast.PropertyAccessExpression).name.text === 'children') sites.push(use.parent);
      }
    }
    const out: ProviderSite[] = [];
    for (const site of sites) for (const provider of this.providersAround(site, depth)) if (!out.some((other) => other.start === provider.start && other.file === provider.file)) out.push(provider);
    return out;
  }

  /** The references to a binding in its module, but its declaration. */
  private usesOf(name: Ast.Identifier): Ast.Node[] {
    const symbol = this.symbolAt(name);
    if (!symbol) return [];
    return this.checker.getReferencesToSymbolInFile(name.getSourceFile().fileName, symbol)
      .map((handle) => handle.resolve())
      .filter((use): use is Ast.Node => !!use && !same(use, name));
  }

  /** NOGQL1138 at analysis: a read of a definition's data whose argument reads a context, which a definition cannot. */
  private ambientContextOutside(expression: Ast.Node, read: AmbientValueRead, definition: string): void {
    this.report('error', codes.ambientContextOutsideRender, expression,
      `"${this.text(expression)}" reads ${read.contexts.join(', ')}, and the definition "${definition}" starts its query outside components, ` +
      'where no context can be read. Make the value part of the definition\'s argument, (query, { value }) => ..., read the field with it ' +
      `there, and pass it where the definition runs: startQuery(${definition}, { value }).`);
  }

  // ---------------------------------------------------------------------------
  // Ambient values: what every operation can compute for itself
  // ---------------------------------------------------------------------------

  /**
   * A value in a fragment (or a read merged into a hook's or definition's query) that
   * every operation including it can compute where its query starts, the same as at the
   * read: a module-level `const`, a read of a module-level signal (`currency.value`,
   * `currency.peek()`), a context read (`useContext(Ctx)`, `use(Ctx)`, with `Ctx` a
   * module-level `const`), member reads of those, `const` locals holding them, and
   * operators over them and literals, without other calls. Undefined when it is anything
   * else; `fail` when it reads a context the compiler cannot name (NOGQL1136).
   */
  ambientOf(expression: Ast.Node): AmbientRead | undefined {
    const key = keyOf(expression);
    if (this.ambientReads.has(key)) return this.ambientReads.get(key);
    const bindings: AmbientBinding[] = [];
    const contexts: string[] = [];
    const contextKeys: string[] = [];
    const lives: AmbientLive[] = [];
    let fail: AmbientFail | undefined;
    const bind = (binding: AmbientBinding, declaration?: Ast.VariableDeclaration): number => {
      const live = declaration && this.liveBehind(declaration);
      if (live && !lives.some((other) => other.name === live.name && other.at === live.fn.pos)) {
        lives.push({ name: live.name, file: live.fn.getSourceFile().fileName, at: live.fn.pos });
      }
      const id = ambientBindingKey(binding);
      const index = bindings.findIndex((other) => ambientBindingKey(other) === id);
      if (index >= 0) return index;
      bindings.push(binding);
      return bindings.length - 1;
    };
    const build = (node: Ast.Node, depth: number): (string | number)[] | undefined => (fail || depth > 32 ? undefined : this.ambientParts(node, depth, bind, (context) => {
      if (!contextKeys.includes(context.key)) {
        contextKeys.push(context.key);
        contexts.push(context.name);
      }
    }, (problem) => void (fail ??= problem), build));
    const parts = build(expression, 0);
    let result: AmbientRead | undefined;
    if (fail) result = { fail };
    // Literals alone are constants, folded before this is asked.
    else if (parts && bindings.length) result = { template: joinParts(parts), bindings, contexts, contextKeys, lives };
    this.ambientReads.set(key, result);
    return result;
  }

  /** The template of one node of an ambient value (see `ambientOf`). */
  private ambientParts(
    node: Ast.Node,
    depth: number,
    bind: (binding: AmbientBinding, declaration?: Ast.VariableDeclaration) => number,
    context: (context: { key: string; name: string }) => void,
    fail: (problem: AmbientFail) => void,
    build: (node: Ast.Node, depth: number) => (string | number)[] | undefined,
  ): (string | number)[] | undefined {
    const k = this.kind;
    const sub = (child: Ast.Node) => build(child, depth + 1);
    const source = (from: Ast.Node) => from.getSourceFile().text.slice(from.getStart(from.getSourceFile()), from.end);
    switch (node.kind) {
      case k.ParenthesizedExpression:
      case k.NonNullExpression:
      case k.AsExpression:
      case k.SatisfiesExpression:
      case k.TypeAssertionExpression: {
        const inner = sub((node as Ast.ParenthesizedExpression).expression);
        return inner && ['(', ...inner, ')'];
      }
      case k.NumericLiteral:
      case k.BigIntLiteral:
      case k.StringLiteral:
      case k.NoSubstitutionTemplateLiteral:
      case k.TrueKeyword:
      case k.FalseKeyword:
      case k.NullKeyword:
        return [source(node)];
      case k.Identifier:
        return this.ambientName(node as Ast.Identifier, depth, bind, build);
      case k.PropertyAccessExpression: {
        const access = node as Ast.PropertyAccessExpression;
        if (access.name.kind !== k.Identifier) return undefined;
        const base = sub(access.expression);
        return base && [...base, access.questionDotToken ? '?.' : '.', (access.name as Ast.Identifier).text];
      }
      case k.ElementAccessExpression: {
        const access = node as Ast.ElementAccessExpression;
        const argument = this.skipOuter(access.argumentExpression);
        // A literal key, or one every query computes too (`CFG[KEY]`, `prices[currency.value]`).
        const key = argument.kind === k.StringLiteral || argument.kind === k.NumericLiteral || argument.kind === k.NoSubstitutionTemplateLiteral
          ? [source(argument)]
          : sub(argument);
        const base = key && sub(access.expression);
        return base && key && [...base, access.questionDotToken ? '?.[' : '[', ...key, ']'];
      }
      case k.CallExpression: {
        const call = node as Ast.CallExpression;
        if (this.signalRead(call)) {
          // Read as `.value` where the query starts: the component starting it subscribes, so a change starts
          // it again with the value this read then peeks (the argument check compares the two).
          const callee = this.skipOuter(call.expression) as Ast.PropertyAccessExpression;
          const base = sub(callee.expression);
          return base && [...base, '.value'];
        }
        const hook = this.contextHook(call);
        if (!hook) return undefined;
        const argument = call.arguments[0]!;
        // A context holding schema data has its providers' value at the read, not the one where a query starts.
        if (this.dataContext(argument)) return undefined;
        const target = this.contextBinding(argument);
        if (!target) {
          fail({
            node: argument,
            message:
              `"${this.text(argument)}" is not a module-level const made with createContext(), so the query cannot read the same context where ` +
              `it starts. Declare it once at the top of a module, export const ${/^[A-Za-z_$][\w$]*$/.test(this.text(argument)) ? this.text(argument) : 'MyContext'} = createContext(...), ` +
              `and read it with ${hook.name}() of that const.`,
          });
          return undefined;
        }
        context({ key: ambientBindingKey(target), name: target.local });
        return [bind(hook.binding), '(', bind(target), ')'];
      }
      case k.PrefixUnaryExpression: {
        const unary = node as Ast.PrefixUnaryExpression;
        if (unary.operator === k.PlusPlusToken || unary.operator === k.MinusMinusToken) return undefined;
        const operand = sub(unary.operand);
        const operator = unary.operator === k.ExclamationToken ? '!' : unary.operator === k.MinusToken ? '-' : unary.operator === k.PlusToken ? '+' : unary.operator === k.TildeToken ? '~' : undefined;
        return operand && operator !== undefined ? [operator, ...operand] : undefined;
      }
      case k.TypeOfExpression: {
        const operand = sub((node as Ast.TypeOfExpression).expression);
        return operand && ['typeof ', ...operand];
      }
      case k.BinaryExpression: {
        const binary = node as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        // Assignments and commas have effects; `in` and `instanceof` can throw.
        if ((operator >= k.FirstAssignment && operator <= k.LastAssignment) || operator === k.CommaToken ||
            operator === k.InKeyword || operator === k.InstanceOfKeyword) return undefined;
        const left = sub(binary.left);
        const right = left && sub(binary.right);
        return left && right && [...left, ` ${source(binary.operatorToken)} `, ...right];
      }
      case k.ConditionalExpression: {
        const conditional = node as Ast.ConditionalExpression;
        const condition = sub(conditional.condition);
        const whenTrue = condition && sub(conditional.whenTrue);
        const whenFalse = whenTrue && sub(conditional.whenFalse);
        return condition && whenTrue && whenFalse && [...condition, ' ? ', ...whenTrue, ' : ', ...whenFalse];
      }
      case k.TemplateExpression: {
        const template = node as Ast.TemplateExpression;
        const file = node.getSourceFile();
        const out: (string | number)[] = [];
        let at = template.getStart(file);
        for (const span of template.templateSpans) {
          out.push(file.text.slice(at, span.expression.getStart(file)));
          const part = sub(span.expression);
          if (!part) return undefined;
          out.push(...part);
          at = span.expression.end;
        }
        out.push(file.text.slice(at, template.end));
        return out;
      }
    }
    return undefined;
  }

  /** A name in an ambient value: a module-level binding, or a `const` local holding an ambient value (inlined). */
  private ambientName(
    name: Ast.Identifier,
    depth: number,
    bind: (binding: AmbientBinding, declaration?: Ast.VariableDeclaration) => number,
    build: (node: Ast.Node, depth: number) => (string | number)[] | undefined,
  ): (string | number)[] | undefined {
    const k = this.kind;
    const declaration = this.declarationOf(name);
    if (!declaration) return name.text === 'undefined' ? ['undefined'] : undefined;
    if (declaration.kind === k.VariableDeclaration) {
      const variable = declaration as Ast.VariableDeclaration;
      if (variable.name.kind !== k.Identifier || !this.isConstName(variable.name)) return undefined;
      if (this.isModuleLevel(variable) || isExternalPath(declaration.getSourceFile().fileName)) {
        const binding = this.moduleBinding(name, variable);
        return binding ? [bind(binding, variable)] : undefined;
      }
      // A local `const` holding an ambient value is that value, wherever it is computed.
      const inner = variable.initializer && build(variable.initializer, depth + 1);
      return inner && ['(', ...inner, ')'];
    }
    if (declaration.kind === k.BindingElement) {
      // `const { currency } = useContext(ShopContext)`: the property of the value.
      const path: string[] = [];
      let element: Ast.Node = declaration;
      while (element.kind === k.BindingElement) {
        const binding = element as Ast.BindingElement;
        const pattern = binding.parent;
        if (pattern.kind !== k.ObjectBindingPattern || binding.dotDotDotToken || binding.initializer) return undefined;
        const property = this.nameOfProperty(binding.propertyName ?? binding.name);
        if (property === undefined) return undefined;
        path.unshift(property);
        element = pattern.parent;
      }
      if (element.kind !== k.VariableDeclaration || !this.isConstName((declaration as Ast.BindingElement).name!)) return undefined;
      const initializer = (element as Ast.VariableDeclaration).initializer;
      const inner = initializer && build(initializer, depth + 1);
      return inner && ['(', ...inner, ')', ...path.map((property) => (/^[A-Za-z_$][\w$]*$/.test(property) ? `.${property}` : `[${JSON.stringify(property)}]`))];
    }
    return undefined;
  }

  /**
   * A module-level `const` as another module imports it: by the module of the project
   * declaring it and the name it exports it under, or by the library module the reader
   * imports it from.
   */
  private moduleBinding(name: Ast.Identifier, variable: Ast.VariableDeclaration): AmbientBinding | undefined {
    const file = variable.getSourceFile().fileName;
    const local = (variable.name as Ast.Identifier).text;
    if (!isExternalPath(file)) return { file, export: this.exportedAs(variable), local };
    const imported = this.importOf(name);
    return imported && { module: imported.module, export: imported.name, local };
  }

  /** The name a module exports a top-level `const` under (`export const`, `export { x as y }`, `export default x`). */
  private exportedAs(variable: Ast.VariableDeclaration): string | undefined {
    const k = this.kind;
    const local = (variable.name as Ast.Identifier).text;
    const statement = variable.parent?.parent;
    if (statement && (statement as Ast.VariableStatement).modifiers?.some((modifier) => modifier.kind === k.ExportKeyword)) return local;
    for (const other of variable.getSourceFile().statements) {
      if (other.kind === k.ExportAssignment) {
        const expression = (other as Ast.ExportAssignment).expression;
        if (expression.kind === k.Identifier && (expression as Ast.Identifier).text === local && !(other as Ast.ExportAssignment).isExportEquals) return 'default';
        continue;
      }
      if (other.kind !== k.ExportDeclaration) continue;
      const declaration = other as Ast.ExportDeclaration;
      if (declaration.moduleSpecifier || declaration.isTypeOnly || declaration.exportClause?.kind !== k.NamedExports) continue;
      for (const element of (declaration.exportClause as Ast.NamedExports).elements) {
        if (element.isTypeOnly) continue;
        const from = (element.propertyName ?? element.name) as Ast.Node;
        if (from.kind === k.Identifier && (from as Ast.Identifier).text === local) return this.nameOfProperty(element.name);
      }
    }
    return undefined;
  }

  /** The library module and exported name an imported name comes from, as this module imports it. */
  private importOf(name: Ast.Node): { module: string; name: string } | undefined {
    const k = this.kind;
    const node = this.skipOuter(name);
    if (node.kind === k.PropertyAccessExpression) {
      // `React.useContext`: a namespace or default import of the library.
      const access = node as Ast.PropertyAccessExpression;
      const base = this.importOf(access.expression);
      return base && base.name === '*' ? { module: base.module, name: access.name.text } : undefined;
    }
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.symbolAt(node)?.declarations[0]?.resolve();
    if (!declaration) return undefined;
    let statement: Ast.Node | undefined = declaration;
    while (statement && statement.kind !== k.ImportDeclaration) statement = statement.parent;
    if (!statement) return undefined;
    const specifier = (statement as Ast.ImportDeclaration).moduleSpecifier;
    if (specifier.kind !== k.StringLiteral) return undefined;
    const module = (specifier as Ast.StringLiteral).text;
    if (declaration.kind === k.ImportSpecifier) {
      const element = declaration as Ast.ImportSpecifier;
      const imported = this.nameOfProperty((element.propertyName ?? element.name) as Ast.Node);
      return imported === undefined ? undefined : { module, name: imported };
    }
    // `import * as React` and `import React`: members are read off the namespace.
    if (declaration.kind === k.NamespaceImport || declaration.kind === k.ImportClause) return { module, name: '*' };
    return undefined;
  }

  /**
   * `useContext(x)` or `use(x)` of React or Preact (a library function, not one of the
   * project): the hook, as the module starting the query calls it.
   */
  private contextHook(call: Ast.CallExpression): { name: string; binding: AmbientBinding } | undefined {
    if (call.arguments.length !== 1 || call.questionDotToken || call.arguments[0]!.kind === this.kind.SpreadElement) return undefined;
    const target = this.calleeTarget(call.expression, 'literal');
    const name = target?.symbol?.name ?? target?.text;
    if (name !== 'useContext' && name !== 'use') return undefined;
    const declarations = target?.symbol?.declarations ?? [];
    if (!declarations.length || !declarations.every((handle) => isExternalPath(handle.path))) return undefined;
    const callee = this.skipOuter(call.expression);
    const imported = this.importOf(callee);
    if (imported) return { name, binding: { module: imported.module, export: imported.name, local: name } };
    // A global declaration (`declare function useContext`): called by its name.
    return callee.kind === this.kind.Identifier && !this.symbolAt(callee)?.declarations.some((handle) => !isExternalPath(handle.path))
      ? { name, binding: { export: undefined, local: (callee as Ast.Identifier).text } }
      : undefined;
  }

  /** The context a hook reads, when it is a module-level `const` made with `createContext()`. */
  private contextBinding(argument: Ast.Node): AmbientBinding | undefined {
    const k = this.kind;
    const node = this.skipOuter(argument);
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (declaration?.kind !== k.VariableDeclaration) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier || !this.isConstName(variable.name)) return undefined;
    if (isExternalPath(variable.getSourceFile().fileName)) return this.moduleBinding(node as Ast.Identifier, variable);
    if (!this.isModuleLevel(variable) || !this.isContextCreation(variable.initializer)) return undefined;
    return this.moduleBinding(node as Ast.Identifier, variable);
  }

  /** `createContext(...)` of React or Preact (`React.createContext`, `createContext<T>()`). */
  private isContextCreation(initializer: Ast.Node | undefined): boolean {
    const node = initializer && this.skipOuter(initializer);
    if (!node || node.kind !== this.kind.CallExpression) return false;
    const target = this.calleeTarget((node as Ast.CallExpression).expression, 'literal');
    const declarations = target?.symbol?.declarations ?? [];
    return (target?.symbol?.name ?? target?.text) === 'createContext' && declarations.length > 0 && declarations.every((handle) => isExternalPath(handle.path));
  }

  // ---------------------------------------------------------------------------
  // Queries as signals: `const todo = api.live(definition, arg)`
  // ---------------------------------------------------------------------------

  /** Whether a declaration may hold a live query, by syntax alone: `const x = <something>.live(...)`. */
  private looksLive(declaration: Ast.Node): declaration is Ast.VariableDeclaration {
    const k = this.kind;
    if (declaration.kind !== k.VariableDeclaration) return false;
    const initializer = (declaration as Ast.VariableDeclaration).initializer;
    const call = initializer && this.skipOuter(initializer);
    if (call?.kind !== k.CallExpression) return false;
    return this.calleeMember(this.skipOuter((call as Ast.CallExpression).expression))?.name === LIVE;
  }

  /**
   * The live query a module-level `const` of this module holds,
   * `export const todo = api.live(todoQuery, selected)`: what every reader of `todo`
   * reads of its data, in any module, is part of the definition's operation.
   */
  liveOf(declaration: Ast.VariableDeclaration): LiveQuery | undefined {
    const key = keyOf(declaration);
    const known = this.lives.get(key);
    if (known !== undefined) return known ?? undefined;
    let found: LiveQuery | undefined;
    if (this.looksLive(declaration) && declaration.name.kind === this.kind.Identifier && this.isConstName(declaration.name) && this.isModuleLevel(declaration)) {
      const use = this.definitionUse(this.skipOuter(declaration.initializer!) as Ast.CallExpression);
      if (use?.kind === 'live' && use.fn) {
        found = { declaration, name: (declaration.name as Ast.Identifier).text, fn: use.fn, definition: this.functionName(use.fn) ?? this.text(use.arg) };
      }
    }
    this.lives.set(key, found ?? null);
    return found;
  }

  /** The live queries of `fn` (a definition's callback) this module declares. */
  livesOf(fn: FnNode): Ast.VariableDeclaration[] {
    const out: Ast.VariableDeclaration[] = [];
    for (const statement of this.sourceFile.statements) {
      if (statement.kind !== this.kind.VariableStatement) continue;
      for (const declaration of (statement as Ast.VariableStatement).declarationList.declarations) {
        if (this.looksLive(declaration) && same(this.liveOf(declaration)?.fn, fn)) out.push(declaration);
      }
    }
    return out;
  }

  /**
   * The live query a module-level `const` holds, or one of its signals through module-level
   * aliases (`export const data = current.data`), wherever it is declared.
   */
  private liveBehind(variable: Ast.VariableDeclaration, depth = 0): LiveQuery | undefined {
    const k = this.kind;
    if (depth > 8 || variable.name.kind !== k.Identifier || !this.isConstName(variable.name) || isExternalPath(variable.getSourceFile().fileName)) return undefined;
    if (this.looksLive(variable)) return variable.getSourceFile().fileName === this.file ? this.liveOf(variable) : this.host.liveOf(variable);
    const initializer = (variable as Ast.VariableDeclaration).initializer;
    let node = initializer && this.skipOuter(initializer);
    while (node?.kind === k.PropertyAccessExpression) node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    if (node?.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    return declaration?.kind === k.VariableDeclaration && this.isModuleLevel(declaration as Ast.VariableDeclaration)
      ? this.liveBehind(declaration as Ast.VariableDeclaration, depth + 1)
      : undefined;
  }

  /** Whether an expression reads a live query (`current.loading.value`), by its name or through a const taken from it. */
  private readsLive(node: Ast.Node, depth: number): boolean {
    const k = this.kind;
    let found = false;
    const visit = (child: Ast.Node): void => {
      if (found) return;
      if (child.kind !== k.Identifier) {
        child.forEachChild(visit);
        return;
      }
      if (!this.isReference(child)) return;
      if (this.liveAt(child)) {
        found = true;
        return;
      }
      if (depth >= 4) return;
      // `const { loading } = current`, `const data = current.data`: the const the name was taken with.
      let declaration = this.declarationOf(child);
      while (declaration && declaration.kind !== k.VariableDeclaration && (declaration.kind === k.BindingElement || declaration.kind === k.ObjectBindingPattern || declaration.kind === k.ArrayBindingPattern)) {
        declaration = declaration.parent;
      }
      const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      if (initializer && this.readsLive(initializer, depth + 1)) found = true;
    };
    visit(node);
    return found;
  }

  /**
   * A module-level `const` of another module that holds a live query or one of its signals,
   * the README's advice for handing it on: `export const data = current.data`,
   * `export const { data, loading } = current`, `export const same = current`.
   */
  private liveAliasAt(node: Ast.Node): { live: LiveQuery; path: readonly string[] } | undefined {
    const declaration = this.declarationOf(node);
    if (!declaration || declaration.getSourceFile().fileName === this.file || this.looksLive(declaration)) return undefined;
    return this.liveAlias(declaration, 0);
  }

  /** The live query a module-level alias holds (see `liveAliasAt`), for finding the modules that read it. */
  liveAliasOf(declaration: Ast.Node): LiveQuery | undefined {
    return this.looksLive(declaration) ? undefined : this.liveAlias(declaration, 0)?.live;
  }

  /** The live query a declaration holds, and the members of it it holds (see `liveAliasAt`). */
  private liveAlias(declaration: Ast.Node, depth: number): { live: LiveQuery; path: readonly string[] } | undefined {
    const k = this.kind;
    if (depth > 8 || isExternalPath(declaration.getSourceFile().fileName)) return undefined;
    const path: string[] = [];
    let variable: Ast.Node = declaration;
    // `const { data: shown } = current`: the member each binding takes.
    while (variable.kind === k.BindingElement) {
      const element = variable as Ast.BindingElement;
      if (element.dotDotDotToken || element.initializer || element.parent.kind !== k.ObjectBindingPattern) return undefined;
      const key = this.nameOfProperty(element.propertyName ?? element.name);
      if (key === undefined) return undefined;
      path.unshift(key);
      variable = element.parent.parent;
    }
    if (variable.kind !== k.VariableDeclaration) return undefined;
    const holder = variable as Ast.VariableDeclaration;
    if (!this.isModuleLevel(holder) || !holder.initializer || (holder.name.kind === k.Identifier && !this.isConstName(holder.name))) return undefined;
    if (holder.name.kind !== k.Identifier && !path.length) return undefined;
    if (this.looksLive(holder)) {
      const live = holder.getSourceFile().fileName === this.file ? this.liveOf(holder) : this.host.liveOf(holder);
      return live && path.length <= 1 ? { live, path } : undefined;
    }
    let node = this.skipOuter((holder as Ast.VariableDeclaration).initializer!);
    const members: string[] = [];
    while (node.kind === k.PropertyAccessExpression) {
      const access = node as Ast.PropertyAccessExpression;
      if (access.name.kind !== k.Identifier) return undefined;
      members.unshift((access.name as Ast.Identifier).text);
      node = this.skipOuter(access.expression);
    }
    if (node.kind !== k.Identifier) return undefined;
    const inner = this.declarationOf(node);
    const found = inner && this.liveAlias(inner, depth + 1);
    if (!found) return undefined;
    const full = [...found.path, ...members, ...path];
    // The live query, or one of its three signals.
    if (full.length > 1 || (full.length === 1 && full[0] !== 'data' && full[0] !== 'loading' && full[0] !== 'error')) return undefined;
    return { live: found.live, path: full };
  }

  /** The live query a name refers to, wherever it is declared. */
  private liveAt(node: Ast.Node): LiveQuery | undefined {
    const declaration = this.declarationOf(node);
    if (!declaration || !this.looksLive(declaration)) return undefined;
    return declaration.getSourceFile().fileName === this.file ? this.liveOf(declaration) : this.host.liveOf(declaration);
  }

  /**
   * The references of this module to live queries and to module-level `computed()` signals
   * of other modules, by the key of the identifier, with the base names of their reader
   * fragments: `<Module>_<function>_<name>`, one per function and name. Only syntax and the
   * declarations of the names go into it, so every module names them alike.
   */
  private signalSites(): ReadonlyMap<string, SignalSite> {
    if (this.signalSiteMap) return this.signalSiteMap;
    const k = this.kind;
    const sites = new Map<string, SignalSite>();
    this.signalSiteMap = sites;
    // Names a reference to one can have here: imported ones, and this module's own live queries;
    // and namespace imports, whose members (`queries.todo`) can be one.
    const names = new Set<string>();
    const namespaces = new Set<string>();
    for (const statement of this.sourceFile.statements) {
      if (statement.kind === k.ImportDeclaration) {
        const clause = (statement as Ast.ImportDeclaration).importClause;
        if (!clause) continue;
        if (clause.name) names.add(clause.name.text);
        const bindings = clause.namedBindings;
        if (bindings?.kind === k.NamedImports) for (const element of (bindings as Ast.NamedImports).elements) if (!element.isTypeOnly) names.add(element.name.text);
        if (bindings?.kind === k.NamespaceImport) namespaces.add((bindings as Ast.NamespaceImport).name.text);
      } else if (statement.kind === k.VariableStatement) {
        for (const declaration of (statement as Ast.VariableStatement).declarationList.declarations) {
          if (this.looksLive(declaration) && declaration.name.kind === k.Identifier) names.add((declaration.name as Ast.Identifier).text);
        }
      }
    }
    if (!names.size && !namespaces.size) return sites;
    const references: Ast.Identifier[] = [];
    // A name imported from a module that re-exports a namespace (`export { queries }` of `import * as queries`).
    const namespaceNames = new Map<string, boolean>();
    const isNamespace = (name: Ast.Identifier) => {
      let known = namespaceNames.get(name.text);
      if (known === undefined) {
        const declaration = this.declarationOf(name);
        known = !!declaration && (declaration.kind === k.NamespaceImport || declaration.kind === k.SourceFile);
        namespaceNames.set(name.text, known);
      }
      return known;
    };
    const visit = (node: Ast.Node) => {
      if (node.kind === k.Identifier && names.has((node as Ast.Identifier).text) && this.isReference(node)) references.push(node as Ast.Identifier);
      if (node.kind === k.PropertyAccessExpression) {
        const { expression, name } = node as Ast.PropertyAccessExpression;
        if (expression.kind === k.Identifier && name.kind === k.Identifier) {
          const text = (expression as Ast.Identifier).text;
          if (namespaces.has(text) || (names.has(text) && isNamespace(expression as Ast.Identifier))) references.push(name as Ast.Identifier);
        }
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    if (!references.length) return sites;
    this.prefetchSymbols(references);
    const bases = new Map<string, string>();
    for (const node of references) {
      const alias = this.liveAt(node) ? undefined : this.liveAliasAt(node);
      const live = alias?.live ?? this.liveAt(node);
      const computed = live ? undefined : this.foreignComputed(node);
      if (!live && !computed) continue;
      let owner: FnNode | undefined;
      for (let parent = node.parent; parent && !owner; parent = parent.parent) if (this.isFnNode(parent) && this.functionName(parent)) owner = parent;
      const group = `${owner ? keyOf(owner) : ''}:${node.text}`;
      const name = owner && this.functionName(owner);
      let base = bases.get(group);
      if (!base) bases.set(group, (base = `${this.qualifiedName(name)}_${graphqlName(node.text)}`));
      sites.set(keyOf(node), live ? { node, base, owner: name, live, ...(alias ? { path: alias.path } : {}) } : { node, base, owner: name, computed: computed! });
    }
    return sites;
  }

  /** Whether an identifier is a reference to a binding: not a declaration's name, a property name or an import. */
  private isReference(node: Ast.Node): boolean {
    const k = this.kind;
    const parent = node.parent;
    if (!parent) return false;
    switch (parent.kind) {
      case k.ImportSpecifier:
      case k.ImportClause:
      case k.NamespaceImport:
      case k.ExportSpecifier:
      case k.PropertySignature:
      case k.MethodDeclaration:
      case k.QualifiedName:
      case k.TypeReference:
      case k.JsxAttribute:
        return false;
      case k.PropertyDeclaration:
        return (parent as Ast.PropertyDeclaration).initializer === node;
      case k.PropertyAssignment:
        return (parent as Ast.PropertyAssignment).initializer === node;
      case k.PropertyAccessExpression:
        return (parent as Ast.PropertyAccessExpression).expression === node;
      case k.VariableDeclaration:
      case k.Parameter:
      case k.FunctionDeclaration:
      case k.ClassDeclaration:
        return (parent as Ast.VariableDeclaration).name !== node;
      case k.BindingElement:
        return false;
    }
    return true;
  }

  /** The reader sites of a live query declared anywhere, in this module, by base: its readers' fragments. */
  liveReadersOf(declaration: Ast.VariableDeclaration): { base: string; start: number }[] {
    const out = new Map<string, number>();
    for (const site of this.signalSites().values()) {
      if (site.live && same(site.live.declaration, declaration) && !out.has(site.base)) out.set(site.base, site.node.pos);
    }
    return [...out].map(([base, start]) => ({ base, start }));
  }

  /** The reader sites in this module of a `computed(fn)` declared in another module. */
  computedReadersOf(fn: FnNode): { base: string; start: number }[] {
    const out = new Map<string, number>();
    for (const site of this.signalSites().values()) {
      if (site.computed && same(site.computed, fn) && !out.has(site.base)) out.set(site.base, site.node.pos);
    }
    return [...out].map(([base, start]) => ({ base, start }));
  }

  /**
   * What a reference to a live query is: `{ data, loading, error }`, where `data` is a
   * signal of what the definition's callback returns, read through reader fragments the
   * definition's operation spreads. The object and the signal stand for that data where
   * they are passed whole (a component typed `ReadonlySignal<Todo | undefined>`).
   */
  private liveValue(node: Ast.Node): Value {
    const site = this.signalSites().get(keyOf(node));
    if (!site?.live) return EMPTY;
    const data = memo(() => this.fromSignalShape(this.host.summaryFor(site.live!.fn), (path, on) => this.liveFragment(site, path, on), []));
    const signal = this.signalOf(data);
    return { targets: signal.targets, why: signal.why, definition: true, lazy: new Map([['data', () => signal], ['loading', () => EMPTY], ['error', () => EMPTY]]) };
  }

  /** A signal holding a value: `.value` (and `.peek()`) read it; passed whole, it stands for it. */
  private signalOf(get: () => Value): Value {
    const held = get();
    return { targets: held.targets, why: held.why, lazy: new Map([['value', get]]) };
  }

  /** A shape of schema data (a function's return summary) read through the fragments `fragmentAt` makes. */
  private fromSignalShape(items: readonly Returned[], fragmentAt: (path: readonly string[], on: string) => FragmentIR | undefined, path: readonly string[]): Value {
    return this.mergeLost(items.map((item): Value => {
      switch (item.kind) {
        case 'opaque':
          return item.lost ? { targets: EMPTY.targets, why: item.why, lost: item.lost } : { targets: EMPTY.targets, why: item.why };
        case 'query': {
          const fragment = fragmentAt(path, item.on);
          return fragment ? { targets: [{ set: fragment.set, root: fragment }] } : { targets: EMPTY.targets, why: REPORTED };
        }
        case 'function':
          return { targets: EMPTY.targets, result: memo(() => this.fromSignalShape(item.returns, fragmentAt, [...path, CALLED])) };
        case 'object': {
          const lazy = new Map<string, () => Value>();
          let computed: ComputedMember[] | undefined;
          for (const [name, members] of item.members) {
            const get = memo(() => this.fromSignalShape(members, fragmentAt, [...path, name]));
            if (name === COMPUTED) computed = [{ get }];
            else lazy.set(name, get);
          }
          return item.list ? { targets: EMPTY.targets, lazy, computed, page: true } : { targets: EMPTY.targets, lazy, computed };
        }
        case 'slot':
          return EMPTY;
      }
    }));
  }

  /**
   * The fragment a reference to a live query reads its data at a member path through,
   * merged into the definition's operation like what `startQuery(definition, arg)` reads.
   */
  private liveFragment(site: SignalSite, path: readonly string[], on: string): FragmentIR | undefined {
    const live = site.live!;
    const name = consumerName(site.base, path);
    let fragment = this.fragments.get(name);
    if (fragment && this.liveReaders.get(fragment) !== live.name) {
      this.report('error', codes.duplicateName, site.node,
        `The fragment for what this reads from ${live.name} is named "${name}", like another fragment of this module. Rename the function.`);
      return undefined;
    }
    if (!fragment) {
      fragment = this.signalFragment(site, name, on, live.definition);
      this.definitionConsumers.add(fragment);
      this.liveReaders.set(fragment, live.name);
      // What the definition returns whole: `refetch`, `errorsOf` and `isStale` take it.
      if (!path.length) this.wholeResults.add(fragment);
      // Editing what this reads changes the definition's operation.
      this.feeds.add(live.fn.getSourceFile().fileName);
    }
    return fragment;
  }

  private signalFragment(site: SignalSite, name: string, on: string, consumer: string): FragmentIR {
    const fragment: FragmentIR = {
      kind: 'fragment',
      name,
      on,
      file: this.file,
      set: createSelectionSet(on),
      arguments: [],
      start: site.node.getStart(this.sourceFile),
      end: site.node.end,
      consumer,
    };
    this.fragments.set(name, fragment);
    this.consumers.set(fragment, consumer);
    this.signalReaders.set(fragment, site.owner);
    return fragment;
  }

  /**
   * `computed(fn)` or `useComputed(fn)` of `@preact/signals` with a function written inline:
   * the function. Its `.value` is what the function returns, read again when a signal it
   * reads changes.
   */
  private computedCallback(call: Ast.CallExpression): Ast.ArrowFunction | Ast.FunctionExpression | undefined {
    // By the name it is called by first: most calls are not of one.
    const written = this.branchName(call.expression);
    if (written !== undefined && written !== 'computed' && written !== 'useComputed') return undefined;
    const fn = call.arguments[0] && this.skipOuter(call.arguments[0]);
    if (!fn || !this.isFunctionLiteral(fn) || call.arguments.length > 2) return undefined;
    const target = this.calleeTarget(call.expression, 'literal');
    const name = target?.symbol?.name ?? target?.text;
    if (name !== 'computed' && name !== 'useComputed') return undefined;
    return target?.symbol && this.fromSignals(target.symbol) ? fn : undefined;
  }

  /** Whether a symbol is declared by a `@preact/signals` module (the package, or a declaration of its module name). */
  private fromSignals(symbol: Sync.Symbol): boolean {
    const k = this.kind;
    return symbol.declarations.length > 0 && symbol.declarations.every((handle) => {
      if (SIGNAL_PATH.test(handle.path)) return true;
      for (let node = handle.resolve()?.parent; node; node = node.parent) {
        if (node.kind !== k.ModuleDeclaration) continue;
        const moduleName = (node as Ast.ModuleDeclaration).name;
        return moduleName.kind === k.StringLiteral && SIGNAL_MODULE.test((moduleName as Ast.StringLiteral).text);
      }
      return false;
    });
  }

  /**
   * What a `computed()` signal of this module holds: what its function returns. Data of a
   * live query keeps up (the function runs again when the data changes); other schema
   * data would be that of an earlier render, which the reads here cannot select for.
   */
  private computedValue(fn: Ast.ArrowFunction | Ast.FunctionExpression): Value {
    return this.signalOf(memo(() => {
      const value = this.union(this.returnsOf(fn));
      if (value.targets.some((target) => !this.signalReaders.has(target.root as FragmentIR))) {
        return { targets: EMPTY.targets, why: this.acrossRenders(`what ${this.functionName(fn) ?? 'the computed signal'} computes`) };
      }
      return value;
    }));
  }

  /** The function of a module-level `const x = computed(fn)` of another module a name refers to. */
  private foreignComputed(node: Ast.Node): FnNode | undefined {
    const declaration = this.declarationOf(node);
    if (!declaration || declaration.kind !== this.kind.VariableDeclaration || declaration.getSourceFile().fileName === this.file) return undefined;
    const initializer = (declaration as Ast.VariableDeclaration).initializer;
    const call = initializer && this.skipOuter(initializer);
    if (call?.kind !== this.kind.CallExpression) return undefined;
    const callee = this.skipOuter((call as Ast.CallExpression).expression);
    const name = callee.kind === this.kind.Identifier ? (callee as Ast.Identifier).text : callee.kind === this.kind.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text : undefined;
    if (name !== 'computed') return undefined;
    return this.host.computedOf(declaration as Ast.VariableDeclaration);
  }

  /** The function of a module-level `const x = computed(fn)` of this module that returns schema data (see `foreignComputed`). */
  computedOf(declaration: Ast.VariableDeclaration): FnNode | undefined {
    if (declaration.name.kind !== this.kind.Identifier || !this.isConstName(declaration.name) || !this.isModuleLevel(declaration)) return undefined;
    const call = declaration.initializer && this.skipOuter(declaration.initializer);
    if (call?.kind !== this.kind.CallExpression) return undefined;
    const fn = this.computedCallback(call as Ast.CallExpression);
    return fn && this.summaryOf(fn).length ? fn : undefined;
  }

  /** A reference to a module-level `computed()` of another module: what its function returns, through consumer fragments. */
  private foreignComputedValue(node: Ast.Node): Value | undefined {
    const site = this.signalSites().get(keyOf(node));
    if (!site?.computed) return undefined;
    const fn = site.computed;
    return this.signalOf(memo(() => this.fromSignalShape(this.host.summaryFor(fn), (path, on) => this.computedFragment(site, fn, path, on), [])));
  }

  /** The consumer fragment a reference to a computed of another module reads its data at a member path through. */
  private computedFragment(site: SignalSite, fn: FnNode, path: readonly string[], on: string): FragmentIR | undefined {
    const name = consumerName(site.base, path);
    let fragment = this.fragments.get(name);
    if (fragment && !this.signalReaders.has(fragment)) {
      this.report('error', codes.duplicateName, site.node,
        `The fragment for what this reads from ${site.node.text} is named "${name}", like another fragment of this module. Rename the function.`);
      return undefined;
    }
    if (!fragment) {
      fragment = this.signalFragment(site, name, on, site.node.text);
      this.feeds.add(fn.getSourceFile().fileName);
    }
    return fragment;
  }

  /** Every reference to a live query or a computed of another module needs its reader fragments, read from or not. */
  private ensureSignalReaders(): void {
    const seen = new Set<string>();
    for (const site of this.signalSites().values()) {
      if (seen.has(site.base)) continue;
      seen.add(site.base);
      if (site.live) this.visitQueryReturns(this.host.summaryFor(site.live.fn), [], (path, on) => this.liveFragment(site, path, on));
      else if (site.computed) {
        // Every path, read here or not: the computed's module spreads them all.
        const fn = site.computed;
        this.visitQueryReturns(this.host.summaryFor(fn), [], (path, on) => this.computedFragment(site, fn, path, on));
      }
    }
  }

  /**
   * `api.live(definition, arg)`: the option is set, the result is a module-level `const`
   * its readers find it by, and the argument is a value or a signal.
   */
  private checkLive(call: Ast.CallExpression, use: DefinitionUse): void {
    const k = this.kind;
    if (!this.host.signals) {
      this.report('error', codes.liveOption, call.expression,
        'api.live() needs signals: true in nogql.config.ts: the generated module then takes connect from @nogql/runtime/signals, whose ' +
        'api has live(). It builds on @preact/signals-core, which @preact/signals and @preact/signals-react install.');
      return;
    }
    let node: Ast.Node = call;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const declaration = node.parent;
    const bound = declaration?.kind === k.VariableDeclaration && same((declaration as Ast.VariableDeclaration).initializer, node) &&
      (declaration as Ast.VariableDeclaration).name.kind === k.Identifier && this.isConstName((declaration as Ast.VariableDeclaration).name) &&
      this.isModuleLevel(declaration as Ast.VariableDeclaration);
    if (!bound) {
      this.report('error', codes.livePlacement, call,
        'Bind api.live() to a module-level const, export const todo = api.live(todoQuery, selected): the compiler finds what is read ' +
        'from it by that name, in every module that imports it, and what it cannot find would not be fetched. With a client per ' +
        'request (a server), run the definition with api.fetch() or api.watch() there instead.');
    }
    if (!use.fn || use.fn.parameters.length < 2) return;
    const arg = call.arguments[1];
    if (!arg || arg.kind === k.SpreadElement) return;
    const value = this.skipOuter(arg);
    const signal = this.signalRead(value);
    if (signal) {
      this.report('error', codes.liveArgument, arg,
        `"${this.text(arg)}" reads the signal once, when the module loads, so the query would never follow it. Pass the signal itself, ` +
        `api.live(${this.text(use.arg)}, ${this.text(signal)}), or one computed from it: computed(() => ...).`);
      return;
    }
    const type = this.typeAt(value);
    if (this.isFunctionLiteral(value) || (this.checker.getSignaturesOfType(type, this.host.backend.sync.SignatureKind.Call).length && !this.isSignalType(type))) {
      this.report('error', codes.liveArgument, arg,
        `The argument of api.live() is a value or a signal, and "${this.text(arg)}" is a function. To derive it from signals, pass ` +
        `computed(() => ...) (import computed from @preact/signals): the query runs again when it changes.`);
      return;
    }
    // A signal read anywhere in the argument (`{ limit: n.value }`, `` `${sel.value}` ``): read once, too.
    const read = this.signalReadIn(value);
    if (read) {
      const body = value.kind === k.ObjectLiteralExpression ? `(${this.text(value)})` : this.text(value);
      const fixed = `computed(() => ${body})`;
      const computed = this.importedFromSignals('computed');
      this.report('error', codes.liveArgument, arg,
        `"${this.text(arg)}" reads ${this.text(read)} once, when the module loads, so the query would never follow it. Compute the ` +
        `argument in a signal: api.live(${this.text(use.arg)}, ${fixed})${computed ? '' : ' (import computed from @preact/signals)'}, ` +
        'and the query runs again when it changes.',
        computed ? { fix: { description: 'Compute the argument with computed()', edits: [{ file: this.file, start: value.getStart(this.sourceFile), end: value.end, text: fixed }] } } : undefined);
    }
  }

  /** The first signal read (`.value`, `.peek()`) in an expression, outside the functions written in it (`computed(() => ...)`). */
  private signalReadIn(expression: Ast.Node): Ast.Node | undefined {
    let found: Ast.Node | undefined;
    const visit = (node: Ast.Node): void => {
      if (found || this.isFunctionLiteral(node)) return;
      if (this.signalRead(node)) found = node;
      else node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /** Whether this module imports `name` (unrenamed) from `@preact/signals`, so a fix may call it. */
  private importedFromSignals(name: string): boolean {
    const k = this.kind;
    return this.sourceFile.statements.some((statement) => {
      if (statement.kind !== k.ImportDeclaration) return false;
      const declaration = statement as Ast.ImportDeclaration;
      const bindings = declaration.importClause?.namedBindings;
      if (bindings?.kind !== k.NamedImports || declaration.moduleSpecifier.kind !== k.StringLiteral) return false;
      if (!SIGNAL_MODULE.test((declaration.moduleSpecifier as Ast.StringLiteral).text)) return false;
      return (bindings as Ast.NamedImports).elements.some((element) => !element.isTypeOnly && !element.propertyName && element.name.text === name);
    });
  }

  /** Whether a type is a signal of `@preact/signals` (its `value` is a signal member). */
  private isSignalType(type: Sync.Type): boolean {
    const value = this.checker.getPropertyOfType(this.checker.getNonNullableType(type), 'value');
    return !!value && this.fromSignals(value);
  }

  /**
   * NOGQL1148 at a reference to a live query handed somewhere the compiler cannot follow
   * what is read from it: what is read there would not be fetched.
   */
  private checkSignalSites(): void {
    const reported = new Set<string>();
    for (const site of this.signalSites().values()) {
      if (!site.live) continue;
      // `queries.todo` for a member of a namespace import.
      const parent = site.node.parent;
      const start = parent?.kind === this.kind.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, site.node) ? parent : site.node;
      // An alias of `loading` or `error` holds no data.
      if (site.path?.length && site.path[0] !== 'data') continue;
      const at = this.liveHandoff(start, site.path?.length ? 'data' : 'live', 0);
      if (!at || reported.has(keyOf(at.node))) continue;
      reported.add(keyOf(at.node));
      this.report('error', codes.liveHandoff, at.node,
        `${at.what} so the compiler cannot follow what is read from ${site.live.name}, and it would not be fetched. Read it where the ` +
        `compiler can follow it (${site.live.name}.data.value in a component, an effect or a computed), pass ${site.live.name}.data.value or ` +
        `${site.live.name}.data to a component, or hand on only what is needed: computed(() => ({ text: ${site.live.name}.data.value?.text })).`);
    }
  }

  /**
   * Where a live query (`kind` `live`) or its data signal (`data`) is handed to something the
   * compiler cannot follow, and what that is; undefined when every use is followed.
   */
  private liveHandoff(reference: Ast.Node, kind: 'live' | 'data', depth: number): { node: Ast.Node; what: string } | undefined {
    const k = this.kind;
    let node = reference;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const parent = node.parent;
    if (!parent || depth > 8) return undefined;
    const text = this.text(node);
    switch (parent.kind) {
      case k.PropertyAccessExpression:
      case k.ElementAccessExpression: {
        const key = parent.kind === k.PropertyAccessExpression
          ? (parent as Ast.PropertyAccessExpression).name.text
          : this.stringKey((parent as Ast.ElementAccessExpression).argumentExpression);
        if (key === undefined) return { node: parent, what: `"${this.text(parent)}" reads it under a key the compiler cannot tell,` };
        if (kind === 'data') {
          // `todo.data.value`, `todo.data.peek()`: the data, which reads follow from here.
          if (key === 'value') return undefined;
          if (key === 'peek' && parent.parent?.kind === k.CallExpression && same((parent.parent as Ast.CallExpression).expression, parent)) return undefined;
          return { node: parent, what: `"${this.text(parent)}" hands the data to a method of the signal,` };
        }
        if (key === 'data') return this.liveHandoff(parent, 'data', depth + 1);
        if (key === 'loading' || key === 'error' || key === 'dispose') return undefined;
        return { node: parent, what: `"${this.text(parent)}" is not one of data, loading, error and dispose,` };
      }
      case k.VariableDeclaration: {
        const declaration = parent as Ast.VariableDeclaration;
        if (!same(declaration.initializer, node)) return undefined;
        if (!this.isConstName(declaration.name)) return { node: declaration, what: `"${this.text(declaration.name)}" is a variable that can be changed,` };
        if (declaration.name.kind === k.Identifier) return this.aliasHandoff(declaration.name as Ast.Identifier, kind, depth);
        if (declaration.name.kind !== k.ObjectBindingPattern) return { node: declaration.name, what: `"${this.text(declaration.name)}" takes it apart as a list,` };
        for (const element of (declaration.name as Ast.ObjectBindingPattern).elements) {
          const key = element.dotDotDotToken ? undefined : this.nameOfProperty(element.propertyName ?? element.name);
          if (kind === 'data' || key === undefined || element.name?.kind !== k.Identifier) {
            return { node: element, what: `"${this.text(element)}" takes it apart in a way the compiler does not follow,` };
          }
          if (key !== 'data') continue;
          const found = this.aliasHandoff(element.name as Ast.Identifier, 'data', depth);
          if (found) return found;
        }
        return undefined;
      }
      case k.CallExpression: {
        const call = parent as Ast.CallExpression;
        if (same(call.expression, node)) return { node, what: `"${text}" is called,` };
        const entry = this.generatedEntry(call);
        if (kind === 'live' && (entry === REFETCH || entry === ERRORS_OF || entry === IS_STALE)) return undefined;
        // `mockLive(current, fixture)` of @nogql/runtime/testing reads nothing of it.
        if (kind === 'live' && same(call.arguments[0], node) && this.isMock(call, 'mockLive')) return undefined;
        const fn = this.calleeFunction(call);
        if (fn && !isExternalPath(fn.getSourceFile().fileName)) return undefined;
        return { node, what: `"${text}" is passed to ${this.text(call.expression)}(), which is not a function of the project,` };
      }
      case k.JsxExpression: {
        const attribute = parent.parent;
        if (attribute?.kind === k.JsxAttribute) {
          const element = attribute.parent?.parent;
          const fn = element && (element.kind === k.JsxOpeningElement || element.kind === k.JsxSelfClosingElement) ? this.calleeFunction(element as CallLike) : undefined;
          if (fn && !isExternalPath(fn.getSourceFile().fileName)) return undefined;
          // `<Ctx.Provider value={current.data}>` of a context of the project: its readers' reads are followed.
          const named = element && this.providerNamed(element);
          if (named && this.nameOfProperty((attribute as Ast.JsxAttribute).name) === 'value' && this.dataContext(named)) return undefined;
          return { node, what: `"${text}" is passed to an element that is not a component of the project,` };
        }
        return { node, what: `"${text}" is rendered as it is,` };
      }
      case k.ExportAssignment:
      case k.ExportSpecifier:
      case k.TypeQuery:
        return undefined;
      case k.ReturnStatement:
      case k.ArrowFunction:
        return { node, what: `"${text}" is returned from a function,` };
      case k.ShorthandPropertyAssignment:
      case k.PropertyAssignment:
      case k.ArrayLiteralExpression:
      case k.SpreadElement:
      case k.SpreadAssignment:
        return { node, what: `"${text}" is put in an object or a list that can be changed or passed on,` };
      case k.BinaryExpression:
        return { node, what: `"${text}" is stored,` };
      case k.PropertyDeclaration:
        return { node, what: `"${text}" is kept in a class field,` };
    }
    return { node, what: `"${text}" is used as a value here,` };
  }

  /** The uses of a `const` that holds a live query or its data signal (see `liveHandoff`). */
  private aliasHandoff(name: Ast.Identifier, kind: 'live' | 'data', depth: number): { node: Ast.Node; what: string } | undefined {
    const declaration = name.parent;
    const scope = this.functionOf(name) ?? this.sourceFile;
    const uses: Ast.Identifier[] = [];
    const visit = (node: Ast.Node) => {
      if (node.kind === this.kind.Identifier && (node as Ast.Identifier).text === name.text && !same(node, name) && this.isReference(node)) uses.push(node as Ast.Identifier);
      node.forEachChild(visit);
    };
    scope.forEachChild(visit);
    this.prefetchSymbols(uses);
    for (const use of uses) {
      if (!same(this.declarationOf(use), declaration)) continue;
      const found = this.liveHandoff(use, kind, depth + 1);
      if (found) return found;
    }
    return undefined;
  }

  // ---------------------------------------------------------------------------
  // Schema data through context
  // ---------------------------------------------------------------------------

  /** The context an expression names, when it carries schema data (see `dataContextOf`). */
  dataContext(node: Ast.Node): DataContext | undefined {
    const name = this.skipOuter(node);
    if (name.kind !== this.kind.Identifier) return undefined;
    const declaration = this.declarationOf(name);
    return declaration?.kind === this.kind.VariableDeclaration ? this.dataContextOf(declaration as Ast.VariableDeclaration) : undefined;
  }

  /**
   * A module-level `const` of the project made with `createContext()` whose value type
   * holds schema types, directly or as members of an object (`{ viewer, signOut }`).
   */
  dataContextOf(variable: Ast.VariableDeclaration): DataContext | undefined {
    const key = keyOf(variable);
    const known = this.dataContexts.get(key);
    if (known !== undefined) return known ?? undefined;
    let found: DataContext | undefined;
    const initializer = variable.initializer && this.skipOuter(variable.initializer);
    if (
      variable.name.kind === this.kind.Identifier && this.isConstName(variable.name) && !isExternalPath(variable.getSourceFile().fileName) &&
      this.isModuleLevel(variable) && initializer?.kind === this.kind.CallExpression && this.isContextCreation(initializer)
    ) {
      const type = this.typeAt(variable.name);
      const { ObjectFlags, TypeFlags } = this.host.backend.sync;
      const reference = type.flags & TypeFlags.Object && (type as Sync.ObjectType).objectFlags & ObjectFlags.Reference;
      const [value] = reference ? this.checker.getTypeArguments(type as Sync.TypeReference) : [];
      const shape = value ? this.contextShape(value, 0) : [];
      if (shape.length) found = { declaration: variable, name: (variable.name as Ast.Identifier).text, shape };
    }
    this.dataContexts.set(key, found ?? null);
    return found;
  }

  /**
   * How a context's value holds schema data where `contextShape` does not follow it: `a
   * Map`, `a Set`, `a record keyed by strings` (`Record<string, Todo>`), a few levels down.
   */
  private schemaCollection(type: Sync.Type, depth = 0): string | undefined {
    const { TypeFlags, IndexKind } = this.host.backend.sync;
    const base = this.checker.getNonNullableType(type);
    if (base.flags & TypeFlags.Union) {
      for (const member of (base as Sync.UnionOrIntersectionType).getTypes()) {
        const found = this.schemaCollection(member, depth);
        if (found) return found;
      }
      return undefined;
    }
    if (depth > 2 || !(base.flags & TypeFlags.Object) || this.facts.direct(base).length || this.facts.isList(base)) return undefined;
    const holds = (inner: Sync.Type) => {
      const value = this.checker.getNonNullableType(inner);
      return this.facts.direct(value).length > 0 || (this.facts.isList(value) && this.facts.carried(value).length > 0);
    };
    const name = base.getSymbol()?.name;
    if (name && /^(Readonly)?(Weak)?(Map|Set)$/.test(name)) {
      const args = this.checker.getTypeArguments(base as Sync.TypeReference);
      if (args.some(holds)) return `a ${name.replace(/^(Readonly)?(Weak)?/, '')}`;
      return undefined;
    }
    const index = this.checker.getIndexTypeOfType(base, IndexKind.String) ?? this.checker.getIndexTypeOfType(base, IndexKind.Number);
    if (index && holds(index)) return 'a record keyed by strings';
    for (const property of this.checker.getPropertiesOfType(base).slice(0, 64)) {
      const member = this.checker.getTypeOfPropertyOfType(base, property.name);
      const found = member && this.schemaCollection(member, depth + 1);
      if (found) return found;
    }
    return undefined;
  }

  /** Where a context's value holds schema data: the value itself, or members of an object, a few levels down. */
  private contextShape(type: Sync.Type, depth: number): Returned[] {
    const base = this.checker.getNonNullableType(type);
    const direct = this.facts.direct(base);
    const typenames = direct.length ? direct : this.facts.isList(base) ? this.facts.carried(base) : [];
    if (typenames.length) {
      const on = this.schema.typeConditionFor(typenames);
      return on ? [{ kind: 'query', on }] : [];
    }
    const { TypeFlags } = this.host.backend.sync;
    if (depth >= 3 || !(base.flags & TypeFlags.Object) || this.facts.isList(base) || !this.isObjectish(base)) return [];
    const properties = this.checker.getPropertiesOfType(base);
    if (!properties.length || properties.length > 64) return [];
    const types = this.checker.getTypeOfSymbol(properties);
    const members = new Map<string, readonly Returned[]>();
    properties.forEach((property, index) => {
      const shape = this.contextShape(types[index]!, depth + 1);
      if (shape.length) members.set(property.name, shape);
    });
    return members.size ? [{ kind: 'object', members }] : [];
  }

  /**
   * The expression naming the context a node reads, by syntax: `useContext(Ctx)`,
   * `use(Ctx)` or `<Ctx.Consumer>`. Calls through other names are not readers.
   */
  private contextNamed(node: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    if (node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      if (call.arguments.length !== 1 || this.skipOuter(call.arguments[0]!).kind !== k.Identifier) return undefined;
      const callee = this.branchName(call.expression);
      return callee !== undefined && this.contextHookNames().has(callee) ? call.arguments[0] : undefined;
    }
    if (node.kind !== k.JsxOpeningElement && node.kind !== k.JsxSelfClosingElement) return undefined;
    const tag = (node as Ast.JsxOpeningElement).tagName;
    if (tag.kind !== k.PropertyAccessExpression || (tag as Ast.PropertyAccessExpression).name.text !== 'Consumer') return undefined;
    const object = (tag as Ast.PropertyAccessExpression).expression;
    return object.kind === k.Identifier ? object : undefined;
  }

  /**
   * The names a context hook is called by in this module: `useContext` and `use`, and the
   * names imports give them (`import { useContext as uc }`). By syntax, like `contextNamed`;
   * `contextHook` checks the call is of the library's hook.
   */
  private contextHookNames(): ReadonlySet<string> {
    if (this.hookNames) return this.hookNames;
    const k = this.kind;
    const names = new Set(['useContext', 'use']);
    for (const statement of this.sourceFile.statements) {
      if (statement.kind !== k.ImportDeclaration) continue;
      const bindings = (statement as Ast.ImportDeclaration).importClause?.namedBindings;
      if (bindings?.kind !== k.NamedImports) continue;
      for (const element of (bindings as Ast.NamedImports).elements) {
        const imported = element.propertyName && this.nameOfProperty(element.propertyName);
        if (imported === 'useContext' || imported === 'use') names.add(element.name.text);
      }
    }
    return (this.hookNames = names);
  }

  /** The data context a node reads (see `contextNamed`), checked: a library context hook, or a Consumer element. */
  private contextReadAt(node: Ast.Node): { named: Ast.Node; context: DataContext | undefined } | undefined {
    const named = this.contextNamed(node);
    if (!named) return undefined;
    if (node.kind === this.kind.CallExpression && !this.contextHook(node as Ast.CallExpression)) return undefined;
    return { named, context: this.dataContext(named) };
  }

  /**
   * Base names of the reader fragments of this module's context reads:
   * `<Module>_<function>_<Context>`, with an ordinal when a function reads the same
   * context more than once. Only syntax goes into it, as for consumer fragments.
   */
  private contextBases(): ReadonlyMap<string, string> {
    if (this.contextBaseNames) return this.contextBaseNames;
    const bases = new Map<string, string>();
    const ordinals = new Map<string, number>();
    for (const node of this.prepare().calls) {
      const named = this.contextNamed(node);
      if (!named) continue;
      let owner: FnNode | undefined;
      for (let parent = node.parent; parent && !owner; parent = parent.parent) if (this.isFnNode(parent) && this.functionName(parent)) owner = parent;
      const text = (named as Ast.Identifier).text;
      const counter = `${owner ? keyOf(owner) : ''}:${text}`;
      const ordinal = (ordinals.get(counter) ?? 0) + 1;
      ordinals.set(counter, ordinal);
      const base = `${this.qualifiedName(owner && this.functionName(owner))}_${graphqlName(text)}`;
      bases.set(keyOf(node), ordinal > 1 ? `${base}_${ordinal}` : base);
    }
    return (this.contextBaseNames = bases);
  }

  /** The reads of a context in this module, with the base names of their reader fragments, in source order. */
  contextReadersOf(declaration: Ast.VariableDeclaration): { base: string; start: number }[] {
    const out: { base: string; start: number }[] = [];
    for (const node of this.prepare().calls) {
      const named = this.contextNamed(node);
      if (!named || !same(this.declarationOf(named), declaration)) continue;
      if (node.kind === this.kind.CallExpression && !this.contextHook(node as Ast.CallExpression)) continue;
      const base = this.contextBases().get(keyOf(node));
      if (base) out.push({ base, start: node.pos });
    }
    return out;
  }

  /** Whether this module provides a context: `<Ctx.Provider value={...}>` or `<Ctx value={...}>`. */
  providesContext(declaration: Ast.VariableDeclaration): boolean {
    return this.prepare().calls.some((node) => {
      const named = this.providerNamed(node);
      return !!named && same(this.declarationOf(named), declaration);
    });
  }

  /** The expression naming the context a JSX element provides, by syntax. */
  private providerNamed(node: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    if (node.kind !== k.JsxOpeningElement && node.kind !== k.JsxSelfClosingElement) return undefined;
    const tag = (node as Ast.JsxOpeningElement).tagName;
    if (tag.kind === k.Identifier) return tag;
    if (tag.kind !== k.PropertyAccessExpression || (tag as Ast.PropertyAccessExpression).name.text !== 'Provider') return undefined;
    const object = (tag as Ast.PropertyAccessExpression).expression;
    return object.kind === k.Identifier ? object : undefined;
  }

  /** What a read of a context returns: its schema data read through reader fragments. */
  private contextRead(node: Ast.Node): Value | undefined {
    const read = this.contextReadAt(node);
    if (!read) {
      // `useContext(ns.Ctx)`: a context read through anything but its name is not found by its providers.
      const call = node.kind === this.kind.CallExpression ? node as Ast.CallExpression : undefined;
      if (!call || call.arguments.length !== 1 || !this.contextHook(call)) return undefined;
      if (!this.carriedAt(call).length && !this.typeHolds(this.typeAt(call))) return undefined;
      return {
        targets: EMPTY.targets,
        why: `"${this.text(call.arguments[0]!)}" is not the name of a context, so the compiler cannot find where it is provided. ` +
          'Context is followed when it is read by its name: import it, useContext(Ctx)',
      };
    }
    if (read.context) return this.fromContextShape(read.context.shape, node, read.context, []);
    if (node.kind !== this.kind.CallExpression) return undefined;
    // A context the compiler finds, whose value holds schema data in a shape it does not follow.
    const collection = this.contextBinding(read.named) && this.schemaCollection(this.typeAt(node));
    if (collection) {
      const name = this.text(read.named);
      return {
        targets: EMPTY.targets,
        why: `the value of ${name} holds schema data in ${collection}, which the compiler does not follow from a context's providers ` +
          `to its readers. Provide the data as the query returns it (a list or an object, or an object literal with named members: ` +
          `{ todos }) and look it up in the reader (todos.find((todo) => todo.id === id)), or pass it as a prop`,
      };
    }
    if (!this.carriedAt(node).length && !this.typeHolds(this.typeAt(node))) return undefined;
    return {
      targets: EMPTY.targets,
      why: `"${this.text(read.named)}" is not a module-level const made with createContext(), so the compiler cannot find where it is ` +
        'provided. Context is followed when it is one: declare it at the top level of a module, const Ctx = createContext<T | null>(null)',
    };
  }

  private fromContextShape(items: readonly Returned[], node: Ast.Node, context: DataContext, path: readonly string[]): Value {
    return this.mergeLost(items.map((item): Value => {
      if (item.kind === 'query') {
        const fragment = this.contextFragment(node, context, path, item.on);
        return fragment ? { targets: [{ set: fragment.set, root: fragment }] } : { targets: EMPTY.targets, why: REPORTED };
      }
      if (item.kind !== 'object') return EMPTY;
      const lazy = new Map<string, () => Value>();
      for (const [name, nested] of item.members) lazy.set(name, memo(() => this.fromContextShape(nested, node, context, [...path, name])));
      return { targets: EMPTY.targets, lazy };
    }));
  }

  /**
   * The fragment a read of a context reads its schema data at a member path through,
   * merged into the selection of every provider of the context, the way what a hook's
   * caller reads is merged into the hook's query.
   */
  private contextFragment(node: Ast.Node, context: DataContext, path: readonly string[], on: string): FragmentIR | undefined {
    const base = this.contextBases().get(keyOf(node));
    if (!base) return undefined;
    const name = consumerName(base, path);
    let fragment = this.fragments.get(name);
    if (fragment && this.contextReaders.get(fragment) !== context.name) {
      this.report('error', codes.duplicateName, node,
        `The fragment for what this reads from ${context.name} is named "${name}", like another fragment of this module. Rename the function.`);
      return undefined;
    }
    if (!fragment) {
      fragment = {
        kind: 'fragment',
        name,
        on,
        file: this.file,
        set: createSelectionSet(on),
        arguments: [],
        start: node.getStart(this.sourceFile),
        end: node.end,
        consumer: context.name,
      };
      this.fragments.set(name, fragment);
      this.consumers.set(fragment, context.name);
      this.contextReaders.set(fragment, context.name);
      this.contextReaderPaths.set(fragment, path.join('.'));
      // Editing what this reads changes the queries of the providers.
      for (const file of this.host.contextProvidersOf(context.declaration)) if (file !== this.file) this.feeds.add(file);
    }
    return fragment;
  }

  /** Every read of a data context needs its reader fragments, read from or not: its providers spread them. */
  private ensureContextReaders(calls: readonly CallLike[]): void {
    for (const node of calls) {
      const read = this.contextReadAt(node);
      if (!read?.context) continue;
      this.visitQueryReturns(read.context.shape, [], (path, on) => this.contextFragment(node, read.context!, path, on));
    }
  }

  /**
   * Spreads the reader fragments of a context, across the project, where each provider's
   * value comes from: query data, an object literal or `useMemo(() => ({ ... }), deps)`
   * holding it, a prop that is a fragment.
   */
  private spreadContextReaders(calls: readonly CallLike[]): void {
    const k = this.kind;
    for (const node of calls) {
      const named = this.providerNamed(node);
      const context = named && this.dataContext(named);
      if (!context) continue;
      const element = node as Ast.JsxOpeningElement;
      const properties = element.attributes.properties;
      const spread = properties.find((property) => property.kind === k.JsxSpreadAttribute);
      if (spread) {
        this.untracedProvider(spread, context, 'its props are spread, so the compiler cannot tell what its value is');
        continue;
      }
      const attribute = properties.find((property) =>
        property.kind === k.JsxAttribute && (property as Ast.JsxAttribute).name.kind === k.Identifier &&
        ((property as Ast.JsxAttribute).name as Ast.Identifier).text === 'value') as Ast.JsxAttribute | undefined;
      const initializer = attribute?.initializer;
      const expression = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : initializer;
      // No value: the readers read `undefined`.
      if (!expression) continue;
      const source = this.memoized(expression);
      // A hook read of the context in the function that renders the provider sees the providers above it, never this one.
      const above = this.hookReadsAround(element, context);
      const readers = this.host.contextReadersOf(context.declaration).filter((reader) => reader.file !== this.file || !above.has(reader.base));
      const start = element.getStart(this.sourceFile);
      const walk = (items: readonly Returned[], value: Value, syntax: Ast.Node | undefined, path: readonly string[]) => {
        if (syntax && this.isNullish(syntax)) return;
        for (const item of items) {
          if (item.kind === 'query') {
            if (!value.targets.length) {
              this.untracedProvider(syntax ?? source, context, value.why);
              continue;
            }
            for (const target of value.targets) {
              // What a reader read of this context, provided again at the same place (`<C value={{ ...c, extra }}>`):
              // the same data on the way down, which every provider above already selects all readers' fields on.
              if (target.set === target.root.set && target.root.kind === 'fragment' && this.contextReaders.get(target.root) === context.name &&
                  this.contextReaderPaths.get(target.root) === path.join('.')) continue;
              for (const reader of readers) {
                const name = consumerName(reader.base, path);
                const key = `${reader.file}#${name}`;
                if (!target.set.spreads.has(key)) target.set.spreads.set(key, { name, file: reader.file, cond: null, passed: NOTHING_PASSED, start, end: element.end });
              }
            }
          } else if (item.kind === 'object') {
            for (const [member, nested] of item.members) {
              const literal = syntax && this.literalMember(syntax, member);
              walk(nested, literal ? this.resolve(literal) : this.memberOf(value, member, syntax ?? source, undefined), literal, [...path, member]);
            }
          }
        }
      };
      walk(context.shape, this.resolve(source), source, []);
    }
  }

  /** Base names of the reader fragments of `useContext(Ctx)`/`use(Ctx)` calls in the function a provider element is in. */
  private hookReadsAround(element: Ast.Node, context: DataContext): Set<string> {
    const owner = (node: Ast.Node): Ast.Node | undefined => {
      for (let parent = node.parent; parent; parent = parent.parent) if (this.isFnNode(parent)) return parent;
      return undefined;
    };
    const fn = owner(element);
    const bases = new Set<string>();
    if (!fn) return bases;
    for (const node of this.prepare().calls) {
      if (node.kind !== this.kind.CallExpression || owner(node) !== fn || this.contextReadAt(node)?.context !== context) continue;
      const base = this.contextBases().get(keyOf(node));
      if (base) bases.add(base);
    }
    return bases;
  }

  /**
   * The `<Ctx.Consumer>` elements a function is the child of: written in place (also as
   * a branch of `?:`, `&&`, `||`, `??`, or as the `children` attribute), or, for a
   * function with no fragments of its own, named by the child (see `consumerChild`).
   */
  private consumerElementsOf(fn: FnNode): readonly Ast.Node[] {
    const k = this.kind;
    let node: Ast.Node = fn;
    for (;;) {
      const parent: Ast.Node = node.parent;
      if (parent.kind === k.ParenthesizedExpression || parent.kind === k.AsExpression || parent.kind === k.SatisfiesExpression || parent.kind === k.NonNullExpression) {
        node = parent;
      } else if (parent.kind === k.ConditionalExpression && (parent as Ast.ConditionalExpression).condition !== node) {
        node = parent;
      } else if (parent.kind === k.BinaryExpression && this.isChoice(parent as Ast.BinaryExpression) && ((parent as Ast.BinaryExpression).right === node ||
        (parent as Ast.BinaryExpression).operatorToken.kind !== k.AmpersandAmpersandToken)) {
        node = parent;
      } else break;
    }
    const opening = node.parent.kind === k.JsxExpression ? this.consumerOfChild(node.parent as Ast.JsxExpression) : undefined;
    if (opening) return [opening];
    return this.consumerFunctionMap().get(keyOf(fn)) ?? [];
  }

  /** `&&`, `||` or `??`: an operator whose value may be its right operand. */
  private isChoice(binary: Ast.BinaryExpression): boolean {
    const k = this.kind;
    const operator = binary.operatorToken.kind;
    return operator === k.AmpersandAmpersandToken || operator === k.BarBarToken || operator === k.QuestionQuestionToken;
  }

  /** The `<Ctx.Consumer>` opening element a JSX expression is the child (or `children` attribute) of. */
  private consumerOfChild(expression: Ast.JsxExpression): Ast.Node | undefined {
    const k = this.kind;
    const parent = expression.parent;
    let opening: Ast.Node | undefined;
    if (parent.kind === k.JsxElement) opening = (parent as Ast.JsxElement).openingElement;
    else if (parent.kind === k.JsxAttribute && this.attributeName(parent as Ast.JsxAttribute) === 'children') opening = parent.parent.parent;
    return opening && this.isConsumerElement(opening) ? opening : undefined;
  }

  private attributeName(attribute: Ast.JsxAttribute): string | undefined {
    return attribute.name.kind === this.kind.Identifier ? (attribute.name as Ast.Identifier).text : undefined;
  }

  /** `<Ctx.Consumer>`, by syntax (see `contextNamed`). */
  private isConsumerElement(node: Ast.Node): boolean {
    const k = this.kind;
    return (node.kind === k.JsxOpeningElement || node.kind === k.JsxSelfClosingElement) && !!this.contextNamed(node);
  }

  /** What a `<Ctx.Consumer>` element is given as its function: its expression children and its `children` attribute. */
  private consumerChildren(opening: Ast.JsxOpeningElement | Ast.JsxSelfClosingElement): Ast.Node[] {
    const k = this.kind;
    const out = this.jsxChildren(opening);
    for (const attribute of opening.attributes.properties) {
      if (attribute.kind !== k.JsxAttribute || this.attributeName(attribute as Ast.JsxAttribute) !== 'children') continue;
      const initializer = (attribute as Ast.JsxAttribute).initializer;
      const expression = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
      if (expression) out.push(expression);
    }
    return out;
  }

  /**
   * The functions the child of a `<Ctx.Consumer>` may be: a function declaration, a
   * `const` holding a function (also through `useCallback` and `useMemo`), an imported
   * one, through both branches of `?:`, `&&`, `||` and `??`. Function literals written
   * in place are read where they are (see `consumerElementsOf`). `unknown`: a part that
   * cannot be followed to the code of a function (a prop, what a call returns, an element
   * of an object picked at runtime).
   */
  private consumerChild(expression: Ast.Node, depth = 0): { fns: FnNode[]; unknown: Ast.Node | undefined } {
    const k = this.kind;
    const none = { fns: [] as FnNode[], unknown: undefined as Ast.Node | undefined };
    // `useMemo(() => (v) => ..., deps)`, also held in a `const`: the function it returns.
    const held = this.memoized(expression);
    const node = this.skipOuter(held);
    if (depth > 8) return { fns: [], unknown: node };
    if (this.isFunctionLiteral(node)) return held === expression ? none : { fns: [node], unknown: undefined };
    if (this.isNullish(node) || node.kind === k.FalseKeyword) return none;
    const both = (parts: readonly Ast.Node[]) => {
      const results = parts.map((part) => this.consumerChild(part, depth + 1));
      return { fns: results.flatMap((result) => result.fns), unknown: results.find((result) => result.unknown)?.unknown };
    };
    if (node.kind === k.ConditionalExpression) return both([(node as Ast.ConditionalExpression).whenTrue, (node as Ast.ConditionalExpression).whenFalse]);
    if (node.kind === k.BinaryExpression && this.isChoice(node as Ast.BinaryExpression)) {
      const binary = node as Ast.BinaryExpression;
      return binary.operatorToken.kind === k.AmpersandAmpersandToken ? both([binary.right]) : both([binary.left, binary.right]);
    }
    if (node.kind === k.Identifier && (node as Ast.Identifier).text === 'undefined') return none;
    const fn = node.kind === k.Identifier || node.kind === k.PropertyAccessExpression || node.kind === k.CallExpression ? this.functionFromExpression(node) : undefined;
    if (!fn) return { fns: [], unknown: node };
    return { fns: [fn], unknown: undefined };
  }

  /** Functions of this module with no fragments of their own that a `<Ctx.Consumer>` of it names as its child. */
  private consumerFunctionMap(): ReadonlyMap<string, Ast.Node[]> {
    if (this.consumerFunctions) return this.consumerFunctions;
    const map = new Map<string, Ast.Node[]>();
    this.consumerFunctions = map;
    for (const node of this.prepare().calls) {
      if (!this.isConsumerElement(node) || !this.contextReadAt(node)?.context) continue;
      for (const child of this.consumerChildren(node as Ast.JsxOpeningElement)) {
        for (const fn of this.consumerChild(child).fns) {
          if (fn.getSourceFile().fileName !== this.file || this.entryOf(fn)) continue;
          const key = keyOf(fn);
          map.set(key, [...(map.get(key) ?? []), node]);
        }
      }
    }
    return map;
  }

  /**
   * A `<Ctx.Consumer>` whose child names a function with fragments of its own: they are
   * spread on what the context holds, so its readers' fields reach every provider. A
   * child that cannot be followed to a function is NOGQL1139: what it reads would be in
   * no query.
   */
  private spreadConsumerChild(opening: Ast.JsxOpeningElement | Ast.JsxSelfClosingElement, context: DataContext): void {
    const value = memo(() => this.contextRead(opening) ?? EMPTY);
    const consumer = this.text(opening.tagName);
    for (const child of this.consumerChildren(opening)) {
      const { fns, unknown } = this.consumerChild(child);
      if (unknown) {
        this.report('error', codes.contextData, unknown,
          `The child of <${consumer}> is "${this.text(unknown)}", which the compiler cannot follow to the code of a function, so what it ` +
          `reads from ${context.name} would be in no query. Write the function in place (<${consumer}>{(value) => ...}</${consumer}>), ` +
          `name one declared in the project, or read the context with useContext(${context.name}) in a component.`);
        continue;
      }
      for (const fn of fns) {
        const entry = this.host.entryFor(fn);
        if (!entry) continue; // Read where it is (see `consumerElementsOf`), or given no schema data.
        for (const slot of entry.slots) {
          if (slot.index !== 0) continue;
          let member = value();
          for (const name of slot.path) member = this.memberOf(member, name, child, undefined);
          if (member.targets.length) this.addSpread(member.targets, slot, entry, child, undefined);
        }
      }
    }
  }

  /** NOGQL1139 at a provider whose value the compiler cannot follow. */
  private untracedProvider(node: Ast.Node, context: DataContext, why: string | undefined): void {
    if (why === REPORTED) return;
    this.report('error', codes.contextData, node,
      `This provider of ${context.name} gives its readers schema data the compiler cannot follow${why ? `: ${why}` : ''}. What every reader ` +
      `of ${context.name} reads is added to the query its provider's value comes from, so provide query data (value={query.viewer}), ` +
      'an object literal or useMemo(() => ({ ... }), deps) holding it, or a prop that is a fragment.');
  }

  /**
   * `useMemo(() => value, deps)`: the value it computes (the provider re-provides it when
   * it changes), also through a `const` that holds it.
   */
  private memoized(expression: Ast.Node): Ast.Node {
    const k = this.kind;
    let node = this.skipOuter(expression);
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      const variable = declaration?.kind === k.VariableDeclaration ? declaration as Ast.VariableDeclaration : undefined;
      if (variable?.initializer && variable.name.kind === k.Identifier && this.isConstName(variable.name) && variable.getSourceFile().fileName === this.file) {
        const held = this.memoized(variable.initializer);
        if (held !== variable.initializer) return held;
      }
      return expression;
    }
    if (node.kind !== k.CallExpression || this.hookName((node as Ast.CallExpression).expression) !== 'useMemo') return expression;
    const fn = (node as Ast.CallExpression).arguments[0];
    if (!fn || !this.isFunctionLiteral(this.skipOuter(fn))) return expression;
    const body = (this.skipOuter(fn) as FnNode).body;
    if (!body) return expression;
    if (body.kind !== k.Block) return body;
    const statements = (body as Ast.Block).statements;
    const last = statements.length === 1 && statements[0]!.kind === k.ReturnStatement ? (statements[0] as Ast.ReturnStatement).expression : undefined;
    return last ?? expression;
  }

  private isNullish(node: Ast.Node): boolean {
    const k = this.kind;
    const value = this.skipOuter(node);
    return value.kind === k.NullKeyword || (value.kind === k.Identifier && (value as Ast.Identifier).text === 'undefined') ||
      value.kind === k.VoidExpression;
  }

  /** What a property of an object literal is written as, when it is written once and no spread can replace it. */
  private literalMember(node: Ast.Node, name: string): Ast.Node | undefined {
    const k = this.kind;
    const literal = this.skipOuter(node);
    if (literal.kind !== k.ObjectLiteralExpression) return undefined;
    let found: Ast.Node | undefined;
    for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
      if (property.kind === k.SpreadAssignment) found = undefined;
      else if (this.nameOfProperty((property as Ast.PropertyAssignment).name) === name) {
        found = property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
          : property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : undefined;
      }
    }
    return found;
  }

  /**
   * NOGQL1139 for the data contexts of this module: a default value holding schema data,
   * and a context used other than read with a hook or `<Ctx.Consumer>` or provided in JSX,
   * which may provide it out of sight.
   */
  private checkContextUses(): void {
    const k = this.kind;
    const contexts = new Map<string, DataContext>();
    const maybeContext = (initializer: Ast.Node | undefined) => {
      const node = initializer && this.skipOuter(initializer);
      if (node?.kind !== k.CallExpression) return false;
      const callee = this.skipOuter((node as Ast.CallExpression).expression);
      const name = callee.kind === k.Identifier ? (callee as Ast.Identifier).text
        : callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text
        : undefined;
      return name === 'createContext';
    };
    const locals: Ast.Identifier[] = [];
    const namespaces = new Set<string>();
    for (const statement of this.sourceFile.statements) {
      if (statement.kind === k.VariableStatement) {
        for (const declaration of (statement as Ast.VariableStatement).declarationList.declarations) {
          if (!maybeContext(declaration.initializer)) continue;
          const context = this.dataContextOf(declaration);
          if (!context) continue;
          contexts.set(context.name, context);
          this.checkContextDefault(context);
        }
      } else if (statement.kind === k.ImportDeclaration) {
        const clause = (statement as Ast.ImportDeclaration).importClause;
        if (!clause) continue;
        if (clause.name) locals.push(clause.name);
        const bindings = clause.namedBindings;
        if (bindings?.kind === k.NamedImports) for (const element of (bindings as Ast.NamedImports).elements) if (!element.isTypeOnly) locals.push(element.name);
        if (bindings?.kind === k.NamespaceImport) namespaces.add((bindings as Ast.NamespaceImport).name.text);
      }
    }
    if (namespaces.size) this.checkContextsThroughNamespaces(namespaces, maybeContext);
    if (locals.length) {
      this.prefetchSymbols(locals);
      for (const local of locals) {
        const declaration = this.declarationOf(local);
        if (declaration?.kind !== k.VariableDeclaration || !maybeContext((declaration as Ast.VariableDeclaration).initializer)) continue;
        const context = this.dataContextOf(declaration as Ast.VariableDeclaration);
        if (context) contexts.set(local.text, context);
      }
    }
    if (!contexts.size) return;
    const visit = (node: Ast.Node) => {
      if (node.kind === k.Identifier && contexts.has((node as Ast.Identifier).text)) {
        const context = contexts.get((node as Ast.Identifier).text)!;
        if (!this.isContextUse(node) && same(this.declarationOf(node), context.declaration)) {
          const name = (node as Ast.Identifier).text;
          this.report('error', codes.contextData, node,
            `"${name}" is used here as a value, so ${context.name} may be provided where the compiler cannot see it, with data no query ` +
            `selected for its readers. Provide it in JSX (<${name}.Provider value={...}> or <${name} value={...}>) and read it with ` +
            `useContext(${name}), use(${name}) or <${name}.Consumer>.`);
        }
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
  }

  /**
   * NOGQL1139 for a data context reached through a namespace import (`<Ctx.Viewer.Provider>`,
   * `Ctx.Viewer` as a value): providers and readers are found by the context's name, so one
   * written this way would give its readers data no query selected for them.
   */
  private checkContextsThroughNamespaces(namespaces: ReadonlySet<string>, maybeContext: (initializer: Ast.Node | undefined) => boolean): void {
    const k = this.kind;
    const members: Ast.PropertyAccessExpression[] = [];
    const visit = (node: Ast.Node) => {
      if (node.kind === k.PropertyAccessExpression) {
        const access = node as Ast.PropertyAccessExpression;
        if (access.expression.kind === k.Identifier && namespaces.has((access.expression as Ast.Identifier).text)) {
          // An element is reported once, at its opening tag.
          let tag: Ast.Node = access;
          while (tag.parent.kind === k.PropertyAccessExpression) tag = tag.parent;
          if (tag.parent.kind !== k.JsxClosingElement) members.push(access);
        }
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    if (!members.length) return;
    this.prefetchSymbols(members.map((access) => access.name));
    for (const access of members) {
      const declaration = this.declarationOf(access.name);
      if (declaration?.kind !== k.VariableDeclaration || !maybeContext((declaration as Ast.VariableDeclaration).initializer)) continue;
      const context = this.dataContextOf(declaration as Ast.VariableDeclaration);
      if (!context) continue;
      const name = access.name.text;
      this.report('error', codes.contextData, access,
        `"${this.text(access)}" reaches ${context.name} through a namespace import, where the compiler does not look for its providers and ` +
        `readers: what is provided this way holds data no query selected for the readers. Import the context by its name ` +
        `(import { ${name} } from ...) and write <${name}.Provider value={...}>, <${name} value={...}>, useContext(${name}).`);
    }
  }

  /** Whether a reference to a data context reads or provides it where the compiler sees it. */
  private isContextUse(node: Ast.Node): boolean {
    const k = this.kind;
    const parent = node.parent;
    switch (parent.kind) {
      case k.ImportSpecifier:
      case k.ImportClause:
      case k.ExportSpecifier:
      case k.NamespaceImport:
      case k.ExportAssignment:
      case k.TypeQuery:
      case k.QualifiedName:
        return true;
      case k.VariableDeclaration:
        return (parent as Ast.VariableDeclaration).name === node;
      case k.JsxOpeningElement:
      case k.JsxSelfClosingElement:
      case k.JsxClosingElement:
        return (parent as Ast.JsxOpeningElement).tagName === node;
      case k.PropertyAccessExpression: {
        const access = parent as Ast.PropertyAccessExpression;
        if (access.expression !== node) return true;
        const member = access.name.text;
        if (member === 'displayName') return true;
        const element = access.parent;
        return (member === 'Provider' || member === 'Consumer') &&
          (element.kind === k.JsxOpeningElement || element.kind === k.JsxSelfClosingElement || element.kind === k.JsxClosingElement) &&
          (element as Ast.JsxOpeningElement).tagName === access;
      }
      case k.CallExpression: {
        const call = parent as Ast.CallExpression;
        return call.arguments.length === 1 && call.arguments[0] === node && !!this.contextHook(call);
      }
      default:
        return false;
    }
  }

  /** NOGQL1139 at a default value that holds schema data: no query selects anything for it. */
  private checkContextDefault(context: DataContext): void {
    const call = this.skipOuter(context.declaration.initializer!) as Ast.CallExpression;
    const value = call.arguments[0];
    if (!value) return;
    const offending = (items: readonly Returned[], node: Ast.Node, path: readonly string[]): { node: Ast.Node; path: readonly string[] } | undefined => {
      // Judged by what is written: `[]`, `{}`, `new Map()` hold nothing, whatever their type says.
      if (this.isNullish(node) || this.isEmptyLiteral(node) || this.isEmptyCollection(node)) return undefined;
      for (const item of items) {
        if (item.kind === 'query') return { node, path };
        if (item.kind !== 'object') continue;
        const literal = this.skipOuter(node);
        if (literal.kind !== this.kind.ObjectLiteralExpression) return { node, path };
        if ((literal as Ast.ObjectLiteralExpression).properties.some((property) => property.kind === this.kind.SpreadAssignment)) return { node, path };
        for (const [member, nested] of item.members) {
          const written = this.literalMember(literal, member);
          const found = written && offending(nested, written, [...path, member]);
          if (found) return found;
        }
      }
      return undefined;
    };
    const found = offending(context.shape, value, []);
    if (!found) return;
    const where = found.path.length ? ` at "${found.path.join('.')}"` : '';
    this.report('error', codes.contextData, found.node,
      `The default value of ${context.name} holds schema data${where}, which no query selects anything for: a reader outside every ` +
      'provider would read fields that were never fetched. Make it null or undefined there; readers outside a provider then read nothing.');
  }

  /** An argument of a field read from a mutation/subscription result that is not known when it is sent. */
  private notKnownWhenSent(expression: Ast.Node, operation: OperationIR, change?: string, at: Ast.Node = expression, extra?: Pick<Diagnostic, 'related'>): void {
    const field = this.operationMeta.get(operation)!.executor!.field.name;
    this.report('error', codes.notKnownWhenSent, at,
      `"${this.text(expression)}" must be known when the ${operation.operation} is sent, because fields read from the result of ` +
      `${field}() are part of the same request. Use values declared before the ${field}() call, without calling functions.` +
      (change ?? ' If the value comes from the result itself, read the field in a follow-up query.'), extra);
  }

  /** Prints a JavaScript expression as a GraphQL value, hoisting whatever is not a literal. */
  private argumentValue(expression: Ast.Node, type: GraphQLInputType, path: readonly string[], root: RootIR): ArgValue | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    const nullable = getNullableType(type) as GraphQLInputType;
    switch (node.kind) {
      case k.NullKeyword:
        return constant('null');
      case k.TrueKeyword:
        return constant('true');
      case k.FalseKeyword:
        return constant('false');
      case k.NumericLiteral:
        return constant((node as Ast.NumericLiteral).text);
      case k.PrefixUnaryExpression: {
        const unary = node as Ast.PrefixUnaryExpression;
        if (unary.operator === k.MinusToken && unary.operand.kind === k.NumericLiteral) {
          return constant(`-${(unary.operand as Ast.NumericLiteral).text}`);
        }
        break;
      }
      case k.StringLiteral:
      case k.NoSubstitutionTemplateLiteral: {
        const text = (node as Ast.StringLiteral).text;
        return constant(isEnumType(getNamedType(nullable)) && !isListType(nullable) ? text : JSON.stringify(text));
      }
      case k.Identifier:
        if ((node as Ast.Identifier).text === 'undefined') return undefined;
        break;
      case k.ArrayLiteralExpression: {
        if (!isListType(nullable)) break;
        const elements = (node as Ast.ArrayLiteralExpression).elements;
        if (elements.some((element) => element.kind === k.SpreadElement || element.kind === k.OmittedExpression)) break;
        const items = elements.map((element) => this.argumentValue(element, nullable.ofType, path, root) ?? constant('null'));
        return { kind: 'list', items };
      }
      case k.ObjectLiteralExpression: {
        if (!isInputObjectType(nullable)) break;
        const fields = nullable.getFields();
        const pairs: Argument[] = [];
        let literal = true;
        for (const property of (node as Ast.ObjectLiteralExpression).properties) {
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          const field = name === undefined ? undefined : fields[name];
          let value: Ast.Node | undefined;
          if (property.kind === k.PropertyAssignment) value = (property as Ast.PropertyAssignment).initializer;
          else if (property.kind === k.ShorthandPropertyAssignment) value = (property as Ast.ShorthandPropertyAssignment).name;
          if (!field || !value) {
            literal = false;
            break;
          }
          const printed = this.argumentValue(value, field.type, [...path, field.name], root);
          if (printed !== undefined) pairs.push({ name: field.name, value: printed });
        }
        if (literal) return { kind: 'object', fields: pairs };
        break;
      }
    }
    return this.dynamicValue(node, type, path, root);
  }

  /** The arguments of a field call such as `x.todos({ limit: 10 })`, in printing order. */
  private fieldArguments(field: GraphQLField<unknown, unknown>, call: Ast.CallExpression, root: RootIR): Argument[] | undefined {
    const k = this.kind;
    const first = call.arguments[0] && this.skipOuter(call.arguments[0]);
    if (!first || (first.kind === k.Identifier && (first as Ast.Identifier).text === 'undefined')) return [];
    if (first.kind !== k.ObjectLiteralExpression) return this.argumentsOfObject(field, call, first, root);
    const pairs: Argument[] = [];
    for (const property of (first as Ast.ObjectLiteralExpression).properties) {
      const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
      let value: Ast.Node | undefined;
      if (property.kind === k.PropertyAssignment) value = (property as Ast.PropertyAssignment).initializer;
      else if (property.kind === k.ShorthandPropertyAssignment) value = (property as Ast.ShorthandPropertyAssignment).name;
      if (name === undefined || !value) {
        this.report('error', codes.argsNotLiteral, property,
          `Arguments of "${field.name}" must be plain "name: value" properties.`);
        return undefined;
      }
      const definition = field.args.find((arg) => arg.name === name);
      if (!definition) continue; // the type checker reports unknown arguments
      const printed = this.argumentValue(value, definition.type, [name], root);
      if (printed !== undefined) pairs.push({ name, value: printed });
    }
    // Sorted as printed, so the alias does not depend on the order they are written in.
    const sortKey = (arg: Argument) => printArguments([arg]);
    return pairs.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));
  }

  /**
   * The arguments of a field called with an object that is not a literal
   * (`query.repository(repo)`): when its type has only the field's arguments as
   * properties, each required one among them and not optional, each property is the
   * argument of its name, as if written `{ owner: repo.owner, name: repo.name }`. Else
   * an error that shows that call.
   */
  private argumentsOfObject(field: GraphQLField<unknown, unknown>, call: Ast.CallExpression, value: Ast.Node, root: RootIR): Argument[] | undefined {
    const k = this.kind;
    const { SymbolFlags, TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(value);
    const required = field.args.filter((arg) => isNonNullType(arg.type) && arg.defaultValue === undefined);
    const plain = !(type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.Union | TypeFlags.Intersection | TypeFlags.TypeParameter)) &&
      !!(type.flags & TypeFlags.Object) && !this.checker.getIndexInfosOfType(type).length && !this.checker.getSignaturesOfType(type, this.host.backend.sync.SignatureKind.Call).length;
    const properties = plain ? this.checker.getPropertiesOfType(type) : [];
    const names = new Set(field.args.map((arg) => arg.name));
    const fits = plain && (value.kind === k.Identifier || value.kind === k.PropertyAccessExpression) &&
      properties.every((property) => names.has(property.name)) &&
      required.every((arg) => properties.some((property) => property.name === arg.name && !(property.flags & SymbolFlags.Optional)));
    if (!fits) {
      const text = this.text(value);
      const member = /^[\w$.]+$/.test(text) ? text : `(${text})`;
      const shown = (properties.length && plain ? properties.map((property) => property.name).filter((name) => names.has(name)) : required.map((arg) => arg.name));
      const written = `${this.text(call.expression)}({ ${(shown.length ? shown : field.args.slice(0, 2).map((arg) => arg.name)).map((name) => `${name}: ${member}.${name}`).join(', ')} })`;
      this.report('error', codes.argsNotLiteral, value,
        `Arguments of "${field.name}" must be an object literal, or a value whose type has only the arguments of "${field.name}" as properties ` +
        `(${field.args.map((arg) => `${arg.name}: ${String(arg.type)}`).join(', ')}), the required ones not optional, so the compiler can see each argument. ` +
        `"${text}" is ${this.checker.typeToString(type)}. Write them out: ${written}.`);
      return undefined;
    }
    const pairs: Argument[] = [];
    for (const property of properties) {
      const definition = field.args.find((arg) => arg.name === property.name)!;
      const printed = this.dynamicValue(value, definition.type, [property.name], root, property.name);
      if (printed === undefined) return undefined;
      pairs.push({ name: property.name, value: printed });
    }
    const sortKey = (arg: Argument) => printArguments([arg]);
    return pairs.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));
  }

  // ---------------------------------------------------------------------------
  // Selections
  // ---------------------------------------------------------------------------

  private selectField(
    targets: readonly Target[],
    typenames: readonly string[],
    fieldName: string,
    access: Ast.Node,
    known?: { readonly args: readonly Argument[]; readonly key: string },
    structural?: Sync.Symbol,
  ): readonly Target[] {
    const out: Target[] = [];
    // `known` arguments come from another function's selection (see `Returned`).
    const call = known ? undefined : this.callOf(access);
    // Read through a nested feed's page (page one with the parent, later pages in its pages
    // operation): compiled code reads one response key, the pages operation's, in every root.
    const feed = targets.find((target) => target.root.kind === 'operation' && this.operationMeta.get(target.root)?.pages?.nested)?.root;
    let feedKey: string | undefined;
    if (feed) targets = [...targets].sort((a, b) => Number(b.root === feed) - Number(a.root === feed));
    for (const target of targets) {
      const cond = target.late ? null : this.conditionOf(access, target.root);
      if (!target.late && target.set === target.root.set && target.root.kind === 'operation') this.checkRootGuard(access, target.root, fieldName);
      if (fieldName === '__typename') {
        const existing = target.set.fields.get(fieldName);
        if (existing) existing.cond = mergeCondition(existing.cond, cond);
        else target.set.fields.set(fieldName, { key: fieldName, name: fieldName, args: [], set: undefined, cond });
        this.recordRead(access, { root: target.root, set: target.set, key: fieldName, field: fieldName }, structural);
        continue;
      }

      // Select on the narrowest types the checker allows at this point: the whole
      // abstract type when nothing was ruled out, inline fragments otherwise.
      const possible = this.schema.possibleTypes(target.set.type);
      const narrowed = typenames.filter((name) => possible.includes(name));
      if (!narrowed.length) continue;
      const sets: SelectionSet[] = [];
      if (narrowed.length === possible.length && this.schema.field(target.set.type, fieldName)) {
        sets.push(target.set);
      } else {
        for (const name of narrowed) {
          if (!this.schema.field(name, fieldName)) continue;
          if (name === target.set.type) {
            sets.push(target.set);
            continue;
          }
          let inline = target.set.inline.get(name);
          if (!inline) target.set.inline.set(name, (inline = createSelectionSet(name)));
          sets.push(inline);
        }
      }

      for (const set of sets) {
        const definition = this.schema.field(set.type, fieldName)!;
        let args: readonly Argument[] = known?.args ?? [];
        if (definition.args.length && !known && !call && !readableWithout(definition)) {
          this.report('error', codes.argsNotCalled, access,
            `"${fieldName}" takes arguments, so it has to be called: ${fieldName}({ ... }).` +
            (definition.args.every(isOptionalArgument)
              ? ` Its arguments are optional, but it can be null, so reading it without a call would lose that: ${fieldName}() reads it with none.`
              : ''),
            this.callFix(definition, access));
          this.rejectedFields.add(keyOf(access));
          continue;
        }
        if (definition.args.length && !known && call) {
          const printed = this.fieldArguments(definition, call, target.root);
          if (printed === undefined) {
            this.rejectedFields.add(keyOf(access));
            continue;
          }
          args = printed;
        }
        let key = known?.key ?? (args.length ? `${fieldName}_${shortHash(printArguments(args))}` : fieldName);
        let note: string | undefined;
        if (feed && target.root === feed) feedKey ??= key;
        else if (feed && feedKey !== undefined && feedKey !== key) {
          // The page parameter at its default here, a variable there: the parent's page one.
          if (definition.args.length) note = `first page of ${feed.name}`;
          key = feedKey;
        }
        if (definition.args.length && call) {
          this.rewriteFieldCall(access, call, key);
          this.recordCheck(access, call, key, args, target.root, set);
        }

        let field = set.fields.get(key);
        if (field && (field.name !== fieldName || printArguments(field.args) !== printArguments(args))) {
          // The key is a short hash of the arguments, so that every module computes the
          // same one on its own; two argument lists can still hash alike.
          this.report('error', codes.responseKeyCollision, access,
            `${fieldName}${printArguments(args)} and ${field.name}${printArguments(field.args)} get the same response key "${key}" ` +
            `in this selection, so one would overwrite the other. Read one of them from its own query (a component with its own ${START_QUERY}()).`);
          continue;
        }
        if (field) field.cond = mergeCondition(field.cond, cond);
        else set.fields.set(key, (field = { key, name: fieldName, args, set: undefined, cond }));
        if (note) field.note ??= note;
        this.recordRead(access, { root: target.root, set, key, field: fieldName }, structural);

        const childType = this.schema.compositeFieldType(definition);
        if (childType) {
          field.set ??= createSelectionSet(childType);
          out.push(target.late ? { set: field.set, root: target.root, late: true } : { set: field.set, root: target.root });
        }
      }
    }
    return dedupeTargets(out);
  }

  /** Calling a field whose arguments are all optional is a certain fix: `todo.comments()`. */
  private callFix(field: GraphQLField<unknown, unknown>, access: Ast.Node): Pick<Diagnostic, 'fix'> | undefined {
    if (field.args.some((arg) => isNonNullType(arg.type) && arg.default === undefined && arg.defaultValue === undefined)) return undefined;
    return {
      fix: {
        description: `Call ${field.name}() without arguments`,
        edits: [{ file: this.file, start: access.end, end: access.end, text: '()' }],
      },
    };
  }

  /** Remembers a read whose arguments hoist values, for the development check (see `rewrites`). */
  private recordCheck(access: Ast.Node, call: Ast.CallExpression, key: string, args: readonly Argument[], root: RootIR, set: SelectionSet): void {
    // Literal arguments are checked too: nothing to compare, but a fixture of `mock()` the
    // read is made on is handed the arguments (see `verifyArguments` of the runtime).
    const paths = variablePaths(args);
    const id = keyOf(access);
    let known = this.checkedReads.get(id);
    // Equal keys mean equal printed arguments, so the same variables at the same paths.
    if (!known) this.checkedReads.set(id, (known = { access, call, key, roots: new Map(), paths }));
    else if (known.key !== key) return;
    let places = known.roots.get(root.name);
    if (!places) known.roots.set(root.name, (places = new Set()));
    if (root.kind !== 'fragment') return;
    const place = responsePath(root.set, set);
    // A set that is not found has no place to tell spreads apart by: the runtime skips the check there.
    places.add(place === undefined ? '?' : place.join('.'));
  }

  /** Compiled code reads the response key instead of calling the field. */
  private rewriteFieldCall(access: Ast.Node, call: Ast.CallExpression, key: string): void {
    const id = keyOf(access);
    // Two separate edits, the member name and the argument list, so everything
    // between them survives: `?.`, and parentheses around the callee.
    let edit: Edit;
    if (access.kind === this.kind.PropertyAccessExpression) {
      const name = (access as Ast.PropertyAccessExpression).name;
      edit = { start: name.getStart(this.sourceFile), end: name.end, text: key };
    } else if (access.kind === this.kind.ElementAccessExpression) {
      // The `[` token ends where the key's leading trivia starts, comments included, so
      // its position comes from the tree rather than from searching the text.
      const argument = (access as Ast.ElementAccessExpression).argumentExpression;
      const bracket = argument.pos - 1;
      const close = access.end - 1;
      if (this.sourceFile.text[bracket] !== '[' || this.sourceFile.text[close] !== ']') return;
      if (this.isPure(argument)) {
        edit = { start: bracket, end: access.end, text: `[${JSON.stringify(key)}]` };
      } else {
        // The key has effects (`q[(n++, 'todo')]`): it still runs, then the response key is read.
        edit = { start: bracket, end: bracket + 1, text: '[(' };
        const after: Edit = { start: close, end: access.end, text: `, ${JSON.stringify(key)})]` };
        const known = this.aliasEdits.get(`${id}:close`);
        if (known && known.text !== after.text) {
          this.report('error', codes.untraceable, access,
            'This call feeds more than one query with different arguments. Read it from a single query.');
          return;
        }
        this.aliasEdits.set(`${id}:close`, after);
      }
    } else {
      return;
    }
    const existing = this.aliasEdits.get(id);
    if (existing && existing.text !== edit.text) {
      this.report('error', codes.untraceable, access,
        'This call feeds more than one query with different arguments. Read it from a single query.');
      return;
    }
    this.aliasEdits.set(id, edit);
    this.aliasEdits.set(`${id}:call`, { start: call.expression.end, end: call.end, text: '' });
  }

  // ---------------------------------------------------------------------------
  // Resolution: where does the data in an expression come from?
  // ---------------------------------------------------------------------------

  private resolve(node: Ast.Node): Value {
    const key = keyOf(node);
    const known = this.values.get(key);
    if (known) return known;
    if (this.resolving.has(key)) {
      // A value that depends on itself (`t = t.done ? t : other`): this path adds
      // nothing new, but what was computed meanwhile is incomplete.
      this.cycles++;
      return CYCLE;
    }
    this.resolving.add(key);
    const cycles = this.cycles;
    const value = this.resolveUncached(node);
    this.resolving.delete(key);
    if (this.cycles === cycles || !this.resolving.size) this.values.set(key, value);
    return value;
  }

  /**
   * Where a value that may be one of several expressions comes from. When one of them
   * carries schema data that cannot be traced, neither can the whole: reads on it
   * would be attributed to the others only.
   */
  private union(nodes: readonly (Ast.Node | undefined)[]): Value {
    const present = nodes.filter((node): node is Ast.Node => !!node);
    const values = present.map((node) => this.resolve(node));
    // An object or a list the code made (`todos.map((todo) => ({ todo }))`) is followed by its members.
    const lost = (value: Value) => value !== CYCLE && !value.targets.length && !value.param;
    this.prefetchTypes(present.filter((_, index) => lost(values[index]!)));
    for (let index = 0; index < present.length; index++) {
      const value = values[index]!;
      // (Data in a box it is lost with, `Record<string, Todo>`, too.)
      if (lost(value) && !this.isEmptyLiteral(present[index]!) &&
          (this.carriedAt(present[index]!).length || (!!value.why && this.heldTypenames(this.typeAt(present[index]!)).length > 0))) {
        return { targets: EMPTY.targets, why: value.why ?? this.untracedStep(present[index]!) };
      }
    }
    // A list of objects the code makes, or nothing (`todos?.map((todo) => ({ todo })) ?? []`), is still that list.
    const merged = this.mergeValues(values);
    const made = values.filter((value, index) => value !== CYCLE && !this.isEmptyLiteral(present[index]!));
    return made.length && made.every((value) => value.page) && !merged.page ? { ...merged, page: true } : merged;
  }

  /**
   * Why a value that may hold schema data cannot be traced, named by the step that
   * stops the compiler: a field of a class, a list or collection kept at module level,
   * or else the expression itself.
   */
  private untracedStep(node: Ast.Node): string {
    const k = this.kind;
    const inner = this.skipOuter(node);
    const text = this.text(node);
    if (inner.kind === k.PropertyAccessExpression || inner.kind === k.ElementAccessExpression) {
      const receiver = this.skipOuter((inner as Ast.PropertyAccessExpression).expression);
      const symbol = receiver.kind === k.ThisKeyword ? undefined : this.checker.getTypeAtLocation(receiver).getSymbol?.();
      const isClass = receiver.kind === k.ThisKeyword || (!!symbol && !!(symbol.flags & this.host.backend.sync.SymbolFlags.Class) && !isExternalPath(symbol.declarations[0]?.path ?? ''));
      if (isClass) {
        return `"${text}" is a field of a class instance, and what its methods put into it is not followed. ` +
          'Keep the data in a local of the function that reads it (const list: Todo[] = [], filled with list.push(todo)), or pass it as an argument';
      }
    }
    if (inner.kind === k.Identifier) {
      const declaration = this.declarationOf(inner);
      const elsewhere = declaration && declaration.getSourceFile().fileName !== this.file;
      const moduleLevel = declaration?.kind === k.VariableDeclaration && declaration.parent?.parent?.kind === k.VariableStatement &&
        declaration.parent.parent.parent?.kind === k.SourceFile;
      if (declaration?.kind === k.VariableDeclaration && (elsewhere || moduleLevel)) {
        return `"${text}" is ${elsewhere ? `declared in ${basename(declaration.getSourceFile().fileName)}` : 'declared at module level'}, and what is put into it is not followed: ` +
          'it keeps data across renders and queries. Make the list in the function that reads it (const list: Todo[] = [], filled with list.push(todo))';
      }
    }
    return `"${text}" may be the value here, and it cannot be traced`;
  }

  /** `[]` or `{}`, cast or not (`[] as Todo[]`, the seed of a `reduce`): typed to hold schema data, it holds none. */
  private isEmptyLiteral(node: Ast.Node): boolean {
    const inner = this.skipOuter(node);
    if (inner.kind === this.kind.ArrayLiteralExpression) return !(inner as Ast.ArrayLiteralExpression).elements.length;
    return inner.kind === this.kind.ObjectLiteralExpression && !(inner as Ast.ObjectLiteralExpression).properties.length;
  }

  /** `new Map()` or `new Set()` of the standard library, given nothing or an empty list. */
  private isEmptyCollection(node: Ast.Node): boolean {
    const k = this.kind;
    const inner = this.skipOuter(node);
    if (inner.kind !== k.NewExpression) return false;
    const created = inner as Ast.NewExpression;
    const callee = this.skipOuter(created.expression);
    if (callee.kind !== k.Identifier || !['Map', 'Set', 'WeakMap', 'WeakSet'].includes((callee as Ast.Identifier).text)) return false;
    const declarations = this.symbolAt(callee)?.declarations ?? [];
    if (!declarations.length || !declarations.every((declaration) => isExternalPath(declaration.path))) return false;
    const args = created.arguments ?? [];
    return !args.length || (args.length === 1 && (this.isEmptyLiteral(args[0]!) || this.isNullish(args[0]!)));
  }

  /** A value that may be any of several, none of which is untraceable schema data. */
  private mergeValues(values: readonly Value[]): Value {
    if (values.length === 1) return values[0]!;
    const targets: Target[] = [];
    let members: Map<string, Ast.Node[]> | undefined;
    let lazy: Map<string, (() => Value)[]> | undefined;
    let open = false;
    const results: (() => Value)[] = [];
    const computed: ComputedMember[] = [];
    for (const value of values) {
      targets.push(...value.targets);
      if (value.computed) computed.push(...value.computed);
      if (value.result) results.push(value.result);
      if (value.members) {
        members ??= new Map();
        for (const [name, nodes] of value.members) members.set(name, [...(members.get(name) ?? []), ...nodes]);
      }
      if (value.lazy) {
        lazy ??= new Map();
        for (const [name, get] of value.lazy) lazy.set(name, [...(lazy.get(name) ?? []), get]);
      }
      open ||= !!value.open || !!value.param;
    }
    if (results.length) {
      const result = memo(() => this.mergeLost(results.map((get) => get())));
      return { ...this.mergeValues(values.map(({ result: _, ...value }) => value)), result };
    }
    if (lazy && members) {
      // Rare (an object literal or a call's result): read through both.
      for (const [name, nodes] of members) lazy.set(name, [...(lazy.get(name) ?? []), () => this.union(nodes)]);
      members = undefined;
    }
    const withComputed = computed.length ? { computed } : {};
    if (lazy) {
      const merged = new Map<string, () => Value>();
      for (const [name, gets] of lazy) merged.set(name, memo(() => this.mergeLost(gets.map((get) => get()))));
      return { targets: dedupeTargets(targets), lazy: merged, open, ...withComputed };
    }
    if (members) return { targets: dedupeTargets(targets), members, open, ...withComputed };
    return targets.length ? { targets: dedupeTargets(targets) } : EMPTY;
  }

  /** `mergeValues` for values that may be untraceable: then so is the whole. */
  private mergeLost(values: readonly Value[]): Value {
    const lost = values.find((value) => value.why && !value.targets.length && !value.param && !value.members && !value.lazy);
    return lost ?? this.mergeValues(values);
  }

  /**
   * A plain object literal. Reads of its properties resolve to what they are written
   * as (`const view = { todo }; view.todo.text`); schema objects spread into it
   * (`{ ...todo, extra }`) are its targets, so other reads select on them.
   */
  private resolveObjectLiteral(literal: Ast.ObjectLiteralExpression): Value {
    const k = this.kind;
    const members = new Map<string, Ast.Node[]>();
    const lazy = new Map<string, () => Value>();
    const targets: Target[] = [];
    let param: ParamPath | undefined;
    let open = false;
    const computed: ComputedMember[] = [];
    for (const property of literal.properties) {
      if (property.kind === k.SpreadAssignment) {
        const spread = this.resolve((property as Ast.SpreadAssignment).expression);
        targets.push(...spread.targets);
        computed.push(...(spread.computed ?? []));
        for (const [name, nodes] of spread.members ?? []) members.set(name, [...nodes]);
        for (const [name, get] of spread.lazy ?? []) {
          lazy.set(name, get);
          members.delete(name);
        }
        if (spread.param && !param) param = spread.param;
        else if (spread.param) open = true;
        // A spread of an object that can hold no schema data (`{ ...readFilters(url) }`) adds none.
        else if (!spread.members && !spread.targets.length) open ||= !!spread.why || this.spreadMayHold((property as Ast.SpreadAssignment).expression);
        else open ||= !!spread.open;
        continue;
      }
      const key = (property as Ast.PropertyAssignment).name;
      const name = this.nameOfProperty(key);
      if (name === undefined) {
        if (key?.kind !== k.ComputedPropertyName || property.kind !== k.PropertyAssignment) {
          open = true;
          continue;
        }
        // `{ [key]: todo }`: a key the checker knows (`const key = 'a'`, `[-2]`) names the
        // property; one of several names may be any of them.
        const expression = (key as Ast.ComputedPropertyName).expression;
        const initializer = (property as Ast.PropertyAssignment).initializer;
        const names = this.computedNames(expression);
        if (names?.length === 1) {
          lazy.delete(names[0]!);
          members.set(names[0]!, [initializer]);
        } else computed.push({ key: expression, get: memo(() => this.union([initializer])) });
        continue;
      }
      lazy.delete(name);
      if (property.kind === k.PropertyAssignment) members.set(name, [(property as Ast.PropertyAssignment).initializer]);
      else if (property.kind === k.ShorthandPropertyAssignment) members.set(name, [(property as Ast.ShorthandPropertyAssignment).name]);
      else members.delete(name); // a method or accessor: code, not data
    }
    return {
      targets: dedupeTargets(targets), members, param, open, lazy: lazy.size ? lazy : undefined,
      computed: computed.length ? computed : undefined,
    };
  }

  /**
   * Whether a value provably did not come from a query: an object or array literal
   * whose parts that are typed as schema data are such values too, a `const` holding
   * one, or what `mock()` of `@nogql/runtime/testing` returns. Passed where a fragment
   * is expected, it selects nothing.
   */
  private madeHere(expression: Ast.Node, depth = 0): boolean {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (depth > 8) return false;
    const part = (value: Ast.Node) => !this.carriedAt(value).length || this.madeHere(value, depth + 1);
    switch (node.kind) {
      case k.NullKeyword:
        return true;
      case k.Identifier: {
        if ((node as Ast.Identifier).text === 'undefined') return true;
        const declaration = this.declarationOf(node);
        if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return false;
        const variable = declaration as Ast.VariableDeclaration;
        return !!variable.initializer && this.isConstName(variable.name) && this.madeHere(variable.initializer, depth + 1);
      }
      case k.ArrayLiteralExpression:
        return (node as Ast.ArrayLiteralExpression).elements.every((element) =>
          element.kind === k.SpreadElement ? this.madeHere((element as Ast.SpreadElement).expression, depth + 1) : part(element));
      case k.ObjectLiteralExpression:
        return (node as Ast.ObjectLiteralExpression).properties.every((property) => {
          if (property.kind === k.SpreadAssignment) return this.madeHere((property as Ast.SpreadAssignment).expression, depth + 1);
          if (property.kind === k.PropertyAssignment) return part((property as Ast.PropertyAssignment).initializer);
          if (property.kind === k.ShorthandPropertyAssignment) return part((property as Ast.ShorthandPropertyAssignment).name);
          return true; // methods and accessors: code
        });
      case k.CallExpression: {
        // A fixture in a signal, for a component that takes the signal of its data.
        const held = this.signalHeld(node);
        return held ? this.madeHere(held, depth + 1) : this.isMock(node as Ast.CallExpression);
      }
      case k.ConditionalExpression: {
        const conditional = node as Ast.ConditionalExpression;
        return this.madeHere(conditional.whenTrue, depth + 1) && this.madeHere(conditional.whenFalse, depth + 1);
      }
    }
    return this.isFunctionLiteral(node);
  }

  /** What `signal(x)` of `@preact/signals` holds: `x`, directly or through a `const` of this module. */
  private signalHeld(expression: Ast.Node, depth = 0): Ast.Node | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind === k.Identifier && depth < 8) {
      const declaration = this.declarationOf(node);
      if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return undefined;
      const variable = declaration as Ast.VariableDeclaration;
      return variable.initializer && this.isConstName(variable.name) ? this.signalHeld(variable.initializer, depth + 1) : undefined;
    }
    if (node.kind !== k.CallExpression) return undefined;
    const call = node as Ast.CallExpression;
    if (this.branchName(call.expression) !== 'signal' || call.arguments.length !== 1) return undefined;
    const target = this.calleeTarget(call.expression, 'literal');
    return target?.symbol && this.fromSignals(target.symbol) ? call.arguments[0] : undefined;
  }

  /** What `mock()` returned: the call, or a `const` of this module holding it. */
  private isMockValue(expression: Ast.Node, depth = 0): boolean {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind === k.CallExpression) {
      const held = this.signalHeld(node);
      return held ? this.isMockValue(held, depth + 1) : this.isMock(node as Ast.CallExpression);
    }
    if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      return this.isMockValue(conditional.whenTrue, depth + 1) && this.isMockValue(conditional.whenFalse, depth + 1);
    }
    if (node.kind === k.NullKeyword || (node.kind === k.Identifier && (node as Ast.Identifier).text === 'undefined')) return true;
    if (node.kind === k.ArrayLiteralExpression) {
      return (node as Ast.ArrayLiteralExpression).elements.every((element) =>
        this.isMockValue(element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element, depth + 1));
    }
    if (node.kind !== k.Identifier || depth > 8) return false;
    const declaration = this.declarationOf(node);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return false;
    const variable = declaration as Ast.VariableDeclaration;
    return !!variable.initializer && this.isConstName(variable.name) && this.isMockValue(variable.initializer, depth + 1);
  }

  /** A call of `mock()` from `@nogql/runtime/testing`, recognised by the module that declares it. */
  private isMock(call: Ast.CallExpression, name = 'mock'): boolean {
    const target = this.calleeTarget(call.expression);
    if (!target?.symbol || target.symbol.name !== name) return false;
    return target.symbol.declarations.some((declaration) => MOCK_PATH.test(declaration.path) || this.declaredInModule(declaration, MOCK_MODULE));
  }

  /** Whether a declaration is inside `declare module '<name>'` with a name `pattern` matches. */
  private declaredInModule(handle: Sync.Symbol['declarations'][number], pattern: RegExp): boolean {
    const k = this.kind;
    for (let node: Ast.Node | undefined = handle.resolve(); node; node = node.parent) {
      if (node.kind !== k.ModuleDeclaration) continue;
      const name = (node as Ast.ModuleDeclaration).name;
      if (name.kind === k.StringLiteral && pattern.test((name as Ast.StringLiteral).text)) return true;
    }
    return false;
  }

  /** Whether what a spread copies may hold schema data, by its type: loosely typed values may hold anything. */
  private spreadMayHold(expression: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(expression);
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter | TypeFlags.IndexedAccess | TypeFlags.Conditional)) return true;
    return this.carriedAt(expression).length > 0 || this.typeHolds(type) || this.indexHolds(this.checker.getNonNullableType(type));
  }

  /**
   * Reading a property of a value that is not typed as schema data: a member of an
   * object literal, a field of schema data typed structurally (`{ text: string }`, a
   * rest element, a copy), or a deeper part of a plain props parameter.
   */
  private memberOf(base: Value, name: string, access: Ast.Node, receiver: Ast.Node | undefined): Value {
    const nodes = base.members?.get(name);
    if (nodes) return this.union(nodes);
    const lazy = base.lazy?.get(name);
    if (lazy) return lazy();
    // A property under a key the compiler cannot name may be this one.
    if (base.computed) {
      return this.mergeLost([...base.computed.map((member) => member.get()), this.memberOf({ ...base, computed: undefined }, name, access, receiver)]);
    }
    if (base.targets.length && (name === '__typename' || this.schema.isFieldName(name))) {
      const typenames = [...new Set(base.targets.flatMap((target) => this.schema.possibleTypes(target.set.type)))].sort();
      if (typenames.some((typename) => name === '__typename' || this.schema.field(typename, name)) && !(receiver && this.isListValue(receiver))) {
        return this.fieldValue(this.selectField(base.targets, typenames, name, access), access);
      }
    }
    if (base.param) return this.paramMember(base.param, name, access);
    if (base.open) return { targets: EMPTY.targets, why: `"${name}" may come from a spread the compiler cannot follow` };
    // A box a library made of schema data (`Object.groupBy(todos, ...).OPEN`): what it
    // holds under any name are the objects it was given.
    if (base.targets.length && !base.members && !base.lazy && receiver && !this.facts.direct(this.typeAt(receiver)).length) {
      const typenames = this.heldTypenames(this.typeAt(access));
      const targets = typenames.length ? this.compatible(base.targets, typenames) : [];
      if (targets.length) return { targets };
    }
    // Whatever made the object untraceable makes its properties so too.
    if (base.why && !base.targets.length && !base.members && !base.lazy) return { targets: EMPTY.targets, why: base.why };
    return EMPTY;
  }

  private isListValue(node: Ast.Node): boolean {
    const type = this.checker.getNonNullableType(this.typeAt(node));
    return this.facts.isList(type);
  }

  private resolveUncached(node: Ast.Node): Value {
    const k = this.kind;
    switch (node.kind) {
      case k.Identifier: {
        const declaration = this.declarationOf(node);
        if (!declaration) return EMPTY;
        // A live query, in this module or another: its data is read through fragments of this module.
        if (this.looksLive(declaration) && this.signalSites().get(keyOf(node))?.live) return this.liveValue(node);
        // A module-level alias of a live query or its signal, of another module.
        const alias = this.signalSites().get(keyOf(node));
        if (alias?.live && alias.path) return alias.path.reduce((value, member) => value.lazy?.get(member)?.() ?? EMPTY, this.liveValue(node));
        if (declaration.getSourceFile().fileName !== this.file) return this.foreignComputedValue(node) ?? EMPTY;
        return this.resolveDeclaration(declaration);
      }
      case k.PropertyAccessExpression: {
        const access = node as Ast.PropertyAccessExpression;
        // A live query or a computed signal of another module, as a member of a namespace import.
        const site = access.name.kind === k.Identifier ? this.signalSites().get(keyOf(access.name)) : undefined;
        if (site) return site.live ? this.liveValue(access.name) : (this.foreignComputedValue(access.name) ?? EMPTY);
        return this.resolveMember(access, access.expression, access.name.text);
      }
      case k.ElementAccessExpression: {
        const access = node as Ast.ElementAccessExpression;
        if (this.facts.direct(this.typeAt(access.expression)).length) {
          const keys = this.keysOf(access.argumentExpression, access);
          return keys ? this.unionValues(keys.map((key) => this.resolveMember(access, access.expression, key))) : EMPTY;
        }
        if (!this.isListValue(access.expression)) {
          // `({ ...todo })[key]`, `holder['todo']`: the member, or each member the key can name.
          const keys = this.keysOf(access.argumentExpression, access, false);
          if (keys) return this.mergeValues(keys.map((key) => this.resolveMember(access, access.expression, key)));
          const base = this.resolve(access.expression);
          if (base.members || base.lazy) {
            return this.mergeValues([
              ...[...(base.members?.values() ?? [])].map((nodes) => this.union(nodes)),
              ...[...(base.lazy?.values() ?? []), ...(base.computed ?? []).map((member) => member.get)].map((member) => member()),
            ]);
          }
        }
        // Indexing into a list keeps reading from the same selection.
        const list = this.resolve(access.expression);
        if (list.page) return list;
        return list.targets.length || !list.why ? { targets: list.targets } : { targets: EMPTY.targets, why: list.why, lost: list.lost };
      }
      case k.CallExpression:
        return this.resolveCall(node as Ast.CallExpression);
      case k.NewExpression: {
        // A built-in container (`new Map(entries)`, `new Set(list)`) holds what it is given.
        const construct = node as Ast.NewExpression;
        const symbol = this.symbolAt(this.nameNodeOf(construct.expression) ?? construct.expression);
        const declarations = symbol?.declarations ?? [];
        if (!declarations.length || !declarations.every((declaration) => isExternalPath(declaration.path))) return EMPTY;
        return this.libraryResult(construct, undefined);
      }
      case k.AsExpression:
      case k.TypeAssertionExpression: {
        const erased = this.erasure(node);
        if (erased) return { targets: EMPTY.targets, why: erased };
        return this.resolve((node as Ast.AsExpression).expression);
      }
      case k.ParenthesizedExpression:
      case k.NonNullExpression:
      case k.SatisfiesExpression:
      case k.AwaitExpression:
      case k.SpreadElement:
        return this.resolve((node as Ast.ParenthesizedExpression).expression);
      case k.ConditionalExpression: {
        const conditional = node as Ast.ConditionalExpression;
        return this.union([conditional.whenTrue, conditional.whenFalse]);
      }
      case k.BinaryExpression: {
        const binary = node as Ast.BinaryExpression;
        switch (binary.operatorToken.kind) {
          case k.AmpersandAmpersandToken:
            // `viewer && { viewer }`: an object is never falsy, so the value is the right side (or a missing left one).
            if (this.neverFalsy(binary.left)) return this.resolve(binary.right);
            return this.union([binary.left, binary.right]);
          case k.QuestionQuestionToken:
          case k.BarBarToken:
          case k.QuestionQuestionEqualsToken:
          case k.BarBarEqualsToken:
          case k.AmpersandAmpersandEqualsToken:
            return this.union([binary.left, binary.right]);
          case k.CommaToken:
          case k.EqualsToken:
            return this.resolve(binary.right);
        }
        return EMPTY;
      }
      case k.ArrayLiteralExpression:
        return this.union((node as Ast.ArrayLiteralExpression).elements);
      case k.ObjectLiteralExpression:
        return this.resolveObjectLiteral(node as Ast.ObjectLiteralExpression);
    }
    return EMPTY;
  }

  /** Whether a value is an object (or function) whenever it is not `null` or `undefined`: then it is never falsy. */
  private neverFalsy(node: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.withoutNullish(this.typeAt(node));
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    return members.length > 0 && members.every((member) => !!(member.flags & (TypeFlags.Object | TypeFlags.NonPrimitive)));
  }

  /**
   * The field names a computed key can stand for: a literal, or an expression typed as
   * a string literal or a union of them (each is selected). Any other key on schema
   * data is an error, since the compiler cannot tell which field is read.
   */
  private keysOf(expression: Ast.Node, at: Ast.Node, report = true): string[] | undefined {
    const literal = this.literalKey(expression);
    if (literal !== undefined) return [literal];
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(expression);
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const keys: string[] = [];
    for (const member of members) {
      if (member.flags & TypeFlags.StringLiteral) keys.push((member as Sync.StringLiteralType).value);
      else if (member.flags & TypeFlags.NumberLiteral) keys.push(String((member as Sync.NumberLiteralType).value));
      else {
        if (report) this.report('error', codes.computedKey, at,
          `Cannot tell which field "${this.text(at)}" reads: the key "${this.text(expression)}" is not a string literal or a union of them. ` +
          `Read the field by name (x.${'name'}), or type the key as the field names it can be ('id' | 'name').`);
        return undefined;
      }
    }
    return keys;
  }

  private unionValues(values: readonly Value[]): Value {
    if (values.length === 1) return values[0]!;
    const targets = values.flatMap((value) => value.targets);
    return targets.length ? { targets: dedupeTargets(targets) } : EMPTY;
  }

  private resolveMember(access: Ast.Node, receiver: Ast.Node, name: string): Value {
    const type = this.typeAt(receiver);
    const typenames = this.facts.direct(type);
    if (typenames.length) {
      if (name !== '__typename' && !typenames.some((typename) => this.schema.field(typename, name))) {
        // `Todo & { name: string }`: the property is typed, but no schema type the value is has it.
        if (!this.schema.isFieldName(name) || !this.checker.getPropertyOfType(this.checker.getNonNullableType(type), name)) return EMPTY;
        return this.impossibleRead(this.resolve(receiver), access, receiver, name, typenames);
      }
      const base = this.resolve(receiver);
      if (!base.targets.length) {
        this.untraceable(receiver, base.why, access, name, base.lost);
        // What is read from data whose error is reported already only repeats it.
        return base.why === REPORTED ? { targets: EMPTY.targets, why: REPORTED } : EMPTY;
      }
      // A type the targets cannot be (`isUser(todo)` on a Todo): reading it selects nothing.
      if (name !== '__typename' && !base.targets.some((target) =>
        this.schema.possibleTypes(target.set.type).some((typename) => typenames.includes(typename) && this.schema.field(typename, name)))) {
        return this.impossibleRead(base, access, receiver, name, typenames);
      }
      return this.fieldValue(this.selectField(base.targets, typenames, name, access), access);
    }
    const base = this.resolve(receiver);
    const member = this.memberOf(base, name, access, receiver);
    // Narrowed to `never` (`isUser(todo)` with a Todo): the checker says so too, but a
    // field read there must not be fetched for nothing silently.
    if (type.flags & this.host.backend.sync.TypeFlags.Never && !member.targets.length && this.schema.isFieldName(name)) {
      return this.impossibleRead(base, access, receiver, name, undefined);
    }
    if (!member.targets.length && !member.param && !member.members && !member.lazy && (name === 'current' || name === 'value')) {
      // A ref or a store: whatever it holds was put there in some earlier render.
      if (this.carriedAt(access).length || this.typeHolds(this.typeAt(access))) {
        // Unless what it is read from cannot be traced for a reason of its own (`set.values().next().value`).
        return { targets: EMPTY.targets, why: member.why ?? base.why ?? this.acrossRenders(`"${this.text(access)}"`) };
      }
    }
    return member;
  }

  /**
   * A read of a field on schema data typed as a schema type it cannot be. What the
   * value holds besides (an object literal's member, a deeper props object) reads as
   * usual; data of an unrelated type is an error, since the read would select nothing.
   */
  private impossibleRead(base: Value, access: Ast.Node, receiver: Ast.Node, name: string, claimed: readonly string[] | undefined): Value {
    if (base.members?.has(name) || base.lazy?.has(name) || base.computed || base.param || base.open || !base.targets.length) {
      return this.memberOf(base, name, access, receiver);
    }
    const actual = [...new Set(base.targets.flatMap((target) => this.schema.possibleTypes(target.set.type)))].sort();
    if (actual.some((typename) => this.schema.field(typename, name))) return this.memberOf(base, name, access, receiver);
    const said = claimed?.filter((typename) => !actual.includes(typename));
    this.report('error', codes.impossibleType, access,
      `"${this.text(receiver)}" is schema data of type ${actual.join(' | ')}, which has no field "${name}"` +
      (!said ? ', and its type was narrowed to never' : said.length ? `, but its type says it is ${said.join(' | ')}` : ', but its type gives it one') +
      ': a type predicate, assertion or cast gives it a type it cannot be, so the read would select nothing. ' +
      'Check __typename on a value that can be several types, or read the field where the schema has it.');
    return { targets: EMPTY.targets, why: REPORTED };
  }

  /** Reading `props.todo`: either the fragment's data, or a deeper plain object. */
  private paramMember(param: ParamPath, name: string, node: Ast.Node): Value {
    const next: ParamPath = { fn: param.fn, index: param.index, path: [...param.path, name] };
    if (this.carriedAt(node).length) return { targets: this.slotTarget(next) };
    return { targets: EMPTY.targets, param: next };
  }

  /** `read` and `field` record the read it loses for `nogql why`. */
  private untraceable(node: Ast.Node, why?: string, read?: Ast.Node, field?: string, lost?: Lost): void {
    const at = lost ?? this.lossIn(node);
    if (read && field !== undefined) this.recordUntraced(read, field, node, at);
    if (why === REPORTED) return;
    const count = this.diagnostics.length;
    if (!this.castBack(node)) this.reportUntraceable(node, why, at);
    // One origin lost, one diagnostic: grouped once the module is done (see `groupUntraced`).
    if (this.diagnostics.length > count) this.untracedOrigins.set(this.diagnostics[count]!, this.originOf(node));
  }

  /**
   * Schema data typed `unknown` (or `object`) cast back (`(todo as Todo).text`) or
   * narrowed back by a type predicate (NOGQL1215): the cast tells the type checker what it
   * is, but no query selects what is read after it. Reported instead of the bare NOGQL1001.
   */
  private castBack(node: Ast.Node): boolean {
    const k = this.kind;
    const root = this.rootOf(this.skipOuter(node));
    if (root.kind !== k.Identifier) return false;
    const declaration = this.declarationOf(root);
    if (!declaration || (declaration.kind !== k.Parameter && declaration.kind !== k.VariableDeclaration)) return false;
    const annotation = (declaration as Ast.ParameterDeclaration).type;
    if (!annotation || (annotation.kind !== k.UnknownKeyword && annotation.kind !== k.ObjectKeyword)) return false;
    // The type after the cast or the narrowing, which is what to declare.
    const type = this.withoutNullish(this.typeAt(node));
    const shown = this.checker.typeToString(type);
    const name = this.text(root);
    let cast: Ast.Node | undefined;
    for (let inner: Ast.Node = node; inner !== root; inner = (inner as Ast.ParenthesizedExpression).expression) {
      if (inner.kind === k.AsExpression || inner.kind === k.TypeAssertionExpression) cast = inner;
      if (!(inner as Ast.ParenthesizedExpression).expression) break;
    }
    const how = cast ? `cast to ${this.text((cast as Ast.AsExpression).type)} here` : 'narrowed back to its type here';
    this.report('error', codes.castBack, node,
      `"${name}" is typed ${this.text(annotation)} where it is declared, and ${how}: that tells the type checker what it is, but fetches ` +
      `nothing, since no query knows what is read from it after that. Type "${name}" as ${shown} (or with the fields read here, ` +
      `Pick<${shown}, ...>) where it is declared, so the code passing it selects them.`);
    return true;
  }

  /**
   * Where the data an untraceable expression holds was made: walking in through member
   * reads, method calls on them, `const` bindings and the parameters of callbacks of
   * array methods (`todos.map((todo) => ...)` is `todos`), the innermost expression or
   * declaration reached. Reads of one value from `useContext(...)` share it.
   */
  private originOf(expression: Ast.Node): string {
    const node = this.originNodeOf(expression);
    return `${node.getStart(this.sourceFile)}:${node.end}`;
  }

  /** The expression or declaration `originOf` reaches. */
  private originNodeOf(expression: Ast.Node): Ast.Node {
    const k = this.kind;
    let node = this.skipOuter(expression);
    const boxer = (call: Ast.Node): boolean => {
      // `Array.from(x)`, `Object.values(x)`, `Map.groupBy(x, ...)`: the data is the argument's.
      const callee = this.skipOuter((call as Ast.CallExpression).expression);
      const receiver = callee.kind === k.PropertyAccessExpression ? this.skipOuter((callee as Ast.PropertyAccessExpression).expression) : undefined;
      if (!receiver || receiver.kind !== k.Identifier || !['Array', 'Object', 'Map'].includes((receiver as Ast.Identifier).text)) return false;
      const declaration = this.declarationOf(receiver);
      return !declaration || isExternalPath(declaration.getSourceFile().fileName);
    };
    for (let steps = 0; steps < 32; steps++) {
      if (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
        node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
      } else if ((node.kind === k.NewExpression && this.isContainer(node) || node.kind === k.CallExpression && boxer(node)) &&
          (node as Ast.CallExpression).arguments?.length) {
        // A list or collection made of what it is given (`new Set(rows)`): the data is the argument's.
        node = this.skipOuter((node as Ast.CallExpression).arguments[0]!);
      } else if (node.kind === k.CallExpression && this.skipOuter((node as Ast.CallExpression).expression).kind === k.PropertyAccessExpression) {
        node = this.skipOuter(((node as Ast.CallExpression).expression as Ast.PropertyAccessExpression).expression);
      } else if (node.kind === k.Identifier) {
        const declaration = this.declarationOf(node);
        if (!declaration || declaration.getSourceFile().fileName !== this.file) break;
        if (declaration.kind === k.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer &&
            this.isConstName((declaration as Ast.VariableDeclaration).name)) {
          node = this.skipOuter((declaration as Ast.VariableDeclaration).initializer!);
          continue;
        }
        const fn = declaration.kind === k.Parameter ? declaration.parent : undefined;
        const call = fn && this.isFunctionLiteral(fn) ? fn.parent : undefined;
        if (call?.kind === k.CallExpression && this.skipOuter((call as Ast.CallExpression).expression).kind === k.PropertyAccessExpression) {
          node = this.skipOuter(((call as Ast.CallExpression).expression as Ast.PropertyAccessExpression).expression);
          continue;
        }
        node = declaration;
        break;
      } else break;
    }
    return node;
  }

  /**
   * NOGQL1001 once per origin (see `originOf`): the first read in the module says why, and
   * the others are listed with it, so one lost value is one diagnostic however often it
   * is read.
   */
  private groupUntraced(): void {
    const groups = new Map<string, Diagnostic[]>();
    for (const [diagnostic, origin] of this.untracedOrigins) groups.set(origin, [...(groups.get(origin) ?? []), diagnostic]);
    const dropped = new Set<Diagnostic>();
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const [first, ...rest] = [...group].sort((a, b) => a.start - b.start || a.end - b.end);
      const also = rest.map((other) => ({
        file: this.file, start: other.start, end: other.end, line: other.line, column: other.column,
        message: `also read here, from the same data: "${this.sourceFile.text.slice(other.start, other.end)}"`,
      }));
      first!.related = [...(first!.related ?? []), ...also];
      first!.message += ` The same data is read in ${rest.length} other place${rest.length > 1 ? 's' : ''} (listed as related), which this fixes too.`;
      for (const other of rest) dropped.add(other);
    }
    if (!dropped.size) return;
    const kept = this.diagnostics.filter((diagnostic) => !dropped.has(diagnostic));
    this.diagnostics.splice(0, this.diagnostics.length, ...kept);
  }

  private reportUntraceable(node: Ast.Node, why: string | undefined, at: Lost | undefined): void {
    const reason = why ? `: ${why}.` : '.';
    const message = `Cannot tell where "${this.text(node)}" comes from${reason} Schema data has to be read from ${START_QUERY}() or from a ` +
      'parameter of the function it is used in, so the compiler knows which query to add the fields to.';
    // Lost right in the expression, whose reason is already given: nothing to add.
    const inside = at && at.file === this.file && at.start >= node.getStart(this.sourceFile) && at.end <= node.end;
    if (!at || (inside && (why || (at.start === node.getStart(this.sourceFile) && at.end === node.end)))) {
      // Read where it is, from what a call returned somewhere else (`const rows = getRows()`): that call is what to change.
      const origin = why ? this.originNodeOf(node) : undefined;
      const call = origin && (origin.kind === this.kind.CallExpression || origin.kind === this.kind.NewExpression) &&
        !(origin.getStart(this.sourceFile) >= node.getStart(this.sourceFile) && origin.end <= node.end) ? origin : undefined;
      this.report('error', codes.untraceable, node, message, call ? {
        related: [this.host.locate(this.file, call.getStart(this.sourceFile), call.end, `the data comes from here: "${this.shortText(call)}"`)],
      } : undefined);
      return;
    }
    const where = this.host.locate(at.file, at.start, at.end, `the compiler loses the data here: ${LOSS_CAUSES[at.cause](at)}`);
    this.report('error', codes.untraceable, node,
      `${message} "${at.text}" at ${basename(at.file)}:${where.line} is where the compiler loses it: ${LOSS_CAUSES[at.cause](at)}.`,
      { related: [where], help: LOSS_HELP[at.cause](at) });
  }

  /**
   * Where the data in an untraceable expression was lost: walking in from the
   * expression (through member reads, calls, casts and `const` bindings), the first
   * expression whose inside is traced. Inside an array callback, its return. Undefined
   * when nothing inside is traced either.
   */
  private lossIn(expression: Ast.Node, depth = 0): Lost | undefined {
    const k = this.kind;
    const traced = (value: Value) =>
      value.targets.length > 0 || !!(value.param || value.members || value.lazy || value.result || value.feed || value.page || value.computed);
    let node = expression;
    for (let steps = 0; steps < 16 && depth < 4; steps++) {
      // Lost inside a function it calls, which says where.
      const own = this.resolve(node).lost;
      if (own) return own;
      const inner = this.lossInner(node);
      if (!inner) return undefined;
      if (node.kind === k.CallExpression) {
        // `feed.pages.flatMap((page) => page.slice(0, 3))`: lost in what the callback returns.
        for (const arg of (node as Ast.CallExpression).arguments) {
          const fn = this.skipOuter(arg);
          if (!this.isFunctionLiteral(fn)) continue;
          for (const returned of this.returnsOf(fn)) {
            if (!this.carriedAt(returned).length || traced(this.resolve(returned))) continue;
            const deeper = this.lossIn(returned, depth + 1);
            if (deeper) return deeper;
          }
        }
      }
      if (traced(this.resolve(inner))) return this.lostAt(node);
      node = inner;
    }
    return undefined;
  }

  /** The expression inside one that `lossIn` walks into: what a read, call or cast is made of. */
  private lossInner(node: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    switch (node.kind) {
      case k.ParenthesizedExpression:
      case k.NonNullExpression:
      case k.SatisfiesExpression:
      case k.AsExpression:
      case k.TypeAssertionExpression:
      case k.AwaitExpression:
      case k.PropertyAccessExpression:
      case k.ElementAccessExpression:
        return (node as Ast.PropertyAccessExpression).expression;
      case k.CallExpression: {
        const call = node as Ast.CallExpression;
        const callee = this.skipOuter(call.expression);
        const receiver = callee.kind === k.PropertyAccessExpression || callee.kind === k.ElementAccessExpression
          ? (callee as Ast.PropertyAccessExpression).expression
          : undefined;
        // The receiver or argument that carries the data.
        const candidates = [...(receiver ? [receiver] : []), ...call.arguments.filter((arg) => !this.isFunctionLiteral(this.skipOuter(arg)))];
        return candidates.find((candidate) => this.carriedAt(candidate).length > 0 || this.typeHolds(this.typeAt(candidate)));
      }
      case k.Identifier: {
        const declaration = this.declarationOf(node);
        if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return undefined;
        const variable = declaration as Ast.VariableDeclaration;
        return variable.initializer && variable.name.kind === k.Identifier && this.isConstName(variable.name) ? variable.initializer : undefined;
      }
    }
    return undefined;
  }

  /** `node` as the place data is lost, with what kind of expression loses it. */
  private lostAt(node: Ast.Node): Lost {
    const k = this.kind;
    const base = { file: this.file, start: node.getStart(this.sourceFile), end: node.end, text: this.shortText(node) };
    if (node.kind === k.AsExpression || node.kind === k.TypeAssertionExpression) return { ...base, cause: 'cast' };
    if (node.kind === k.ElementAccessExpression) return { ...base, cause: 'key' };
    if (node.kind !== k.CallExpression) return { ...base, cause: 'value' };
    const call = node as Ast.CallExpression;
    const callee = this.skipOuter(call.expression);
    const name = this.calleeName(call);
    const label = name ? this.text(name) : this.text(callee);
    if (!this.isExternalCall(call) && this.calleeBodies(call).length) return { ...base, cause: 'function', callee: label };
    const member = this.calleeMember(callee);
    const list = member && this.facts.isList(this.withoutNullish(this.typeAt(member.receiver)));
    return { ...base, cause: list ? 'array' : 'library', callee: label };
  }

  private lineOf(node: Ast.Node): number {
    return this.sourceFile.getLineAndCharacterOfPosition(node.getStart(this.sourceFile)).line + 1;
  }

  private compatible(targets: readonly Target[], typenames: readonly string[]): readonly Target[] {
    return targets.filter((target) =>
      this.schema.possibleTypes(target.set.type).some((name) => typenames.includes(name)),
    );
  }

  /** Expressions a function can return. */
  private returnsOf(fn: FnNode): Ast.Node[] {
    const k = this.kind;
    if (!fn.body) return [];
    if (fn.body.kind !== k.Block) return [fn.body];
    const out: Ast.Node[] = [];
    const visit = (node: Ast.Node) => {
      if (this.isFunctionBoundary(node)) return;
      if (node.kind === k.ReturnStatement) {
        const expression = (node as Ast.ReturnStatement).expression;
        if (expression) out.push(expression);
        return;
      }
      node.forEachChild(visit);
    };
    fn.body.forEachChild(visit);
    return out;
  }

  /** Whether a NOGQL1092 already covers `node` (an argument it is part of). */
  private definitionReadReported(node: Ast.Node): boolean {
    const start = node.getStart(this.sourceFile);
    return this.diagnostics.some((diagnostic) => diagnostic.code === codes.definitionReads && diagnostic.start <= start && diagnostic.end >= node.end);
  }

  /**
   * What the functions of a `startPages()` call may not do: start other operations
   * (they run once per page, while rendering), let the query root out of the page
   * function (it is the data of one page), take schema data as the page parameter (it
   * becomes variables), or read nothing from the query.
   */
  private checkPages(operation: OperationIR): void {
    const meta = this.operationMeta.get(operation)?.pages;
    if (!meta) return;
    const k = this.kind;
    const starts = new Set([START_QUERY, START_PAGES, START_MUTATION, START_SUBSCRIPTION, DEFINE_QUERY]);
    const query = meta.page.parameters[0];
    const root = query?.name.kind === k.Identifier ? query : undefined;
    const owner = meta.kind === 'pages' ? `a function of ${START_PAGES}()` : meta.kind === 'definition' ? `the definition "${meta.name ?? DEFINE_QUERY}"` : 'the function of api.query()';
    // The query root handed on (NOGQL1062) is why the page reads nothing: one error, not two.
    let escaped = false;
    const visit = (node: Ast.Node) => {
      // Signals are state, known in a component when its query starts; a definition runs
      // outside components (NOGQL1092), also where the signal decides what is read.
      const signal = meta.kind === 'definition' && this.signalRead(node);
      if (signal && !this.readsArgument(signal, meta) && !this.definitionReadReported(node)) {
        this.definitionReads(node, meta);
        return;
      }
      if (node.kind === k.CallExpression) {
        const entry = this.generatedEntry(node as Ast.CallExpression);
        if (entry && starts.has(entry) && meta.kind === 'pages') {
          this.report('error', codes.startInPages, node,
            `${entry}() cannot run inside a function of ${START_PAGES}(): those run once per page, and every page is read from ` +
            'the one query the page function is given. Read what the page needs from that query, or start the other operation ' +
            'in the component (or in a child component that renders a page).');
        } else if (entry && starts.has(entry)) {
          this.report('error', codes.startInDefinition, node,
            `${entry}() cannot run inside ${owner}: its body is the body of one operation, read from the query it is given. ` +
            'Read what it needs from that query, or define the other query on its own and run both.');
        } else if (meta.kind !== 'pages' && this.startsOperation(node as Ast.CallExpression)) {
          // connect(client)'s ways of running an operation, the same as startQuery().
          const name = this.text((node as Ast.CallExpression).expression).replace(/\s+/g, '');
          this.report('error', codes.startInDefinition, node,
            `${name}() cannot run inside ${owner}: its body is the body of one operation, read from the query it is given, and ` +
            `runs again for every response. Read what it needs from that query, or run ${name}() on its own, before or after.`);
        } else {
          // A function of this module called here that starts one: `const load = () => api.fetch(def)`.
          const started = this.startedThrough(node as Ast.CallExpression, starts, meta.kind !== 'pages');
          if (started) {
            const name = this.text((node as Ast.CallExpression).expression).replace(/\s+/g, '');
            const inner = started.entry ?? this.text(started.call.expression).replace(/\s+/g, '');
            this.report('error', meta.kind === 'pages' ? codes.startInPages : codes.startInDefinition, node,
              `${name}() cannot run inside ${owner}: it runs ${inner}(), which starts another operation, every time this runs. ` +
              `Read what it needs from the query it is given, or call ${name}() on its own, before or after.`);
          }
        }
      }
      if (root && node.kind === k.Identifier && (node as Ast.Identifier).text === (root.name as Ast.Identifier).text &&
          !same(node, root.name) && same(this.declarationOf(node), root)) {
        const parent = node.parent;
        const read = parent && (parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression) &&
          same((parent as Ast.PropertyAccessExpression).expression, node);
        if (!read) {
          escaped = true;
          this.report('error', codes.queryRootEscapes, node,
            meta.kind === 'pages'
              ? `"${this.text(node)}" is the query root of one page; read fields from it here (${this.text(node)}.field(...)) rather than ` +
                'handing it on or keeping it: what the page function returns is the page, and its fields are what gets fetched.'
              : `"${this.text(node)}" is the query root of ${owner}; read fields from it here (${this.text(node)}.field(...)) rather than ` +
                'handing it on or returning it whole: what the function returns is read from it, and its fields are what gets fetched.');
        }
      }
      node.forEachChild(visit);
    };
    visit(meta.page);
    if (meta.next) visit(meta.next);
    if (meta.nested) this.checkNested(operation, meta, meta.nested);
    const param = meta.param;
    if (param && (this.carriedAt(param).length || this.typeHolds(this.typeAt(param)))) {
      this.report('error', codes.pageParameterData, param,
        meta.kind === 'pages'
          ? `The page parameter "${this.text(param.name)}" holds schema data, but it becomes variables of the query that ` +
            'fetches the page. Make it what the server takes to find the page, such as a cursor, an offset or an id.'
          : `The argument "${this.text(param.name)}" of ${owner} holds schema data, but it becomes variables of its query. ` +
            'Pass what the server takes to find the data, such as an id.');
    }
    const returns = this.returnsOf(meta.page);
    if (!escaped && !returns.some((node) => this.carriedAt(node).length || this.typeHolds(this.typeAt(node)) || this.readsFromRoot(node, meta))) {
      this.report('error', codes.pageReadsNothing, meta.page,
        meta.kind === 'pages'
          ? `The page function of ${START_PAGES}() returns nothing read from its query, so there is nothing to fetch per page. ` +
            'Return what the page reads: (query, after = null) => query.todoPages({ first: 10, after }).'
          : `${owner[0]!.toUpperCase()}${owner.slice(1)} returns nothing read from its query, so there is nothing to fetch. ` +
            'Return what it reads: (query, id: string) => query.todo({ id }).');
    }
  }

  /**
   * What a nested feed's page function may not do: read data other than its first
   * parameter (it is in neither of the places page one and later pages are read from),
   * and have a page parameter without a literal default (page one is written into the
   * parent's document with it). Builds the refetch path, which reports its own errors.
   */
  private checkNested(operation: OperationIR, meta: PagesMeta, nested: NestedMeta): void {
    this.nestedPath(operation, meta);
    const param = meta.param;
    if (param && !this.constantDefault(param)) {
      this.report('error', codes.pageDefault, param.initializer ?? param,
        `The page parameter "${this.text(param.name)}" needs a literal default: the first page is part of the parent's query with ` +
        `the page parameter at its default, which is written into that document${param.initializer ? `, and "${this.text(param.initializer)}" is not a literal` : ''}. ` +
        `Write (${this.text(meta.page.parameters[0]!.name)}, ${this.text(param.name)}${param.type ? `: ${this.text(param.type)}` : ''} = null) => ... for a cursor, = 0 for an offset.`);
    }
    const first = meta.page.parameters[0];
    const reported = new Set<string>();
    for (const node of meta.page.body ? this.foreignDataIn(meta.page.body, meta) : []) {
      const name = node.text;
      if (reported.has(name)) continue;
      reported.add(name);
      this.report('error', codes.pagesForeignData, node,
        `The page function reads "${name}", data from outside its first parameter${first ? ` ("${this.text(first.name)}")` : ''}: page one is ` +
        `read where the function reads ${this.text(nested.source)}, and later pages from ${this.text(nested.source)} read again, so "${name}" is in ` +
        'neither. Read what you need of it outside the page function and pass the value in as a prop.');
    }
  }

  /** References under `node` to schema data declared outside a nested feed's page function. */
  private foreignDataIn(node: Ast.Node, meta: PagesMeta): Ast.Identifier[] {
    const k = this.kind;
    const out: Ast.Identifier[] = [];
    const visit = (node: Ast.Node) => {
      if (node.kind === k.Identifier && this.isValueReference(node)) {
        const declaration = this.declarationOf(node);
        if (declaration && !within(declaration, meta.page) && this.carriedAt(node).length) out.push(node as Ast.Identifier);
      }
      node.forEachChild(visit);
    };
    visit(node);
    return out;
  }

  /** Whether a page parameter's default is a literal, its own or its destructuring's. */
  private constantDefault(param: Ast.ParameterDeclaration): boolean {
    const k = this.kind;
    if (!param.initializer || !this.literalOf(param.initializer) || this.literalOf(param.initializer)!.value === undefined) return false;
    const visit = (node: Ast.Node): boolean =>
      (node.kind !== k.ObjectBindingPattern && node.kind !== k.ArrayBindingPattern) ||
      (node as Ast.ObjectBindingPattern).elements.every((element) =>
        element.kind !== k.BindingElement || (!(element as Ast.BindingElement).initializer && visit((element as Ast.BindingElement).name!)));
    return visit(param.name);
  }

  /**
   * Whether an expression a definition returns reads a field of its query (a scalar:
   * `query.viewer.name`), directly, through locals of the callback computed from it
   * (`const name = query.viewer?.name; return name`), or from a destructured root.
   */
  private readsFromRoot(node: Ast.Node, meta: PagesMeta): boolean {
    if (meta.kind === 'pages') return false;
    const k = this.kind;
    const root = meta.page.parameters[0];
    if (!root) return false;
    const seen = new Set<string>();
    let found = false;
    const visit = (child: Ast.Node) => {
      if (found) return;
      if (child.kind === k.Identifier && this.isValueReference(child)) {
        const declaration = this.declarationOf(child);
        if (declaration && within(declaration, root)) found = true;
        else if (declaration && within(declaration, meta.page) && !seen.has(keyOf(declaration))) {
          seen.add(keyOf(declaration));
          // A local of the callback: what it was computed from.
          let holder: Ast.Node | undefined = declaration;
          while (holder && holder.kind !== k.VariableDeclaration && holder.kind !== k.Parameter && within(holder, meta.page)) holder = holder.parent;
          const initializer = holder?.kind === k.VariableDeclaration ? (holder as Ast.VariableDeclaration).initializer : undefined;
          if (initializer) visit(initializer);
        }
      } else child.forEachChild(visit);
    };
    visit(node);
    return found;
  }

  /**
   * A call that starts an operation other than through the generated entries: `api.fetch`,
   * `api.preload`, `api.watch`, `api.query` and the executors of `connect(client)`.
   */
  /**
   * The call that starts an operation in the body of a function of this module that
   * `call` calls, or in one that function calls in turn (a few hops): the entries in
   * `starts`, and with `connected`, connect(client)'s ways of running one. Functions
   * defined in those bodies (run later, or never) are not followed.
   */
  private startedThrough(
    call: Ast.CallExpression,
    starts: ReadonlySet<string>,
    connected: boolean,
    depth = 0,
    seen = new Set<string>(),
  ): { call: Ast.CallExpression; entry?: string } | undefined {
    if (depth >= 4) return undefined;
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    if (callee.kind !== k.Identifier && callee.kind !== k.PropertyAccessExpression) return undefined;
    const fn = this.functionFromExpression(callee);
    if (!fn?.body || seen.has(keyOf(fn))) return undefined;
    let file: Ast.Node | undefined = fn;
    while (file && file.kind !== k.SourceFile) file = file.parent;
    if (!same(file, this.sourceFile)) return undefined;
    seen.add(keyOf(fn));
    let found: { call: Ast.CallExpression; entry?: string } | undefined;
    const visit = (node: Ast.Node) => {
      if (found || this.isFnNode(node)) return;
      if (node.kind === k.CallExpression) {
        const inner = node as Ast.CallExpression;
        const entry = this.generatedEntry(inner);
        if (entry && starts.has(entry)) found = { call: inner, entry };
        else if (connected && this.startsOperation(inner)) found = { call: inner };
        else found = this.startedThrough(inner, starts, connected, depth + 1, seen);
        if (found) return;
      }
      node.forEachChild(visit);
    };
    visit(fn.body);
    return found;
  }

  private startsOperation(call: Ast.CallExpression): boolean {
    if (this.definitionUse(call)) return true;
    const operation = this.operationFor(call);
    const meta = operation && this.operationMeta.get(operation);
    return !!meta && same(meta.call, call);
  }


  /** One page of a `startPages()` call: what its page function returns. */
  private pageValue(meta: PagesMeta): Value {
    const value = this.union(this.returnsOf(meta.page));
    return value.members || value.lazy ? { ...value, page: true } : value;
  }

  private resolveCall(call: Ast.CallExpression): Value {
    const k = this.kind;
    // `signal.peek()`: what `.value` reads.
    const peeked = this.signalRead(call);
    if (peeked) return this.resolveMember(call, peeked, 'value');
    // `computed(() => ...)`: a signal of what the function returns.
    const computed = this.computedCallback(call);
    if (computed) return this.computedValue(computed);
    const operation = this.operationFor(call);
    const pages = operation && this.operationMeta.get(operation)?.pages;
    // A definition is not data: what runs it is (see `definitionUse`).
    if (pages?.kind === 'definition') return EMPTY;
    // `await api.query((query) => ...)`: what the function returns.
    if (pages?.kind === 'adhoc') return this.union(this.returnsOf(pages.page));
    if (pages) {
      return {
        targets: EMPTY.targets,
        feed: operation,
        lazy: new Map([['pages', memo(() => this.pageValue(pages))]]),
        // Only its pages are data: passed whole, nothing says what is read from them.
        why: `it is what ${START_PAGES}() returned, not data. Pass the component feed.pages, or the items it renders, and ` +
          'functions for what it does with the feed: onMore={() => feed.loadMore()}',
      };
    }
    if (operation?.operation === 'query') return { targets: [{ set: operation.set, root: operation }] };
    if (operation) return this.executorResult(call, operation);

    // `startQuery(issue, n)`, `await api.fetch(issue, n)`: what the definition's callback
    // returns, read through consumer fragments its operation spreads.
    const use = this.definitionUse(call);
    // `fetch(def)` after `const { fetch } = api`: reported where the method was taken (NOGQL1120).
    if (!use && this.takenMethods.size && this.isTakenMethod(call.expression)) return { targets: EMPTY.targets, why: REPORTED };
    if (use) {
      if (use.kind === 'preload' || use.kind === 'watch') return EMPTY;
      // Not bound where its readers find it, which is reported (see `checkLive`).
      if (use.kind === 'live') return { targets: EMPTY.targets, why: REPORTED };
      if (!use.fn) return { targets: EMPTY.targets, why: REPORTED };
      const result = this.callResult(call, use.fn) ?? EMPTY;
      if (use.kind !== 'start') return result;
      for (const target of result.targets) if (this.consumers.has(target.root as FragmentIR) && target.set === target.root.set) this.wholeResults.add(target.root as FragmentIR);
      return { ...result, definition: true };
    }

    const callee = this.skipOuter(call.expression);
    let receiver: Ast.Node | undefined;
    if (callee.kind === k.PropertyAccessExpression || callee.kind === k.ElementAccessExpression) {
      receiver = (callee as Ast.PropertyAccessExpression).expression;
      const typenames = this.facts.direct(this.typeAt(receiver));
      const names =
        callee.kind === k.PropertyAccessExpression
          ? [(callee as Ast.PropertyAccessExpression).name.text]
          : typenames.length
            ? this.keysOf((callee as Ast.ElementAccessExpression).argumentExpression, callee, false)
            : undefined;
      // A field with arguments: `x.todos({ limit: 10 })`.
      if (names?.some((name) => typenames.some((typename) => this.schema.field(typename, name)))) {
        return this.resolve(callee);
      }
    }

    // A function a call returned (`const add = useAddTodo(); add('x')`): what calling it returns.
    if (this.isCallResult(callee)) {
      const made = this.resolve(callee);
      if (made.result) return made.result();
    }

    // Either of two functions (`(mine ? useViewer : useOther)()`): what either returns.
    if (callee.kind === k.ConditionalExpression) {
      const results = this.calledFunctions(callee)?.map((fn) => this.callResult(call, fn));
      if (results?.length && results.every((result) => !!result)) return this.mergeLost(results as Value[]);
    }
    // A callback parameter: what the functions bound to it return.
    const slot = this.callbackSlot(call);
    if (slot) return this.callbackResult(call, slot.param);

    // `run(...)` of `const [run] = useAction(fn)`: what `fn` returns (or `undefined`, when it fails).
    if (callee.kind === k.Identifier) {
      const declaration = this.declarationOf(callee);
      const action = declaration?.kind === k.BindingElement ? this.functionFromDeclaration(declaration) : undefined;
      const result = action && this.callResult(call, action);
      if (result) return result;
    }

    // A project function: what it returns says where the data comes from.
    const signature = this.signatureOf(call);
    const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
    if (declaration && !isExternalPath(declaration.path)) {
      const fn = declaration.resolve();
      // An overload signature runs its implementation.
      const body = fn && this.isFnNode(fn) ? this.implementationOf(fn) : undefined;
      const result = body ? this.callResult(call, body) : undefined;
      if (result) return result;
      // A function whose code is out of sight (a function-typed value, a declaration), or
      // that sees no schema data in what it returns, can return data from anywhere,
      // unless it is declared to return what it is given (`<T>(items: T[]) => T`), or
      // a promise of it (`async <T>(make: () => Promise<T>) => await make()`).
      const typenames = this.carriedAt(call);
      if (!typenames.length && !this.typeHolds(this.typeAt(call))) return EMPTY;
      const declared = fn ? this.checker.getSignatureFromDeclaration(fn) : undefined;
      const returned = declared ? this.checker.getReturnTypeOfSignature(declared) : undefined;
      // The ids of its own type parameters.
      const own = new Set<number>(declared?.typeParameters ?? []);
      const awaited = returned && !this.isGenericData(returned, own) ? this.checker.getAwaitedType(returned) : undefined;
      if (!returned || !(this.isGenericData(returned, own) || (awaited && awaited.id !== returned.id && this.isGenericData(awaited, own)))) {
        const callee = this.text(call.expression);
        const name = this.calleeName(call);
        const declared = name && this.declarationOf(name);
        // A function passed in (a prop, a parameter): any caller may pass any function.
        const passed = declared && (declared.kind === k.Parameter || declared.kind === k.BindingElement || declared.kind === k.PropertySignature);
        return {
          targets: EMPTY.targets,
          why: body
            ? `"${callee}" returns schema data from somewhere the compiler cannot follow`
            : passed
              ? `"${callee}" is a function passed in, so the compiler cannot tell which function runs or where its data comes from. ` +
                'Call it where the function is named (for a hook, in the component that passes it) and pass what it returns instead'
              : `the code of "${callee}" is out of sight (a function-typed value, say), so it may return data from anywhere`,
        };
      }
    }

    // A context that carries schema data: what is read from it is added to its providers' queries.
    const read = this.contextRead(call);
    if (read) return read;

    // Hooks keep values across renders (state, refs, stores): what they return may come
    // from an earlier render's query, so it is not traced at all. Context is followed.
    const hook = this.stateHook(callee);
    if (hook && (this.carriedAt(call).length || this.typeHolds(this.typeAt(call)))) {
      const pages = this.accumulates(call)
        ? `. Pages appended to state one after another are what ${START_PAGES}() is for: it reads each page from its query and ` +
          'keeps them all current'
        : '';
      return { targets: EMPTY.targets, why: this.acrossRenders(`"${hook}"`) + pages };
    }

    // `todos.map((todo) => ({ todo, label: todo.text }))`: a list of the objects the callback
    // makes, read like the pages of a feed (indexing and array callbacks keep their members).
    const objects = receiver && this.listOfObjects(call, receiver);
    if (objects) return objects;

    // A library function cannot make up schema data: what it returns can only be data
    // it was given, so the result reads from the same selections as its receiver and
    // arguments.
    const library = this.libraryResult(call, receiver);
    // `useMemo(() => todo, [])`: the value may be the one an earlier render computed.
    return library.targets.length && RENDER_HOOKS.has(this.hookName(callee) ?? '') ? { targets: lateTargets(library.targets) } : library;
  }

  /**
   * What a library call or constructor returns: only data it was given, the same
   * objects in another box (`Object.groupBy`, `new Map(entries)`, `Array.from(set)`),
   * so it reads from the selections of its receiver and arguments, for the schema types
   * the result can hold.
   */
  private libraryResult(call: Ast.CallExpression | Ast.NewExpression, receiver: Ast.Node | undefined): Value {
    const typenames = this.heldTypenames(this.typeAt(call));
    if (!typenames.length) return this.genericResult(call, receiver) ?? EMPTY;
    const passed = this.returnSources(call.arguments ?? []);
    if (typeof passed === 'string') return { targets: EMPTY.targets, why: passed };
    const given = this.union([receiver, ...passed]);
    const targets = this.compatible(this.boxedTargets(given, 0), typenames);
    // Given a value that is being worked out (`m.get(key)` while `m` is filled with what it returns): that path adds nothing.
    if (!targets.length && !given.why && [receiver, ...passed].some((node) => node && this.resolve(node) === CYCLE)) return CYCLE;
    // Given data that cannot be traced (`new Set(getRows())`): what it hands back cannot either, for the same reason.
    return targets.length ? { targets } : given.why && !given.targets.length ? { targets, why: given.why } : EMPTY;
  }

  /**
   * In a generic function (`uniq<T>(items: T[]) { return new Set(items); }`), what a
   * library call returns of a value of a type parameter is that value's data: whatever
   * the caller passes. When it is given exactly one parameter of the function (and
   * functions besides), it hands that parameter on, and each caller reads the result as
   * what it passes for it. Undefined otherwise.
   */
  private genericResult(call: Ast.CallExpression | Ast.NewExpression, receiver: Ast.Node | undefined): Value | undefined {
    const fn = this.functionOf(call);
    if (!fn || !this.inGeneric(call) || !this.mentionsTypeParameter(this.typeAt(call), 0)) return undefined;
    const { SignatureKind } = this.host.backend.sync;
    const inputs = [...(receiver ? [receiver] : []), ...(call.arguments ?? [])].filter((node) => {
      const inner = this.skipOuter(node.kind === this.kind.SpreadElement ? (node as Ast.SpreadElement).expression : node);
      return !this.isFunctionLiteral(inner) && !this.primitiveOnly(inner) && !this.checker.getSignaturesOfType(this.typeAt(inner), SignatureKind.Call).length;
    });
    const params: ParamPath[] = [];
    for (const input of inputs) {
      const value = this.resolve(input.kind === this.kind.SpreadElement ? (input as Ast.SpreadElement).expression : input);
      if (value.targets.length || value.members || value.lazy) return undefined;
      if (value.param && same(value.param.fn, fn)) params.push(value.param);
    }
    return params.length === 1 ? { targets: EMPTY.targets, param: params[0]! } : undefined;
  }

  /** Whether code is inside a function with type parameters (`function uniq<T>(...)`), as the syntax says: no checker request. */
  private inGeneric(node: Ast.Node): boolean {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (this.isFnNode(parent) && (parent as FnNode).typeParameters?.length) return true;
    }
    return false;
  }

  /** Whether a type is or holds a type parameter, through unions, type arguments and plain object types (4 levels). */
  private mentionsTypeParameter(type: Sync.Type, depth: number): boolean {
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    if (type.flags & TypeFlags.TypeParameter) return true;
    if (depth > 4) return false;
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
      return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.mentionsTypeParameter(member, depth + 1));
    }
    if (!(type.flags & TypeFlags.Object) || this.facts.direct(type).length) return false;
    if ((type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) {
      return this.checker.getTypeArguments(type as Sync.TypeReference).some((argument) => this.mentionsTypeParameter(argument, depth + 1));
    }
    if (!((type as Sync.ObjectType).objectFlags & ObjectFlags.Anonymous)) return false;
    const indexes = this.checker.getIndexInfosOfType(type);
    if (indexes.some((info) => this.mentionsTypeParameter(info.valueType, depth + 1))) return true;
    const properties = this.checker.getPropertiesOfType(type);
    return properties.length > 0 && properties.length <= 64 && this.checker.getTypeOfSymbol(properties).some((property) => this.mentionsTypeParameter(property, depth + 1));
  }

  /**
   * The selections a value reads from, with those of what it holds when it is an object
   * the code makes (`{ item: todo }`): what a library hands on of it (`Object.entries`,
   * `structuredClone`) is its contents.
   */
  private boxedTargets(value: Value, depth: number): readonly Target[] {
    if (depth > 3 || (!value.members && !value.lazy && !value.computed)) return value.targets;
    const targets = [...value.targets];
    for (const nodes of value.members?.values() ?? []) for (const node of nodes) targets.push(...this.boxedTargets(this.resolve(node), depth + 1));
    for (const get of value.lazy?.values() ?? []) targets.push(...this.boxedTargets(get(), depth + 1));
    for (const member of value.computed ?? []) targets.push(...this.boxedTargets(member.get(), depth + 1));
    return dedupeTargets(targets);
  }

  /**
   * The schema types a value of a library type may hold: in its type arguments
   * (`Map<string, Todo>`), or else in its properties and index signatures
   * (`Partial<Record<K, Todo[]>>`, what `Object.groupBy` returns).
   */
  private heldTypenames(type: Sync.Type): readonly string[] {
    const known = this.held.get(type.id);
    if (known) return known;
    const held = this.heldTypenamesUncached(type);
    this.held.set(type.id, held);
    return held;
  }

  private heldTypenamesUncached(type: Sync.Type): readonly string[] {
    const carried = this.facts.carried(type);
    if (carried.length && this.facts.direct(this.withoutNullish(type)).length) return carried;
    // Beside the schema types it names, a type may hold boxes of others (`Map<User, { todo: Todo }[]>`).
    const names = new Set<string>(carried);
    this.collectHeld(type, names, 0, new Set());
    return names.size > carried.length ? [...names].sort() : carried;
  }

  /**
   * The schema types in a type at any depth of plain objects the code makes around the
   * data, as far as 4 levels: the properties and index signatures of object types, the
   * elements of lists and tuples, and the type arguments of other generic types
   * (`Map<string, { todo: Todo }[]>`). A schema type is not looked into.
   */
  private collectHeld(type: Sync.Type, names: Set<string>, depth: number, seen: Set<number>): void {
    if (depth > 4 || seen.has(type.id)) return;
    seen.add(type.id);
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    for (const name of this.facts.carried(type)) names.add(name);
    if (type.flags & TypeFlags.Union) {
      for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) this.collectHeld(member, names, depth, seen);
      return;
    }
    if (!(type.flags & TypeFlags.Object) || this.facts.direct(type).length) return;
    if ((type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) {
      for (const argument of this.checker.getTypeArguments(type as Sync.TypeReference)) this.collectHeld(argument, names, depth + 1, seen);
      if (this.facts.isList(type) || !((type as Sync.ObjectType).objectFlags & ObjectFlags.Anonymous)) return;
    }
    // A function holds no data of its own.
    if (this.checker.getSignaturesOfType(type, this.host.backend.sync.SignatureKind.Call).length) return;
    for (const info of this.checker.getIndexInfosOfType(type)) this.collectHeld(info.valueType, names, depth + 1, seen);
    const properties = this.checker.getPropertiesOfType(type);
    if (!properties.length || properties.length > 64) return;
    for (const property of this.checker.getTypeOfSymbol(properties)) this.collectHeld(property, names, depth + 1, seen);
  }

  /** Whether an expression is a list of objects the code makes (see `listOfObjects`), whose type says nothing of schema data. */
  private madeList(node: Ast.Node): boolean {
    return this.facts.isList(this.withoutNullish(this.typeAt(node))) && !!this.resolve(node).page;
  }

  /**
   * A list of objects the code makes, from an array method of a list: `map` with a
   * callback returning object literals, and what keeps the elements of such a list
   * (`filter`, `slice`, `find`, ...). Undefined for anything else.
   */
  private listOfObjects(call: Ast.CallExpression, receiver: Ast.Node): Value | undefined {
    const member = this.calleeMember(this.skipOuter(call.expression));
    if (!member?.name) return undefined;
    // What the callback makes of each item: an object, or for `flatMap` a list of them.
    const made = (index: number, flat: boolean): Value | undefined => {
      const callback = call.arguments[index] && this.skipOuter(call.arguments[index]);
      if (!callback || !this.isFunctionLiteral(callback)) return undefined;
      const returned = this.returnsOf(callback as FnNode).flatMap((node) => {
        const inner = this.skipOuter(node);
        return flat && inner.kind === this.kind.ArrayLiteralExpression ? (inner as Ast.ArrayLiteralExpression).elements.filter((element) => element.kind !== this.kind.SpreadElement) : [node];
      });
      const value = this.union(returned);
      return value.members || value.lazy ? { ...value, page: true } : undefined;
    };
    // `Array.from(list, (item) => ({ item }))` is `list.map(...)`.
    if (member.name === 'from' && receiver.kind === this.kind.Identifier && (receiver as Ast.Identifier).text === 'Array' && call.arguments.length > 1) {
      const target = this.calleeTarget(call.expression);
      const handle = target?.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
      return !handle || isExternalPath(handle.path) ? made(1, false) : undefined;
    }
    if (!this.mayBeList(receiver)) return undefined;
    if (member.name === 'map' || member.name === 'flatMap') return made(0, member.name === 'flatMap');
    if (!ELEMENT_KEEPERS.has(member.name)) return undefined;
    const list = this.resolve(receiver);
    return list.page ? list : undefined;
  }

  // ---------------------------------------------------------------------------
  // Return summaries: what calls of project functions give back
  // ---------------------------------------------------------------------------

  /** Whether values of an object type, or of one member of a union, may hold schema data in their properties. */
  private typeHolds(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (!(type.flags & (TypeFlags.Object | TypeFlags.Union))) return false;
    let holds = this.holding.get(type.id);
    if (holds === undefined) {
      holds = type.flags & TypeFlags.Union
        ? (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.typeHolds(member))
        : this.recordSlots(type).length > 0 || this.indexHolds(type);
      this.holding.set(type.id, holds);
    }
    return holds;
  }

  /** `{ [key: \`item-${number}\`]: Todo }` (an object literal with a computed key): schema data under an index signature. */
  private indexHolds(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (!(type.flags & TypeFlags.Object) || this.facts.isList(type)) return false;
    const symbol = type.getSymbol();
    if (symbol && symbol.declarations.some((declaration) => declaration.path.includes('/node_modules/'))) return false;
    return this.checker.getIndexInfosOfType(type).some((info) => this.facts.carried(info.valueType).length > 0);
  }

  /**
   * What a function of this module returns, as far as schema data goes. Computed here,
   * where the function's own parameters resolve to its fragments, and replayed by
   * callers on what they pass (see `callResult`).
   */
  summaryOf(fn: FnNode): readonly Returned[] {
    const key = keyOf(fn);
    const known = this.summaries.get(key);
    if (known) return known;
    const name = this.functionName(fn) ?? 'this function';
    if (this.summarizing.has(key)) return [{ kind: 'opaque', why: `"${name}" returns the result of calling itself` }];
    // Operations get their names in source order, whichever module asks first.
    this.prepare();
    this.summarizing.add(key);
    const returns = this.returnsOf(fn).filter((node) => !this.primitiveOnly(node));
    this.prefetchTypes(returns);
    const summary = this.withQueryTypes(fn, name, this.summarize(fn, name, returns, [], 0), []);
    this.summarizing.delete(key);
    this.summaries.set(key, summary);
    return summary;
  }

  /** A function literal `fn` returns, or a function declared in it that it returns by name. */
  private madeFunction(fn: FnNode, node: Ast.Node): FnNode | undefined {
    const k = this.kind;
    const expression = this.skipOuter(node);
    if (this.isFunctionLiteral(expression)) return expression;
    if (expression.kind !== k.Identifier) return undefined;
    const made = this.functionFromDeclaration(this.declarationOf(expression));
    return made && !same(made, fn) && made.getSourceFile().fileName === this.file && within(made, fn) ? made : undefined;
  }

  /** Fills in the type each member path of the function's own query data is on. */
  private withQueryTypes(fn: FnNode, name: string, items: readonly Returned[], path: readonly string[]): Returned[] {
    return items.map((item): Returned => {
      if (item.kind === 'function') return { kind: 'function', returns: this.withQueryTypes(fn, name, item.returns, [...path, CALLED]) };
      if (item.kind === 'object') {
        const members = new Map<string, readonly Returned[]>();
        for (const [member, nested] of item.members) members.set(member, this.withQueryTypes(fn, name, nested, [...path, member]));
        return item.list ? { kind: 'object', members, list: true } : { kind: 'object', members };
      }
      if (item.kind !== 'query') return item;
      const own = this.ownReturns.get(keyOf(fn))?.get(path.join('.'));
      const typenames = [...new Set(own?.targets.flatMap((target) => this.schema.possibleTypes(target.set.type)) ?? [])].sort();
      const on = own?.targets.every((target) => target.set.type === own.targets[0]!.set.type)
        ? own.targets[0]!.set.type
        : this.schema.typeConditionFor(typenames);
      if (!on) return { kind: 'opaque', why: `"${name}" returns data of types no GraphQL type covers` };
      const whole = !!own?.targets.length && own.targets.every((target) => this.wholeResults.has(target.root as FragmentIR) && target.set === target.root.set);
      return whole ? { kind: 'query', on, whole } : { kind: 'query', on };
    });
  }

  private summarize(fn: FnNode, name: string, nodes: readonly Ast.Node[], path: readonly string[], depth: number): Returned[] {
    const out: Returned[] = [];
    for (const node of nodes) {
      // A function it makes: callers read what calling it returns.
      const made = depth < 4 ? this.madeFunction(fn, node) : undefined;
      if (made) {
        const returns = this.returnsOf(made).filter((returned) => !this.primitiveOnly(returned));
        this.prefetchTypes(returns);
        const items = this.summarize(fn, name, returns, [...path, CALLED], depth + 1);
        if (items.length) out.push({ kind: 'function', returns: items });
        continue;
      }
      const carried = this.carriedAt(node).length > 0;
      // An object literal may hold functions it makes, which no type says carry data, and
      // a value of a type parameter is whatever the caller passes (`<T>(t: T) => ({ item: t })`).
      if (!carried && !this.typeHolds(this.typeAt(node)) && this.skipOuter(node).kind !== this.kind.ObjectLiteralExpression &&
        !(this.inGeneric(node) && this.mentionsTypeParameter(this.typeAt(node), 0)) && !this.madeList(node)) continue;
      this.returned(fn, name, this.resolve(node), carried, node, path, depth, out);
    }
    return out;
  }

  private returned(
    fn: FnNode,
    name: string,
    value: Value,
    carried: boolean,
    node: Ast.Node,
    path: readonly string[],
    depth: number,
    out: Returned[],
  ): void {
    const opaque = (why: string, lost?: Lost) => void out.push(lost ? { kind: 'opaque', why, lost } : { kind: 'opaque', why });
    if (value.why === REPORTED) return opaque(REPORTED);
    let own = false;
    for (const target of value.targets) {
      const root = target.root;
      // Data of an operation this module starts, or that a function it calls returns (a
      // consumer fragment): callers read it through consumer fragments of their own.
      if (root.kind === 'operation' || (root.kind === 'fragment' && this.consumers.has(root))) {
        let byPath = this.ownReturns.get(keyOf(fn));
        if (!byPath) this.ownReturns.set(keyOf(fn), (byPath = new Map()));
        const pathKey = path.join('.');
        let entry = byPath.get(pathKey);
        if (!entry) byPath.set(pathKey, (entry = { path, targets: [], site: node }));
        if (!entry.targets.includes(target)) entry.targets.push(target);
        own = true;
        continue;
      }
      const owned = root.kind === 'fragment' && this.fragmentFns.get(root) === fn;
      const slot = owned ? this.entryOf(fn)?.slots.find((candidate) => candidate.fragment === root.name) : undefined;
      const steps = slot && this.stepsTo(root.set, target.set);
      if (!slot || !steps) {
        opaque(`"${name}" returns data it does not get through its parameters`);
        continue;
      }
      if (steps.some((step) => step.args.some(dependsOnVariable))) {
        opaque(`"${name}" returns a field read with arguments that depend on its parameters`);
        continue;
      }
      out.push({ kind: 'slot', index: slot.index, path: slot.path, steps });
    }
    if (own) out.push({ kind: 'query', on: '' });
    if (value.param) {
      if (same(value.param.fn, fn)) out.push({ kind: 'slot', index: value.param.index, path: value.param.path, steps: [] });
      else opaque(`"${name}" returns an object it does not get through its parameters`);
    }
    if ((value.members || value.lazy) && depth < 4) {
      const members = new Map<string, readonly Returned[]>();
      for (const [member, nodes] of value.members ?? []) {
        const summary = this.summarize(fn, name, nodes, [...path, member], depth + 1);
        if (summary.length) members.set(member, summary);
      }
      for (const [member, get] of value.lazy ?? []) {
        const summary: Returned[] = [];
        this.returned(fn, name, get(), false, node, [...path, member], depth + 1, summary);
        if (summary.length) members.set(member, summary);
      }
      // Properties under keys it cannot name: callers may read any of them under any key.
      const computed: Returned[] = [];
      for (const { get } of value.computed ?? []) this.returned(fn, name, get(), false, node, [...path, COMPUTED], depth + 1, computed);
      if (computed.length) members.set(COMPUTED, [...(members.get(COMPUTED) ?? []), ...computed]);
      out.push(value.page ? { kind: 'object', members, list: true } : { kind: 'object', members });
      if (value.open) opaque(`"${name}" returns an object with properties the compiler cannot follow`);
    }
    // A feed (`Pages<Todo>`) carries its pages' types; they are summarized as `pages`.
    // A list of objects the code made (`todos.map((todo) => ({ todo }))`) is summarized by its members.
    if (carried && !value.targets.length && !value.param && !value.feed && !value.page) {
      opaque(value.why ?? `"${name}" returns "${this.text(node)}", which cannot be traced`, value.lost ?? this.lossIn(node));
    }
  }

  /** The fields from a slot's selection down to one of its nested selections. */
  private stepsTo(from: SelectionSet, to: SelectionSet): ReturnStep[] | undefined {
    if (from === to) return [];
    for (const field of from.fields.values()) {
      if (!field.set) continue;
      const rest = this.stepsTo(field.set, to);
      if (rest) return [{ name: field.name, key: field.key, args: field.args, on: this.schema.possibleTypes(from.type) }, ...rest];
    }
    for (const inline of from.inline.values()) {
      const rest = this.stepsTo(inline, to);
      if (rest) return rest;
    }
    return undefined;
  }

  /**
   * The result of calling a project function: its summary replayed on what this call
   * passes, so reads of the result select on the caller's own data.
   */
  private callResult(call: Ast.CallExpression, fn: FnNode): Value | undefined {
    const summary = this.host.summaryFor(fn);
    if (!summary.length) return undefined;
    return this.mergeLost(summary.map((returned) => this.fromReturned(returned, call, fn, [])));
  }

  private fromReturned(returned: Returned, call: Ast.CallExpression, fn: FnNode, path: readonly string[]): Value {
    switch (returned.kind) {
      case 'opaque':
        return returned.lost ? { targets: EMPTY.targets, why: returned.why, lost: returned.lost } : { targets: EMPTY.targets, why: returned.why };
      case 'query': {
        const consumer = this.consumerFragment(call, fn, path, returned.on);
        if (consumer && returned.whole) this.wholeResults.add(consumer);
        if (consumer) return { targets: [{ set: consumer.set, root: consumer }] };
        const name = this.functionName(fn) ?? 'the function';
        return {
          targets: EMPTY.targets,
          why: `"${this.text(call.expression)}" runs "${name}", which returns data of its own query, and only calls the compiler can follow ` +
            `to it get their reads added to that query: call it by name (${name}(...)), through a const, a property of a const object, or a conditional`,
        };
      }
      case 'function': {
        const result = memo(() => this.mergeLost(returned.returns.map((item) => this.fromReturned(item, call, fn, [...path, CALLED]))));
        return { targets: EMPTY.targets, result };
      }
      case 'object': {
        const lazy = new Map<string, () => Value>();
        let computed: ComputedMember[] | undefined;
        for (const [name, members] of returned.members) {
          const get = memo(() => this.mergeLost(members.map((member) => this.fromReturned(member, call, fn, [...path, name]))));
          if (name === COMPUTED) computed = [{ get }];
          else lazy.set(name, get);
        }
        return returned.list ? { targets: EMPTY.targets, lazy, computed, page: true } : { targets: EMPTY.targets, lazy, computed };
      }
      case 'slot': {
        const arg = call.arguments[returned.index];
        if (!arg || arg.kind === this.kind.SpreadElement) {
          return {
            targets: EMPTY.targets,
            why: `"${this.text(call.expression)}" returns what is passed as its argument ${returned.index + 1}, and this call does not pass it`,
          };
        }
        let value = this.resolve(arg);
        for (const segment of returned.path) {
          if (value.why && !value.targets.length) break;
          value = this.memberOf(value, segment, arg, undefined);
        }
        if (!returned.steps.length) return value;
        let targets = value.targets;
        if (!targets.length) return { targets, why: value.why ?? `"${this.text(arg)}" cannot be traced` };
        for (const step of returned.steps) targets = this.selectField(targets, step.on, step.name, call, step);
        return { targets };
      }
    }
  }

  /**
   * Whether a call runs `fn` in a way its module finds the call (see
   * `Compiler.consumersOf`): by its name, through imports, or through bindings that do
   * not change (see `calledFunctions`).
   */
  private callsFunction(call: Ast.CallExpression, fn: FnNode): boolean {
    if (this.isDirectCall(call, fn)) return true;
    return !!this.calledFunctions(call.expression)?.some((other) => same(other, fn));
  }

  /**
   * The functions a callee runs, followed through bindings that cannot change: a `const`
   * initialized with one (`const useData = useViewer`), a property of a `const` object
   * literal the module does not write (`const hooks = { useViewer }`, `hooks.useViewer`),
   * and both branches of a conditional. Undefined when any of them cannot be followed.
   * Only syntax the hook's module follows back from the function is accepted, so both
   * agree on which calls read its data.
   */
  calledFunctions(expression: Ast.Node, depth = 0): FnNode[] | undefined {
    if (depth > 6) return undefined;
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (this.isFunctionLiteral(node)) return [node];
    if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      const whenTrue = this.calledFunctions(conditional.whenTrue, depth + 1);
      const whenFalse = whenTrue && this.calledFunctions(conditional.whenFalse, depth + 1);
      return whenTrue && whenFalse && [...whenTrue, ...whenFalse.filter((fn) => !whenTrue.some((other) => same(other, fn)))];
    }
    const fromDeclaration = (declaration: Ast.Node | undefined): FnNode[] | undefined => {
      if (!declaration) return undefined;
      if (this.isFnNode(declaration)) return declaration.body ? [declaration] : undefined;
      // `const [run] = useAction(fn)`: `run` runs `fn`.
      if (declaration.kind === k.BindingElement) {
        const action = this.functionFromDeclaration(declaration);
        const pattern = declaration.parent?.parent;
        return action && pattern?.kind === k.VariableDeclaration && this.isConstName((pattern as Ast.VariableDeclaration).name) ? [action] : undefined;
      }
      if (declaration.kind !== k.VariableDeclaration) return undefined;
      const variable = declaration as Ast.VariableDeclaration;
      if (variable.name.kind !== k.Identifier || !variable.initializer || !this.isConstName(variable.name)) return undefined;
      return this.calledFunctions(variable.initializer, depth + 1);
    };
    if (node.kind === k.Identifier) return fromDeclaration(this.declarationOf(node));
    if (node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) return undefined;
    const access = node as Ast.PropertyAccessExpression;
    const target = this.calleeTarget(node, 'literal');
    if (!target) return undefined;
    const handle = target.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
    const named = handle?.resolve();
    if (named && this.isFnNode(named)) return named.body ? [named] : undefined; // a namespace import, a method
    // A property of a constant object literal.
    const object = this.skipOuter(access.expression);
    const declaration = object.kind === k.Identifier ? this.declarationOf(object) : undefined;
    if (!declaration || declaration.kind !== k.VariableDeclaration) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    const literal = variable.initializer && this.skipOuter(variable.initializer);
    if (variable.name.kind !== k.Identifier || !this.isConstName(variable.name) || literal?.kind !== k.ObjectLiteralExpression) return undefined;
    let value: Ast.Node | undefined;
    for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
      // A spread after the property may replace it.
      if (property.kind === k.SpreadAssignment) value = undefined;
      else if (this.nameOfProperty((property as Ast.PropertyAssignment).name) === target.text) {
        value = property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
          : property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : undefined;
      }
    }
    if (!value) return undefined;
    // The property is written somewhere it is visible, on an object that may be this one
    // (see `writtenAfter`): it may hold another function by the call.
    if (declaration.getSourceFile().fileName !== this.file) return undefined;
    const roots = new Set([keyOf(declaration)]);
    // Another `const` made with its own literal holds another object.
    const otherLiteral = (receiver: Ast.Node) => {
      const node = this.skipOuter(receiver);
      const other = node.kind === k.Identifier ? this.declarationOf(node) : undefined;
      if (!other || other.kind !== k.VariableDeclaration || same(other, declaration)) return false;
      const { name, initializer } = other as Ast.VariableDeclaration;
      return this.isConstName(name) && !!initializer && this.skipOuter(initializer).kind === k.ObjectLiteralExpression;
    };
    const written = this.fieldSitesIn(this.scopeNode(declaration)).sites.some((site) =>
      !site.binding && this.overlap(site.names, this.named(target.text)) !== undefined &&
      !(site.receiver && (site.path?.length ? false : otherLiteral(site.receiver))) &&
      !(site.receiver && this.differs(site.receiver, site.path ?? [], { roots, at: site.site })));
    if (written) return undefined;
    return value.kind === k.Identifier ? fromDeclaration(this.declarationOf(value)) : this.calledFunctions(value, depth + 1);
  }

  /** Whether a call names a function directly (through imports), the way its module finds its call sites. */
  private isDirectCall(call: Ast.CallExpression, fn: FnNode): boolean {
    const k = this.kind;
    const symbol = this.calleeTarget(call.expression, 'literal')?.symbol;
    const declaration = (symbol?.valueDeclaration ?? symbol?.declarations[0])?.resolve();
    if (!declaration) return false;
    let target: Ast.Node | undefined = declaration;
    if (declaration.kind === k.VariableDeclaration) {
      const initializer = (declaration as Ast.VariableDeclaration).initializer;
      target = initializer && this.skipOuter(initializer);
    }
    return same(target, fn);
  }

  /**
   * Name of the consumer fragments of a direct call of `fn` in this module:
   * `<Module>_<function>_<callee>`, with an ordinal when the function calls it more
   * than once. Only syntax goes into it, so both modules compute the same name in any
   * order. Undefined when the call is not direct.
   */
  /**
   * The calls of this module that run `fn` the way `consumerBase` accepts, with their
   * consumer base names, in source order.
   */
  callersOf(fn: FnNode): { base: string; start: number }[] {
    const k = this.kind;
    const calls = this.prepare().calls.filter((call): call is Ast.CallExpression => call.kind === k.CallExpression);
    if (!this.calleesFetched) {
      this.calleesFetched = true;
      this.prefetchSymbols(calls.flatMap((call) => {
        const name = this.nameNodeOf(call.expression);
        return name ? [name] : [];
      }));
    }
    const out: { base: string; start: number }[] = [];
    for (const call of calls) {
      const base = this.consumerBase(call, fn);
      if (base) out.push({ base, start: call.pos });
    }
    return out;
  }

  consumerBase(call: Ast.CallExpression, fn: FnNode): string | undefined {
    // A definition is run by passing it, not by calling it: named after the definition.
    const use = this.isFunctionLiteral(fn) && this.definitionUse(call);
    if (use) return use.kind !== 'preload' && use.kind !== 'live' && same(use.fn, fn) ? this.consumerBases().get(`${keyOf(call)}#definition`) : undefined;
    if (!this.callsFunction(call, fn)) return undefined;
    const callee = this.skipOuter(call.expression);
    if (callee.kind !== this.kind.ConditionalExpression) return this.consumerBases().get(keyOf(call));
    // A conditional callee: named after the branch that runs it.
    for (const branch of this.branchesOf(callee)) {
      const name = this.branchName(branch);
      if (name !== undefined && this.calledFunctions(branch)?.some((other) => same(other, fn))) return this.consumerBases().get(`${keyOf(call)}#${name}`);
    }
    return undefined;
  }

  /** The branches of nested conditionals, outermost first. */
  private branchesOf(conditional: Ast.Node): Ast.Node[] {
    const node = this.skipOuter(conditional);
    if (node.kind !== this.kind.ConditionalExpression) return [node];
    return [...this.branchesOf((node as Ast.ConditionalExpression).whenTrue), ...this.branchesOf((node as Ast.ConditionalExpression).whenFalse)];
  }

  /** The name a callee is known by: `f` for `f`, `o.f`, `o['f']` or `o[key]` (`const key = 'f'`). */
  private branchName(node: Ast.Node): string | undefined {
    const k = this.kind;
    const callee = this.skipOuter(node);
    if (callee.kind === k.Identifier) return (callee as Ast.Identifier).text;
    if (callee.kind === k.PropertyAccessExpression) return (callee as Ast.PropertyAccessExpression).name.text;
    if (callee.kind === k.ElementAccessExpression) return this.calleeTarget(callee, 'literal')?.text;
    return undefined;
  }

  /** The consumer base name of every call in the module that names its callee, computed in one pass. */
  private consumerBases(): ReadonlyMap<string, string> {
    if (this.bases) return this.bases;
    const k = this.kind;
    const bases = new Map<string, string>();
    const ordinals = new Map<string, number>();
    const owners = new Map<string, string | undefined>();
    // The named function a call is in, by the key of the function it is directly in.
    const ownerName = (node: Ast.Node): string | undefined => {
      let parent = node.parent;
      while (parent && !this.isFnNode(parent)) parent = parent.parent;
      if (!parent) return undefined;
      const key = keyOf(parent);
      if (owners.has(key)) return owners.get(key);
      const name = this.functionName(parent) ?? ownerName(parent);
      owners.set(key, name);
      return name;
    };
    const ownerKey = (node: Ast.Node): string => {
      for (let parent = node.parent; parent; parent = parent.parent) {
        if (this.isFnNode(parent) && this.functionName(parent)) return keyOf(parent);
      }
      return '';
    };
    // Calls are collected in source order, so ordinals count the calls before each one.
    for (const call of this.prepare().calls) {
      if (call.kind !== k.CallExpression) continue;
      const callee = this.skipOuter((call as Ast.CallExpression).expression);
      const name = (name: string, key: string) => {
        const counter = `${ownerKey(call)}:${name}`;
        const ordinal = (ordinals.get(counter) ?? 0) + 1;
        ordinals.set(counter, ordinal);
        const base = `${this.qualifiedName(ownerName(call))}_${graphqlName(name)}`;
        bases.set(key, ordinal > 1 ? `${base}_${ordinal}` : base);
      };
      if (callee.kind === k.ConditionalExpression) {
        // Each branch runs a function of its own: `(a ? useA : useB)()` reads through both.
        const names = this.branchesOf(callee).map((branch) => this.branchName(branch));
        for (const branch of new Set(names)) if (branch !== undefined) name(branch, `${keyOf(call)}#${branch}`);
        continue;
      }
      const named = this.branchName(callee);
      if (named !== undefined) name(named, keyOf(call));
      // `startQuery(issue, n)`: what it reads is named after the definition, `<Module>_<function>_issue`.
      const use = this.definitionUse(call as Ast.CallExpression);
      const definition = use && use.kind !== 'preload' && use.kind !== 'live' ? this.branchName(use.arg) : undefined;
      if (definition !== undefined) name(definition, `${keyOf(call)}#definition`);
    }
    return (this.bases = bases);
  }

  /** The fragment a direct call reads what `fn` returns at a member path through. */
  private consumerFragment(call: Ast.CallExpression, fn: FnNode, path: readonly string[], on: string): FragmentIR | undefined {
    const base = this.consumerBase(call, fn);
    if (!base) return undefined;
    const name = consumerName(base, path);
    let fragment = this.fragments.get(name);
    if (fragment && !this.consumers.has(fragment)) {
      this.report('error', codes.duplicateName, call,
        `The fragment for what this call returns is named "${name}", like another fragment of this module. Rename one of the functions.`);
      return undefined;
    }
    if (!fragment) {
      fragment = {
        kind: 'fragment',
        name,
        on,
        file: this.file,
        set: createSelectionSet(on),
        arguments: [],
        start: call.getStart(this.sourceFile),
        end: call.end,
        consumer: this.functionName(fn) ?? this.text(call.expression),
      };
      this.fragments.set(name, fragment);
      this.consumers.set(fragment, fragment.consumer!);
      if (this.isDefinitionCallback(fn)) this.definitionConsumers.add(fragment);
      this.feeds.add(fn.getSourceFile().fileName);
    }
    return fragment;
  }

  /** Every call of a function returning its own query data needs its consumer fragments, read or not. */
  private ensureConsumers(calls: readonly CallLike[]): void {
    const k = this.kind;
    const candidates = calls.filter((call): call is Ast.CallExpression => call.kind === k.CallExpression && !this.operationsByCall.get(keyOf(call)));
    this.prefetchTypes(candidates);
    for (const call of candidates) {
      const use = this.definitionUse(call);
      if (use) {
        if (use.kind !== 'preload' && use.kind !== 'live' && use.fn) this.visitQueryReturns(this.host.summaryFor(use.fn), [], (path, on) => this.consumerFragment(call, use.fn!, path, on));
        continue;
      }
      // A structural return type (`(): { text: string } => todo`) hides the data, not the consumer fragments.
      if (!this.carriedAt(call).length && !this.typeHolds(this.typeAt(call)) && !this.isObjectish(this.typeAt(call))) continue;
      for (const fn of this.calleesOf(call)) {
        const visit = (items: readonly Returned[], path: readonly string[]) => {
          for (const item of items) {
            if (item.kind === 'query') this.consumerFragment(call, fn, path, item.on);
            else if (item.kind === 'object') for (const [name, nested] of item.members) visit(nested, [...path, name]);
            else if (item.kind === 'function') visit(item.returns, [...path, CALLED]);
          }
        };
        visit(this.host.summaryFor(fn), []);
      }
    }
  }

  /** Every member path of a summary that holds the function's own query data. */
  private visitQueryReturns(items: readonly Returned[], path: readonly string[], found: (path: readonly string[], on: string) => void): void {
    for (const item of items) {
      if (item.kind === 'query') found(path, item.on);
      else if (item.kind === 'object') for (const [name, nested] of item.members) this.visitQueryReturns(nested, [...path, name], found);
      else if (item.kind === 'function') this.visitQueryReturns(item.returns, [...path, CALLED], found);
    }
  }

  /**
   * Whether a callee may be a function another call returned: that call itself, a
   * binding it initializes (`const add = useAddTodo()`, `const { add } = useActions()`),
   * or a property of one.
   */
  private isCallResult(callee: Ast.Node, depth = 0): boolean {
    const k = this.kind;
    const node = this.skipOuter(callee);
    if (node.kind === k.CallExpression || node.kind === k.AwaitExpression) return true;
    if (node.kind === k.PropertyAccessExpression) return depth < 4 && this.isCallResult((node as Ast.PropertyAccessExpression).expression, depth + 1);
    if (node.kind !== k.Identifier) return false;
    let declaration = this.declarationOf(node);
    if (!declaration || declaration.getSourceFile().fileName !== this.file) return false;
    while (declaration.kind === k.BindingElement) declaration = declaration.parent.parent;
    if (declaration.kind !== k.VariableDeclaration) return false;
    const initializer = (declaration as Ast.VariableDeclaration).initializer;
    return !!initializer && depth < 4 && this.isCallResult(initializer, depth + 1);
  }

  /** The project functions a call runs, as `resolveCall` follows them: each branch of a conditional callee, or its signature's. */
  private calleesOf(call: Ast.CallExpression): FnNode[] {
    const callee = this.skipOuter(call.expression);
    if (callee.kind === this.kind.ConditionalExpression) {
      const fns = this.calledFunctions(callee);
      if (fns?.length) return fns;
    }
    const signature = this.signatureOf(call);
    const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
    if (!declaration || isExternalPath(declaration.path)) return [];
    const resolved = declaration.resolve();
    const fn = resolved && this.isFnNode(resolved) ? this.implementationOf(resolved) : undefined;
    return fn ? [fn] : [];
  }

  /** Spreads the consumer fragments of every direct call on what a function returns from its own query. */
  private spreadConsumers(fn: FnNode): void {
    const own = this.ownReturns.get(keyOf(fn));
    if (!own) return;
    const consumers = this.host.consumersOf(fn);
    for (const { path, targets, site } of own.values()) {
      const start = site.getStart(this.sourceFile);
      for (const consumer of consumers) {
        const name = consumerName(consumer.base, path);
        for (const target of targets) {
          const key = `${consumer.file}#${name}`;
          if (!target.set.spreads.has(key)) {
            target.set.spreads.set(key, {
              name, file: consumer.file, cond: null, passed: NOTHING_PASSED, start, end: site.end,
              ...(path.includes(CALLED) ? { optional: true as const } : {}),
            });
          }
        }
      }
    }
  }

  /**
   * The name of a library hook that keeps a value across renders (`useState`,
   * `useRef`, `useContext`, a store's hook). Hooks that recompute from the current
   * render's values are not among them.
   */
  private stateHook(callee: Ast.Node): string | undefined {
    const name = this.hookName(callee);
    if (!name || !/^use[A-Z0-9]/.test(name) || RENDER_HOOKS.has(name)) return undefined;
    return name;
  }

  /**
   * The name a callee is declared with, through imports and re-exports under another
   * name (`useState as state`), namespaces (`R.state`), keys (`R['state']`, `R[key]`)
   * and `const` aliases (see `calleeTarget`).
   */
  private hookName(callee: Ast.Node): string | undefined {
    const target = this.calleeTarget(callee);
    return target && (target.symbol?.name ?? target.text);
  }

  /**
   * Whether `name` (the `value` of `count.value`, the `peek` of `count.peek()`) is a member
   * of a `@preact/signals` signal, recognised by the symbol it resolves to: declared by a
   * signal class or interface of a signals module (for a union, by every member).
   */
  private isSignalMember(name: Ast.Node): boolean {
    const k = this.kind;
    if (name.kind !== k.Identifier) return false;
    const text = (name as Ast.Identifier).text;
    if (text !== 'value' && text !== 'peek') return false;
    const key = keyOf(name);
    const known = this.signalMembers.get(key);
    if (known !== undefined) return known;
    const symbol = this.symbolAt(name);
    const result = !!symbol && symbol.declarations.length > 0 && symbol.declarations.every((handle) => {
      const declaration = handle.resolve();
      const owner = declaration?.parent;
      if (!owner || (owner.kind !== k.ClassDeclaration && owner.kind !== k.InterfaceDeclaration)) return false;
      const ownerName = (owner as Ast.ClassDeclaration).name;
      if (!ownerName || !SIGNAL_TYPES.has(ownerName.text)) return false;
      if (SIGNAL_PATH.test(handle.path)) return true;
      for (let node: Ast.Node | undefined = owner.parent; node; node = node.parent) {
        if (node.kind !== k.ModuleDeclaration) continue;
        const moduleName = (node as Ast.ModuleDeclaration).name;
        return moduleName.kind === k.StringLiteral && SIGNAL_MODULE.test((moduleName as Ast.StringLiteral).text);
      }
      return false;
    });
    this.signalMembers.set(key, result);
    return result;
  }

  /**
   * A read of a signal's current value, `count.value` or `count.peek()`: the signal
   * (`count`), or undefined. Signals are state: what a component reads of them is known
   * when its query starts, and writing them renders it again. The one place that decides
   * what a signal read is.
   */
  signalRead(expression: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    let node = this.skipOuter(expression);
    if (node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      if (call.arguments.length || call.questionDotToken) return undefined;
      node = this.skipOuter(call.expression);
      if (node.kind !== k.PropertyAccessExpression || (node as Ast.PropertyAccessExpression).name.text !== 'peek') return undefined;
    } else if (node.kind !== k.PropertyAccessExpression || (node as Ast.PropertyAccessExpression).name.text !== 'value') {
      return undefined;
    }
    const access = node as Ast.PropertyAccessExpression;
    return this.isSignalMember(access.name) ? access.expression : undefined;
  }

  /**
   * What a callee names, as every classification of calls sees it (library hooks,
   * project hooks, built-in mutators): the binding or property it reads through dots
   * (`o.f`), literal brackets (`o['f']`), keys the checker knows are one string
   * (`o[key]` with `const key = 'f'`) and `const` aliases (`const f = o.f`), with its
   * symbol through imports, namespaces and re-exports. `receiver` is what a property is
   * read from. Undefined for a callee that names nothing the compiler can tell.
   * Calls of project functions take only `literal` keys and no destructuring: the
   * function's module finds its call sites by syntax (see `Compiler.callsThrough`), and
   * both have to agree.
   */
  private calleeTarget(callee: Ast.Node, keys: 'literal' | 'typed' = 'typed', depth = 0): CalleeTarget | undefined {
    const k = this.kind;
    const node = this.skipOuter(callee);
    let name: Ast.Node;
    let text: string | undefined;
    let receiver: Ast.Node | undefined;
    let literal = true;
    if (node.kind === k.Identifier) {
      name = node;
      text = (node as Ast.Identifier).text;
    } else if (node.kind === k.PropertyAccessExpression) {
      name = (node as Ast.PropertyAccessExpression).name;
      text = (name as Ast.Identifier).text;
      receiver = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    } else if (node.kind === k.ElementAccessExpression) {
      name = this.skipOuter((node as Ast.ElementAccessExpression).argumentExpression);
      receiver = this.skipOuter((node as Ast.ElementAccessExpression).expression);
      text = this.literalKey(name);
      if (text === undefined && keys === 'typed') {
        literal = false;
        const names = this.computedNames(name);
        text = names?.length === 1 ? names[0] : undefined;
      }
    } else {
      return undefined;
    }
    if (text === undefined) return undefined;
    let symbol = literal ? this.symbolAt(name) : undefined;
    if (!symbol && receiver) symbol = this.checker.getPropertyOfType(this.typeAt(receiver), text);
    if (symbol && symbol.flags & this.host.backend.sync.SymbolFlags.Alias) symbol = this.facts.aliased(symbol);
    // `const f = o.f`: what the alias was initialized with.
    const handle = symbol && (symbol.valueDeclaration ?? symbol.declarations[0]);
    const declaration = depth < 4 && handle && !isExternalPath(handle.path) ? handle.resolve() : undefined;
    if (declaration?.kind === k.VariableDeclaration) {
      const variable = declaration as Ast.VariableDeclaration;
      const initializer = variable.initializer && this.skipOuter(variable.initializer);
      if (initializer && variable.name.kind === k.Identifier && this.isConstName(variable.name) &&
          (initializer.kind === k.Identifier || initializer.kind === k.PropertyAccessExpression || initializer.kind === k.ElementAccessExpression)) {
        const aliased = this.calleeTarget(initializer, keys, depth + 1);
        if (aliased) return aliased;
      }
    }
    // `const { later } = R`: the property of what is destructured.
    if (keys === 'typed' && declaration?.kind === k.BindingElement && declaration.parent?.kind === k.ObjectBindingPattern) {
      const element = declaration as Ast.BindingElement;
      const variable = declaration.parent.parent;
      const initializer = variable?.kind === k.VariableDeclaration && (variable as Ast.VariableDeclaration).initializer;
      const property = this.nameOfProperty(element.propertyName ?? element.name);
      if (initializer && property !== undefined && !element.dotDotDotToken && element.name && this.isConstName(element.name)) {
        const from = this.skipOuter(initializer);
        let held = this.checker.getPropertyOfType(this.typeAt(from), property);
        if (held && held.flags & this.host.backend.sync.SymbolFlags.Alias) held = this.facts.aliased(held);
        return { name, text: property, receiver: from, symbol: held };
      }
    }
    return { name, text, receiver, symbol };
  }

  /** Why a value that lives across renders is not traced, and what to do instead. */
  /**
   * `const [items, setItems] = useState(...)` where the setter appends to the list
   * (`setItems((previous) => [...previous, ...more])`): pages kept in state.
   */
  private accumulates(call: Ast.CallExpression): boolean {
    const k = this.kind;
    const declaration = call.parent;
    if (declaration?.kind !== k.VariableDeclaration) return false;
    const pattern = (declaration as Ast.VariableDeclaration).name;
    if (pattern.kind !== k.ArrayBindingPattern) return false;
    const [value, setter] = (pattern as Ast.ArrayBindingPattern).elements;
    if (value?.kind !== k.BindingElement || setter?.kind !== k.BindingElement || !this.isListValue(value)) return false;
    const name = (setter as Ast.BindingElement).name;
    if (name?.kind !== k.Identifier) return false;
    let found = false;
    const visit = (node: Ast.Node) => {
      if (found) return;
      if (node.kind === k.CallExpression) {
        const update = node as Ast.CallExpression;
        const fn = update.arguments[0] && this.skipOuter(update.arguments[0]);
        const previous = fn && this.isFunctionLiteral(fn) ? fn.parameters[0]?.name : undefined;
        if (previous?.kind === k.Identifier && this.skipOuter(update.expression).kind === k.Identifier &&
            (this.skipOuter(update.expression) as Ast.Identifier).text === (name as Ast.Identifier).text &&
            same(this.declarationOf(update.expression), setter)) {
          const spreads = (expression: Ast.Node): boolean => {
            const inner = this.skipOuter(expression);
            return inner.kind === k.ArrayLiteralExpression && (inner as Ast.ArrayLiteralExpression).elements.some((element) =>
              element.kind === k.SpreadElement && this.text((element as Ast.SpreadElement).expression) === (previous as Ast.Identifier).text);
          };
          found = this.returnsOf(fn as FnNode).some(spreads);
        }
      }
      node.forEachChild(visit);
    };
    let scope: Ast.Node = call;
    while (scope.parent && !this.isFunctionBoundary(scope)) scope = scope.parent;
    visit(scope);
    return found;
  }

  private acrossRenders(what: string): string {
    return `${what} keeps its value across renders, so it may hold data of a query that has changed since (context is followed; state and refs are not). ` +
      'Keep the id instead (in state, a ref or a store) and look the object up in the current data, ' +
      'e.g. todos.find((todo) => todo.id === selectedId), which the compiler can follow';
  }

  private resolveDeclaration(declaration: Ast.Node): Value {
    const k = this.kind;
    let value: Value;
    let source: Ast.Node | undefined;
    switch (declaration.kind) {
      case k.VariableDeclaration: {
        const variable = declaration as Ast.VariableDeclaration;
        value = this.resolveVariable(variable);
        source = variable.initializer;
        break;
      }
      case k.BindingElement:
        value = this.resolveBindingElement(declaration as Ast.BindingElement);
        source = (declaration as Ast.BindingElement).name;
        break;
      case k.Parameter:
        value = this.resolveParameter(declaration as Ast.ParameterDeclaration);
        source = declaration;
        break;
      default:
        return EMPTY;
    }
    const name = (declaration as Ast.VariableDeclaration).name;
    if (declaration.kind === k.VariableDeclaration && source) value = this.withFills(value, name, source);
    const writes = this.writesOf(name);
    if (!writes.length) return value;
    // What the declaration starts out with cannot be traced: neither can the binding.
    if (!value.targets.length && !value.param && source && this.carriedAt(source).length) return value;
    return this.withWrites(value, name as Ast.Identifier, writes);
  }

  // ---------------------------------------------------------------------------
  // Writes: bindings that are assigned after their declaration
  // ---------------------------------------------------------------------------

  private isAssignment(node: Ast.Node): node is Ast.BinaryExpression {
    const k = this.kind;
    if (node.kind !== k.BinaryExpression) return false;
    const operator = (node as Ast.BinaryExpression).operatorToken.kind;
    return operator >= k.FirstAssignment && operator <= k.LastAssignment;
  }

  /** Every name this module may assign to: a cheap filter before asking the checker. */
  private assignedNames(): Set<string> {
    if (this.writtenNames) return this.writtenNames;
    const k = this.kind;
    const names = new Set<string>();
    const { NodeFlags } = this.host.backend.ast;
    const collect = (node: Ast.Node) => {
      if (node.kind === k.Identifier) names.add((node as Ast.Identifier).text);
      node.forEachChild(collect);
    };
    const visit = (node: Ast.Node) => {
      if (this.isAssignment(node)) collect(node.left);
      else if (node.kind === k.PrefixUnaryExpression || node.kind === k.PostfixUnaryExpression) {
        const unary = node as Ast.PrefixUnaryExpression;
        if (unary.operator === k.PlusPlusToken || unary.operator === k.MinusMinusToken) collect(unary.operand);
      } else if (node.kind === k.ForOfStatement || node.kind === k.ForInStatement) {
        const initializer = (node as Ast.ForOfStatement).initializer;
        if (initializer.kind !== k.VariableDeclarationList) collect(initializer);
      } else if (node.kind === k.VariableDeclarationList && !(node.flags & (NodeFlags.Let | NodeFlags.Const | NodeFlags.Using))) {
        // `var` may declare the same binding again, which assigns it.
        for (const declaration of (node as Ast.VariableDeclarationList).declarations) collect(declaration.name);
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    return (this.writtenNames = names);
  }

  /** How the binding a declaration name introduces is written after it is declared. */
  private writesOf(name: Ast.Node): readonly Write[] {
    if (name.kind !== this.kind.Identifier || !this.assignedNames().has((name as Ast.Identifier).text)) return [];
    if (this.isConstName(name)) return [];
    const key = keyOf(name);
    const known = this.writes.get(key);
    if (known) return known;
    const out: Write[] = [];
    const symbol = this.checker.getSymbolAtLocation(name);
    if (symbol) {
      for (const handle of this.checker.getReferencesToSymbolInFile(this.file, symbol)) {
        const reference = handle.resolve();
        if (reference && !same(reference, name)) this.classifyWrite(reference, out);
      }
    }
    this.writes.set(key, out);
    return out;
  }

  /** A name declared by `const` (or `using`), possibly inside a destructuring pattern. */
  private isConstName(name: Ast.Node): boolean {
    const k = this.kind;
    let node = name.parent;
    while (node && (node.kind === k.BindingElement || node.kind === k.ObjectBindingPattern || node.kind === k.ArrayBindingPattern)) node = node.parent;
    if (!node || node.kind !== k.VariableDeclaration) return false;
    const list = node.parent;
    const { NodeFlags } = this.host.backend.ast;
    return !!list && list.kind === k.VariableDeclarationList && !!(list.flags & (NodeFlags.Const | NodeFlags.Using));
  }

  /** An imported binding declared with `let` or `var`, which its own module may change. */
  private importedLet(expression: Ast.Node): string | undefined {
    const k = this.kind;
    let found: string | undefined;
    const visit = (node: Ast.Node) => {
      if (found) return;
      if (node.kind === k.Identifier) {
        const parent = node.parent;
        if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, node)) return;
        const declaration = this.declarationOf(node);
        if (declaration && declaration.getSourceFile().fileName !== this.file && declaration.kind === k.VariableDeclaration &&
            !this.isConstName((declaration as Ast.VariableDeclaration).name)) {
          found = this.text(node);
        }
        return;
      }
      node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /** The first call in an expression, outside the functions written in it. */
  /**
   * The first part of a fragment's argument that is neither a constant nor a value every
   * query can compute (see `ambientOf`): a call, or a name, `prop` when it is a parameter
   * of the fragment's function. For NOGQL1005.
   */
  private unknownLeaf(expression: Ast.Node, fn: FnNode | undefined): { node: Ast.Node; prop: boolean } | undefined {
    const call = this.firstCall(expression);
    for (const reference of this.referencesIn(expression)) {
      if (call && within(reference, call)) continue;
      const ambient = this.ambientOf(reference);
      if (ambient && !('fail' in ambient)) continue;
      // A `const` of a literal is a constant.
      const root = this.rootOf(reference);
      const declaration = root.kind === this.kind.Identifier ? this.declarationOf(root as Ast.Identifier) : undefined;
      const initializer = declaration?.kind === this.kind.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
        ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      if (initializer && this.isLiteralish(initializer)) continue;
      const prop = !!fn && !!this.slotOf(reference, fn);
      return { node: reference, prop };
    }
    return call && !this.signalRead(call as Ast.CallExpression) && !this.contextHook(call as Ast.CallExpression) ? { node: call, prop: false } : undefined;
  }

  /** A literal, under parentheses and `as`. */
  private isLiteralish(node: Ast.Node): boolean {
    const k = this.kind;
    const inner = this.skipOuter(node);
    return inner.kind === k.StringLiteral || inner.kind === k.NumericLiteral || inner.kind === k.NoSubstitutionTemplateLiteral ||
      inner.kind === k.TrueKeyword || inner.kind === k.FalseKeyword || inner.kind === k.NullKeyword;
  }

  private firstCall(expression: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    let found: Ast.Node | undefined;
    const visit = (node: Ast.Node) => {
      if (found || this.isFnNode(node)) return;
      if ((node.kind === k.CallExpression || node.kind === k.NewExpression || node.kind === k.TaggedTemplateExpression) && !this.signalRead(node)) {
        found = node;
        return;
      }
      node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /** NOGQL1004 for an argument that calls a function: compute it first, then pass the result. */
  private callNotHoisted(expression: Ast.Node, call: Ast.Node, hint: string, pages: boolean): void {
    const text = this.text(expression);
    const callee = this.text((call as Ast.CallExpression).expression ?? (call as Ast.TaggedTemplateExpression).tag);
    // Named after the argument (a GraphQL name), unless the expression already uses it.
    const name = /^[A-Za-z_]\w*$/.test(hint) && !new RegExp(`\\b${hint}\\b`).test(text) && !RESERVED.has(hint) ? hint : `${/^[A-Za-z_]\w*$/.test(hint) ? hint : 'value'}Value`;
    const when = pages ? 'a page is requested' : `${START_QUERY}() runs`;
    const before = pages ? `${START_PAGES}()` : `${START_QUERY}()`;
    this.report('error', codes.notHoistable, expression,
      `"${text}" must be known when ${when}, but it calls ${callee}(), and calls are not moved to where the query starts. ` +
      `Compute the value before ${before} (const ${name} = ${text};) and pass ${name} instead.`,
      {
        help:
          `Compute the value before the query starts, and pass the result:\n` +
          `  - const query = ${before};\n  - ... { ${hint}: ${text} } ...\n` +
          `  + const ${name} = ${text};\n  + const query = ${before};\n  + ... { ${hint}: ${name} } ...\n` +
          `When it needs data of this query, read that in a child component with a query of its own, and pass it as a prop.`,
      });
  }

  /** The first binding in an expression that is assigned after it is declared, if any. */
  private reassignedBinding(expression: Ast.Node): Ast.Identifier | undefined {
    const k = this.kind;
    let found: Ast.Identifier | undefined;
    const visit = (node: Ast.Node) => {
      if (found) return;
      if (node.kind === k.Identifier) {
        const declaration = this.declarationOf(node);
        const name = declaration && (declaration as Ast.VariableDeclaration).name;
        if (
          declaration &&
          name &&
          declaration.getSourceFile().fileName === this.file &&
          (declaration.kind === k.VariableDeclaration || declaration.kind === k.BindingElement || declaration.kind === k.Parameter) &&
          this.writesOf(name).length
        ) {
          found = node as Ast.Identifier;
        }
        return;
      }
      // Only the object of `a.b` is a binding; `b` is a property name.
      if (node.kind === k.PropertyAccessExpression) return visit((node as Ast.PropertyAccessExpression).expression);
      if (this.isFunctionBoundary(node)) return;
      node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /** Adds what a reference to a binding writes to it, if it is written there at all. */
  private classifyWrite(reference: Ast.Node, out: Write[]): void {
    const k = this.kind;
    let node = reference;
    let parent = node.parent;
    while (
      parent &&
      (parent.kind === k.ParenthesizedExpression ||
        parent.kind === k.NonNullExpression ||
        parent.kind === k.AsExpression ||
        parent.kind === k.SatisfiesExpression ||
        parent.kind === k.TypeAssertionExpression)
    ) {
      node = parent;
      parent = node.parent;
    }
    if (parent && this.isAssignment(parent) && same(parent.left, node)) {
      const operator = parent.operatorToken.kind;
      // Arithmetic and concatenation (`+=`) cannot produce schema objects.
      if (
        operator === k.EqualsToken ||
        operator === k.QuestionQuestionEqualsToken ||
        operator === k.BarBarEqualsToken ||
        operator === k.AmpersandAmpersandEqualsToken
      ) {
        out.push({ kind: 'value', node: parent.right });
      } else {
        out.push({ kind: 'other', node: parent });
      }
      // `[x = fallback] = list`: the default is one value, the element another.
      if (operator === k.EqualsToken) this.destructuredWrite(parent, reference, out);
      return;
    }
    if (
      parent &&
      (parent.kind === k.PrefixUnaryExpression || parent.kind === k.PostfixUnaryExpression) &&
      ((parent as Ast.PrefixUnaryExpression).operator === k.PlusPlusToken || (parent as Ast.PrefixUnaryExpression).operator === k.MinusMinusToken)
    ) {
      out.push({ kind: 'other', node: parent });
      return;
    }
    if (parent && parent.kind === k.ForInStatement && same((parent as Ast.ForInStatement).initializer, node)) {
      out.push({ kind: 'other', node: parent });
      return;
    }
    // `var t = a; var t = b;`: every declaration after the first assigns the same binding.
    if (parent && parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).name, node)) {
      const declaration = parent as Ast.VariableDeclaration;
      if (declaration.initializer) out.push({ kind: 'value', node: declaration.initializer });
      else if (declaration.parent?.parent?.kind === k.ForOfStatement) {
        out.push({ kind: 'element', source: (declaration.parent.parent as Ast.ForOfStatement).expression });
      } else if (declaration.parent?.parent?.kind === k.ForInStatement) out.push({ kind: 'other', node: declaration });
      return;
    }
    if (parent && (parent.kind === k.BindingElement) && this.isVarRedeclaration(parent)) {
      out.push({ kind: 'opaque', node: reference });
      return;
    }
    this.destructuredWrite(node, reference, out);
  }

  /** A binding element of a `var` pattern (`var { t } = view`), which may declare a binding again. */
  private isVarRedeclaration(element: Ast.Node): boolean {
    const k = this.kind;
    let node: Ast.Node | undefined = element;
    while (node && (node.kind === k.BindingElement || node.kind === k.ObjectBindingPattern || node.kind === k.ArrayBindingPattern)) node = node.parent;
    return !!node && node.kind === k.VariableDeclaration && !this.isConstName((node as Ast.VariableDeclaration).name) &&
      !!node.parent && !(node.parent.flags & this.host.backend.ast.NodeFlags.Let);
  }

  /** `({ a: x } = value)`, `[x] = list`, `for (x of list)`: what `x` gets out of a pattern. */
  private destructuredWrite(start: Ast.Node, reference: Ast.Node, out: Write[]): void {
    const k = this.kind;
    // From the binding up to the pattern: property names, or null for list elements.
    const steps: (string | null)[] = [];
    let opaque = false;
    let node = start;
    for (;;) {
      const parent = node.parent;
      if (!parent) return;
      if (parent.kind === k.ShorthandPropertyAssignment && same((parent as Ast.ShorthandPropertyAssignment).name, node)) {
        const fallback = (parent as Ast.ShorthandPropertyAssignment).objectAssignmentInitializer;
        if (fallback) out.push({ kind: 'value', node: fallback });
        steps.push((node as Ast.Identifier).text);
        node = parent.parent;
      } else if (parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, node)) {
        const name = this.nameOfProperty((parent as Ast.PropertyAssignment).name);
        if (name === undefined) opaque = true;
        steps.push(name ?? '');
        node = parent.parent;
      } else if (parent.kind === k.SpreadAssignment) {
        opaque = true; // `{ ...rest } = value`: a copy of the remaining properties
        node = parent.parent;
      } else if (parent.kind === k.SpreadElement || parent.kind === k.ArrayLiteralExpression) {
        steps.push(null);
        node = parent.kind === k.SpreadElement ? parent.parent : parent;
      } else if (this.isAssignment(parent) && parent.operatorToken.kind === k.EqualsToken && same(parent.left, node)) {
        if (!steps.length) return; // a plain assignment, handled by the caller
        return this.pushPatternWrite(steps.reverse(), parent.right, reference, opaque, out);
      } else if (parent.kind === k.ForOfStatement && same((parent as Ast.ForOfStatement).initializer, node)) {
        return this.pushPatternWrite([null, ...steps.reverse()], (parent as Ast.ForOfStatement).expression, reference, opaque, out);
      } else {
        return; // a read
      }
      if (!node) return;
    }
  }

  private pushPatternWrite(steps: (string | null)[], source: Ast.Node, at: Ast.Node, opaque: boolean, out: Write[]): void {
    const names = steps.filter((step) => step !== null);
    if (opaque || names.length > 1 || (names.length === 1 && steps[0] === null)) out.push({ kind: 'opaque', node: at });
    else if (names.length === 1) out.push({ kind: 'member', source, name: names[0]!, at });
    else out.push({ kind: 'element', source });
  }

  /**
   * A list, `Map` or `Set` the code makes (`const byId = new Map()`) with what is put into
   * it afterwards: `push`, `unshift`, `splice`, `set` and `add` on the binding add what
   * they are given to what reads of it select on. Only while the binding is not handed
   * to project code or kept somewhere else, which could put more in: then it cannot be
   * traced, and the error says where it goes.
   */
  private withFills(value: Value, name: Ast.Node, initializer: Ast.Node): Value {
    const k = this.kind;
    if (name.kind !== k.Identifier) return value;
    const label = (name as Ast.Identifier).text;
    const inner = this.skipOuter(initializer);
    // `const acc = { open: [], done: [] }`: each list in it is filled through `acc.open`.
    if (inner.kind === k.ObjectLiteralExpression && (inner as Ast.ObjectLiteralExpression).properties.length && value.members && !value.lazy) {
      let members: Map<string, readonly Ast.Node[]> | undefined;
      for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
        if (property.kind !== k.PropertyAssignment || !this.isContainer((property as Ast.PropertyAssignment).initializer)) continue;
        const member = this.nameOfProperty(property.name!);
        if (!member) continue;
        const fills = this.fillsOf(name as Ast.Identifier, `${label}.${member}`, member);
        if (!fills?.length) continue;
        if (typeof fills === 'string') return { targets: EMPTY.targets, why: fills };
        const filled: Map<string, readonly Ast.Node[]> = members ??= new Map(value.members);
        filled.set(member, [...(filled.get(member) ?? []), ...fills]);
      }
      return members ? { ...value, members } : value;
    }
    if (!this.isContainer(initializer)) return value;
    // Typed to hold schema data and holding none where it is made: what is put in elsewhere is why it cannot be read.
    const fills = this.fillsOf(name as Ast.Identifier, label) ??
      (this.isEmptyContainer(inner) && !value.targets.length && !value.why && this.carriedAt(name).length ? this.fillsOf(name as Ast.Identifier, label, undefined, true) : undefined);
    if (!fills?.length) return value;
    if (typeof fills === 'string') return { targets: EMPTY.targets, why: fills };
    const put = this.union(fills);
    // (`{}` has no members of its own: what it holds is what is put in.)
    const merged = this.mergeLost([this.isEmptyLiteral(inner) ? EMPTY : value, put]);
    // What is put in is read out of the container itself (`m.set(key, [...(m.get(key) ?? []), todo])`): the other fills say what it holds.
    if (!merged.targets.length && !merged.why && !merged.members && !merged.lazy && fills.some((node) => this.resolve(node) === CYCLE)) return CYCLE;
    // A list of objects the code makes (`rows.push({ todo })`): each item has their members.
    return (put.members || put.lazy) && inner.kind === k.ArrayLiteralExpression ? { ...merged, page: true } : merged;
  }

  /**
   * What the code puts into a container it makes (`list.push(todo)`, `list[i] = todo`,
   * `map.set(key, todo)`), through its name, a `const` that names it again, or, with
   * `member`, a property of the object it is made in (`acc.open.push(todo)`). Undefined
   * when nothing put in may be schema data; why not, when it is handed to code that may
   * put other data in.
   */
  private fillsOf(name: Ast.Identifier, label: string, member?: string, force = false): Ast.Node[] | string | undefined {
    const k = this.kind;
    const escaped = name.text.replaceAll('$', '\\$');
    // A cheap filter before asking the checker for references: the module puts something into it
    // (`list.push(...)`, `(open ? a : b).push(...)`, `acc.open.push(...)`, `list[i] = ...`), or names it again (`const out = list`).
    const text = this.sourceFile.text;
    const path = member ? `\\s*\\.\\s*${member.replaceAll('$', '\\$')}` : '';
    if (!force && !new RegExp(`(^|[^\\w$])${escaped}${path}\\s*(:[^;)]*)?(\\)\\s*)?(\\.\\s*(push|unshift|splice|set|add)\\s*\\(|\\[[^\\]]*\\]\\s*=[^=])`).test(text) &&
        (member || !new RegExp(`=\\s*${escaped}\\s*[;\\n]`).test(text))) return undefined;
    // Without asking the checker: what is put in through the names it has in its scope. Values that are
    // not schema data (`out.push(value * 2)`) leave the binding as it is.
    // (Nothing put in at all: undefined, as when the filter above fails, so a list handed on before it is filled is still found.)
    const syntactic = force ? [] : this.syntacticPuts(name, member);
    if (!force && !syntactic.some((node) => {
      const put = this.resolve(node.kind === k.SpreadElement ? (node as Ast.SpreadElement).expression : node);
      return put === CYCLE || put.targets.length > 0 || !!put.why || !!put.members || !!put.lazy || !!put.param;
    })) return syntactic.length ? [] : undefined;
    const symbol = this.checker.getSymbolAtLocation(name);
    if (!symbol) return undefined;
    const filled: Ast.Node[] = [];
    let escape: Ast.Node | undefined;
    const unwrap = (start: Ast.Node) => {
      let node = start;
      while (node.parent && (node.parent.kind === k.ParenthesizedExpression || node.parent.kind === k.NonNullExpression || node.parent.kind === k.AsExpression ||
        node.parent.kind === k.SatisfiesExpression)) node = node.parent;
      return node;
    };
    const scan = (binding: Ast.Node, owner: Sync.Symbol, depth: number) => {
      for (const handle of this.checker.getReferencesToSymbolInFile(this.file, owner)) {
        const reference = handle.resolve();
        if (!reference || same(reference, binding)) continue;
        let node = unwrap(reference);
        if (member) {
          // Only `acc.open` puts into or hands on the list; `acc.done` is another, and `acc` handed on hands on all of them.
          const access = node.parent;
          if (access?.kind === k.PropertyAccessExpression && same((access as Ast.PropertyAccessExpression).expression, node)) {
            if ((access as Ast.PropertyAccessExpression).name.text !== member) continue;
            node = unwrap(access);
          } else if (access?.kind === k.ElementAccessExpression && same((access as Ast.ElementAccessExpression).expression, node)) {
            escape ??= node;
            continue;
          }
        }
        // `(open ? a : b).push(todo)`: either one is filled.
        while (node.parent?.kind === k.ConditionalExpression && !same((node.parent as Ast.ConditionalExpression).condition, node)) node = unwrap(node.parent);
        const parent = node.parent;
        if (!parent) continue;
        if (parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, node)) {
          const method = (parent as Ast.PropertyAccessExpression).name.text;
          const call = parent.parent;
          if (call?.kind === k.CallExpression && same((call as Ast.CallExpression).expression, parent)) {
            const args = (call as Ast.CallExpression).arguments;
            if (method === 'push' || method === 'unshift' || method === 'add') filled.push(...args);
            else if (method === 'splice') filled.push(...args.slice(2));
            // A Map's keys and values both: `[...map]` hands out pairs of them.
            else if (method === 'set') filled.push(...args.slice(0, 2));
          }
          continue;
        }
        if (parent.kind === k.ElementAccessExpression && same((parent as Ast.ElementAccessExpression).expression, node)) {
          // `list[i] = todo` puts it in; `list[0]` reads.
          const outer = parent.parent;
          if (outer && this.isAssignment(outer) && same(outer.left, parent) && outer.operatorToken.kind === k.EqualsToken) filled.push(outer.right);
          continue;
        }
        // Assigned (`list = list.concat(todo)`): what it is assigned is followed with the binding's writes.
        if (this.isAssignment(parent) && same(parent.left, node)) continue;
        // Read where it is: iterated, spread into a list, returned, or given to code out of sight (which does not write it).
        if (parent.kind === k.ForOfStatement || parent.kind === k.SpreadElement || parent.kind === k.ReturnStatement) continue;
        // Returned in an object the function makes (`return { open, done }`): read where it is too.
        if ((parent.kind === k.ShorthandPropertyAssignment || (parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, node))) &&
            this.skipOuterUp(parent.parent?.parent).kind === k.ReturnStatement) continue;
        if (parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, node)) {
          const declared = (parent as Ast.VariableDeclaration).name;
          // Taken apart (`const [first, ...rest] = list`): read.
          if (declared.kind === k.ArrayBindingPattern || declared.kind === k.ObjectBindingPattern) continue;
          // Another name for it (`const out = list`): what goes through that name counts too.
          const alias = !member && declared.kind === k.Identifier && this.isConstName(declared) ? this.checker.getSymbolAtLocation(declared) : undefined;
          if (alias && depth < 4) {
            scan(declared, alias, depth + 1);
            continue;
          }
        }
        if ((parent.kind === k.CallExpression || parent.kind === k.NewExpression) && !same((parent as Ast.CallExpression).expression, node)) {
          // `Array.prototype.push.call(list, todo)`: a method run on it, which may put data in.
          const callee = this.skipOuter((parent as Ast.CallExpression).expression);
          const indirect = callee.kind === k.PropertyAccessExpression && ['call', 'apply'].includes((callee as Ast.PropertyAccessExpression).name.text);
          const declaration = this.signatureOf(parent as Ast.CallExpression).declaration;
          const fn = declaration && !isExternalPath(declaration.path) ? declaration.resolve() : undefined;
          if (!indirect && (!fn || (this.isFnNode(fn) && !fn.body))) continue;
        }
        escape ??= node;
      }
    };
    scan(name, symbol, 0);
    const puts = filled.map((node) => (node.kind === k.SpreadElement ? (node as Ast.SpreadElement).expression : node));
    // Nothing put in is schema data (`out.push(value * 2)`): the binding is as it is.
    if (!puts.some((node) => {
      const put = this.resolve(node);
      return put === CYCLE || put.targets.length > 0 || !!put.why || !!put.members || !!put.lazy || !!put.param;
    })) {
      // Typed to hold schema data, and handed on before anything is put in (`fill(list, todo)`): that is where it may be filled.
      if (!force || !escape) return undefined;
      return `"${label}" is handed on at line ${this.lineOf(escape)} ("${this.shortText(escape.parent!.kind === k.ShorthandPropertyAssignment ? escape.parent!.parent! : escape.parent!)}"), where code may put schema data into it that the compiler does not follow. ` +
        `Fill it where it is read (${label}.push(todo)), and pass on what is read of it`;
    }
    if (!escape) return puts;
    return `"${label}" is filled at line ${this.lineOf(filled[0]!)}, and handed on at line ${this.lineOf(escape)} ("${this.shortText(escape.parent!.kind === k.ShorthandPropertyAssignment ? escape.parent!.parent! : escape.parent!)}"), ` +
      'where code may put other data into it. Fill it where it is read, and pass on what is read of it';
  }

  /**
   * What the code in a container's scope puts into it, read from the syntax alone: the
   * arguments of `push`/`set`/... called on its name, on a `const` that names it again
   * or on either branch of a conditional, and what is assigned to an element of it. With
   * `member`, through that property of it (`acc.open.push(todo)`). A superset of what
   * `fillsOf` finds through the checker's references.
   */
  private syntacticPuts(name: Ast.Identifier, member: string | undefined): Ast.Node[] {
    const k = this.kind;
    let scope: Ast.Node = name;
    while (scope.parent && !this.isFunctionBoundary(scope) && scope.kind !== k.SourceFile) scope = scope.parent;
    const names = new Set([name.text]);
    const named = (node: Ast.Node): boolean => {
      const inner = this.skipOuter(node);
      if (inner.kind === k.ConditionalExpression) {
        return named((inner as Ast.ConditionalExpression).whenTrue) || named((inner as Ast.ConditionalExpression).whenFalse);
      }
      if (member) {
        return inner.kind === k.PropertyAccessExpression && (inner as Ast.PropertyAccessExpression).name.text === member &&
          this.skipOuter((inner as Ast.PropertyAccessExpression).expression).kind === k.Identifier &&
          names.has((this.skipOuter((inner as Ast.PropertyAccessExpression).expression) as Ast.Identifier).text);
      }
      return inner.kind === k.Identifier && names.has((inner as Ast.Identifier).text);
    };
    const puts: Ast.Node[] = [];
    const visit = (node: Ast.Node) => {
      if (node.kind === k.CallExpression) {
        const member = this.calleeMember((node as Ast.CallExpression).expression);
        if (member && FILLERS.has(member.name ?? '') && named(member.receiver)) puts.push(...(node as Ast.CallExpression).arguments);
      } else if (this.isAssignment(node) && node.left.kind === k.ElementAccessExpression && named((node.left as Ast.ElementAccessExpression).expression)) {
        puts.push(node.right);
      } else if (!member && node.kind === k.VariableDeclaration && (node as Ast.VariableDeclaration).name.kind === k.Identifier &&
          (node as Ast.VariableDeclaration).initializer && named((node as Ast.VariableDeclaration).initializer!)) {
        // `const out = list`: what is put in through `out` counts too (a later declaration is found on the next pass).
        names.add(((node as Ast.VariableDeclaration).name as Ast.Identifier).text);
      }
      node.forEachChild(visit);
    };
    for (let pass = 0, size = 0; pass < 4 && size !== names.size; pass++) {
      size = names.size;
      puts.length = 0;
      visit(scope);
    }
    return puts;
  }

  /** The node a parenthesized or asserted expression is in, past the wrappers. */
  private skipOuterUp(node: Ast.Node | undefined): Ast.Node {
    const k = this.kind;
    let up = node;
    while (up && (up.kind === k.ParenthesizedExpression || up.kind === k.AsExpression || up.kind === k.SatisfiesExpression)) up = up.parent;
    return up ?? this.sourceFile;
  }

  /** `[]`, `{}`, `new Map()`: a container the code makes empty. */
  private isEmptyContainer(inner: Ast.Node): boolean {
    if (inner.kind === this.kind.NewExpression) return !(inner as Ast.NewExpression).arguments?.length && this.isContainer(inner);
    return this.isEmptyLiteral(inner);
  }

  /** `[]`, `[a, b]`, `new Map(...)`, `new Set(...)`, `new Array()`: a list or collection the code makes. */
  private isContainer(node: Ast.Node): boolean {
    const k = this.kind;
    const inner = this.skipOuter(node);
    if (inner.kind === k.ArrayLiteralExpression) return true;
    // `const byId: Record<string, Todo> = {}`, filled with `byId[todo.id] = todo`.
    if (inner.kind === k.ObjectLiteralExpression) return !(inner as Ast.ObjectLiteralExpression).properties.length;
    // `m.get(key) ?? []`: the list in a container, or a new one.
    if (inner.kind === k.BinaryExpression) {
      const binary = inner as Ast.BinaryExpression;
      return (binary.operatorToken.kind === k.QuestionQuestionToken || binary.operatorToken.kind === k.BarBarToken) && this.isContainer(binary.right);
    }
    if (inner.kind !== k.NewExpression) return false;
    const callee = this.skipOuter((inner as Ast.NewExpression).expression);
    if (callee.kind !== k.Identifier || !['Map', 'Set', 'WeakMap', 'WeakSet', 'Array'].includes((callee as Ast.Identifier).text)) return false;
    const declaration = this.declarationOf(callee);
    return !declaration || isExternalPath(declaration.getSourceFile().fileName);
  }

  /** A binding's value together with every value it is assigned later. */
  private withWrites(value: Value, name: Ast.Identifier, writes: readonly Write[]): Value {
    const label = name.text;
    if (value.param) {
      return { targets: EMPTY.targets, why: `"${label}" is a parameter that is assigned to, so it does not hold what callers pass` };
    }
    const targets = [...value.targets];
    // Assigned what it held before and more (`list = list.concat(todos)`): resolved again from inside that.
    let cyclic = false;
    for (const write of writes) {
      let written: Value;
      let node: Ast.Node;
      switch (write.kind) {
        case 'other':
          continue;
        case 'opaque':
          return {
            targets: EMPTY.targets,
            why: `"${label}" is assigned at line ${this.lineOf(write.node)} in a way the compiler cannot follow; assign it with "${label} = value" instead`,
          };
        case 'value':
          node = write.node;
          written = this.resolve(write.node);
          break;
        case 'element':
          node = write.source;
          written = { targets: this.resolve(write.source).targets };
          break;
        case 'member':
          node = write.at;
          written = this.resolveMember(write.at, write.source, write.name);
          break;
      }
      if (written !== CYCLE && !written.targets.length && this.carriedAt(node).length) {
        return {
          targets: EMPTY.targets,
          why: written.why ?? `"${label}" is assigned at line ${this.lineOf(node)} a value that cannot be traced`,
        };
      }
      if (written === CYCLE) cyclic = true;
      targets.push(...written.targets);
    }
    return targets.length ? { targets: dedupeTargets(targets) } : cyclic && !value.why ? CYCLE : EMPTY;
  }

  private resolveVariable(declaration: Ast.VariableDeclaration): Value {
    if (declaration.initializer) return this.resolve(declaration.initializer);
    // `for (const todo of todos)`
    const statement = declaration.parent?.parent;
    if (statement && statement.kind === this.kind.ForOfStatement) {
      return { targets: this.resolve((statement as Ast.ForOfStatement).expression).targets };
    }
    return EMPTY;
  }

  private resolveBindingElement(element: Ast.BindingElement): Value {
    const key = `binding:${keyOf(element)}`;
    const known = this.values.get(key);
    if (known) return known;
    const value = this.resolveBindingElementUncached(element);
    this.values.set(key, value);
    return value;
  }

  private resolveBindingElementUncached(element: Ast.BindingElement): Value {
    const k = this.kind;
    const pattern = element.parent;
    const owner = pattern.parent;
    let source: Value;
    if (owner.kind === k.VariableDeclaration) source = this.resolveVariable(owner as Ast.VariableDeclaration);
    else if (owner.kind === k.Parameter) source = this.resolveParameter(owner as Ast.ParameterDeclaration);
    else if (owner.kind === k.BindingElement) source = this.resolveBindingElement(owner as Ast.BindingElement);
    else return EMPTY;

    // Array patterns and rest elements keep reading from the same selection; the rest
    // of an object is the same object as far as reads go.
    if (pattern.kind === k.ArrayBindingPattern) {
      return source.targets.length || !source.why ? { targets: source.targets } : { targets: EMPTY.targets, why: source.why };
    }
    if (element.dotDotDotToken) return source;

    const typenames = this.facts.direct(this.typeAt(pattern));
    const property = element.propertyName;
    if (property && property.kind === k.ComputedPropertyName && typenames.length) {
      const keys = this.keysOf((property as Ast.ComputedPropertyName).expression, element);
      return keys ? this.unionValues(keys.map((key) => this.bindingMember(element, source, typenames, key))) : EMPTY;
    }
    const name = this.nameOfProperty(property ?? element.name);
    if (name === undefined) return EMPTY;
    if (typenames.length) return this.bindingMember(element, source, typenames, name);
    // The pattern stands for the object it takes apart: a box a library made of schema data is read through it.
    return this.memberOf(source, name, element.name ?? element, source.targets.length && !source.members && !source.lazy ? pattern : undefined);
  }

  private bindingMember(element: Ast.BindingElement, source: Value, typenames: readonly string[], name: string): Value {
    if (name !== '__typename' && !typenames.some((typename) => this.schema.field(typename, name))) return EMPTY;
    if (!source.targets.length) {
      this.untraceable(element, source.why, element, name);
      return source.why === REPORTED ? { targets: EMPTY.targets, why: REPORTED } : EMPTY;
    }
    return this.fieldValue(this.selectField(source.targets, typenames, name, element), element);
  }

  /** What a field read selects; nothing, already reported, when its arguments were rejected. */
  private fieldValue(targets: readonly Target[], access: Ast.Node): Value {
    return !targets.length && this.rejectedFields.has(keyOf(access)) ? { targets, why: REPORTED } : { targets };
  }

  private resolveParameter(parameter: Ast.ParameterDeclaration): Value {
    const fn = parameter.parent as FnNode;
    if (!this.isFnNode(fn)) return EMPTY;
    // A function of `startPages()` whose shape is wrong (NOGQL1063): that error is why its reads have no query.
    if (this.rejectedPages.has(keyOf(fn))) return { targets: EMPTY.targets, why: REPORTED };

    // `<Ctx.Consumer>{(value) => ...}</Ctx.Consumer>`: what the context holds, read like useContext(Ctx).
    const consumers = this.consumerElementsOf(fn);
    if (consumers.length) {
      if (!same(fn.parameters[0], parameter)) return EMPTY;
      return this.mergeValues(consumers.map((consumer) => this.contextRead(consumer) ?? EMPTY));
    }

    // The listener of `api.watch(def, arg, (state) => ...)`: `state.data` is what the
    // definition's callback returns, read like the result of `startQuery(def, arg)`.
    const watched = this.watchOf(fn);
    if (watched) {
      if (!same(fn.parameters[0], parameter)) return EMPTY;
      const { call, use } = watched;
      const data = memo(() => (use.fn ? this.callResult(call, use.fn) ?? EMPTY : { targets: EMPTY.targets, why: REPORTED }));
      return { targets: EMPTY.targets, lazy: new Map([['data', data]]) };
    }

    // A reducer's event comes from its subscription; its previous value is whatever
    // it returned before, which is what the subscription call evaluates to.
    const subscription = this.reducerOf(fn);
    if (subscription) {
      const index = fn.parameters.findIndex((candidate) => same(candidate, parameter));
      const typenames = this.carriedAt(parameter);
      if (index > 1 || !typenames.length) return EMPTY;
      const { call, executor } = this.operationMeta.get(subscription)!;
      const event = executor!.target;
      const previous = index === 0 ? this.resolve(call) : undefined;
      // While the call itself is being resolved, the previous value adds nothing yet.
      if (previous === CYCLE) return CYCLE;
      const source = previous ? previous.targets : event ? [{ set: event, root: subscription }] : [];
      const targets = this.compatible(source, typenames);
      return targets.length ? { targets } : EMPTY;
    }

    // `startPages()`: the page function reads from the query root; the second function
    // gets what the page function returns. The page parameter is never schema data.
    const pages = this.pagesOf(fn);
    if (pages) {
      // Schema data as the page parameter is an error of its own (see `checkPages`).
      if (!same(fn.parameters[0], parameter)) return pages.role === 0 && this.carriedAt(parameter).length ? { targets: EMPTY.targets, why: REPORTED } : EMPTY;
      const nested = pages.meta.nested;
      if (pages.role === 0 && nested) {
        // Read twice: where the function reads `source` (page one, with the parent), and
        // in the pages operation under the refetch path (every later page).
        const source = this.resolve(nested.source);
        const path = this.nestedPath(pages.operation, pages.meta);
        const entity = path && path.entity !== pages.operation.set ? [{ set: path.entity, root: pages.operation }] : [];
        // A source the compiler cannot read page one from is NOGQL1169 (see `buildNestedPath`): reads stay quiet.
        if (!source.targets.length && !path) return { targets: EMPTY.targets, why: REPORTED };
        if (path?.via === 'root') return { targets: [...source.targets, { set: pages.operation.set, root: pages.operation }] };
        return { targets: [...source.targets, ...entity], why: source.why };
      }
      if (pages.role === 0) return { targets: [{ set: pages.operation.set, root: pages.operation }] };
      return this.pageValue(pages.meta);
    }

    // `refetchFrom: (query) => ...` of a nested feed reads from the root of its pages operation.
    const refetchFrom = this.refetchFromOf(fn);
    if (refetchFrom) return same(fn.parameters[0], parameter) ? { targets: [{ set: refetchFrom.operation.set, root: refetchFrom.operation }] } : EMPTY;

    // Objects a page function returns, handed to an array callback: `feed.pages.map((page) => page.list)`.
    if (same(fn.parameters[0], parameter) && this.isArrayCallback(fn)) {
      const member = this.calleeMember((fn.parent as Ast.CallExpression).expression)!;
      const list = member.name !== undefined && !member.name.startsWith('reduce') ? this.resolve(member.receiver) : undefined;
      if (list?.page) return list;
    }

    const callback = this.callbackOf(fn);
    if (callback?.why) {
      // Reported once, at the callback, rather than at each read.
      this.report('error', codes.callbackData, parameter, `Cannot tell which query the data in "${this.text(parameter.name)}" comes from: ${callback.why}.`);
      return { targets: EMPTY.targets, why: REPORTED };
    }
    if (callback && !callback.bound) {
      const typenames = this.carriedAt(parameter);
      // The accumulator of a `reduce` is also what the callback returned before (`(list, todo) => list.concat(todo.author)`).
      const member = same(fn.parameters[0], parameter) && fn.parent?.kind === this.kind.CallExpression
        ? this.calleeMember((fn.parent as Ast.CallExpression).expression)
        : undefined;
      const accumulated = member?.name?.startsWith('reduce') && same((fn.parent as Ast.CallExpression).arguments[0], fn) && this.isListValue(member.receiver)
        ? this.returnsOf(fn)
        : [];
      const cycles = this.cycles;
      const source = this.union([...(callback.sources ?? []), ...accumulated]);
      const sources = source.targets;
      if (typenames.length) {
        // A pair or tuple of data and boxes of it (`[author, items]` of a `Map.groupBy`): what the boxes hold too.
        const type = this.typeAt(parameter);
        const held = this.facts.direct(this.withoutNullish(type)).length ? typenames : this.heldTypenames(type);
        const targets = this.compatible(sources, held);
        // Resolved again from inside what the callback returns: what it holds is still being found.
        if (!targets.length && accumulated.length && this.cycles !== cycles) return CYCLE;
        // Elements of data that cannot be traced (what an out-of-sight `getRows()` returns, a rejected field call): the reads say why.
        return targets.length ? { targets } : source.why ? { targets, why: source.why } : EMPTY;
      }
      // Objects the code made around the data (`todos.map((todo) => ({ todo }))`): each item has their members.
      if (source.page && !source.targets.length && same(fn.parameters[0], parameter)) return source;
      // An object of data (`renderItem={({ item }) => ...}`): each property reads from
      // the data passed alongside that it can hold.
      const lazy = new Map<string, () => Value>();
      for (const slot of this.recordSlots(this.typeAt(parameter))) {
        lazy.set(slot.name, () => {
          const targets = this.compatible(sources, slot.carried);
          return targets.length ? { targets } : source.why ? { targets, why: source.why } : EMPTY;
        });
      }
      if (lazy.size) return { targets: EMPTY.targets, lazy };
      // Objects around the data deeper down (`{ inner: { todo } }`): a box of what it can hold, read like a library's.
      const held = this.heldTypenames(this.typeAt(parameter));
      const boxed = held.length ? this.compatible(sources, held) : [];
      return boxed.length ? { targets: boxed } : held.length && source.why ? { targets: boxed, why: source.why } : EMPTY;
    }

    const index = fn.parameters.findIndex((candidate) => same(candidate, parameter));
    const entry = this.entryOf(fn);
    // A value of a type parameter (`<T>(t: T) => ({ item: t })`, `items: readonly T[]`):
    // whatever the caller passes, which a summary of what the function returns hands back to it.
    if (!entry && index >= 0 && (this.typeParameterOf(fn, parameter) ||
        (!!fn.typeParameters?.length && !parameter.dotDotDotToken && this.isGenericData(this.typeAt(parameter))))) {
      return { targets: EMPTY.targets, param: { fn, index, path: [] } };
    }
    if (!entry || index < 0) return EMPTY;
    const param: ParamPath = { fn, index, path: [] };
    const whole = entry.slots.some((slot) => slot.index === index && !slot.path.length);
    return whole ? { targets: this.slotTarget(param) } : { targets: EMPTY.targets, param };
  }

  // ---------------------------------------------------------------------------
  // Fragment spreads: passing data into another function
  // ---------------------------------------------------------------------------

  private functionFromDeclaration(node: Ast.Node | undefined, depth = 0): FnNode | undefined {
    if (!node || depth > 4) return undefined;
    const k = this.kind;
    // An overload signature runs its implementation.
    if (this.isFnNode(node)) return node.body ? node : this.implementationOf(node);
    if (node.kind === k.VariableDeclaration) {
      const initializer = (node as Ast.VariableDeclaration).initializer;
      return initializer ? this.functionFromExpression(initializer, depth + 1) : undefined;
    }
    // `const [run, pending] = useAction(fn)`: calling `run` runs `fn`, and resolves to what it returns.
    if (node.kind === k.BindingElement && node.parent?.kind === k.ArrayBindingPattern && (node.parent as Ast.ArrayBindingPattern).elements[0] === node) {
      const declaration = node.parent.parent;
      const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      const call = initializer && this.skipOuter(initializer);
      if (call?.kind === k.CallExpression && this.isUseAction(call as Ast.CallExpression)) {
        const action = (call as Ast.CallExpression).arguments[0];
        return action ? this.functionFromExpression(action, depth + 1) : undefined;
      }
    }
    return undefined;
  }

  /**
   * `run` in `const [run] = useAction(fn)`, for `fn`: the action is called through it, so its
   * parameters get fragments as a named function's do, from what the calls of `run` pass.
   */
  private actionName(fn: FnNode): string | undefined {
    const k = this.kind;
    if (!this.isFunctionLiteral(fn)) return undefined;
    let node: Ast.Node = fn;
    while (node.parent && (node.parent.kind === k.ParenthesizedExpression || node.parent.kind === k.AsExpression || node.parent.kind === k.SatisfiesExpression)) node = node.parent;
    const call = node.parent;
    if (!call || call.kind !== k.CallExpression || !same((call as Ast.CallExpression).arguments[0], node)) return undefined;
    let held: Ast.Node = call;
    while (held.parent && (held.parent.kind === k.ParenthesizedExpression || held.parent.kind === k.AsExpression || held.parent.kind === k.SatisfiesExpression)) held = held.parent;
    const declaration = held.parent;
    if (declaration?.kind !== k.VariableDeclaration || (declaration as Ast.VariableDeclaration).name.kind !== k.ArrayBindingPattern) return undefined;
    const run = ((declaration as Ast.VariableDeclaration).name as Ast.ArrayBindingPattern).elements[0];
    if (!run || run.kind !== k.BindingElement) return undefined;
    const name = (run as Ast.BindingElement).name;
    if (!name || name.kind !== k.Identifier) return undefined;
    return this.isUseAction(call as Ast.CallExpression) ? (name as Ast.Identifier).text : undefined;
  }

  /**
   * A call of the runtime's `useAction`, imported from the generated module or from the
   * runtime itself. It is recognised by its symbol: what `run` resolves to is what the
   * function given returns, so reads of it select fields like reads of that value.
   */
  private isUseAction(call: Ast.CallExpression): boolean {
    if (this.generatedEntry(call) === USE_ACTION) return true;
    const callee = this.skipOuter(call.expression);
    if (callee.kind !== this.kind.Identifier) return false;
    let symbol = this.symbolAt(callee);
    if (!symbol) return false;
    if (symbol.flags & this.host.backend.sync.SymbolFlags.Alias) symbol = this.facts.aliased(symbol);
    return symbol.name === USE_ACTION && symbol.declarations.some((declaration) => /[\\/](@nogql[\\/]runtime|packages[\\/]runtime)[\\/]/.test(declaration.path));
  }

  /**
   * Follows a function value to its implementation, through wrappers like `memo(fn)`.
   * Only wrappers declared outside the project are seen through: they cannot know the
   * schema, so all they can do is pass props on. A wrapper written in the project may
   * rename or inject props, so the function it returns is what gets called.
   */
  private functionFromExpression(expression: Ast.Node, depth = 0): FnNode | undefined {
    if (depth > 4) return undefined;
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (this.isFunctionLiteral(node)) return node;
    if (node.kind === k.CallExpression) {
      // A higher-order component of the project that renders what it wraps with its props.
      const wrapped = this.transparentlyWrapped(node as Ast.CallExpression);
      if (wrapped) return this.functionFromExpression(wrapped, depth + 1);
      if (!this.isExternalCall(node as Ast.CallExpression)) return undefined;
      for (const arg of (node as Ast.CallExpression).arguments) {
        const fn = this.functionFromExpression(arg, depth + 1);
        if (fn) return fn;
      }
      return undefined;
    }
    if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression) {
      const nameNode = node.kind === k.Identifier ? node : (node as Ast.PropertyAccessExpression).name;
      return this.functionFromDeclaration(this.declarationOf(nameNode), depth + 1);
    }
    return undefined;
  }

  /**
   * The component a higher-order component of the project wraps, when the call is one
   * that renders it with the same props: `withLogging(Item)` where `withLogging(Inner)`
   * returns a function `(props) => ... <Inner {...props} /> ...` that uses `props` for
   * nothing else. It then stands for the component itself, fragments included.
   */
  private transparentlyWrapped(call: Ast.CallExpression): Ast.Node | undefined {
    const k = this.kind;
    const declaration = this.signatureOf(call).declaration;
    if (!declaration || isExternalPath(declaration.path)) return undefined;
    const outer = declaration.resolve() as FnNode | undefined;
    if (!outer || !this.isFnNode(outer)) return undefined;
    const returned = this.returnedExpressions(outer);
    if (!returned || returned.length !== 1) return undefined;
    const inner = this.skipOuter(returned[0]!);
    if (!this.isFunctionLiteral(inner)) return undefined;
    const props = (inner as FnNode).parameters[0]?.name;
    if (!props || props.kind !== k.Identifier || (inner as FnNode).parameters.length > 2) return undefined;
    const name = (props as Ast.Identifier).text;
    let uses = 0;
    let rendered: number | undefined;
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.Identifier && (node as Ast.Identifier).text === name && !same(node, props)) uses++;
      if (node.kind === k.JsxSelfClosingElement || node.kind === k.JsxOpeningElement) {
        const element = node as Ast.JsxSelfClosingElement;
        const [attribute, ...rest] = element.attributes.properties;
        const spread = attribute?.kind === k.JsxSpreadAttribute ? this.skipOuter((attribute as Ast.JsxSpreadAttribute).expression) : undefined;
        if (!rest.length && spread?.kind === k.Identifier && (spread as Ast.Identifier).text === name && element.tagName.kind === k.Identifier) {
          const tag = this.declarationOf(element.tagName);
          const index = outer.parameters.findIndex((parameter) => same(parameter, tag));
          if (index >= 0) rendered = index;
        }
      }
      node.forEachChild(visit);
    };
    if ((inner as FnNode).body) visit((inner as FnNode).body!);
    return uses === 1 && rendered !== undefined ? call.arguments[rendered] : undefined;
  }

  /**
   * `Titled` held in `const Titled = withTitle(Item)`, where `Item` gets fragments: a
   * higher-order component the compiler does not see through, for messages.
   */
  private wrapperOf(expression: Ast.Node): { call: string; wrapped: string } | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    const held = node.kind === k.Identifier ? this.declarationOf(node) : undefined;
    if (held?.kind !== k.VariableDeclaration) return undefined;
    const initializer = (held as Ast.VariableDeclaration).initializer && this.skipOuter((held as Ast.VariableDeclaration).initializer!);
    if (initializer?.kind !== k.CallExpression) return undefined;
    for (const arg of (initializer as Ast.CallExpression).arguments) {
      const fn = this.functionFromExpression(arg);
      if (fn && this.host.entryFor(fn)) return { call: this.text(initializer).split('\n')[0]!, wrapped: this.text(arg) };
    }
    return undefined;
  }

  /** A call of a function declared outside the project's own code (a library, a `.d.ts`). */
  private isExternalCall(call: Ast.CallExpression): boolean {
    const declaration = this.signatureOf(call).declaration;
    return !declaration || isExternalPath(declaration.path);
  }

  private calleeFunction(node: CallLike): FnNode | undefined {
    const k = this.kind;
    // `const Logged = withLogging(Item)`: rendering it renders `Item`.
    const named = this.skipOuter(this.isCallLike(node) ? node.expression : node.tagName);
    const held = named.kind === k.Identifier ? this.declarationOf(named) : undefined;
    if (held?.kind === k.VariableDeclaration && this.isConstName((held as Ast.VariableDeclaration).name)) {
      const initializer = (held as Ast.VariableDeclaration).initializer;
      const wrapped = initializer && this.skipOuter(initializer).kind === k.CallExpression
        ? this.transparentlyWrapped(this.skipOuter(initializer) as Ast.CallExpression)
        : undefined;
      if (wrapped) return this.functionFromExpression(wrapped);
    }
    const declaration = this.signatureOf(node).declaration;
    if (
      declaration &&
      !declaration.path.includes('/node_modules/') &&
      (declaration.kind === k.FunctionDeclaration ||
        declaration.kind === k.FunctionExpression ||
        declaration.kind === k.ArrowFunction ||
        declaration.kind === k.MethodDeclaration)
    ) {
      const fn = declaration.resolve() as FnNode | undefined;
      // An overload signature runs its implementation.
      const body = fn && this.implementationOf(fn);
      if (body) return body;
    }
    // Wrapped components (`memo`, `forwardRef`, ...) resolve to the wrapper's signature.
    const callee = this.isCallLike(node) ? node.expression : node.tagName;
    return this.functionFromExpression(callee);
  }

  private jsxAttributes(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement): Map<string, Ast.Node> {
    const k = this.kind;
    const out = new Map<string, Ast.Node>();
    for (const attribute of node.attributes.properties) {
      if (attribute.kind !== k.JsxAttribute) continue;
      const { name, initializer } = attribute as Ast.JsxAttribute;
      if (name.kind !== k.Identifier || !initializer || initializer.kind !== k.JsxExpression) continue;
      const expression = (initializer as Ast.JsxExpression).expression;
      if (expression) out.set((name as Ast.Identifier).text, expression);
    }
    return out;
  }

  /** Expressions written as children of a JSX element: together they are its `children` prop. */
  private jsxChildren(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement): Ast.Node[] {
    const k = this.kind;
    if (node.kind !== k.JsxOpeningElement) return [];
    const out: Ast.Node[] = [];
    for (const child of (node.parent as Ast.JsxElement).children) {
      if (child.kind !== k.JsxExpression) continue;
      const expression = (child as Ast.JsxExpression).expression;
      if (expression) out.push(expression);
    }
    return out;
  }

  /**
   * What property `name` of an object may hold, as far as the object is written out in
   * this module: in a literal, the last thing that defines it (a property, a shorthand,
   * a method, what a getter returns, a key the checker types as that literal, a spread
   * of another such object), through `const` bindings, both branches of a conditional
   * and the objects a visible function of this module returns. `params`: the part of a parameter it is. `unknown`: something the
   * compiler cannot see into that may define it. `definite`: it surely defines it, so a
   * spread of it replaces what came before.
   */
  private propertyValues(expression: Ast.Node, name: string, depth = 0): PropertyValues {
    const k = this.kind;
    const node = this.skipOuter(expression);
    const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    const merge = (a: PropertyValues, b: PropertyValues, definite: boolean): PropertyValues =>
      ({ values: [...a.values, ...b.values], params: [...a.params, ...b.params], unknown: a.unknown ?? b.unknown, definite });
    if (depth > 8) return { ...none, unknown: node };
    if (name === ELEMENT) return this.elementValues(node, depth);
    if (node.kind === k.ObjectLiteralExpression) {
      let state = none;
      for (const property of (node as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.SpreadAssignment) {
          const inner = this.propertyValues((property as Ast.SpreadAssignment).expression, name, depth + 1);
          if (inner.definite) state = inner;
          else if (inner.values.length || inner.params.length || inner.unknown) state = merge(state, inner, state.definite);
          continue;
        }
        const key = (property as Ast.PropertyAssignment).name;
        let names = this.nameOfProperty(key) === undefined ? undefined : [this.nameOfProperty(key)!];
        if (!names && key?.kind === k.ComputedPropertyName) names = this.computedNames((key as Ast.ComputedPropertyName).expression);
        if (names && !names.includes(name)) continue;
        if (!names || names.length > 1) {
          // `{ [key]: f }`: may be this property, or another.
          state = merge(state, { ...none, unknown: key ?? property }, state.definite);
          continue;
        }
        if (property.kind === k.PropertyAssignment) state = { ...none, values: [(property as Ast.PropertyAssignment).initializer], definite: true };
        else if (property.kind === k.ShorthandPropertyAssignment) state = { ...none, values: [(property as Ast.ShorthandPropertyAssignment).name], definite: true };
        else if (property.kind === k.MethodDeclaration) state = { ...none, values: [property], definite: true };
        else if (property.kind === k.GetAccessor) {
          const returned = this.returnedExpressions(property as Ast.GetAccessorDeclaration);
          state = returned ? { ...none, values: returned, definite: true } : { ...none, unknown: property, definite: true };
        }
      }
      return state;
    }
    if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      const a = this.propertyValues(conditional.whenTrue, name, depth + 1);
      const b = this.propertyValues(conditional.whenFalse, name, depth + 1);
      return merge(a, b, a.definite && b.definite);
    }
    if (node.kind === k.CallExpression) {
      // `makeOptions()`: what the objects a visible function of this module returns hold.
      // Its own parameters mean nothing here.
      const [fn, ...others] = this.calleeBodies(node as Ast.CallExpression);
      const returned = fn && !others.length && fn.getSourceFile().fileName === this.file ? this.returnedExpressions(fn) : undefined;
      if (returned) {
        let state: PropertyValues | undefined;
        for (const value of returned) {
          const inner = this.propertyValues(value, name, depth + 1);
          const found = inner.params.length ? { ...none, unknown: value } : inner;
          state = state ? merge(state, found, state.definite && found.definite) : found;
        }
        return state ?? none;
      }
    }
    const param = this.paramPathOf(node);
    if (param) return { ...none, params: [{ ...param, path: [...param.path, name] }] };
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      if (declaration?.kind === k.VariableDeclaration && declaration.getSourceFile().fileName === this.file) {
        const variable = declaration as Ast.VariableDeclaration;
        if (variable.initializer && this.isConstName(variable.name)) {
          // An object of this module another module may change (`registry.cell = ...` there): see `importedRegistry`.
          if (variable.name.kind === this.kind.Identifier && this.exportedAs(variable) !== undefined && this.host.listWriter(variable)) return { ...none, unknown: node };
          return this.propertyValues(variable.initializer, name, depth + 1);
        }
      }
      const registry = declaration && this.importedRegistry(declaration);
      if (registry) return this.propertyValues(registry, name, depth + 1);
      // `const [head] = columns`, `for (const column of columns)`: what is there in the list or object.
      const source = declaration && declaration.getSourceFile().fileName === this.file &&
        (declaration.kind === k.BindingElement || declaration.kind === k.VariableDeclaration) ? this.bindingSource(declaration) : undefined;
      if (source && !('param' in source)) {
        // (What it cannot see into is reported at the name, where it is used.)
        const found = this.valuesAlong(source.expression, [...source.path, name], depth + 1);
        return found.unknown ? { ...found, unknown: node } : found;
      }
    }
    // `columns[i].cell`, `cellByKey[key]`, `columns.find(...)!.cell`, `config.columns`: the property of each value it may pick.
    const picked = this.pickedValues(node, depth);
    if (picked) {
      let state: PropertyValues = { ...none, params: picked.params.map((param) => ({ ...param, path: [...param.path, name] })), unknown: picked.unknown };
      for (const value of picked.values) state = merge(state, this.propertyValues(value, name, depth + 1), false);
      return state;
    }
    // Anything else may define it when its type has it, or says nothing about it (`any`).
    const type = this.withoutNullish(this.typeAt(node));
    const loose = !!(type.flags & (this.host.backend.sync.TypeFlags.Any | this.host.backend.sync.TypeFlags.Unknown));
    return loose || this.checker.getPropertyOfType(type, name) ? { ...none, unknown: node } : none;
  }

  /**
   * The elements a list may hold, for `propertyValues` with `ELEMENT`: those of an array
   * literal (and of arrays spread into it), of a `const` holding one, of either branch
   * of a conditional, and any element of a parameter path. Anything else is unknown.
   */
  private elementValues(node: Ast.Node, depth: number): PropertyValues {
    const k = this.kind;
    const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    const merge = (a: PropertyValues, b: PropertyValues): PropertyValues =>
      ({ values: [...a.values, ...b.values], params: [...a.params, ...b.params], unknown: a.unknown ?? b.unknown, definite: false });
    if (node.kind === k.ArrayLiteralExpression) {
      let state = none;
      for (const element of (node as Ast.ArrayLiteralExpression).elements) {
        if (element.kind === k.SpreadElement) state = merge(state, this.propertyValues((element as Ast.SpreadElement).expression, ELEMENT, depth + 1));
        else if (element.kind !== k.OmittedExpression) state = merge(state, { ...none, values: [element] });
      }
      return state;
    }
    if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      return merge(this.propertyValues(conditional.whenTrue, ELEMENT, depth + 1), this.propertyValues(conditional.whenFalse, ELEMENT, depth + 1));
    }
    const param = this.paramPathOf(node);
    if (param) return { ...none, params: [{ ...param, path: [...param.path, ELEMENT] }] };
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      if (declaration?.kind === k.VariableDeclaration && declaration.getSourceFile().fileName === this.file) {
        const variable = declaration as Ast.VariableDeclaration;
        if (variable.initializer && this.isConstName(variable.name) && !this.mutatedList(variable) &&
            !(variable.name.kind === this.kind.Identifier && this.exportedAs(variable) !== undefined && this.host.listWriter(variable))) {
          return this.propertyValues(variable.initializer, ELEMENT, depth + 1);
        }
      }
      const registry = declaration && this.importedRegistry(declaration);
      if (registry) return this.propertyValues(registry, ELEMENT, depth + 1);
    }
    if (depth < 8 && node.kind === k.CallExpression) {
      const derived = this.derivedElements(node as Ast.CallExpression, depth);
      if (derived) return derived;
    }
    const picked = this.pickedValues(node, depth);
    if (picked) {
      let state: PropertyValues = { ...none, params: picked.params.map((param) => ({ ...param, path: [...param.path, ELEMENT] })), unknown: picked.unknown };
      for (const value of picked.values) state = merge(state, this.elementValues(this.skipOuter(value), depth + 1));
      return state;
    }
    return this.isListValue(node) ? { ...none, unknown: node } : none;
  }

  /**
   * The elements of a list another one is made from, for `elementValues`: the same
   * elements (`filter`, `slice`, `toSorted`, `concat`, `Array.from(list)`, ...), what the
   * callback of `map` returns (`columns.map((column) => column.cell)`, whose parameter
   * is followed to the list's elements by `bindersOf`), the values of an object
   * (`Object.values(cellByKey)`). Undefined for any other call.
   */
  private derivedElements(call: Ast.CallExpression, depth: number): PropertyValues | undefined {
    const k = this.kind;
    const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    const merge = (a: PropertyValues, b: PropertyValues): PropertyValues =>
      ({ values: [...a.values, ...b.values], params: [...a.params, ...b.params], unknown: a.unknown ?? b.unknown, definite: false });
    const mapped = (list: Ast.Node, callback: Ast.Node | undefined): PropertyValues => {
      const fn = callback && this.skipOuter(callback);
      if (!fn) return this.propertyValues(list, ELEMENT, depth + 1);
      const returned = this.isFunctionLiteral(fn) ? this.returnedExpressions(fn) : undefined;
      return returned ? { ...none, values: returned } : { ...none, unknown: fn };
    };
    const member = this.calleeMember(call.expression);
    if (!member?.name) return undefined;
    if (this.isGlobalObject(member.receiver, 'Object')) {
      const [object] = call.arguments;
      if (!object || call.arguments.length !== 1) return undefined;
      if (member.name === 'values') return this.objectValues(object, depth);
      // `Object.keys`: strings.
      if (member.name === 'keys') return none;
      return undefined;
    }
    if (this.isGlobalObject(member.receiver, 'Array') && member.name === 'from' && call.arguments[0]) {
      return mapped(call.arguments[0], call.arguments[1]);
    }
    if (!this.isListValue(member.receiver)) return undefined;
    if (SAME_ELEMENTS.has(member.name)) {
      let state = this.propertyValues(member.receiver, ELEMENT, depth + 1);
      if (member.name === 'concat') {
        for (const arg of call.arguments) {
          state = merge(state, this.isListValue(arg) ? this.propertyValues(arg, ELEMENT, depth + 1) : { ...none, values: [arg] });
        }
      }
      return state;
    }
    if (member.name === 'map') return mapped(member.receiver, call.arguments[0]);
    return undefined;
  }

  /** `Object`, `Array`: the global object of that name, not a binding of the project's. */
  private isGlobalObject(node: Ast.Node, name: string): boolean {
    const inner = this.skipOuter(node);
    if (inner.kind !== this.kind.Identifier || (inner as Ast.Identifier).text !== name) return false;
    const declaration = this.declarationOf(inner);
    return !declaration || isExternalPath(declaration.getSourceFile().fileName);
  }

  /** What any property of an object may hold: each property its type has, as `propertyValues` finds it. */
  private objectValues(object: Ast.Node, depth: number): PropertyValues {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.withoutNullish(this.typeAt(object));
    let state: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    // Properties the type does not list (an index signature, `any`) may hold anything.
    if (this.isLoose(type) || type.flags & (TypeFlags.Any | TypeFlags.Unknown) ||
        this.checker.getIndexInfosOfType(type).length) state.unknown = object;
    for (const property of this.checker.getPropertiesOfType(type)) {
      const found = this.propertyValues(object, property.name, depth + 1);
      state = { values: [...state.values, ...found.values], params: [...state.params, ...found.params], unknown: state.unknown ?? found.unknown, definite: false };
    }
    return state;
  }

  /**
   * The values an expression may pick out of a list or an object written out in the
   * project: `columns[i]` (any element), `cellByKey[key]` (each property its key may
   * name), `columns.find(...)`, `columns.at(-1)`, `config.columns`. Undefined when it
   * picks nothing such.
   */
  private pickedValues(node: Ast.Node, depth: number): PropertyValues | undefined {
    const k = this.kind;
    if (depth > 8) return undefined;
    if (node.kind === k.ElementAccessExpression) {
      const access = node as Ast.ElementAccessExpression;
      const receiver = this.skipOuter(access.expression);
      if (this.isListValue(receiver)) return this.propertyValues(receiver, ELEMENT, depth + 1);
      const keys = this.keysOf(access.argumentExpression, node, false);
      if (!keys) return this.objectValues(receiver, depth + 1);
      let state: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
      for (const key of keys) {
        const found = this.propertyValues(receiver, key, depth + 1);
        state = { values: [...state.values, ...found.values], params: [...state.params, ...found.params], unknown: state.unknown ?? found.unknown, definite: false };
      }
      return state;
    }
    if (node.kind === k.PropertyAccessExpression) {
      const access = node as Ast.PropertyAccessExpression;
      return this.propertyValues(access.expression, access.name.text, depth + 1);
    }
    if (node.kind === k.CallExpression) {
      const member = this.calleeMember((node as Ast.CallExpression).expression);
      if (member?.name && PICKED_ELEMENT.has(member.name) && this.isListValue(member.receiver)) return this.propertyValues(member.receiver, ELEMENT, depth + 1);
    }
    return undefined;
  }

  /**
   * The literal a `const` of another module of the project holds, when it is a list or an
   * object written out there (`export const columns: Column<Todo>[] = [{ cell: ... }]`)
   * that neither that module nor this one adds to: a registry of functions, followed
   * like one written in this module.
   */
  private importedRegistry(declaration: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    if (declaration.kind !== k.VariableDeclaration) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    const file = variable.getSourceFile().fileName;
    if (file === this.file || isExternalPath(file) || !variable.initializer || !this.isConstName(variable.name)) return undefined;
    const literal = this.skipOuter(variable.initializer);
    if (literal.kind !== k.ArrayLiteralExpression && literal.kind !== k.ObjectLiteralExpression) return undefined;
    return this.host.listWriter(variable) ? undefined : literal;
  }

  /**
   * The expressions of this module that name a module-level variable of the project: its
   * own name where it is declared; elsewhere the names it is imported under (`import {
   * columns as cols }`, through re-exports too) and `ns.columns` of a namespace import.
   * Undefined when the compiler cannot tell.
   */
  private namesOf(variable: Ast.VariableDeclaration): Ast.Node[] | undefined {
    const k = this.kind;
    const referencesTo = (name: Ast.Node): Ast.Node[] | undefined => {
      const symbol = this.symbolAt(name);
      if (!symbol) return undefined;
      return this.checker.getReferencesToSymbolInFile(this.file, symbol).flatMap((handle) => {
        const reference = handle.resolve();
        return reference && !same(reference, name) ? [reference] : [];
      });
    };
    if (variable.getSourceFile().fileName === this.file) return referencesTo(variable.name);
    const named: Ast.Node[] = [];
    const namespaces: Ast.Node[] = [];
    for (const statement of this.sourceFile.statements) {
      if (statement.kind === k.ImportEqualsDeclaration) namespaces.push((statement as Ast.ImportEqualsDeclaration).name);
      if (statement.kind !== k.ImportDeclaration) continue;
      const clause = (statement as Ast.ImportDeclaration).importClause;
      if (!clause) continue;
      if (clause.name) named.push(clause.name);
      const bindings = clause.namedBindings;
      if (bindings?.kind === k.NamespaceImport) namespaces.push((bindings as Ast.NamespaceImport).name);
      else if (bindings?.kind === k.NamedImports) for (const element of (bindings as Ast.NamedImports).elements) named.push(element.name);
    }
    this.prefetchSymbols([...named, ...namespaces]);
    const out: Ast.Node[] = [];
    for (const name of named) {
      if (!same(this.declarationOf(name), variable)) continue;
      const found = referencesTo(name);
      if (!found) return undefined;
      out.push(...found);
    }
    for (const name of namespaces) {
      for (const reference of referencesTo(name) ?? []) {
        const parent = reference.parent;
        if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, reference) &&
            same(this.declarationOf((parent as Ast.PropertyAccessExpression).name), variable)) out.push(parent);
      }
    }
    return out;
  }

  /** Where this module may change a `const` list or object of the project (see `listWrite`). */
  writesList(variable: Ast.VariableDeclaration): Ast.Node | undefined {
    return this.listWrite(variable);
  }

  /** Whether a `const` list may get other elements in this module (see `listWrite`). */
  private mutatedList(variable: Ast.VariableDeclaration): boolean {
    return !!this.listWrite(variable);
  }

  /**
   * Where code of this module may change what a `const` list or object holds, or what
   * its items hold: a method that adds to it (`columns.push(...)`), an assignment,
   * update or `delete` on a path from it (`columns[0] = ...`, `columns[0].cell = ...`),
   * a built-in that changes its argument (`Object.assign(columns[0], ...)`), or a second
   * name for it or an item (`more = columns`, `let more = columns`), through which any of
   * those may happen out of sight. A `const` of this module that names it or its items
   * (`const more = columns`, `const [head] = columns`) is followed: what changes through
   * it is counted. Handing it to a function is not counted (a parameter typed `readonly`
   * cannot add to it).
   */
  private listWrite(variable: Ast.VariableDeclaration): Ast.Node | undefined {
    const references = this.namesOf(variable);
    return references ? this.writeThrough(references, 0) : variable;
  }

  /** `listWrite` through the given names of a list or object. */
  private writeThrough(references: readonly Ast.Node[], depth: number): Ast.Node | undefined {
    const k = this.kind;
    for (const reference of references) {
      // Up through the access chain that starts at the reference (`columns[0].cell`).
      let node: Ast.Node = reference;
      for (;;) {
        while (node.parent && this.isWrapper(node.parent)) node = node.parent;
        const parent = node.parent;
        if (!parent) break;
        if ((parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression) && same((parent as Ast.PropertyAccessExpression).expression, node)) {
          // `columns.push(...)`
          if (parent.kind === k.PropertyAccessExpression && ARRAY_MUTATORS.has((parent as Ast.PropertyAccessExpression).name.text) &&
              parent.parent?.kind === k.CallExpression && same((parent.parent as Ast.CallExpression).expression, parent)) return parent.parent;
          node = parent;
          continue;
        }
        break;
      }
      const parent = node.parent;
      if (!parent) continue;
      if (this.isAssignment(parent) && same(parent.left, node) && !same(node, reference)) return parent;
      if ((parent.kind === k.PrefixUnaryExpression || parent.kind === k.PostfixUnaryExpression || parent.kind === k.DeleteExpression) && !same(node, reference)) {
        const operator = (parent as Ast.PrefixUnaryExpression).operator;
        if (parent.kind === k.DeleteExpression || operator === k.PlusPlusToken || operator === k.MinusMinusToken) return parent;
      }
      // `Object.assign(columns[0], ...)`, `Reflect.set(columns, ...)`
      if (parent.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], node)) {
        const member = this.calleeMember((parent as Ast.CallExpression).expression);
        const owner = member?.receiver && this.skipOuter(member.receiver);
        const builtin = owner?.kind === k.Identifier ? (owner as Ast.Identifier).text : undefined;
        if (member?.name && ((builtin === 'Object' && OBJECT_MUTATORS.has(member.name)) || (builtin === 'Reflect' && REFLECT_MUTATORS.has(member.name)))) return parent;
      }
      // A second name for it, or for one of its items.
      const whole = same(node, reference) || node.kind === k.ElementAccessExpression;
      if (whole && parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, node)) {
        const names = depth < 4 && this.isConstName((parent as Ast.VariableDeclaration).name) ? this.namesBound((parent as Ast.VariableDeclaration).name) : undefined;
        const aliases = names?.flatMap((name) => {
          const symbol = this.symbolAt(name);
          return symbol ? this.checker.getReferencesToSymbolInFile(this.file, symbol).flatMap((handle) => {
            const found = handle.resolve();
            return found && !same(found, name) ? [found] : [];
          }) : [];
        });
        const write = aliases ? this.writeThrough(aliases, depth + 1) : parent;
        if (write) return write;
        continue;
      }
      if (whole && this.isAssignment(parent) && same(parent.right, node)) return parent;
    }
    return undefined;
  }

  /** The expressions a function with a body returns, when every way out of it is a `return` of one. */
  private returnedExpressions(fn: FnNode | Ast.GetAccessorDeclaration): Ast.Node[] | undefined {
    const k = this.kind;
    const body = fn.body;
    if (!body) return undefined;
    if (body.kind !== k.Block) return [body];
    const out: Ast.Node[] = [];
    let open = false;
    const visit = (node: Ast.Node): void => {
      if (this.isFunctionBoundary(node)) return;
      if (node.kind === k.ReturnStatement) {
        const value = (node as Ast.ReturnStatement).expression;
        if (value) out.push(value);
        else open = true;
        return;
      }
      node.forEachChild(visit);
    };
    body.forEachChild(visit);
    const statements = (body as Ast.Block).statements;
    // Falling off the end returns undefined, which is no function either.
    return open || !statements.length ? (out.length ? out : undefined) : out;
  }

  private objectProperties(node: Ast.Node): Map<string, Ast.Node> | undefined {
    const k = this.kind;
    const literal = this.skipOuter(node);
    if (literal.kind !== k.ObjectLiteralExpression) return undefined;
    const out = new Map<string, Ast.Node>();
    for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
      const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
      if (name === undefined) continue;
      if (property.kind === k.PropertyAssignment) out.set(name, (property as Ast.PropertyAssignment).initializer);
      else if (property.kind === k.ShorthandPropertyAssignment) out.set(name, (property as Ast.ShorthandPropertyAssignment).name);
    }
    return out;
  }

  /**
   * Spreads a fragment where data is passed in. `call` is the call or JSX element doing
   * so, whose other arguments bind the fragment's arguments; without it (a function
   * handed over by reference) nothing is known about them.
   */
  private addSpread(targets: readonly Target[], slot: Slot, entry: Entry, site: Ast.Node, call: CallLike | undefined, merge = false): void {
    const possible = this.schema.possibleTypes(slot.on);
    for (const target of this.compatible(targets, possible)) {
      // A callback runs whenever it is called, not where it is passed: fetched regardless.
      const cond = target.late || merge ? null : this.conditionOf(site, target.root);
      const passed = call ? this.passedValues(call, entry, target.root) : UNKNOWN_PASSED;
      // Spreads passing different values stay apart; linking decides whether they differ
      // in a way the fragment cares about.
      const passedId = passedKey(passed);
      // Keyed by the module too: two modules can produce fragments of the same name,
      // which linking reports instead of one silently replacing the other.
      const id = `${entry.file}#${slot.fragment}`;
      const key = passedId ? `${id}(${passedId})` : id;
      const existing = target.set.spreads.get(key);
      const providers = this.providersAround(site);
      const writes = this.writesBefore(site, target.root);
      if (existing) {
        existing.cond = mergeCondition(existing.cond, cond);
        const more = providers.filter((provider) => !existing.providers?.some((other) => other.start === provider.start));
        if (more.length) existing.providers = [...(existing.providers ?? []), ...more];
        const added = writes.filter((write) => !existing.writes?.some((other) => other.start === write.start));
        if (added.length) existing.writes = [...(existing.writes ?? []), ...added];
      } else {
        const start = site.getStart(this.sourceFile);
        target.set.spreads.set(key, {
          name: slot.fragment, file: entry.file, cond, passed, start, end: site.end,
          ...(merge ? { merge: true as const } : {}), ...(providers.length ? { providers } : {}), ...(writes.length ? { writes } : {}),
        });
      }
    }
  }

  /**
   * What a call hands over, by parameter: JSX attributes and children are properties
   * of the props parameter, and object literal arguments are taken apart. The receiver
   * is the object a method is called on.
   */
  private callInputs(node: CallLike): { inputs: Input[]; receiver: Ast.Node | undefined } {
    const k = this.kind;
    const jsx = !this.isCallLike(node);
    const args: readonly Ast.Node[] = jsx ? [] : (node.arguments ?? []);

    const inputs: Input[] = [];
    if (jsx) {
      for (const attribute of node.attributes.properties) {
        if (attribute.kind === k.JsxSpreadAttribute) {
          inputs.push({ index: 0, name: undefined, expression: (attribute as Ast.JsxSpreadAttribute).expression, spread: true });
          continue;
        }
        const { name, initializer } = attribute as Ast.JsxAttribute;
        if (name.kind !== k.Identifier || (name as Ast.Identifier).text === 'key') continue;
        const expression = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
        if (expression) inputs.push({ index: 0, name: (name as Ast.Identifier).text, expression, spread: false });
      }
      for (const child of this.jsxChildren(node)) inputs.push({ index: 0, name: 'children', expression: child, spread: false });
    } else {
      args.forEach((arg, index) => {
        if (arg.kind === k.SpreadElement || this.isFunctionLiteral(arg)) return;
        const literal = this.skipOuter(arg);
        if (literal.kind !== k.ObjectLiteralExpression) {
          inputs.push({ index, name: undefined, expression: arg, spread: false });
          return;
        }
        for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
          if (property.kind === k.SpreadAssignment) {
            inputs.push({ index, name: undefined, expression: (property as Ast.SpreadAssignment).expression, spread: true });
            continue;
          }
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          let value: Ast.Node | undefined;
          if (property.kind === k.PropertyAssignment) value = (property as Ast.PropertyAssignment).initializer;
          else if (property.kind === k.ShorthandPropertyAssignment) value = (property as Ast.ShorthandPropertyAssignment).name;
          if (name !== undefined && value) inputs.push({ index, name, expression: value, spread: false });
        }
      });
    }

    let receiver: Ast.Node | undefined;
    if (!jsx) {
      receiver = this.calleeMember(node.expression)?.receiver;
    }
    return { inputs, receiver };
  }

  /** Types of everything calls hand over, in one round trip (see `spreadsFor`). */
  private prefetchInputs(calls: readonly CallLike[]): void {
    try {
      this.prefetchTypes(calls.flatMap((node) => {
        const { inputs, receiver } = this.callInputs(node);
        return [...inputs.map((input) => input.expression), ...(receiver ? [receiver] : [])];
      }));
    } catch {
      // Asked call by call in `spreadsFor`, as before this prefetch.
    }
  }

  private spreadsFor(node: CallLike): void {
    // The generated entry points take no schema data, except `refetch()`, which only
    // needs to know which query to run again.
    const generated = node.kind === this.kind.CallExpression ? this.generatedEntry(node as Ast.CallExpression) : undefined;
    if (generated === REFETCH || generated === ERRORS_OF || generated === IS_STALE) return this.checkRefetch(node as Ast.CallExpression, generated);
    if (generated === START_QUERY || generated === START_PAGES) return;
    // A provider of a context that carries schema data: its readers' fragments are spread
    // on its value (see `spreadContextReaders`).
    const provided = this.providerNamed(node);
    if (provided && this.dataContext(provided)) return;
    // A consumer of one: the functions it is given read what the context holds.
    if (!this.isCallLike(node) && this.isConsumerElement(node)) {
      const consumed = this.contextReadAt(node)?.context;
      if (consumed) return this.spreadConsumerChild(node, consumed);
    }
    const { inputs, receiver } = this.callInputs(node);
    this.prefetchTypes([...inputs.map((input) => input.expression), ...(receiver ? [receiver] : [])]);
    // A function held in the items of a list written out in the project (`columns.map((column) => column.cell(todo))`): what each reads.
    const registry = this.registryCall(node);
    if (registry) this.spreadRegistry(node as Ast.CallExpression, registry);
    // A callback parameter called with schema data: what the functions bound to it read.
    const handsData = (input: Input) => input.spread || this.carriedAt(input.expression).length > 0 || this.mayHoldSchema(input.expression);
    const slot: { param?: ParamPath; fixed: readonly number[] } | undefined =
      registry ? { fixed: registry.fixed } : this.callbackSlot(node) ?? (inputs.some(handsData) ? this.spreadCallees(node) : undefined);
    if (slot?.param) this.spreadBinders(node as Ast.CallExpression, slot.param, slot.fixed);
    // Only calls that are handed schema data, or objects that may hold some, can need a fragment.
    const relevant = inputs.filter((input) => !(slot && !input.spread && slot.fixed.includes(input.index)) && handsData(input));
    this.spreadsByReference(node, inputs, receiver);
    this.passCallbacks(node, inputs, receiver);
    this.bindCallbacks(node, inputs);
    if (!relevant.length) return;

    if (relevant.length) {
      // (A call of each function a list or object holds is no call of the one the checker names.)
      const fn = slot && !slot.param ? undefined : this.calleeFunction(node);
      const entry = fn && this.host.entryFor(fn);
      const slotAt = (index: number, path: readonly string[]) =>
        entry?.slots.find((slot) => slot.index === index && slot.path.length === path.length && slot.path.every((segment, at) => segment === path[at]));
      const context: SinkContext = { node, fn, entry };
      for (const input of relevant) {
        if (input.spread) {
          // Properties written after a spread override what it passes.
          const later = new Set(inputs.slice(inputs.indexOf(input) + 1).filter((other) => other.index === input.index).map((other) => other.name));
          this.spreadPassThrough(input, later, context);
          continue;
        }
        const slot = slotAt(input.index, input.name === undefined ? [] : [input.name]);
        if (slot) {
          this.spreadOn(input.expression, slot, entry!, node);
          continue;
        }
        // A whole object passed where the callee takes it apart: `f(view)`, `f(props)`.
        if (input.name === undefined && entry?.slots.some((other) => other.index === input.index && other.path.length === 1)) {
          this.spreadPassThrough(input, new Set(), context);
          continue;
        }
        // A fixture of mock() (`mockLive(current, mock<Todo>({ ... }))`) selects nothing wherever it goes.
        if (this.isMockValue(input.expression)) continue;
        this.sinkInput(input, context);
      }
    }
  }

  /**
   * `refetch(target)` runs the query `target` was returned by again: it has to be what
   * `startQuery()` or `startPages()` returned, which the runtime knows. Data read from
   * it, or handed to a component, is not, and selects nothing here either way.
   */
  private checkRefetch(call: Ast.CallExpression, entry: string): void {
    const target = call.arguments[0];
    if (!target || target.kind === this.kind.SpreadElement) return;
    const value = this.resolve(target);
    const root = (t: Target) =>
      (t.root.kind === 'operation' && t.root.operation === 'query') || (t.root.kind === 'fragment' && this.consumers.has(t.root));
    if (value.feed || (value.targets.length && value.targets.every((t) => root(t) && t.set === t.root.set && t.set.type === this.schema.queryType))) {
      if (entry === ERRORS_OF) this.checkPartial(target, value.feed ? [value.feed] : value.targets.map((t) => t.root));
      return;
    }
    // What `startQuery(definition, arg)` returned: the runtime knows the request it came from. (Whether it
    // was started with `partial: true` is in its options, which `errorsOf` does not check here.)
    if (value.definition || (value.targets.length && value.targets.every((t) => this.wholeResults.has(t.root as FragmentIR) && t.set === t.root.set))) {
      this.definitionHelper(target, entry);
      return;
    }
    // A hook's feed, returned to its caller.
    if (!value.targets.length && value.lazy?.has('pages') && this.facts.carried(this.typeAt(target)).length) return;
    const does = entry === REFETCH ? 'which query to run again' : entry === ERRORS_OF ? 'which result\'s errors to return' : 'which query\'s data it asks about';
    this.report('error', codes.refetchTarget, target,
      `${entry}() takes what ${START_QUERY}() or ${START_PAGES}() returned (or a hook returned of it), so that it knows ${does}, ` +
      `and "${this.text(target)}" is something else: data read from a query, or data a component received. ` +
      (entry === REFETCH
        ? 'Pass the query itself; a child component that needs to refresh its parent\'s query takes an onRefresh prop: ' +
          '<TodoList todos={todos} onRefresh={() => refetch(query)} />.'
        : `Pass the query itself, where it starts; a child component that needs to know takes it as a prop computed there.`));
  }

  /**
   * `errorsOf(name)`, `isStale(name)` or `refetch(name)` on what `startQuery(definition, arg)`
   * returned. The runtime knows an object it handed out by its identity, which a string, a
   * number or `null` does not have. So a helper given the name a `const` declares with the
   * call is compiled against the call itself: the declaration declares a handle first
   * (`const $nogqlQuery_name = {}, name = startQuery(definition, arg, options, $nogqlQuery_name)`),
   * fresh each render like the data, which the runtime keeps the request and its state on,
   * and the helper takes the handle. A value that travelled (a prop, a hook's return value)
   * keeps its identity, which only works for an object: a result that may be anything else
   * is an error there, rather than a helper that silently finds nothing.
   */
  private definitionHelper(target: Ast.Node, entry: string): void {
    const handle = this.definitionHandle(target);
    if (handle) {
      if (!this.handledHelpers.has(keyOf(target))) this.edits.push({ start: target.getStart(this.sourceFile), end: target.end, text: handle });
      this.handledHelpers.add(keyOf(target));
      return;
    }
    if (!this.mayBePrimitive(this.typeAt(target))) return;
    this.report('error', codes.helperOnScalar, target,
      `${entry}() finds what it asks about by the object ${START_QUERY}() returned, and "${this.text(target)}" may be a string, ` +
      `a number or null, which the runtime cannot tell apart from any other. Call ${entry}() on a const declared with the call, ` +
      `where ${START_QUERY}(definition, arg) runs (const name = ${START_QUERY}(definition, arg); ${entry}(name)), or ` +
      'make the definition return an object: (query) => ({ name: query.viewer.name }).');
  }

  /**
   * The handle of a `const` declared with `startQuery(definition, ...)` in this module that
   * `target` names, declared along with it on first use (see `definitionHelper`).
   */
  private definitionHandle(target: Ast.Node): string | undefined {
    const k = this.kind;
    const node = this.skipOuter(target);
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (!declaration || declaration.kind !== k.VariableDeclaration || declaration.getSourceFile() !== this.sourceFile) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    const list = variable.parent;
    if (!variable.initializer || variable.name.kind !== k.Identifier || !list || list.kind !== k.VariableDeclarationList) return undefined;
    if (!(list.flags & this.host.backend.ast.NodeFlags.Const)) return undefined;
    const start = this.skipOuter(variable.initializer);
    if (start.kind !== k.CallExpression || this.definitionUse(start as Ast.CallExpression)?.kind !== 'start') return undefined;
    const startCall = start as Ast.CallExpression;
    if (startCall.arguments.some((argument) => argument.kind === k.SpreadElement) || startCall.arguments.length > 3) return undefined;
    const id = keyOf(variable);
    let handle = this.definitionHandles.get(id);
    if (handle) return handle;
    handle = this.binding(`$nogqlQuery_${(variable.name as Ast.Identifier).text}`);
    this.definitionHandles.set(id, handle);
    const at = variable.getStart(this.sourceFile);
    this.edits.push({ start: at, end: at, text: `${handle} = {}, ` });
    // The handle goes fourth, after the argument and the options, whichever of them the call leaves out.
    const args = startCall.arguments;
    const last = args[args.length - 1]!;
    const padding = ', undefined'.repeat(3 - args.length);
    this.edits.push({ start: last.end, end: startCall.end, text: `${padding}, ${handle})` });
    return handle;
  }

  /** Whether a value of this type may be something other than an object: a primitive, `null` or `undefined`. */
  private mayBePrimitive(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const objectLike = TypeFlags.Object | TypeFlags.NonPrimitive | TypeFlags.Intersection;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.mayBePrimitive(member));
    return !(type.flags & objectLike);
  }

  /**
   * `errorsOf(query)` returns the errors of data shown despite them, which only a query
   * started with `{ partial: true }` hands out: any other query throws its errors to the
   * error boundary, so asking would always return nothing.
   */
  private checkPartial(target: Ast.Node, roots: readonly RootIR[]): void {
    for (const root of roots) {
      if (root.kind !== 'operation') continue; // a hook's query: its options are in its own module
      const meta = this.operationMeta.get(root);
      if (!meta) continue;
      const options = meta.pages ? meta.call.arguments[2] : meta.options;
      if (options && this.partialOption(options)) continue;
      const call = meta.pages ? `${START_PAGES}(page, next, { partial: true })` : `${START_QUERY}({ partial: true })`;
      this.report('error', codes.errorsWithoutPartial, target,
        `errorsOf() returns the errors of data shown in spite of them, and ${root.name} is not started with { partial: true }: ` +
        'a result with errors throws to the error boundary, so there is never data with errors to ask about. ' +
        `Start it with ${call} to show partial data, or drop errorsOf() and handle the error in the boundary.`,
        { related: [this.host.locate(this.file, meta.call.getStart(this.sourceFile), meta.call.end, `${root.name} starts here`)] });
    }
  }

  /** Whether query options written in the source set `partial` to `true`. */
  private partialOption(options: Ast.Node): boolean {
    const k = this.kind;
    const node = this.skipOuter(options);
    if (node.kind !== k.ObjectLiteralExpression) {
      // Options from elsewhere: their type says whether `partial` is always true.
      const type = this.checker.getTypeOfPropertyOfType(this.typeAt(node), 'partial');
      return !!type && this.checker.typeToString(type) === 'true';
    }
    for (const property of (node as Ast.ObjectLiteralExpression).properties) {
      if (property.kind === k.ShorthandPropertyAssignment && this.nameOfProperty((property as Ast.ShorthandPropertyAssignment).name) === 'partial') return true;
      if (property.kind !== k.PropertyAssignment || this.nameOfProperty((property as Ast.PropertyAssignment).name) !== 'partial') continue;
      return this.skipOuter((property as Ast.PropertyAssignment).initializer).kind === k.TrueKeyword;
    }
    return false;
  }

  /**
   * A function with fragments passed by reference (`todos.map(renderTodo)`,
   * `renderItem={TodoRow}`) is called with data the callee chooses, so its fragments
   * are spread on the data passed alongside it. That is only sound when the callee
   * cannot make up the data (see `callbackOf`): it is declared outside the project, or
   * generic in it. Otherwise, or when nothing alongside carries the data (a
   * higher-order component, `withBorder(TodoItem)`), it is an error.
   */
  private spreadsByReference(node: CallLike, inputs: readonly Input[], receiver: Ast.Node | undefined): void {
    const k = this.kind;
    // Reducers of subscriptions are spread on events (see `spreadReducer`).
    if (node.kind === k.CallExpression && this.operationsByCall.get(keyOf(node))) return;
    let external: boolean | undefined;
    for (const input of inputs) {
      const expression = this.skipOuter(input.expression);
      if (input.spread || (expression.kind !== k.Identifier && expression.kind !== k.PropertyAccessExpression)) continue;
      if (this.carriedAt(expression).length) continue;
      const fn = this.functionFromExpression(expression);
      const entry = fn && this.host.entryFor(fn);
      if (!entry) continue;
      // Wrapped by a higher-order component that renders it where its result is rendered.
      if (node.kind === k.CallExpression && same(this.transparentlyWrapped(node as Ast.CallExpression), input.expression)) continue;
      const others = inputs.filter((other) => other !== input && !other.spread && !this.isFunctionLiteral(other.expression)).map((other) => other.expression);
      external ??= this.isExternalCallLike(node);
      if (external) {
        // Library callees: what they call it with is what they were given.
        if (!this.isCallLike(node) || input.name !== undefined) continue;
        const targets = this.union([receiver, ...others.filter((other) => !this.isFunctionLiteral(other))]).targets;
        for (const slot of entry.slots) if (!slot.path.length) this.addSpread(targets, slot, entry, node, undefined);
        continue;
      }
      const context: SinkContext = { node, fn: undefined, entry: undefined };
      const declared = this.expectedAt(context, input.index, input.name, input.expression);
      const callable = declared && this.constraintOf(this.withoutNullish(declared));
      // Typed loosely (`<F>(fn: F) => F`, `unknown`): the callee cannot call it with typed data.
      if (!callable || this.isLoose(callable)) continue;
      const signatures = this.callSignaturesOf(callable);
      const callee = this.calleeText(node);
      const label = this.text(expression);
      // A project function calls it with data of fixed types: that function's side spreads
      // what it reads where it calls it (see `bindCallbacks`).
      const target = this.calleeFunction(node);
      for (const slot of entry.slots) {
        const fixed = signatures.some((signature) => {
          let expected: Sync.Type | undefined = this.checker.getParameterType(signature, slot.index);
          if (this.isGenericData(expected)) return false;
          if (slot.path.length) expected = this.checker.getTypeOfPropertyOfType(this.withoutNullish(expected), slot.path[0]!);
          return !expected || !this.isGenericData(expected);
        });
        if (fixed && target) continue;
        if (fixed) {
          this.report('error', codes.callbackData, expression,
            `"${callee}" may call "${label}" with ${slot.on} data from anywhere, and its code is out of sight, so the compiler cannot tell ` +
            `which query to add the fields "${label}" reads to. Call a function of this project whose code the compiler can see, make ` +
            `"${callee}" generic in that data (<T>(items: T[], render: (item: T) => ...)) so it can only pass on data given to it here, ` +
            `or render "${label}" where the data is.`);
          return;
        }
        const sources = [receiver, ...others].filter((other): other is Ast.Node => !!other && this.carriedAt(other).length > 0);
        if (!sources.length) {
          this.report('error', codes.callbackData, expression,
            `Nothing passed to "${callee}" alongside "${label}" carries the ${slot.on} data it reads, so the compiler cannot tell ` +
            `which query to add its fields to. Render "${label}" where the data is passed to it (<${label} ${slot.path[0] ?? 'data'}={...} />) ` +
            'instead of wrapping it, or pass the data to the same call.');
          return;
        }
        this.addSpread(this.compatible(this.union(sources).targets, this.schema.possibleTypes(slot.on)), slot, entry, node, undefined);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Callbacks: functions handed to project code that calls them with schema data
  // ---------------------------------------------------------------------------

  /**
   * The parameter of the function around an expression that it is, as a path: a
   * parameter, `props.onSelect`, `onSelect` destructured from props, or a `const` holding
   * one (`const { onSelect } = props`, `useCallback(onSelect, [onSelect])`). Syntax only,
   * so it works in functions without fragments too.
   */
  private paramPathOf(expression: Ast.Node, depth = 0): ParamPath | undefined {
    const k = this.kind;
    if (depth > 8) return undefined;
    const node = this.skipOuter(expression);
    if (node.kind === k.PropertyAccessExpression) {
      const access = node as Ast.PropertyAccessExpression;
      const base = this.paramPathOf(access.expression, depth + 1);
      return base && { ...base, path: [...base.path, access.name.text] };
    }
    if (node.kind === k.ElementAccessExpression) {
      // `options['onDone']`: a literal key is a name like any other; `columns[i]`, any element.
      const access = node as Ast.ElementAccessExpression;
      const key = this.literalKey(access.argumentExpression);
      const segment = key ?? (this.isListValue(access.expression) ? ELEMENT : undefined);
      const base = segment === undefined ? undefined : this.paramPathOf(access.expression, depth + 1);
      return base && { ...base, path: [...base.path, segment!] };
    }
    if (node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      const passed = call.arguments[0];
      return passed && this.hookName(this.skipOuter(call.expression)) === 'useCallback' ? this.paramPathOf(passed, depth + 1) : undefined;
    }
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (!declaration || declaration.getSourceFile().fileName !== this.file) return undefined;
    return this.paramPathAt(declaration, depth + 1);
  }

  /**
   * The parameter of `fn` (and the names below it) an expression reads: as `paramPathOf`,
   * and also for a constructor, whose parameters `paramPathOf` does not know
   * (`constructor(callback) { callback(); }`).
   */
  private ownParamPath(expression: Ast.Node, fn: FnNode): { index: number; path: readonly string[] } | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    const param = node.kind === k.ElementAccessExpression ? this.elementParamPath(node as Ast.ElementAccessExpression) : this.paramPathOf(node);
    if (param) return same(param.fn, fn) ? { index: param.index, path: param.path } : undefined;
    if ((fn as Ast.Node).kind !== k.Constructor) return undefined;
    const path: string[] = [];
    let base = node;
    while (base.kind === k.PropertyAccessExpression || base.kind === k.ElementAccessExpression) {
      const name = base.kind === k.PropertyAccessExpression ? (base as Ast.PropertyAccessExpression).name.text : this.literalKey((base as Ast.ElementAccessExpression).argumentExpression);
      if (name === undefined) return undefined;
      path.unshift(name);
      base = this.skipOuter((base as Ast.PropertyAccessExpression).expression);
    }
    if (base.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(base);
    if (declaration?.kind !== k.Parameter || !same(declaration.parent, fn) || (declaration as Ast.ParameterDeclaration).dotDotDotToken) return undefined;
    if ((declaration as Ast.ParameterDeclaration).name.kind !== k.Identifier) return undefined;
    return { index: fn.parameters.indexOf(declaration as Ast.ParameterDeclaration), path };
  }

  /** `options['onDone']`: a literal key on a parameter path. */
  private elementParamPath(access: Ast.ElementAccessExpression): ParamPath | undefined {
    const key = this.literalKey(access.argumentExpression);
    const base = key === undefined ? undefined : this.paramPathOf(access.expression);
    return base && { ...base, path: [...base.path, key!] };
  }

  private paramPathAt(declaration: Ast.Node, depth: number): ParamPath | undefined {
    const k = this.kind;
    if (depth > 8) return undefined;
    if (declaration.kind === k.Parameter) {
      const fn = declaration.parent;
      if (!this.isFnNode(fn) || (declaration as Ast.ParameterDeclaration).dotDotDotToken) return undefined;
      const index = fn.parameters.findIndex((parameter) => same(parameter, declaration));
      if (index < 0) return undefined;
      // `columns.map((column) => ...)`: an element of the list, when the list is a parameter path.
      return this.elementOfParam(fn, index, depth) ?? { fn, index, path: [] };
    }
    if (declaration.kind === k.VariableDeclaration && declaration.parent?.kind === k.VariableDeclarationList &&
        declaration.parent.parent?.kind === k.ForOfStatement && this.isConstName((declaration as Ast.VariableDeclaration).name)) {
      // `for (const column of columns)`
      const loop = declaration.parent.parent as Ast.ForOfStatement;
      if (!this.isListValue(loop.expression)) return undefined;
      const base = this.paramPathOf(loop.expression, depth + 1);
      return base && { ...base, path: [...base.path, ELEMENT] };
    }
    if (declaration.kind === k.VariableDeclaration) {
      const variable = declaration as Ast.VariableDeclaration;
      if (!variable.initializer || !this.isConstName(variable.name)) return undefined;
      return this.paramPathOf(variable.initializer, depth + 1);
    }
    if (declaration.kind !== k.BindingElement || declaration.parent.kind !== k.ObjectBindingPattern) return undefined;
    const element = declaration as Ast.BindingElement;
    // `...rest` is the same object, less some properties.
    const segment = element.dotDotDotToken ? undefined : this.nameOfProperty(element.propertyName ?? element.name);
    if (!element.dotDotDotToken && segment === undefined) return undefined;
    const base = this.paramPathAt(element.parent.parent, depth + 1);
    return base && (segment === undefined ? base : { ...base, path: [...base.path, segment] });
  }

  /** For a callback of an array method on a parameter path (`props.columns.map((column) => ...)`), the element its parameter gets. */
  private elementOfParam(fn: FnNode, index: number, depth: number): ParamPath | undefined {
    if (!this.isFunctionLiteral(fn)) return undefined;
    let holder: Ast.Node = fn;
    while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
    const call = holder.parent;
    if (call?.kind !== this.kind.CallExpression || !same((call as Ast.CallExpression).arguments[0], holder)) return undefined;
    const member = this.calleeMember((call as Ast.CallExpression).expression);
    if (!member?.name || !Object.hasOwn(ELEMENT_PARAMETERS, member.name) || !ELEMENT_PARAMETERS[member.name]!.includes(index) ||
        !this.isListValue(member.receiver)) return undefined;
    const base = this.paramPathOf(member.receiver, depth + 1);
    return base && { ...base, path: [...base.path, ELEMENT] };
  }

  /**
   * The parameters of a function type that take schema data of fixed types
   * (`(todo: Todo) => void`, `(info: { item: Todo }) => ...`): what a function passed for
   * it reads of them can only be known from its own code. Parameters typed generically
   * (`(item: T) => ...`) or only structurally (`Pick<Todo, 'id'>`) are not among them.
   */
  private fixedDataParameters(type: Sync.Type): readonly number[] {
    const { TypeFlags } = this.host.backend.sync;
    const callable = this.withoutNullish(this.constraintOf(type));
    if (!(callable.flags & (TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection)) || this.isLoose(callable)) return [];
    const out = new Set<number>();
    for (const signature of this.callSignaturesOf(callable)) {
      signature.parameters.forEach((_, index) => {
        const expected = this.checker.getParameterType(signature, index);
        if (this.isGenericData(expected) || this.isLoose(expected)) return;
        if (this.facts.carried(expected).length || this.recordSlots(expected).length) out.add(index);
      });
    }
    return [...out].sort((a, b) => a - b);
  }

  /**
   * A call of a function held in an item of a list that is no parameter, with schema data
   * of fixed types: `columns.map((column) => column.cell(todo))`, `for (const column of
   * columns) column.cell(todo)`, where `columns` is a `const` of this module or another
   * that holds a list written out. `list` is that list, `path` the way to the function
   * from it.
   */
  private registryCall(node: CallLike): { list: Ast.Node; path: readonly string[]; fixed: readonly number[] } | undefined {
    const k = this.kind;
    if (node.kind !== k.CallExpression) return undefined;
    const callee = (node as Ast.CallExpression).expression;
    const names: string[] = [];
    let base = this.skipOuter(callee);
    while (base.kind === k.PropertyAccessExpression || base.kind === k.ElementAccessExpression) {
      const name = base.kind === k.PropertyAccessExpression
        ? (base as Ast.PropertyAccessExpression).name.text
        : this.literalKey((base as Ast.ElementAccessExpression).argumentExpression);
      if (name === undefined) return undefined;
      names.unshift(name);
      base = this.skipOuter((base as Ast.PropertyAccessExpression).expression);
    }
    if (!names.length || base.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(base);
    let list: Ast.Node | undefined;
    if (declaration?.kind === k.Parameter) {
      const fn = declaration.parent;
      if (!this.isFunctionLiteral(fn)) return undefined;
      const index = (fn as FnNode).parameters.findIndex((parameter) => same(parameter, declaration));
      let holder: Ast.Node = fn;
      while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
      const call = holder.parent;
      if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).arguments[0], holder)) return undefined;
      const member = this.calleeMember((call as Ast.CallExpression).expression);
      if (!member?.name || !Object.hasOwn(ELEMENT_PARAMETERS, member.name) || !ELEMENT_PARAMETERS[member.name]!.includes(index)) return undefined;
      list = member.receiver;
    } else if (declaration?.kind === k.VariableDeclaration && declaration.parent?.parent?.kind === k.ForOfStatement) {
      list = (declaration.parent.parent as Ast.ForOfStatement).expression;
    }
    if (!list || !this.isListValue(list) || this.paramPathOf(list)) return undefined;
    // Only a list the compiler can see the items of: a `const` of the project holding one written out.
    const held = this.skipOuter(list);
    const variable = held.kind === k.Identifier ? this.declarationOf(held) : undefined;
    if (variable?.kind !== k.VariableDeclaration) return undefined;
    const fixed = this.fixedDataParameters(this.typeAt(callee));
    return fixed.length ? { list, path: [ELEMENT, ...names], fixed } : undefined;
  }

  /** `registryCall`: the fragments of each function the list holds there are spread on what is passed, as `spreadBinders` does. */
  private spreadRegistry(call: Ast.CallExpression, registry: { list: Ast.Node; path: readonly string[]; fixed: readonly number[] }): void {
    const found = this.functionsAlong(registry.list, registry.path);
    const fns = [...found.fns];
    let unknown = found.unknown;
    // `columns.map((c) => ({ ...c, id: c.title }))`: the functions of the list the callback is given.
    for (const param of found.params) {
      const binders = this.host.bindersOf(param.fn, param.index, param.path);
      fns.push(...binders.fns);
      unknown ??= binders.unknown;
    }
    if (unknown && !this.mayBeProjectFunction(call.expression)) unknown = undefined;
    if (unknown) {
      const list = this.text(registry.list);
      const held = this.skipOuter(registry.list);
      const declaration = held.kind === this.kind.Identifier ? this.declarationOf(held) : undefined;
      const writer = same(unknown, registry.list) && declaration?.kind === this.kind.VariableDeclaration
        ? this.host.listWriter(declaration as Ast.VariableDeclaration) : undefined;
      const why = writer
        ? `"${list}" is changed at ${this.host.position(writer)} (\`${this.foreignText(writer)}\`), so the functions its items hold are not all written where it is declared`
        : same(unknown, registry.list) ? `"${list}" is not a list written out that nothing adds to` : `"${this.text(unknown)}" in "${list}" may be any function`;
      this.report('error', codes.callbackUnbound, call.expression,
        `Cannot see which functions "${this.text(call.expression)}" may be: it is called with schema data, and what those functions read has to ` +
        `be added to the query, but ${why}. ` +
        (writer
          ? `Write every item where "${list}" is declared and have no module add to it or change its items (\`[...${list}, more]\` makes another list instead).`
          : `Make "${list}" a const of this project that holds a list written out (nothing adds to it), with functions written in it or declared in this project.`));
      return;
    }
    this.spreadFunctions(call, fns, registry.fixed);
  }

  /**
   * A call with schema data of fixed types of each function in `fns`, the functions its
   * callee may be: the fragments of each are spread on what is passed, as `spreadBinders`
   * does, and what the declared parameter types name structurally is selected.
   */
  private spreadFunctions(call: Ast.CallExpression, fns: readonly FnNode[], fixed: readonly number[]): void {
    const seen = new Set<string>();
    for (const fn of fns) {
      const key = `${fn.getSourceFile().fileName}:${fn.pos}:${fn.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const entry = this.host.entryFor(fn);
      for (const slot of entry?.slots ?? []) {
        if (!fixed.includes(slot.index)) continue;
        const value = this.passedAt(call, slot.index, slot.path);
        if (value.targets.length) this.addSpread(value.targets, slot, entry!, call, call, true);
      }
    }
    const signature = this.checker.getResolvedSignature(call);
    for (const index of fixed) {
      for (const arg of this.argumentsAt(call, index)) this.sink(arg, this.checker.getParameterType(signature, index), undefined);
    }
  }

  /**
   * The functions an expression holds at a path below it (`[ELEMENT, 'cell']` of a list
   * of columns): those `callbacksIn` finds in each value `propertyValues` follows there,
   * an element for an index of a list (`const [first] = columns`), and the values of the
   * pairs `Object.entries(object)` makes (`[key, value]`).
   */
  private functionsAlong(start: Ast.Node, path: readonly string[]): Passed {
    const out: Passed = { fns: [], params: [] };
    const found = this.valuesAlong(start, path);
    for (const value of found.values) {
      const inner = this.callbacksIn(value);
      out.fns.push(...inner.fns);
      out.params.push(...inner.params);
      out.unknown ??= inner.unknown;
    }
    out.params.push(...found.params);
    out.unknown ??= found.unknown;
    return out;
  }

  /** The values `functionsAlong` finds the functions of. */
  private valuesAlong(start: Ast.Node, path: readonly string[], from = 0): PropertyValues {
    const k = this.kind;
    const out: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    const walk = (expression: Ast.Node, rest: readonly string[], depth: number): void => {
      if (!rest.length) {
        out.values.push(expression);
        return;
      }
      const node = this.skipOuter(expression);
      if (depth > 8) {
        out.unknown ??= node;
        return;
      }
      const [segment, ...after] = rest as [string, ...string[]];
      if (segment === ELEMENT && node.kind === k.CallExpression) {
        const call = node as Ast.CallExpression;
        const member = this.calleeMember(call.expression);
        if (member?.name === 'entries' && call.arguments.length === 1 && this.isGlobalObject(member.receiver, 'Object')) {
          // A pair: its key is a string; its value, or any of the two, a value of the object.
          const [index, ...below] = after;
          if (index === undefined || index === '0') return;
          const values = this.objectValues(call.arguments[0]!, depth + 1);
          for (const value of values.values) walk(value, below, depth + 1);
          for (const param of values.params) out.params.push({ ...param, path: [...param.path, ...below] });
          out.unknown ??= values.unknown;
          return;
        }
      }
      const name = segment !== ELEMENT && /^\d+$/.test(segment) && this.isListValue(node) ? ELEMENT : segment;
      const found = this.propertyValues(node, name, depth);
      for (const value of found.values) walk(value, after, depth + 1);
      for (const param of found.params) out.params.push({ ...param, path: [...param.path, ...after] });
      out.unknown ??= found.unknown;
    };
    walk(start, path, from);
    return out;
  }

  /**
   * Where a name bound by a pattern or a loop takes its value from: `cell` in
   * `({ cell }) => ...` (a parameter path, which `paramPathOf` gives for an object
   * pattern and this also for an array pattern, `([key, cell]) => ...`), in `for (const
   * { cell } of columns)` or `const [first] = columns` (an expression and the path below
   * it). Undefined for any other declaration.
   */
  private bindingSource(declaration: Ast.Node | undefined): { param: ParamPath } | { expression: Ast.Node; path: readonly string[] } | undefined {
    const k = this.kind;
    const path: string[] = [];
    let at = declaration;
    while (at?.kind === k.BindingElement) {
      const element = at as Ast.BindingElement;
      const pattern = element.parent;
      if (pattern.kind === k.ObjectBindingPattern) {
        if (element.dotDotDotToken) return undefined;
        const name = this.nameOfProperty(element.propertyName ?? element.name);
        if (name === undefined) return undefined;
        path.unshift(name);
      } else {
        if (element.dotDotDotToken) return undefined;
        path.unshift(String((pattern as Ast.ArrayBindingPattern).elements.findIndex((other) => same(other, element))));
      }
      at = pattern.parent;
    }
    if (!at || !path.length && at.kind !== k.VariableDeclaration) return undefined;
    if (at.kind === k.Parameter) {
      const fn = at.parent;
      if (!this.isFnNode(fn) || (at as Ast.ParameterDeclaration).dotDotDotToken) return undefined;
      const index = fn.parameters.findIndex((parameter) => same(parameter, at));
      const base = this.elementOfParam(fn, index, 0) ?? { fn, index, path: [] };
      return { param: { ...base, path: [...base.path, ...path] } };
    }
    if (at.kind !== k.VariableDeclaration) return undefined;
    const variable = at as Ast.VariableDeclaration;
    if (variable.parent?.parent?.kind === k.ForOfStatement) return { expression: (variable.parent.parent as Ast.ForOfStatement).expression, path: [ELEMENT, ...path] };
    if (!path.length || !variable.initializer || !this.isConstName(variable.name)) return undefined;
    return { expression: variable.initializer, path };
  }

  /** The functions a callee may be: as `callbacksIn` finds them, and through `bindingSource` for a name bound by a pattern or a loop. */
  private functionsCalled(callee: Ast.Node): Passed {
    const node = this.skipOuter(callee);
    if (node.kind === this.kind.Identifier && !this.paramPathOf(node)) {
      const source = this.bindingSource(this.declarationOf(node));
      if (source && 'param' in source) return { fns: [], params: [source.param] };
      if (source) return this.functionsAlong(source.expression, source.path);
    }
    return this.callbacksIn(node);
  }

  /** Whether a function value may be one of the project's: its type has a signature declared in the project, or says nothing. */
  private mayBeProjectFunction(expression: Ast.Node): boolean {
    const type = this.withoutNullish(this.typeAt(expression));
    if (this.isLoose(type)) return true;
    return this.callSignaturesOf(type).some((signature) => !signature.declaration || !isExternalPath(signature.declaration.path));
  }

  /**
   * For `bindersOf`: what is passed for a parameter of a function literal that nothing
   * names, so that only the call it is handed to calls it. A list's iteration callback
   * gets the list's elements (`columns.map((column) => column.cell(todo))`,
   * `Object.values(cells).forEach((cell) => ...)`, `Array.from(list, fn)`), and the list
   * itself as its third parameter. A literal held in a `const` that nothing calls gets
   * nothing. Any other call (a library function: `new Promise((resolve) => ...)`; a
   * function or component of the project, which calls it with what the compiler does not
   * follow back here) gives it something unknown: whether that is an error is for the
   * call of what it gives (`spreadBinders`), by the type of its callee.
   */
  literalBinders(fn: FnNode, index: number, path: readonly string[]): Passed {
    const k = this.kind;
    let holder: Ast.Node = fn;
    while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
    const call = holder.parent;
    if (call?.kind === k.CallExpression) {
      const at = (call as Ast.CallExpression).arguments.findIndex((arg) => same(arg, holder));
      const member = this.calleeMember((call as Ast.CallExpression).expression);
      if (at === 0 && member?.name && Object.hasOwn(ELEMENT_PARAMETERS, member.name) && this.isListValue(member.receiver)) {
        const element = ELEMENT_PARAMETERS[member.name]!;
        if (element.includes(index)) return this.functionsAlong(member.receiver, [ELEMENT, ...path]);
        // `(item, i, list) => ...`
        if (index === element[element.length - 1]! + 2) return this.functionsAlong(member.receiver, path);
        if (index === element[element.length - 1]! + 1) return { fns: [], params: [] };
      }
      if (at === 1 && index === 0 && member?.name === 'from' && this.isGlobalObject(member.receiver, 'Array')) {
        return this.functionsAlong((call as Ast.CallExpression).arguments[0]!, [ELEMENT, ...path]);
      }
    }
    let named: Ast.Node | undefined = call;
    while (named && (this.isWrapper(named) || named.kind === k.CallExpression)) named = named.parent;
    if (named?.kind === k.VariableDeclaration) return { fns: [], params: [] };
    return { fns: [], params: [], unknown: fn };
  }

  /**
   * A call with schema data of fixed types whose callee is no parameter, nor a function
   * the call names alone: `cellByKey[key](todo)`, `columns[i]!.cell(todo)`, `(compact ?
   * short : long)(todo)`, `cell(todo)` with `cell` bound by a pattern or a loop over a
   * list or object written out. What each function it may be reads is added
   * (`spreadFunctions`); one the compiler cannot find is an error, rather than the one
   * the checker names (the first of a list of function literals). Undefined for a call
   * the caller handles as a call of one function.
   */
  private spreadCallees(node: CallLike): { fixed: readonly number[] } | undefined {
    if (node.kind !== this.kind.CallExpression) return undefined;
    const call = node as Ast.CallExpression;
    // `cell.call(undefined, todo)`, `cell.apply(undefined, [todo])`: a call the compiler does not follow as one of `cell`.
    const member = this.calleeMember(call.expression);
    if ((member?.name === 'call' || member?.name === 'apply') && this.fixedDataParameters(this.typeAt(member.receiver)).length) {
      const declaration = this.symbolAt(member.nameNode)?.declarations[0];
      if (declaration && isExternalPath(declaration.path)) {
        const fn = this.text(member.receiver);
        this.report('error', codes.callbackUnbound, call.expression,
          `"${fn}" is called with schema data through .${member.name}(), which the compiler does not follow as a call of "${fn}", so what it reads ` +
          `cannot be added to the query. Call it directly: \`${fn}(${member.name === 'call' ? '...' : '...args'})\`.`);
        return { fixed: call.arguments.map((_, index) => index) };
      }
    }
    const fixed = this.fixedDataParameters(this.typeAt(call.expression));
    if (!fixed.length) return undefined;
    const found = this.functionsCalled(call.expression);
    const fns = [...found.fns];
    let unknown = found.unknown;
    for (const param of found.params) {
      const binders = this.host.bindersOf(param.fn, param.index, param.path);
      fns.push(...binders.fns);
      unknown ??= binders.unknown;
    }
    if (unknown && !this.mayBeProjectFunction(call.expression)) unknown = undefined;
    if (!unknown) {
      if (!fns.length && !found.params.length) return undefined;
      if (fns.length === 1 && !found.params.length) {
        const declared = this.calleeFunction(node);
        if (declared && same(declared, fns[0]!)) return undefined;
      }
      this.spreadFunctions(call, fns, fixed);
      return { fixed };
    }
    // A declared function the checker resolves the call to (an overload, a global a script implements) is the
    // one that runs; a function literal or an object's method it names is only the first of those the callee's
    // type was made from. A function value it names none for: see `sink`.
    const declared = !fns.length && !found.params.length ? this.calleeFunction(node) : undefined;
    if (!fns.length && !found.params.length &&
        !(declared && (this.isFunctionLiteral(declared) || declared.parent?.kind === this.kind.ObjectLiteralExpression))) return undefined;
    this.reportUnresolved(call, unknown);
    return { fixed };
  }

  /** NOGQL1055 for a call with schema data of a callee that may be a function the compiler does not find. */
  private reportUnresolved(call: Ast.CallExpression, unknown: Ast.Node): void {
    const callee = this.text(call.expression);
    const local = unknown.getSourceFile().fileName === this.file;
    const what = `"${local ? this.codeLine(unknown) : this.foreignText(unknown)}"${local ? '' : ` (${this.host.position(unknown)})`}`;
    const why = this.isFunctionLiteral(unknown)
      ? `the function ${what} gets it from the call it is handed to, which the compiler does not follow back to what is passed`
      : `${what} may be any function`;
    this.report('error', codes.callbackUnbound, call.expression,
      `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
      `query, but ${why}. Call each function by its name, or where the list or object of the project that holds them is iterated: ` +
      '`columns.map((column) => column.cell(todo))`, `Object.values(cells).map((cell) => cell(todo))`, `cells[key](todo)`.');
  }

  /** A call of a callback parameter with schema data of fixed types: `onSelect(todo)`, `props.renderItem(item)`. */
  private callbackSlot(node: CallLike): { param: ParamPath; fixed: readonly number[] } | undefined {
    const k = this.kind;
    if (node.kind !== k.CallExpression) return undefined;
    const callee = (node as Ast.CallExpression).expression;
    const inner = this.skipOuter(callee);
    if (inner.kind === k.PropertyAccessExpression) {
      // A method of schema data or of a list (`todo.comments(...)`, `props.todos.map(...)`) is no callback.
      const receiver = this.typeAt((inner as Ast.PropertyAccessExpression).expression);
      if (this.facts.direct(receiver).length || this.isListValue((inner as Ast.PropertyAccessExpression).expression)) return undefined;
    }
    const param = this.paramPathOf(callee);
    if (!param?.fn.body) return undefined;
    const fixed = this.fixedDataParameters(this.typeAt(callee));
    return fixed.length ? { param, fixed } : undefined;
  }

  /** What a call passes for a parameter of the function it calls: argument `index`, then `path` into it. */
  private passedAt(call: Ast.CallExpression, index: number, path: readonly string[]): Value {
    const values = this.argumentsAt(call, index).map((arg) => {
      let value = this.resolve(arg);
      for (const segment of path) {
        if (value.why && !value.targets.length) break;
        value = this.memberOf(value, segment, arg, undefined);
      }
      return value;
    });
    return values.length ? this.mergeLost(values) : EMPTY;
  }

  /**
   * What a call may pass as its parameter `index`: the argument there, the element of a
   * spread array written out (`cb(...[a, b])`, `const args = [a] as const; cb(...args)`),
   * and from a spread of anything else on, any element of it or any argument after it.
   */
  private argumentsAt(call: Ast.CallExpression | Ast.NewExpression, index: number): Ast.Node[] {
    const k = this.kind;
    const expanded: (Ast.Node | { spread: Ast.Node })[] = [];
    for (const arg of call.arguments ?? []) {
      if (arg.kind !== k.SpreadElement) {
        expanded.push(arg);
        continue;
      }
      let list = this.skipOuter((arg as Ast.SpreadElement).expression);
      if (list.kind === k.Identifier) {
        const declaration = this.declarationOf(list);
        const variable = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration) : undefined;
        if (variable?.initializer && this.isConstName(variable.name) && this.skipOuter(variable.initializer).kind === k.ArrayLiteralExpression) {
          list = this.skipOuter(variable.initializer);
        }
      }
      const elements = list.kind === k.ArrayLiteralExpression ? (list as Ast.ArrayLiteralExpression).elements : undefined;
      if (elements && !elements.some((element) => element.kind === k.SpreadElement || element.kind === k.OmittedExpression)) expanded.push(...elements);
      else expanded.push({ spread: (arg as Ast.SpreadElement).expression });
    }
    const unknown = expanded.findIndex((arg) => 'spread' in arg);
    if (unknown < 0 || index < unknown) {
      const arg = expanded[index];
      return arg && !('spread' in arg) ? [arg] : [];
    }
    return expanded.slice(unknown).map((arg) => ('spread' in arg ? arg.spread : arg));
  }

  /**
   * `onSelect(todo)`, where `onSelect` is a parameter: the fragments of every function
   * the project binds to it (`<Row onSelect={(t) => ...} />`, found through `bindersOf`)
   * are spread on what is passed, merged into it when the document is linked. What the
   * declared parameter types name structurally is selected here too.
   */
  private spreadBinders(call: Ast.CallExpression, param: ParamPath, fixed: readonly number[]): void {
    const binders = this.host.bindersOf(param.fn, param.index, param.path);
    if (binders.overflow) {
      this.report('error', codes.callbackUnbound, call.expression,
        `"${this.text(call.expression)}" is passed on through more than ${MAX_CALLBACK_HOPS} components or functions before it gets here, which the ` +
        'compiler does not follow, so what the functions passed for it read cannot be added to the query. Pass the callback on fewer times.');
    } else if (binders.unknown && this.mayBeProjectFunction(call.expression)) {
      this.reportUnresolved(call, binders.unknown);
      return;
    }
    for (const fn of binders.fns) {
      const entry = this.host.entryFor(fn);
      for (const slot of entry?.slots ?? []) {
        if (!fixed.includes(slot.index)) continue;
        const value = this.passedAt(call, slot.index, slot.path);
        if (value.targets.length) this.addSpread(value.targets, slot, entry!, call, call, true);
      }
    }
    const signature = this.checker.getResolvedSignature(call);
    for (const index of fixed) {
      for (const arg of this.argumentsAt(call, index)) this.sink(arg, this.checker.getParameterType(signature, index), undefined);
    }
  }

  /**
   * What calling a callback parameter returns (`const picked = props.pick(todos)`): what
   * each function bound to it returns of its parameters, replayed on what this call
   * passes. Data a bound function gets from elsewhere cannot be added to, so it is an
   * error. With no function bound in the project, the result can only be checked by the
   * development guard: it reads from what this call passes, as a library function's would.
   */
  private callbackResult(call: Ast.CallExpression, param: ParamPath): Value {
    const typenames = this.carriedAt(call);
    if (!typenames.length && !this.typeHolds(this.typeAt(call))) return EMPTY;
    const values: Value[] = [];
    for (const fn of this.host.bindersOf(param.fn, param.index, param.path).fns) {
      for (const returned of this.host.summaryFor(fn)) {
        if (returned.kind === 'opaque' || returned.kind === 'query') {
          if (returned.kind === 'opaque' && returned.why === REPORTED) return { targets: EMPTY.targets, why: REPORTED };
          const at = this.host.position(fn);
          this.report('error', codes.callbackReturn, call,
            `"${this.text(call.expression)}" returns what the function passed for it returns, and the one at ${at} returns data it does not ` +
            `get through its parameters${returned.kind === 'opaque' ? ` (${returned.why})` : ''}, so the fields read from the result here cannot ` +
            `be added to its query. Return data from what "${this.text(call.expression)}" is called with, or read the fields in that function.`);
          return { targets: EMPTY.targets, why: REPORTED };
        }
        values.push(this.fromReturned(returned, call, fn, []));
      }
    }
    if (values.length) return this.mergeLost(values);
    const passed = this.returnSources(call.arguments);
    if (typeof passed === 'string') return { targets: EMPTY.targets, why: passed };
    const targets = this.compatible(this.union(passed).targets, typenames);
    return targets.length ? { targets } : EMPTY;
  }

  /**
   * A callback parameter handed on (`todos.forEach(visit)`, `items.map(renderItem)`,
   * `<List items={todos} renderItem={renderItem} />` with a generic `List`): the callee
   * can only call it with what it is given here, so the fragments of the functions bound
   * to it are spread on that. A project function that calls it with data of fixed types
   * finds the functions bound to it itself, through this call (see `callbacksPassed`).
   */
  private passCallbacks(node: CallLike, inputs: readonly Input[], receiver: Ast.Node | undefined): void {
    const k = this.kind;
    let target: FnNode | undefined | null = null;
    for (const input of inputs) {
      if (input.spread) continue;
      const expression = this.skipOuter(input.expression);
      if (expression.kind !== k.Identifier && expression.kind !== k.PropertyAccessExpression && expression.kind !== k.CallExpression) continue;
      const param = this.paramPathOf(expression);
      if (!param?.fn.body) continue;
      const fixed = this.fixedDataParameters(this.typeAt(input.expression));
      if (!fixed.length) continue;
      if (target === null) target = this.calleeFunction(node);
      const declared = this.expectedAt({ node, fn: target, entry: undefined }, input.index, input.name, input.expression);
      if (target && declared && this.fixedDataParameters(declared).length) {
        this.feeds.add(target.getSourceFile().fileName);
        continue;
      }
      // `useCallback(onSelect, [onSelect])` is the callback itself (see `paramPathOf`).
      if (this.isCallLike(node) && this.hookName(this.skipOuter(node.expression)) === 'useCallback') continue;
      if (!declared || this.isLoose(this.withoutNullish(this.constraintOf(declared)))) continue;
      const binders = this.host.bindersOf(param.fn, param.index, param.path).fns;
      if (!binders.length) continue;
      const callee = this.calleeText(node);
      const label = this.text(input.expression);
      const others = inputs.filter((other) => other !== input && !other.spread && !this.isFunctionLiteral(this.skipOuter(other.expression)));
      const sources = [receiver, ...others.map((other) => other.expression)].filter((other): other is Ast.Node => !!other && this.carriedAt(other).length > 0);
      if (!sources.length) {
        this.report('error', codes.callbackData, input.expression,
          `"${callee}" may call "${label}" with data from anywhere: nothing passed to it alongside carries the data, and its code is out of sight ` +
          `or does not say which data it passes. Call "${label}" here with the data, or pass it to a function of this project that does.`);
        continue;
      }
      const value = this.union(sources);
      if (!value.targets.length) {
        this.untraceable(input.expression, value.why);
        continue;
      }
      for (const fn of binders) {
        const entry = this.host.entryFor(fn);
        for (const slot of entry?.slots ?? []) this.addSpread(value.targets, slot, entry!, input.expression, undefined, true);
      }
    }
  }

  /**
   * Functions handed to a project function that calls them with schema data of fixed
   * types (`onSelect={(todo) => ...}`): that function's side spreads what they read
   * where it calls them (see `spreadBinders`), finding them through `callbacksPassed`.
   * What it cannot find there is an error here, or its reads would not be fetched.
   */
  private bindCallbacks(node: CallLike, inputs: readonly Input[]): void {
    const { TypeFlags } = this.host.backend.sync;
    const k = this.kind;
    let target: FnNode | undefined | null = null;
    // Function literals handed to calls are not among the inputs (see `spreadsFor`).
    const literals: Input[] = this.isCallLike(node)
      ? (node.arguments ?? []).flatMap((arg, index) => (this.isFunctionLiteral(this.skipOuter(arg)) ? [{ index, name: undefined, expression: arg, spread: false }] : []))
      : [];
    const callable = (expression: Ast.Node) => {
      const type = this.typeAt(expression);
      return !!(type.flags & (TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection)) && !this.carriedAt(expression).length &&
        this.callSignaturesOf(type).length > 0;
    };
    // Objects that may hold functions: their properties are checked whole. An argument, or
    // a JSX attribute (`<Row formatter={formatter} />`).
    const holding = (expression: Ast.Node) => {
      if (this.isFunctionLiteral(this.skipOuter(expression))) return false;
      const type = this.withoutNullish(this.typeAt(expression));
      // An `any` may hold any function where the callee expects one.
      if (type.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;
      return !!(type.flags & TypeFlags.Object) && !this.carriedAt(expression).length && !this.callSignaturesOf(type).length;
    };
    const holders: { expression: Ast.Node; index: number; name: string | undefined }[] = this.isCallLike(node)
      ? (node.arguments ?? []).flatMap((arg, index) => (arg.kind !== k.SpreadElement && holding(arg) ? [{ expression: arg, index, name: undefined }] : []))
      : inputs.flatMap((input) => (!input.spread && input.name !== undefined && holding(input.expression) ? [{ expression: input.expression, index: input.index, name: input.name }] : []));
    if (holders.length) {
      target = this.calleeFunction(node);
      if (target) this.bindHeldCallbacks(node, target, holders);
    }
    // Lists handed to a function of this project: callbacks in their items.
    const lists = inputs.filter((input) => !input.spread && !this.primitiveOnly(input.expression) && !this.isFunctionLiteral(this.skipOuter(input.expression)));
    if (lists.length) {
      if (target === null) target = this.calleeFunction(node);
      if (target) for (const input of lists) if (this.facts.isList(this.withoutNullish(this.typeAt(input.expression)))) this.bindListedCallbacks(node, target, input);
    }
    for (const input of [...inputs, ...literals]) {
      const expression = this.skipOuter(input.expression);
      // A spread in an argument is part of the object `bindHeldCallbacks` checks.
      if (input.spread && this.isCallLike(node)) continue;
      // A property a later one overrides is never called.
      if (input.name !== undefined && this.isCallLike(node) && this.overridden(input.expression)) continue;
      if (input.spread) {
        if (expression.kind === k.ObjectLiteralExpression) continue; // its properties are followed one by one
        const param = this.paramPathOf(expression);
        if (target === null) target = this.calleeFunction(node);
        if (!target) return;
        if (param) {
          this.feeds.add(target.getSourceFile().fileName);
          continue;
        }
        // A spread the compiler cannot follow must not hand over a callback of fixed data.
        const given = this.withoutNullish(this.typeAt(input.expression));
        if (!(given.flags & TypeFlags.Object)) continue;
        for (const property of this.checker.getPropertiesOfType(given)) {
          const declared = this.expectedAt({ node, fn: target, entry: undefined }, input.index, property.name, input.expression);
          if (!declared || !this.fixedDataParameters(declared).length) continue;
          this.report('error', codes.callbackUnbound, input.expression,
            `Cannot see which function "${this.text(input.expression)}" passes as "${property.name}": "${this.calleeText(node)}" calls it with ` +
            `schema data, and what that function reads has to be added to the query. Pass "${property.name}" explicitly after the spread.`);
        }
        continue;
      }
      if (this.isFunctionLiteral(expression) ? false : !callable(input.expression)) continue;
      if (target === null) target = this.calleeFunction(node);
      if (!target) return;
      const declared = this.expectedAt({ node, fn: target, entry: undefined }, input.index, input.name, input.expression);
      if (!declared || !this.fixedDataParameters(declared).length) continue;
      const passed = this.callbacksIn(input.expression);
      if (passed.fns.length || passed.params.length) this.feeds.add(target.getSourceFile().fileName);
      const callee = this.calleeText(node);
      const label = input.name === undefined ? `argument ${input.index + 1}` : `"${input.name}"`;
      if (passed.unknown) {
        this.report('error', codes.callbackUnbound, passed.unknown,
          `Cannot see which function "${this.text(passed.unknown)}" is: "${callee}" calls what is passed as ${label} with schema data, and what ` +
          'that function reads has to be added to the query. Pass a function written here or declared in this project, or a prop of this component.');
      }
      if (!passed.fns.length) continue;
      const found = this.host.bindersOf(target, input.index, input.name === undefined ? [] : [input.name]);
      for (const fn of passed.fns) {
        if (found.fns.some((other) => same(other, fn) && other.getSourceFile().fileName === fn.getSourceFile().fileName)) continue;
        this.report('error', codes.callbackUnbound, input.expression,
          found.overflow
            ? `"${callee}" passes what it gets as ${label} on through more than ${MAX_CALLBACK_HOPS} components or functions, which the compiler ` +
              'does not follow, so what this function reads cannot be added to the query. Pass the callback on fewer times.'
            : `"${callee}" calls what is passed as ${label} with schema data, but the compiler cannot connect this call of "${callee}" to its code ` +
              `(it is called through a variable or a wrapper written in this project), so what this function reads would not be fetched. ` +
              `Call or render "${callee}" by its name.`);
        break;
      }
    }
  }

  /**
   * Objects handed to a project function that calls functions held in them with schema
   * data (`pick({ onSelect })`, `pick(handlers)`): each such property is found as
   * `callbacksPassed` finds it (see `propertyValues`), and what the compiler cannot see
   * into is an error, or what the function there reads would not be fetched.
   */
  private bindHeldCallbacks(call: CallLike, target: FnNode, holders: readonly { expression: Ast.Node; index: number; name: string | undefined }[]): void {
    const { TypeFlags } = this.host.backend.sync;
    const callee = this.calleeText(call);
    holders.forEach(({ expression: arg, index, name }) => {
      const declared = this.expectedAt({ node: call, fn: target, entry: undefined }, index, name, arg);
      const type = declared && this.withoutNullish(this.constraintOf(declared));
      if (!type || !(type.flags & TypeFlags.Object) || this.callSignaturesOf(type).length || this.carriedAt(arg).length) return;
      for (const property of this.checker.getPropertiesOfType(type)) {
        const held = this.checker.getTypeOfPropertyOfType(type, property.name);
        if (!held || !this.fixedDataParameters(this.withoutNullish(held)).length) continue;
        const found = this.propertyValues(arg, property.name);
        if (found.values.length || found.params.length) this.feeds.add(target.getSourceFile().fileName);
        const unknown = found.unknown ?? found.values.map((value) => this.callbacksIn(value).unknown).find((node) => !!node);
        if (!unknown) continue;
        this.report('error', codes.callbackUnbound, unknown,
          `Cannot see which function "${this.text(unknown)}" puts in "${property.name}": "${callee}" calls it with schema data, and what ` +
          `that function reads has to be added to the query. Pass "${property.name}" in an object literal written here, as a function ` +
          'written here or declared in this project, or a prop of this component.');
      }
    });
  }

  /**
   * A list handed to a project function that calls functions held in its items with
   * schema data (`columns={[{ cell: (row) => row.total }]}`): each is found as
   * `callbacksPassed` finds it (see `elementValues`), and a list or item the compiler
   * cannot see into is an error, or what the functions there read would not be fetched.
   */
  private bindListedCallbacks(node: CallLike, target: FnNode, input: Input): void {
    const declared = this.expectedAt({ node, fn: target, entry: undefined }, input.index, input.name, input.expression);
    if (!declared) return;
    let paths = this.heldCallbackPaths(declared, 0);
    if (!paths.length) {
      // A generic function (`table<Row>(rows: Row[], columns: Column<Row>[])`): the type at this call, `Column<Todo>[]`.
      const signature = this.signatureOf(node);
      if (this.checker.isUnknownSignature(signature) || !signature.typeParameters?.length && !this.checker.getSignatureFromDeclaration(target).typeParameters?.length) return;
      const parameter = this.checker.getParameterType(signature, input.index);
      const instantiated = input.name === undefined ? parameter : this.checker.getTypeOfPropertyOfType(this.withoutNullish(parameter), input.name);
      if (!instantiated) return;
      paths = this.heldCallbackPaths(instantiated, 0);
      if (!paths.length) return;
    }
    this.feeds.add(target.getSourceFile().fileName);
    for (const path of paths) {
      let values: Ast.Node[] = [input.expression];
      let unknown: Ast.Node | undefined;
      for (const segment of path) {
        const next: Ast.Node[] = [];
        for (const value of values) {
          const found = this.propertyValues(value, segment);
          next.push(...found.values);
          unknown ??= found.unknown;
        }
        values = next;
      }
      unknown ??= values.map((value) => this.callbacksIn(value).unknown).find((found) => !!found);
      if (!unknown) {
        this.spreadForeignCallbacks(node, input, values.flatMap((value) => this.callbacksIn(value).fns));
        continue;
      }
      const name = path.filter((segment) => segment !== ELEMENT).join('.');
      this.report('error', codes.callbackUnbound, unknown,
        `Cannot see which functions "${this.text(unknown)}" holds: "${this.calleeText(node)}" calls the "${name}" of its items with schema data, ` +
        'and what those functions read has to be added to the query. Pass a list written here (or a const holding one that nothing adds to), ' +
        'with functions written in it or declared in this project.');
      return;
    }
  }

  /**
   * Functions of another module held in a list handed to a project function
   * (`table(todos, todoColumns)` with `todoColumns` a registry of another module that no
   * module writes to): what each reads is spread on the data handed alongside, as for a
   * callback passed whole (see `passCallbacks`). A function written in this module reads
   * its parameter where it is written.
   */
  private spreadForeignCallbacks(node: CallLike, input: Input, fns: readonly FnNode[]): void {
    const foreign = fns.filter((fn) => fn.getSourceFile().fileName !== this.file);
    if (!foreign.length) return;
    const { inputs, receiver } = this.callInputs(node);
    const others = inputs.filter((other) => other !== input && !other.spread && !this.isFunctionLiteral(this.skipOuter(other.expression)));
    const sources = [receiver, ...others.map((other) => other.expression)].filter((other): other is Ast.Node => !!other && this.carriedAt(other).length > 0);
    if (!sources.length) {
      this.report('error', codes.callbackData, input.expression,
        `"${this.calleeText(node)}" may call the functions of "${this.text(input.expression)}" with data from anywhere: nothing passed to it ` +
        'alongside carries the data. Call those functions here with the data, or pass the data with them.');
      return;
    }
    const value = this.union(sources);
    if (!value.targets.length) {
      this.untraceable(input.expression, value.why);
      return;
    }
    for (const fn of foreign) {
      const entry = this.host.entryFor(fn);
      for (const slot of entry?.slots ?? []) this.addSpread(value.targets, slot, entry!, input.expression, undefined, true);
    }
  }

  /** The paths in a type, through lists and objects, to functions that take schema data of fixed types. */
  private heldCallbackPaths(type: Sync.Type, depth: number): string[][] {
    const { TypeFlags, IndexKind } = this.host.backend.sync;
    const base = this.withoutNullish(this.constraintOf(type));
    if (depth > 3 || !(base.flags & TypeFlags.Object)) return [];
    if (this.facts.isList(base)) {
      const item = this.checker.getIndexTypeOfType(base, IndexKind.Number);
      return item ? this.heldCallbackPaths(item, depth + 1).map((path) => [ELEMENT, ...path]) : [];
    }
    if (depth === 0) return [];
    if (this.callSignaturesOf(base).length) return this.fixedDataParameters(base).length ? [[]] : [];
    const properties = this.checker.getPropertiesOfType(base);
    if (properties.length > 64) return [];
    return properties.flatMap((property) => {
      const held = this.checker.getTypeOfPropertyOfType(base, property.name);
      return held ? this.heldCallbackPaths(held, depth + 1).map((path) => [property.name, ...path]) : [];
    });
  }

  /** A property of an object literal that a later property or spread of the same literal replaces. */
  private overridden(value: Ast.Node): boolean {
    const k = this.kind;
    const property = value.parent;
    const literal = property?.parent;
    if (!property || !literal || literal.kind !== k.ObjectLiteralExpression) return false;
    if (property.kind !== k.PropertyAssignment && property.kind !== k.ShorthandPropertyAssignment) return false;
    const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
    if (name === undefined) return false;
    const found = this.propertyValues(literal, name);
    return !found.values.some((other) => same(other, value));
  }

  /**
   * The functions an expression handed over as a callback may be, the parameters of the
   * function around it that it passes on, and the first part the compiler cannot tell.
   */
  private callbacksIn(expression: Ast.Node, out: Passed & { unknown?: Ast.Node } = { fns: [], params: [] }, depth = 0): Passed & { unknown?: Ast.Node } {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (this.isFunctionLiteral(node) || (this.isFnNode(node) && node.body)) {
      out.fns.push(node);
      return out;
    }
    if (depth < 8 && node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      this.callbacksIn(conditional.whenTrue, out, depth + 1);
      return this.callbacksIn(conditional.whenFalse, out, depth + 1);
    }
    if (depth < 8 && node.kind === k.BinaryExpression) {
      const binary = node as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      if (operator === k.QuestionQuestionToken || operator === k.BarBarToken || operator === k.AmpersandAmpersandToken) {
        if (operator !== k.AmpersandAmpersandToken) this.callbacksIn(binary.left, out, depth + 1);
        return this.callbacksIn(binary.right, out, depth + 1);
      }
    }
    const param = this.paramPathOf(node);
    if (param) {
      out.params.push(param);
      return out;
    }
    // `handlers.onSelect`, `handlers['onSelect']`: what the object written out here holds there.
    // `cellByKey[key]`, `columns[i]`, `columns.find(...)`: each one it may pick.
    const member = depth < 8 ? this.calleeMember(node) : undefined;
    const found = member?.name !== undefined ? this.propertyValues(member.receiver, member.name, depth + 1) : depth < 8 ? this.pickedValues(node, depth + 1) : undefined;
    if (found) {
      if (found.values.length || found.params.length) {
        for (const value of found.values) this.callbacksIn(value, out, depth + 1);
        out.params.push(...found.params);
        if (found.unknown) out.unknown ??= found.unknown;
        return out;
      }
    }
    if (depth < 8 && node.kind === k.Identifier) {
      // `const onSelect = compact ? selectId : selectAll`: whichever it holds.
      const declaration = this.declarationOf(node);
      const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      if (initializer && this.isConstName((declaration as Ast.VariableDeclaration).name)) {
        const inner = this.skipOuter(initializer);
        if (inner.kind === k.ConditionalExpression || inner.kind === k.BinaryExpression || inner.kind === k.ElementAccessExpression ||
            inner.kind === k.PropertyAccessExpression || (inner.kind === k.CallExpression && this.pickedValues(inner, depth + 1))) {
          return this.callbacksIn(inner, out, depth + 1);
        }
      }
    }
    const fn = this.functionFromExpression(node);
    if (fn) {
      out.fns.push(fn);
      return out;
    }
    // `null`, `undefined`, a flag: no function.
    if (this.callSignaturesOf(this.typeAt(node)).length) out.unknown ??= node;
    return out;
  }

  /**
   * What a call or JSX element of this module passes for a callback parameter of the
   * function it calls (argument `index`, then `path` into it): for `bindersOf`, which
   * collects the functions bound to a callback across the project.
   */
  callbacksPassed(node: CallLike, index: number, path: readonly string[]): Passed {
    const k = this.kind;
    const out: Passed = { fns: [], params: [] };
    const descend = (expression: Ast.Node, rest: readonly string[]): void => {
      // (Something passed that may be any function is reported where it is passed: see `bindCallbacks`.)
      const found = this.functionsAlong(expression, rest);
      out.fns.push(...found.fns);
      out.params.push(...found.params);
    };
    if (this.isCallLike(node)) {
      const arg = node.arguments?.[index];
      if (arg && arg.kind !== k.SpreadElement) descend(arg, path);
      return out;
    }
    const [name, ...rest] = path;
    if (index !== 0 || name === undefined) return out;
    for (const attribute of node.attributes.properties) {
      if (attribute.kind === k.JsxSpreadAttribute) {
        descend((attribute as Ast.JsxSpreadAttribute).expression, path);
        continue;
      }
      const { name: attributeName, initializer } = attribute as Ast.JsxAttribute;
      if (attributeName.kind !== k.Identifier || (attributeName as Ast.Identifier).text !== name) continue;
      const expression = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
      if (expression) descend(expression, rest);
    }
    if (name === 'children') for (const child of this.jsxChildren(node)) descend(child, rest);
    return out;
  }

  /** Spreads a slot's fragment on the data an expression passes for it. */
  private spreadOn(expression: Ast.Node, slot: Slot, entry: Entry, call: CallLike | undefined): void {
    if (!this.carriedAt(expression).length) return; // null, undefined, ...
    const value = this.resolve(expression);
    if (!value.targets.length) {
      // Made here, not fetched (a fixture, column definitions, a fixture in a signal): nothing to select.
      if ((!value.why || this.signalHeld(expression)) && this.madeHere(expression)) {
        const start = expression.getStart(this.sourceFile);
        if (!this.fixtures.some((site) => site.start === start && site.fragment === slot.fragment)) {
          this.fixtures.push({ start, end: expression.end, fragment: slot.fragment, file: entry.file, on: slot.on, callee: entry.name, mock: this.isMockValue(expression) });
        }
        return;
      }
      this.untraceable(expression, value.why);
      return;
    }
    this.addSpread(value.targets, slot, entry, expression, call);
  }

  /** Whether an expression that is not schema data may be an object holding some. */
  private mayHoldSchema(expression: Ast.Node): boolean {
    const node = this.skipOuter(expression);
    if (node.kind === this.kind.ObjectLiteralExpression) return true;
    // Any other expression may evaluate to such an object: a variable, a property, what a
    // helper returns (`box(todo)`, `await box(todo)`), either branch of a conditional.
    if (this.isFunctionLiteral(node) || this.primitiveOnly(node)) return false;
    return this.typeHolds(this.typeAt(node));
  }

  /**
   * An object handed over as a whole whose properties the callee reads: spread
   * syntax (`<Item {...props} />`, `f({ ...view })`), or `f(view)` where `f` takes
   * the object apart. Each property the callee has a slot for gets its fragment
   * spread on what is passed for it; others go through `sink`.
   */
  private spreadPassThrough(input: Input, overridden: ReadonlySet<string | undefined>, context: SinkContext): void {
    const { node, entry } = context;
    const value = this.resolve(input.expression);
    const given = this.withoutNullish(this.typeAt(input.expression));
    const expected = this.expectedAt(context, input.index, undefined, input.expression);
    const wanted = expected && !this.isLoose(expected) ? this.withoutNullish(this.constraintOf(expected)) : undefined;
    // Only the properties its type has are passed; the type checker sees to the rest.
    for (const property of this.checker.getPropertiesOfType(given)) {
      const name = property.name;
      if (overridden.has(name)) continue;
      const slot = entry?.slots.find((candidate) => candidate.index === input.index && candidate.path.length === 1 && candidate.path[0] === name);
      const want = !slot && wanted ? this.checker.getTypeOfPropertyOfType(wanted, name) : undefined;
      if (!slot && !want) continue;
      const type = this.checker.getTypeOfPropertyOfType(given, name);
      const carried = type ? this.facts.carried(type) : [];
      let member: Value;
      if (value.param && !value.members?.has(name)) {
        // The caller's own props, passed on: their slots are the caller's fragments.
        const path: ParamPath = { ...value.param, path: [...value.param.path, name] };
        member = carried.length ? { targets: this.slotTarget(path) } : { targets: EMPTY.targets, param: path };
      } else {
        member = this.memberOf(value, name, input.expression, undefined);
      }
      if (carried.length && !member.targets.length) {
        if (member.why === REPORTED) continue;
        this.report('error', codes.slotNotTraceable, input.expression,
          `Cannot see what "${this.text(input.expression)}" passes as "${name}" here, so the fields read from it cannot be added to the query` +
          `${member.why ? ` (${member.why})` : ''}. Pass "${name}" explicitly${input.spread ? ' after the spread' : ''}.`);
        continue;
      }
      if (slot) {
        if (member.targets.length) this.addSpread(member.targets, slot, entry!, input.expression, node);
        continue;
      }
      this.sinkValue(member, want!, input.expression, this.unseen(context));
    }
  }

  /** The type a callee declares for what an input is passed as, before type arguments are inferred. */
  private expectedAt(context: SinkContext, index: number, name: string | undefined, expression: Ast.Node): Sync.Type | undefined {
    const { node, fn } = context;
    const k = this.kind;
    let declaration: Ast.Node | undefined = fn;
    if (!declaration) {
      const tag = this.isCallLike(node) ? undefined : node.tagName;
      // Intrinsic elements (`<div>`) only have attributes the type checker knows.
      if (tag && tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text)) return this.checker.getContextualType(expression as Ast.Expression);
      const signature = this.signatureOf(node);
      if (this.checker.isUnknownSignature(signature)) return undefined;
      declaration = signature.declaration?.resolve();
      if (!declaration) return undefined;
      // A function type of the project inside a generic type (`cell: (row: Row) => ...` of
      // `Column<Row>`): its parameter is the type argument the value was declared with
      // (`Column<Todo>`), and whatever function is stored there reads it.
      const declared = this.checker.getSignatureFromDeclaration(declaration);
      const own = this.checker.getParameterType(declared, index);
      if (!isExternalPath(declaration.getSourceFile().fileName) && !declared.typeParameters?.length &&
          own.flags & this.host.backend.sync.TypeFlags.TypeParameter && !this.isFnNode(declaration)) {
        const instantiated = this.checker.getParameterType(signature, index);
        if (!(instantiated.flags & this.host.backend.sync.TypeFlags.TypeParameter)) {
          return name === undefined ? instantiated : this.checker.getTypeOfPropertyOfType(this.withoutNullish(instantiated), name);
        }
      }
    }
    let type: Sync.Type | undefined = this.checker.getParameterType(this.checker.getSignatureFromDeclaration(declaration), index);
    if (name !== undefined) {
      type = this.withoutNullish(this.constraintOf(type));
      // A property of an object handed to a place typed `any` (`Response.json({ todos })`) is as loose,
      // and so is one of an object handed to a type parameter (`structuredClone({ todo })`).
      const { TypeFlags } = this.host.backend.sync;
      if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) return type;
      type = this.checker.getTypeOfPropertyOfType(type, name) ?? this.genericIndexType(type);
    }
    return type;
  }

  /**
   * The type parameter an index signature holds, before inference: what a property of
   * an object handed to `Object.entries<T>(o: { [key: string]: T })` lands in. The
   * checker's contextual type would be the inferred type argument (the schema type), as
   * if the callee read it.
   */
  private genericIndexType(type: Sync.Type): Sync.Type | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    for (const member of members) {
      if (!(member.flags & TypeFlags.Object)) continue;
      for (const info of this.checker.getIndexInfosOfType(member)) if (info.valueType.flags & TypeFlags.TypeParameter) return info.valueType;
    }
    return undefined;
  }

  /** `expectedAt` for a path into the argument: property names, and `ELEMENT` for the items of a list. */
  private expectedAtPath(context: SinkContext, index: number, path: readonly string[], expression: Ast.Node): Sync.Type | undefined {
    const first = path[0] === ELEMENT ? undefined : path[0];
    let type = this.expectedAt(context, index, first, expression);
    for (const segment of path.slice(first === undefined ? 0 : 1)) {
      if (!type) return undefined;
      type = this.withoutNullish(this.constraintOf(type));
      if (segment !== ELEMENT) type = this.checker.getTypeOfPropertyOfType(type, segment);
      else type = this.facts.isList(type) ? this.checker.getIndexTypeOfType(type, this.host.backend.sync.IndexKind.Number) : undefined;
    }
    return type;
  }

  /** `X | null | undefined` as `X` when one type remains; unlike `getNonNullableType`, never `T & {}`. */
  private withoutNullish(type: Sync.Type): Sync.Type {
    const { TypeFlags } = this.host.backend.sync;
    if (!(type.flags & TypeFlags.Union)) return type;
    const rest = (type as Sync.UnionOrIntersectionType).getTypes().filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
    return rest.length === 1 ? rest[0]! : type;
  }

  private constraintOf(type: Sync.Type): Sync.Type {
    if (!(type.flags & this.host.backend.sync.TypeFlags.TypeParameter)) return type;
    const constraint = this.checker.getBaseConstraintOfType(type);
    return constraint && constraint.id !== type.id ? constraint : type;
  }

  /** Why the reads at a call cannot be seen, for errors. */
  private unseen(context: SinkContext): string {
    const { node, fn } = context;
    const k = this.kind;
    const callee = this.text(this.isCallLike(node) ? node.expression : node.tagName);
    const hoc = this.wrapperOf(this.isCallLike(node) ? node.expression : node.tagName);
    if (hoc) {
      return `"${callee}" is what the higher-order component ${hoc.call} returns, and the compiler cannot see through it to "${hoc.wrapped}" ` +
        `(it does not render "${hoc.wrapped}" with the same props, or its code is out of sight). Render "${hoc.wrapped}" where the data is ` +
        `passed to it, inside what the wrapper adds, or have the wrapper render it with the props it is given (<Inner {...props} />).`;
    }
    if (fn) return `"${callee}" does not get a fragment for it (only named functions do)`;
    const declaration = this.signatureOf(node).declaration;
    if (!declaration) return `the compiler cannot tell which function "${callee}" is`;
    if (isExternalPath(declaration.path) || declaration.kind === k.FunctionDeclaration || declaration.kind === k.MethodDeclaration) {
      return `"${callee}" is declared without a body the compiler can see`;
    }
    if (declaration.kind === k.FunctionType || declaration.kind === k.CallSignature || declaration.kind === k.MethodSignature) {
      return `"${callee}" is a value of a function type, so the compiler cannot see which function runs`;
    }
    return `the compiler cannot see the code of "${callee}"`;
  }

  /** Something passed where the callee has no fragment slot: the place it lands decides what to select. */
  private sinkInput(input: Input, context: SinkContext): void {
    // A property the callee's type only has through an index signature (`Record<string, X>`)
    // has no declared type of its own; the checker's contextual type is the signature's.
    const expected = this.expectedAt(context, input.index, input.name, input.expression) ??
      (input.name !== undefined ? this.checker.getContextualType(input.expression as Ast.Expression) : undefined);
    const carried = this.carriedAt(input.expression);
    if (!expected) {
      if (carried.length && this.isCallLike(context.node) && !this.checker.isUnknownSignature(this.signatureOf(context.node))) {
        this.report('error', codes.slotNotTraceable, input.expression,
          `Cannot see what reads the ${carried.join(' | ')} data passed as "${this.text(input.expression)}": ${this.unseen(context)}` +
          (this.unseen(context).endsWith('.') ? '' : '. Pass it to a component or function defined in this project, or pass only the values it needs.'));
      }
      return;
    }
    if (expected.flags & this.host.backend.sync.TypeFlags.Any && this.anyParameter(context, input.index, input.expression)) return;
    this.sink(input.expression, expected, this.unseen(context));
  }

  /**
   * `expression` is handed to a place typed `expected` that the compiler cannot see
   * into. What that place can read must be selected: nothing when it is typed loosely
   * (`unknown`, a type parameter, `{}`), the properties of a structural type, and it
   * is an error when the type is schema data, since its reads are out of sight.
   * `unseen` undefined means the place is in sight: parts typed as schema data stay
   * traced where they are read, so they need nothing here.
   */
  private sink(expression: Ast.Node, expected: Sync.Type, unseen: string | undefined): void {
    // The list `insert.into` names is rewritten to where the runtime finds it: not handed on.
    if (this.notReads.has(keyOf(this.skipOuter(expression)))) return;
    if (this.isLoose(expected)) {
      // `JSON.stringify(todos)`, `Response.json(data)`: whatever the place reads, it reads
      // all of it. Remembered, to warn when nothing selects a field of it (see `checkSerialized`).
      const { TypeFlags } = this.host.backend.sync;
      if (unseen !== undefined && this.constraintOf(expected).flags & (TypeFlags.Any | TypeFlags.Unknown)) this.serializedIn(expression, 0);
      return;
    }
    // A list of anything (`useEffect(..., [feed])`'s dependencies) reads only identities.
    if (this.isLooseList(expected)) return;
    if (this.carriedAt(expression).length) {
      const value = this.resolve(expression);
      if (!value.targets.length) {
        // Made here, not fetched (column definitions typed `Column<Todo>[]`, a fixture): nothing to select.
        if (!value.why && this.madeHere(expression)) return;
        const inner = this.skipOuter(expression);
        const declaration = inner.kind === this.kind.Identifier ? this.declarationOf(inner) : undefined;
        if (!value.why && declaration && this.importedRegistry(declaration)) {
          const callee = this.calleeTextOf(expression);
          this.report('error', codes.callbackUnbound, expression,
            `"${this.text(expression)}" is a list of another module handed to "${callee}": what the functions in its items read where ` +
            `"${callee}" calls them with schema data is not followed from here. Call the functions of its items here, where the data is ` +
            `(${this.text(expression)}.map((item) => ...)), or write the list in this module.`);
          return;
        }
        this.untraceable(expression, value.why);
        return;
      }
      this.selectExpected(value.targets, expected, expression, unseen, 0);
      return;
    }
    if (!this.mayHoldSchema(expression)) return;
    const value = this.resolve(expression);
    this.sinkValue(value, expected, expression, unseen);
  }

  /** Schema data in a value handed whole to a place typed `any` or `unknown`, with where it reads from. */
  private serializedIn(expression: Ast.Node, depth: number): void {
    if (depth > 3 || (!this.carriedAt(expression).length && !this.mayHoldSchema(expression))) return;
    const value = this.resolve(expression);
    if (value.targets.length) this.serialized.push({ expression, targets: value.targets });
    for (const nodes of value.members?.values() ?? []) for (const node of nodes) this.serializedIn(node, depth + 1);
  }

  /**
   * Data handed whole to `JSON.stringify`, `Response.json`, `postMessage` and the like
   * reads no field: what it holds is what other code happens to read. Warned about when
   * this module selects nothing on it (no field, no fragment spread), so a debugging
   * `console.log(todo)` of data that is read elsewhere stays quiet.
   */
  private checkSerialized(): void {
    for (const { expression, targets } of this.serialized) {
      const empty = targets.every((target) => !target.set.fields.size && !target.set.spreads.size && !target.set.inline.size);
      if (!empty) continue;
      const call = this.callAround(expression);
      // A type guard or assertion (`asserts x is User`) looks at the value, it does not copy it.
      const declaration = call && !this.checker.isUnknownSignature(this.signatureOf(call)) ? this.signatureOf(call).declaration?.resolve() : undefined;
      if ((declaration as { type?: Ast.Node } | undefined)?.type?.kind === this.kind.TypePredicate) continue;
      // An error already says this data is lost there (a cast of what comes back).
      const start = (call ?? expression).getStart(this.sourceFile);
      if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start <= start && diagnostic.end >= (call ?? expression).end)) continue;
      // Or one about the value itself: a page's query root handed on (NOGQL1062).
      const own = expression.getStart(this.sourceFile);
      if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start >= own && diagnostic.end <= expression.end)) continue;
      const name = this.text(expression);
      // A field of the type to show in the fix: the first scalar without arguments that is not a key.
      const type = this.schema.schema.getType(targets[0]!.set.type);
      const fields = type && 'getFields' in type ? Object.values((type as { getFields(): Record<string, GraphQLField<unknown, unknown>> }).getFields()) : [];
      const field = fields.find((candidate) => !candidate.args.length && !this.host.identityOf(targets[0]!.set.type).includes(candidate.name) &&
        !isCompositeType(getNamedType(candidate.type)))?.name ?? 'name';
      const list = this.facts.isList(this.checker.getNonNullableType(this.typeAt(expression)));
      const fix = list ? `${name}.map((item) => ({ ${field}: item.${field} }))` : `{ ${field}: ${name}.${field} }`;
      // A definition's data has readers elsewhere, whose fields its one operation fetches too.
      const shared = targets.map((target) => this.definitionConsumers.has(target.root as FragmentIR) ? this.consumers.get(target.root as FragmentIR) : undefined).find(Boolean);
      const callee = this.calleeTextOf(expression);
      const what = shared
        ? `Nothing here reads a field of "${name}", and code that serializes or copies it (${callee}) reads none the compiler can see: ` +
          `what is sent depends on what the other readers of the definition "${shared}" read (only its key fields when none reads one).`
        : `Nothing is read from "${name}", so only its key fields are fetched: code that serializes or copies it (${callee}) ` +
          'reads no field the compiler can see.';
      this.report('warning', codes.serializedData, expression, `${what} Send the fields you mean, ${fix}, or pass it where it is typed with the fields it needs.`);
    }
  }

  /** The call an argument is passed to. */
  private callAround(expression: Ast.Node): Ast.CallExpression | Ast.NewExpression | undefined {
    for (let node = expression.parent; node; node = node.parent) {
      if (node.kind === this.kind.CallExpression || node.kind === this.kind.NewExpression) return node as Ast.CallExpression;
      if (this.isFunctionBoundary(node)) return undefined;
    }
    return undefined;
  }

  /** The callee of the call an argument is passed to, for messages. */
  private calleeTextOf(expression: Ast.Node): string {
    const call = this.callAround(expression);
    return call ? this.text(call.expression) : 'a library';
  }

  /** `sink` for an already resolved value: schema data, an object literal or a props object. */
  private sinkValue(value: Value, expected: Sync.Type, site: Ast.Node, unseen: string | undefined, depth = 0): void {
    const { TypeFlags } = this.host.backend.sync;
    if (this.isLoose(expected)) return;
    if (value.targets.length) this.selectExpected(value.targets, expected, site, unseen, depth);
    if (!value.members && !value.param && !value.lazy && !value.computed) {
      // An object that may hold schema data the compiler cannot trace (a helper's result it
      // cannot follow): what the place reads from it cannot be selected.
      if (value.why && !value.targets.length) this.untraceable(site, value.why);
      return;
    }
    const type = this.withoutNullish(this.constraintOf(expected));
    if (type.flags & TypeFlags.Union) {
      // `{ kind: 'a'; t: { text: string } } | { kind: 'b' }`: whichever member the object is.
      const objects = { ...value, targets: EMPTY.targets };
      for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) this.sinkValue(objects, member, site, unseen, depth);
      return;
    }
    if (!(type.flags & (TypeFlags.Object | TypeFlags.Intersection))) return;
    const properties = this.checker.getPropertiesOfType(type);
    for (const property of properties) {
      const nodes = value.members?.get(property.name);
      const propertyType = this.checker.getTypeOfPropertyOfType(type, property.name);
      if (!propertyType) continue;
      if (nodes) {
        for (const member of nodes) this.sink(member, propertyType, unseen);
        continue;
      }
      const lazy = value.lazy?.get(property.name);
      if (lazy) {
        const member = lazy();
        if (member.why && !member.targets.length) this.untraceable(site, member.why);
        else this.sinkValue(member, propertyType, site, unseen, depth + 1);
        continue;
      }
      if (value.param && !value.members) {
        const path: ParamPath = { ...value.param, path: [...value.param.path, property.name] };
        const slot = this.slotTarget(path);
        if (slot.length) this.selectExpected(slot, propertyType, site, unseen, depth + 1);
      }
    }
    // Members only an index signature types (`Record<string, { text: string }>`,
    // `Record<number, ...>`, `{ [key: \`item-${number}\`]: ... }`).
    // Members of an object a call returned (`lazy`) count as much as those written inline.
    const named = new Set(properties.map((property) => property.name));
    const unnamed = [...(value.members?.keys() ?? []), ...(value.lazy?.keys() ?? [])].filter((name) => !named.has(name));
    const infos = unnamed.length ? this.checker.getIndexInfosOfType(type) : [];
    for (const name of infos.length ? unnamed : []) {
      for (const info of this.indexInfosFor(infos, name)) {
        const nodes = value.members?.get(name);
        if (nodes) {
          for (const member of nodes) this.sink(member, info.valueType, unseen);
          continue;
        }
        const member = value.lazy!.get(name)!();
        if (member.why && !member.targets.length) this.untraceable(site, member.why);
        else this.sinkValue(member, info.valueType, site, unseen, depth + 1);
      }
    }
    // `{ [key]: todo }`: each property and index signature the key may name.
    for (const { key, get } of value.computed ?? []) {
      const keyType = key && this.typeAt(key);
      const places = [
        ...properties.filter((property) => this.keyMayName(keyType, property.name)).map((property) => this.checker.getTypeOfPropertyOfType(type, property.name)),
        ...this.checker.getIndexInfosOfType(type).filter((info) => this.keyMayIndex(keyType, info.keyType)).map((info) => info.valueType),
      ];
      if (!places.length) continue;
      const member = get();
      if (member.why && !member.targets.length) this.untraceable(site, member.why);
      else for (const place of places) if (place) this.sinkValue(member, place, site, unseen, depth + 1);
    }
  }

  /** Whether a computed key of this type (undefined: a key out of sight) may be the property `name`. */
  private keyMayName(keyType: Sync.Type | undefined, name: string): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (!keyType || keyType.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;
    const numeric = name !== '' && String(Number(name)) === name;
    return this.checker.isTypeAssignableTo(this.checker.getStringLiteralType(name), keyType) ||
      (numeric && this.checker.isTypeAssignableTo(this.checker.getNumberLiteralType(Number(name)), keyType));
  }

  /** Whether a computed key of this type may be covered by an index signature keyed by `indexType`. */
  private keyMayIndex(keyType: Sync.Type | undefined, indexType: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (!keyType || keyType.flags & (TypeFlags.Any | TypeFlags.Unknown) || indexType.flags & TypeFlags.String) return true;
    return this.checker.isTypeAssignableTo(keyType, indexType) || this.checker.isTypeAssignableTo(indexType, keyType);
  }

  /** The index signatures a property name is typed by: string ones, number ones for numeric names, matching patterns. */
  private indexInfosFor(infos: readonly Sync.IndexInfo[], name: string): Sync.IndexInfo[] {
    const { TypeFlags } = this.host.backend.sync;
    const numeric = name !== '' && String(Number(name)) === name;
    return infos.filter((info) => {
      const key = info.keyType;
      if (key.flags & TypeFlags.String) return true;
      if (key.flags & TypeFlags.Number) return numeric;
      const literal = numeric
        ? [this.checker.getStringLiteralType(name), this.checker.getNumberLiteralType(Number(name))]
        : [this.checker.getStringLiteralType(name)];
      return literal.some((candidate) => this.checker.isTypeAssignableTo(candidate, key));
    });
  }

  /** An object type, or a union or intersection with one: what may hold schema data under a structural type. */
  private isObjectish(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (type.flags & TypeFlags.Object) return !this.checker.getSignaturesOfType(type, this.host.backend.sync.SignatureKind.Call).length;
    if (!(type.flags & (TypeFlags.Union | TypeFlags.Intersection))) return false;
    return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.isObjectish(member));
  }

  /** Types that give no typed reads: nothing needs to be selected for them. */
  /** A list of loosely typed items (`readonly unknown[]`, a hook's dependency list): nothing in it can be read either. */
  private isLooseList(expected: Sync.Type): boolean {
    const type = this.checker.getNonNullableType(this.constraintOf(expected));
    if (!this.checker.isArrayType(type)) return false;
    const [item] = this.checker.getTypeArguments(type as Sync.TypeReference);
    return !!item && this.isLoose(item);
  }

  private isLoose(expected: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.constraintOf(expected);
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.Never | TypeFlags.NonPrimitive | TypeFlags.TypeParameter)) return true;
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) return false;
    return !(type.flags & TypeFlags.Object);
  }

  /**
   * Selects on schema data what a structural type can read: each of its properties
   * that is a field of the data, recursing into object-typed properties with the
   * field's selections (through lists and nullability). A list's targets are those
   * of its items, so arrays in the expected type are looked through.
   */
  private selectExpected(targets: readonly Target[], expected: Sync.Type, site: Ast.Node, unseen: string | undefined, depth: number): void {
    const { TypeFlags } = this.host.backend.sync;
    if (depth > 8) {
      this.report('error', codes.structuralDepth, site,
        `The type "${this.text(site)}" is passed as nests deeper than the compiler follows (it may be recursive). ` +
        'Pass it to a function or component that takes the schema type itself (it gets a fragment), or use a type that stops nesting.');
      return;
    }
    // Not `getNonNullableType`: that turns a type parameter into `T & {}`.
    const type = this.constraintOf(expected);
    if (this.isLoose(type)) return;
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
      for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) this.selectExpected(targets, member, site, unseen, depth);
      return;
    }
    const memo = `${targets.map((target) => this.setId(target.set)).join(',')}:${type.id}`;
    if (this.selectedExpected.has(memo)) return;
    this.selectedExpected.add(memo);

    // Lists select on their items: TypeScript only lets lists go where arrays are expected.
    if (this.facts.isList(type)) {
      for (const element of this.checker.getTypeArguments(type as Sync.TypeReference)) {
        this.selectExpected(targets, element, site, unseen, depth + 1);
      }
      return;
    }
    const typenames = [...new Set(targets.flatMap((target) => this.schema.possibleTypes(target.set.type)))].sort();
    const direct = this.facts.direct(type);
    if (direct.length && unseen === undefined) return; // stays schema data, traced where it is read
    if (direct.length) {
      this.report('error', codes.slotNotTraceable, site,
        `Cannot see what reads the ${direct.join(' | ')} data passed as "${this.text(site)}": ${unseen}` +
        // A reason that says what to do (a higher-order component) is the whole message.
        (unseen!.endsWith('.') ? '' : '. Pass it to a component or function defined in this project, or type the parameter with only the fields it reads, ' +
          `like ${this.pickHint(direct[0])} (a callback prop: (value: ${this.pickHint(direct[0])}) => void), or pass the id.`));
      return;
    }
    const properties = this.checker.getPropertiesOfType(type);
    if (!properties.length) return;
    const types = this.checker.getTypeOfSymbol(properties);
    properties.forEach((property, index) => {
      const name = property.name;
      const definition = typenames.map((typename) => this.schema.field(typename, name)).find(Boolean);
      if (!definition) {
        if (name === '__typename') this.selectField(targets, typenames, name, site, undefined, property);
        return;
      }
      if (definition.args.length && !readableWithout(definition)) {
        this.report('error', codes.structuralArguments, site,
          `"${this.text(site)}" is passed where "${name}" is read as a plain property, but ${name} takes arguments. ` +
          `Call ${name}({ ... }) here and pass the result instead.`);
        return;
      }
      const child = this.selectField(targets, typenames, name, site, undefined, property);
      if (child.length) this.selectExpected(child, types[index]!, site, unseen, depth + 1);
    });
  }

  private setId(set: SelectionSet): number {
    let id = this.setIds.get(set);
    if (id === undefined) this.setIds.set(set, (id = this.setIds.size));
    return id;
  }

  /**
   * `holder.todo = todo`: reads of the property cannot be followed back to this
   * assignment (an object can be written anywhere), so it is a sink typed as the property.
   */
  private storeInProperty(store: Ast.BinaryExpression): void {
    const carried = this.carriedAt(store.right);
    if (!carried.length && !this.mayHoldSchema(store.right)) return;
    const target = this.skipOuter(store.left);
    // `list[i] = todo` into a list the code makes here: what reads the list is followed to it (see withFills).
    if (target.kind === this.kind.ElementAccessExpression) {
      const declaration = this.declarationOf(this.skipOuter((target as Ast.ElementAccessExpression).expression));
      if (declaration?.kind === this.kind.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer &&
          declaration.getSourceFile().fileName === this.sourceFile.fileName && this.isContainer((declaration as Ast.VariableDeclaration).initializer!)) return;
    }
    const expected = this.typeAt(target);
    const where = `"${this.text(target)}" is a property, and reads of a property cannot be followed back to what is assigned to it`;
    if (carried.length && this.facts.carried(expected).length) {
      this.report('error', codes.slotNotTraceable, store.right,
        `Cannot see what reads the ${carried.join(' | ')} data assigned here: ${where}. ${this.storageHint()}`);
      return;
    }
    this.sink(store.right, expected, where);
  }

  /** How to keep schema data across renders without storing it. */
  private storageHint(): string {
    return 'Keep the id instead (in state, a ref or a store) and look the object up in the current query data, ' +
      'e.g. todos.find((todo) => todo.id === selectedId), which the compiler can follow.';
  }

  /**
   * A default parameter value is what the function gets when a caller passes nothing,
   * so the parameter's fragment is spread on it like on any argument.
   */
  private spreadDefaults(fn: FnNode): void {
    const k = this.kind;
    const entry = this.entryOf(fn);
    if (!entry) return;
    for (const slot of entry.slots) {
      const parameter = fn.parameters[slot.index];
      if (!parameter) continue;
      let fallback: Ast.Node | undefined;
      if (!slot.path.length) fallback = parameter.initializer;
      else if (slot.path.length === 1) {
        fallback = parameter.initializer && this.objectProperties(parameter.initializer)?.get(slot.path[0]!);
        if (parameter.name.kind === k.ObjectBindingPattern) {
          const element = (parameter.name as Ast.ObjectBindingPattern).elements.find(
            (candidate) => this.nameOfProperty(candidate.propertyName ?? candidate.name) === slot.path[0],
          );
          if (element?.initializer) this.spreadDefault(element.initializer, slot, entry);
        }
      }
      if (fallback) this.spreadDefault(fallback, slot, entry);
    }
  }

  private spreadDefault(fallback: Ast.Node, slot: Slot, entry: Entry): void {
    if (!this.carriedAt(fallback).length) return;
    const value = this.resolve(fallback);
    if (!value.targets.length) this.untraceable(fallback, value.why);
    else this.addSpread(value.targets, slot, entry, fallback, undefined);
  }

  // ---------------------------------------------------------------------------
  // Typed positions: every place a value is handed on with a type of its own
  // ---------------------------------------------------------------------------

  /**
   * Whether an expression is handed on as a value to a place that may have a type of
   * its own: an initializer, a return value, an argument, a JSX attribute or child, an
   * object or array literal member, a cast's operand, the right side of an assignment,
   * a default value, a yielded or awaited value. Which of these does have a type, and
   * which one, the checker says (`getContextualType`), so every syntax for them is
   * covered by the same check. Wrappers that pass a value through (parentheses, `!`,
   * `?:`, `&&`, `||`, `??`) are not positions: the wrapper is, with all it can be.
   */
  private isFlowPosition(node: Ast.Node): boolean {
    const k = this.kind;
    const parent = node.parent;
    if (!parent) return false;
    switch (parent.kind) {
      case k.VariableDeclaration:
      case k.PropertyDeclaration:
        // Without an annotation the declaration's type is the value's own (or its pattern's).
        return same((parent as Ast.VariableDeclaration).initializer, node) && !!(parent as Ast.VariableDeclaration).type;
      case k.Parameter:
      case k.BindingElement:
        return same((parent as Ast.ParameterDeclaration).initializer, node);
      case k.ReturnStatement:
      case k.YieldExpression:
      case k.AwaitExpression:
      case k.SpreadElement:
      case k.SpreadAssignment:
      case k.JsxSpreadAttribute:
      case k.ExportAssignment:
      case k.AsExpression:
      case k.SatisfiesExpression:
      case k.TypeAssertionExpression:
        return same((parent as Ast.ReturnStatement).expression, node);
      case k.JsxExpression:
        return same((parent as Ast.JsxExpression).expression, node);
      case k.ArrowFunction:
        return same((parent as Ast.ArrowFunction).body, node);
      case k.CallExpression:
      case k.NewExpression:
        return !!(parent as Ast.CallExpression).arguments?.some((arg) => same(arg, node));
      case k.PropertyAssignment:
        return same((parent as Ast.PropertyAssignment).initializer, node);
      case k.ShorthandPropertyAssignment:
        return same((parent as Ast.ShorthandPropertyAssignment).name, node);
      case k.ArrayLiteralExpression:
        return true;
      case k.BinaryExpression: {
        const binary = parent as Ast.BinaryExpression;
        return this.isAssignment(binary) && same(binary.right, node);
      }
    }
    return false;
  }

  /**
   * Selects what the type of each place a value is handed on to can read
   * (`const v: { text: string } = todo`, `return todo` from a function declared to
   * return `{ text: string }`, `todo as { text: string }`, `list.push(todo)` into a
   * `{ text: string }[]`, ...). The place's type is the checker's contextual type, with
   * type arguments filled in. Parts typed as schema data are traced where they are
   * read; calls into code out of sight are checked by `spreadsFor` with what the
   * callee declares.
   */
  private sinkFlows(flows: readonly Ast.Node[]): void {
    const k = this.kind;
    const candidates = flows.filter(
      (node) => node.kind !== k.ObjectLiteralExpression && node.kind !== k.ArrayLiteralExpression && !this.isFunctionLiteral(node) &&
        !this.primitiveOnly(node),
    );
    this.prefetchTypes(candidates);
    for (const node of candidates) {
      if (!this.carriedAt(node).length && !(this.mayHoldSchema(node) && this.typeHolds(this.typeAt(node)))) continue;
      const expected = this.checker.getContextualType(node as Ast.Expression);
      if (!expected || this.isLoose(expected) || this.facts.carried(expected).length) continue;
      this.sink(node, expected, undefined);
    }
  }

  /** Types that say nothing about which fields a value has: `any`, `unknown`, `{ [key: string]: ... }`. */
  private isErased(type: Sync.Type): boolean {
    const { TypeFlags, IndexKind } = this.host.backend.sync;
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;
    if (!(type.flags & TypeFlags.Object) || this.facts.isList(type)) return false;
    return !this.checker.getPropertiesOfType(type).length && !!this.checker.getIndexTypeOfType(type, IndexKind.String);
  }

  /**
   * `JSON.parse(JSON.stringify(todo)) as { text: string }`: schema data went through a
   * type that says nothing about its fields and comes back typed. Which fields the code
   * then reads cannot be followed back to the data. Why, for such a cast; undefined
   * when the cast is not one.
   */
  private erasure(cast: Ast.Node): string | undefined {
    const key = keyOf(cast);
    const known = this.erasures.get(key);
    if (known !== undefined) return known ?? undefined;
    this.erasures.set(key, null);
    const k = this.kind;
    const operand = (cast as Ast.AsExpression).expression;
    const target = this.typeAt(cast);
    if (!this.isErased(this.typeAt(operand)) || this.isLoose(target) || this.isErased(target)) return undefined;
    // Schema data handed on whole somewhere inside: not just a field read off it (`todo.id`).
    const inputs: Ast.Node[] = [];
    const visit = (node: Ast.Node) => {
      if (this.isFunctionBoundary(node)) return;
      const parent = node.parent;
      const receiver =
        parent && (parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression || parent.kind === k.CallExpression) &&
        same((parent as Ast.PropertyAccessExpression).expression, node);
      if (!receiver && node.kind !== k.ObjectLiteralExpression && (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression ||
          node.kind === k.ElementAccessExpression || node.kind === k.CallExpression)) {
        inputs.push(node);
      }
      node.forEachChild(visit);
    };
    operand.forEachChild(visit);
    this.prefetchTypes(inputs);
    const input = inputs.find((node) => this.carriedAt(node).length || this.typeHolds(this.typeAt(node)));
    if (!input) return undefined;
    const why =
      `"${this.text(input)}" passes through ${this.checker.typeToString(this.typeAt(operand))} here and comes back typed as ` +
      `${this.checker.typeToString(target)}, so the fields read from it cannot be followed back to the query. ` +
      `Use "${this.text(input)}" itself (or a copy like { ...${this.text(input)} }) instead of a round trip through an untyped value`;
    this.erasures.set(key, why);
    return why;
  }

  /**
   * Schema data given the type `any` (NOGQL1160): an annotation on the `const` it is
   * declared with, a cast, or a parameter of a callback that gets it. Reads of an `any` are
   * not reads of the schema type, so nothing after it is followed and only key fields are
   * fetched. A cast on the way to another type (`x as any as Todo`) is not one.
   */
  private checkAnyTyped(casts: readonly Ast.Node[]): void {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const isAny = (type: Ast.Node | undefined): type is Ast.Node => !!type && type.kind === k.AnyKeyword;
    const shown = (type: Sync.Type) => this.checker.typeToString(type);
    for (const cast of casts) {
      const type = (cast as Ast.AsExpression).type;
      if (!isAny(type)) continue;
      let parent = cast.parent;
      while (parent && parent.kind === k.ParenthesizedExpression) parent = parent.parent;
      if (parent && (parent.kind === k.AsExpression || parent.kind === k.TypeAssertionExpression || parent.kind === k.SatisfiesExpression)) continue;
      const operand = (cast as Ast.AsExpression).expression;
      if (!this.carriedAt(operand).length) continue;
      this.report('error', codes.typedAny, cast,
        `"${this.shortText(operand)}" is schema data (${shown(this.typeAt(operand))}) cast to any here, so the fields read from it cannot be ` +
          `followed back to the query and are not fetched. Remove the cast; to name its type, use ${shown(this.typeAt(operand))}.`,
        { fix: { description: 'Remove the cast', edits: [{ file: this.file, start: operand.end, end: cast.end, text: '' }] } });
    }
    const visit = (node: Ast.Node) => {
      if (node.kind === k.VariableDeclaration) {
        const declaration = node as Ast.VariableDeclaration;
        const initializer = declaration.initializer;
        if (isAny(declaration.type) && initializer && this.carriedAt(initializer).length) {
          const type = shown(this.typeAt(initializer));
          this.report('error', codes.typedAny, declaration.type,
            `"${this.text(declaration.name)}" holds schema data (${type}) typed any here, so the fields read from it cannot be followed ` +
              `back to the query and are not fetched. Remove the annotation, or type it as ${type}.`,
            { fix: { description: 'Remove the annotation', edits: [{ file: this.file, start: declaration.name.end, end: declaration.type.end, text: '' }] } });
        }
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    // A callback's parameter typed any where it is called with schema data: `todos.map((todo: any) => ...)`.
    for (const fn of this.functions) {
      if (fn.kind !== k.ArrowFunction && fn.kind !== k.FunctionExpression) continue;
      const annotated = fn.parameters.filter((parameter) => isAny(parameter.type));
      if (!annotated.length) continue;
      const contextual = this.checker.getContextualType(fn as Ast.Expression);
      const signature = contextual && !(contextual.flags & TypeFlags.Any) ? this.callSignaturesOf(contextual)[0] : undefined;
      if (!signature) continue;
      for (const parameter of annotated) {
        const index = fn.parameters.indexOf(parameter);
        if (parameter.dotDotDotToken) continue;
        const expected = this.checker.getParameterType(signature, index);
        if (!this.facts.carried(expected).length) continue;
        this.report('error', codes.typedAny, parameter.type!,
          `"${this.text(parameter.name)}" gets schema data (${shown(expected)}) and is typed any here, so the fields read from it cannot be ` +
            `followed back to the query and are not fetched. Remove the annotation, or type it as ${shown(expected)}.`,
          { fix: { description: 'Remove the annotation', edits: [{ file: this.file, start: parameter.name.end, end: parameter.type!.end, text: '' }] } });
      }
    }
  }

  /**
   * A parameter of a function of the project, with a body, typed `any` where schema data
   * is passed to it (NOGQL1160): reported at the annotation in this module, else at what is passed.
   */
  private anyParameter(context: SinkContext, index: number, expression: Ast.Node): boolean {
    const k = this.kind;
    if (!this.isCallLike(context.node)) return false;
    let declaration = context.fn;
    let here = !!declaration && this.functions.includes(declaration);
    if (!declaration) {
      const signature = this.signatureOf(context.node);
      if (this.checker.isUnknownSignature(signature) || !signature.declaration || isExternalPath(signature.declaration.path)) return false;
      if (signature.declaration.path === this.host.generatedPath) return false;
      declaration = signature.declaration.resolve() as FnNode | undefined;
      here = signature.declaration.path === this.file;
    }
    if (!declaration || !declaration.body || !declaration.parameters) return false;
    const parameter = declaration.parameters[index];
    if (!parameter || parameter.dotDotDotToken || !parameter.type || parameter.type.kind !== k.AnyKeyword) return false;
    const carried = this.carriedAt(expression);
    if (!carried.length) return false;
    const type = this.checker.typeToString(this.typeAt(expression));
    const callee = this.shortText(context.node.kind === k.CallExpression ? (context.node as Ast.CallExpression).expression : context.node);
    // The parameter may be another module's: its own text.
    const name = this.foreignText(parameter.name);
    const message = `"${this.shortText(expression)}" is schema data (${type}) passed to "${name}" of ${callee}, which is typed any, so the fields ` +
      `${callee} reads from it cannot be followed back to the query and are not fetched. Type "${name}" as ${type}.`;
    if (here) {
      this.report('error', codes.typedAny, parameter.type, message);
    } else {
      // Reported where the data is passed, with the annotation to change as the related location.
      const annotation = parameter.type;
      const source = annotation.getSourceFile();
      this.report('error', codes.typedAny, expression, message, {
        related: [this.host.locate(source.fileName, annotation.getStart(source), annotation.end, `"${name}" typed any, which to type as ${type}`)],
      });
    }
    return true;
  }

  /** Casts out of an erased type into a structural one: nothing reads them as schema data, so report them here. */
  private checkErasures(casts: readonly Ast.Node[]): void {
    for (const cast of casts) {
      const why = this.erasure(cast);
      if (why && !this.carriedAt(cast).length) this.untraceable(cast, why);
    }
  }

  // ---------------------------------------------------------------------------
  // Driver
  // ---------------------------------------------------------------------------

  /** Turns conditions into `@include` variables once all reads of a module are known. */
  private finalize(operation: OperationIR): void {
    const variable = (cond: Condition): string | undefined => {
      if (!cond) return undefined;
      // Read on both sides of a condition (`b ? a.x : c.x`): always needed.
      const alternatives = simplifyGuards([...cond].map((part) => this.conjuncts.get(part) ?? [part]));
      if (!alternatives) return undefined;
      const parts = alternatives.map((guards) => guards.join(' && ')).sort();
      const expr = parts.length === 1 ? parts[0]! : parts.map((part) => `(${part})`).join(' || ');
      // `!!(props.showAuthor)` reads best as `$showAuthor`.
      const simple = /^(!!?)\(([\w$.]+)\)$/.exec(expr);
      const hint = this.guardNames.get(expr) ?? (simple ? `${simple[1] === '!' ? 'not_' : ''}${simple[2]!.split('.').pop()}` : 'include');
      const name = this.addVariable(operation, hint, 'Boolean!', expr);
      this.noteGuardVariable(operation, name, alternatives.flat().flatMap((part) => this.guardSites.get(part) ?? []));
      return name;
    };
    const keyed = this.keyedFields(operation.set, undefined);
    walkSelectionSets(operation.set, (set) => {
      for (const field of set.fields.values()) field.include = keyed.get(set)?.has(field.key) ? undefined : variable(field.cond);
      for (const spread of set.spreads.values()) spread.include = variable(spread.cond);
    });
  }

  /**
   * The key fields printing selects in each set whatever the code reads (see `withKeys` in
   * print.ts): a read of one behind a guard gets no variable, which would go unused.
   * `inherited` is what the enclosing set selects; undefined at an operation's root.
   */
  private keyedFields(set: SelectionSet, inherited: readonly string[] | undefined): Map<SelectionSet, Set<string>> {
    const result = new Map<SelectionSet, Set<string>>();
    const visit = (set: SelectionSet, inherited: readonly string[] | undefined) => {
      const keys = inherited === undefined ? [] : this.host.keyFieldsOf(set.type);
      const missing = keys.filter((key) => !inherited?.includes(key));
      if (missing.length) result.set(set, new Set(missing));
      for (const field of set.fields.values()) if (field.set) visit(field.set, []);
      for (const inline of set.inline.values()) visit(inline, inherited && keys);
    };
    visit(set, inherited);
    return result;
  }

  /**
   * Collects what `run` works through and creates operations in source order, so that
   * their names do not depend on which module asks for something first.
   */
  private prepare(): NonNullable<ModuleAnalysis['collected']> {
    if (this.collected) return this.collected;
    this.preparing = true;
    const k = this.kind;

    const accesses: Ast.Node[] = [];
    const bindings: Ast.BindingElement[] = [];
    const stores: Ast.BinaryExpression[] = [];
    const calls: CallLike[] = [];
    const flows: Ast.Node[] = [];
    const casts: Ast.Node[] = [];
    const typed: Ast.Node[] = [];
    const visit = (node: Ast.Node) => {
      if (this.isFlowPosition(node)) flows.push(node);
      switch (node.kind) {
        case k.AsExpression:
        case k.TypeAssertionExpression:
          casts.push(node);
          break;
        case k.PropertyAccessExpression:
        case k.ElementAccessExpression:
          accesses.push(node);
          typed.push((node as Ast.PropertyAccessExpression).expression);
          break;
        case k.BindingElement:
          if (node.parent.kind === k.ObjectBindingPattern && !(node as Ast.BindingElement).dotDotDotToken) {
            bindings.push(node as Ast.BindingElement);
            typed.push(node.parent);
          }
          break;
        case k.CallExpression:
        case k.NewExpression:
        case k.JsxSelfClosingElement:
        case k.JsxOpeningElement:
          calls.push(node as CallLike);
          break;
        case k.BinaryExpression: {
          const binary = node as Ast.BinaryExpression;
          const target = this.skipOuter(binary.left);
          if (this.isAssignment(binary) && (target.kind === k.PropertyAccessExpression || target.kind === k.ElementAccessExpression)) {
            stores.push(binary);
            typed.push(binary.right);
          }
          break;
        }
        case k.FunctionDeclaration:
        case k.FunctionExpression:
        case k.ArrowFunction:
        case k.MethodDeclaration:
          this.functions.push(node as FnNode);
          typed.push(...(node as FnNode).parameters);
          break;
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    this.prefetchReceivers(typed);

    this.collected = { accesses, bindings, stores, calls, flows, casts };
    // Any call may be of an entry point of the generated module (see `generatedEntry`).
    this.prefetchSymbols(calls.flatMap((call) => {
      const name = call.kind === k.CallExpression ? this.nameNodeOf(call.expression) : undefined;
      return name ? [name] : [];
    }));
    // Operations exist even when nothing is read from them yet.
    for (const call of calls) {
      if (call.kind === k.CallExpression) this.operationFor(call as Ast.CallExpression);
    }
    return this.collected;
  }

  run(): this {
    if (this.ran) return this;
    this.ran = true;
    const { accesses, bindings, stores, calls, flows, casts } = this.prepare();
    this.checkExecutorUses(accesses, bindings);
    this.checkApiMethods(accesses, bindings);

    const { TypeFlags } = this.host.backend.sync;
    const objectLike = TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection | TypeFlags.TypeParameter;
    const followed = accesses.filter((access) => {
      const type = this.typeAt((access as Ast.PropertyAccessExpression).expression);
      // Schema data may also be read through a structural type, a copy or an object
      // literal: reads of names that are fields somewhere are followed too.
      return this.facts.direct(type).length > 0 ||
        (type.flags & objectLike && this.accessNames(access).some((name) => this.schema.isFieldName(name)));
    });
    this.prefetchSymbols(followed.map((access) => this.rootOf(access)));
    for (const access of followed) if (!this.notReads.has(keyOf(access))) this.resolve(access);
    // The key fields of data handed to `remove` and `insert` are read by the runtime.
    for (const node of this.keyReads) {
      const types = this.facts.carried(this.typeAt(node));
      const targets = this.resolve(node).targets;
      if (!targets.length) continue;
      for (const key of new Set(types.flatMap((type) => this.host.identityOf(type)))) this.selectField(targets, types, key, node);
    }
    for (const binding of bindings) {
      const type = this.typeAt(binding.parent);
      if (this.facts.direct(type).length) this.resolveBindingElement(binding);
      else if (type.flags & objectLike && this.schema.isFieldName(this.nameOfProperty(binding.propertyName ?? binding.name) ?? '')) {
        this.resolveBindingElement(binding);
      }
    }
    this.prefetchInputs(calls);
    this.prefetchSignatures(calls);
    // Values passed by reference may be functions with fragments (see `spreadsByReference`).
    this.prefetchSymbols(calls.flatMap((call) => this.callInputs(call).inputs.flatMap((input) => {
      const name = input.spread ? undefined : this.nameNodeOf(input.expression);
      return name && !this.carriedAt(input.expression).length ? [name] : [];
    })));
    // Callbacks are found by what a callee and the values handed to it are declared as
    // (see `callbackSlot`, `passCallbacks`, `bindCallbacks`): look those names up together.
    this.prefetchSymbols(calls.flatMap((call) => {
      const callee = this.isCallLike(call) ? call.expression : call.tagName;
      const expressions = [callee, ...this.callInputs(call).inputs.filter((input) => !input.spread).map((input) => input.expression)];
      return expressions.flatMap((expression) => {
        const name = this.nameNodeOf(expression);
        return name ? [name, this.rootOf(expression)] : [];
      });
    }));
    for (const call of calls) this.spreadsFor(call);
    for (const store of stores) this.storeInProperty(store);
    this.sinkFlows(flows);
    this.checkErasures(casts);
    this.checkAnyTyped(casts);
    for (const fn of this.functions) this.spreadDefaults(fn);
    // Callers may ask for these after this module is done; their reads belong here.
    for (const fn of this.functions) if (fn.body) this.summaryOf(fn);
    this.ensureConsumers(calls);
    this.ensureContextReaders(calls);
    this.ensureSignalReaders();
    for (const fn of this.functions) this.spreadConsumers(fn);
    this.spreadContextReaders(calls);
    this.checkContextUses();
    for (const operation of this.operations) if (operation.operation === 'subscription') this.spreadReducer(operation);
    for (const operation of this.operations) this.checkPages(operation);
    this.checkDefinitionUses(calls);
    this.checkSignalSites();

    // Every fragment a caller may spread has to exist, even when nothing is read.
    for (const fn of this.functions) {
      const entry = this.entryOf(fn);
      if (!entry) continue;
      for (const slot of entry.slots) {
        const existing = this.fragments.get(slot.fragment);
        const fragment = this.fragmentFor(fn, slot);
        if (existing && existing.start !== fn.getStart(this.sourceFile)) {
          this.report('error', codes.duplicateName, fn,
            `Two functions in this module produce the fragment "${fragment.name}". Rename one of them.`);
        }
      }
    }

    this.checkSerialized();
    for (const operation of this.operations) this.finalize(operation);
    for (const fragment of this.fragments.values()) this.finalizeFragment(fragment);
    for (const operation of this.operations) this.checkReadsSomething(operation);
    // A list `insert.into` names by a read: the response key replaces the read (see `listOptions`).
    for (const { access, emit } of this.keyedReads) {
      const id = keyOf(access);
      const alias = this.aliasEdits.get(id);
      for (const part of [id, `${id}:call`, `${id}:close`]) this.aliasEdits.delete(part);
      const key = alias && /^[A-Za-z_]\w*$/.test(alias.text) ? alias.text : undefined;
      // The variables its arguments are, where only queries read it (a fragment's are its
      // arguments, which the runtime does not know by name): the runtime inserts into the
      // list whose query has the values the call passes.
      const read = this.checkedReads.get(id);
      const operations = read && read.key === key && [...read.roots.values()].every((places) => places.size === 0);
      emit(key, operations && read.paths.length ? read.paths : undefined);
    }
    this.edits.push(...this.aliasEdits.values());
    this.groupUntraced();
    return this;
  }

  /**
   * NOGQL1175: a component's `startQuery()` that nothing is read from, nor handed to
   * anything the compiler follows (a component, a hook's callers, a context's readers
   * spread into it), would ask for `{ __typename }`. Not when a read in its function is
   * already an error: that is what lost the reads.
   */
  private checkReadsSomething(operation: OperationIR): void {
    const meta = this.operationMeta.get(operation);
    if (operation.operation !== 'query' || !meta || meta.pages || meta.executor) return;
    const set = operation.set;
    if (set.spreads.size || set.inline.size || [...set.fields.keys()].some((key) => key !== '__typename')) return;
    const boundary = meta.boundary;
    const start = boundary ? boundary.getStart(this.sourceFile) : 0;
    const end = boundary ? boundary.end : this.sourceFile.end;
    if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start >= start && diagnostic.end <= end)) return;
    this.report('warning', codes.nothingRead, meta.call,
      `Nothing is read from this query: no field of what ${START_QUERY}() returns is read, and it is handed to nothing the compiler ` +
      `follows, so ${operation.name} would ask the server for nothing on every render. Read the fields the component shows ` +
      `(${START_QUERY}().viewer.name), hand the data to a component or hook that reads them, or remove the call.`);
  }

  /**
   * Every rewrite of the module, composed inside-out: an edit that contains others
   * carries their rewritten text, so queries, executor calls and field reads nest in
   * any order. An operation's final variables (`variablesOf`) are known once it is
   * linked, since linking adds those that fragment arguments need.
   */
  rewrites(variablesOf: (operation: OperationIR) => readonly VariableDef[] = (operation) => operation.variables, verify = false): Edit[] {
    const checked = verify ? this.checked() : [];
    const replaced = new Set(checked.flatMap((read) => {
      const id = keyOf(read.access);
      return [this.aliasEdits.get(id), this.aliasEdits.get(`${id}:call`), this.aliasEdits.get(`${id}:close`)];
    }));
    const edits: Edit[] = this.edits.filter((edit) => !replaced.has(edit));
    for (const operation of this.operations) {
      if (operation.operation === 'query') edits.push(...this.queryEdit(operation, variablesOf(operation)));
    }
    // Executor calls and checked reads take the text of what they contain: inner ones
    // first, so that an outer one's text includes theirs, checks included.
    this.holdsReceiver = false;
    const composite = [
      ...this.operations
        .filter((operation) => operation.operation !== 'query')
        .map((operation) => ({ size: operation.end - operation.start, apply: () => this.executorEdits(operation, edits, variablesOf(operation)) })),
      ...checked.map((read) => ({ size: read.call.end - read.call.getStart(this.sourceFile), apply: () => [this.verifyEdit(read, edits)] })),
    ].sort((a, b) => a.size - b.size);
    for (const { apply } of composite) edits.push(...apply());
    return outermost(edits);
  }

  /** The reads `rewrites(..., true)` checks: those with hoisted arguments that compile to a response key. */
  private checked(): CheckedRead[] {
    return [...this.checkedReads.values()].filter((read) => this.aliasEdits.has(keyOf(read.access)));
  }

  /** Whether `rewrites(..., true)` calls the runtime's `verifyArguments` (see `verifyEdit`). */
  get verifies(): boolean {
    return this.checked().length > 0;
  }

  /** What compiled code that `rewrites(..., true)` returned declares at the top of the module. */
  verifyDeclarations(runtime: string): string {
    if (!this.verifies) return '';
    const imported = `import { verifyArguments as ${this.binding(VERIFY_BINDING)} } from ${JSON.stringify(runtime)};`;
    return this.holdsReceiver ? `${imported}let ${this.binding(RECEIVER_BINDING)};` : imported;
  }

  /**
   * A name compiled code introduces (`$nogqlVerify`, an artifact, a page parameter),
   * unique in this module: the name itself, or with a `$1`, `$2` suffix when the source
   * uses it (as a parameter, a declaration, anywhere), so it is never shadowed and never
   * declared twice. Names are compared as they are decoded: `$nogql\u0056erify` is
   * `$nogqlVerify`. Escapes are decoded everywhere, strings and comments included, which
   * at worst picks a suffix that was not needed.
   */
  binding(base: string): string {
    let name = this.bindings.get(base);
    if (name) return name;
    const taken = new Set(this.bindings.values());
    const text = (this.decoded ??= this.sourceFile.text.replace(/\\u(?:\{([0-9a-fA-F]+)\}|([0-9a-fA-F]{4}))/g, (escape, braced?: string, short?: string) => {
      const code = Number.parseInt(braced ?? short!, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : escape;
    }));
    const used = (candidate: string) =>
      taken.has(candidate) || new RegExp(`(?<![\\w$])${candidate.replace(/\$/g, '\\$')}(?![\\w$])`).test(text);
    name = base;
    for (let index = 1; used(name); index++) name = `${base}$${index}`;
    this.bindings.set(base, name);
    return name;
  }

  /** The binding compiled code declares for an operation's artifact. */
  artifactBinding(operation: OperationIR): string {
    return this.binding(artifactBinding(operation));
  }

  /**
   * The development check of a read whose arguments hoist values: `q.todos({ limit: p.n })`
   * compiles to `q[$nogqlVerify(q, "todos_ab12cd34", roots, paths, { limit: p.n })]`
   * instead of `q.todos_ab12cd34`. The argument object is evaluated where the source
   * evaluates it, after the receiver and only when an optional chain gets that far, and
   * the runtime compares its values with the variables the operation was started with,
   * on the receiver itself: the check belongs to this read and no other. A receiver that
   * is not a plain name is evaluated once, into `$nogqlReceiver`:
   * `($nogqlReceiver = q.todo({ id }))[$nogqlVerify($nogqlReceiver, ...)]`. Parentheses
   * and type assertions around the callee (`(q.todos as T)(...)`) only go away.
   */
  private verifyEdit(read: CheckedRead, inner: readonly Edit[]): Edit {
    const k = this.kind;
    const { access, call, key } = read;
    const text = (node: Ast.Node) => this.textWithEdits(node.getStart(this.sourceFile), node.end, inner);
    const receiver = (access as Ast.PropertyAccessExpression | Ast.ElementAccessExpression).expression;
    const plain = this.skipOuter(receiver);
    const named = plain.kind === k.Identifier || plain.kind === k.ThisKeyword;
    const held = named ? this.text(plain) : this.binding(RECEIVER_BINDING);
    const first = call.arguments[0];
    // An operation by its name; a fragment with the places of the receiver inside it.
    const roots = [...read.roots].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, places]) => (places.size ? [name, ...[...places].sort()] : name));
    const check = `${this.binding(VERIFY_BINDING)}(${held}, ${JSON.stringify(key)}, ${JSON.stringify(roots)}, ${JSON.stringify(read.paths)}, ${first ? text(first) : 'undefined'})`;
    let index = check;
    if (access.kind === k.ElementAccessExpression) {
      const argument = (access as Ast.ElementAccessExpression).argumentExpression;
      // A key with effects still runs first, as in the source.
      if (!this.isPure(argument)) index = `(${text(argument)}, ${check})`;
    }
    const optional = !!(access as Ast.PropertyAccessExpression).questionDotToken;
    if (named && same(call.expression, access)) {
      return { start: receiver.end, end: call.end, text: `${optional ? '?.' : ''}[${index}]` };
    }
    const start = call.expression.getStart(this.sourceFile);
    if (named) return { start, end: call.end, text: `${text(receiver)}${optional ? '?.' : ''}[${index}]` };
    // In parentheses the receiver ends an optional chain it is part of (`a?.b.todos()`):
    // `?.` carries the short circuit on to the rest of the chain.
    this.holdsReceiver = true;
    const chained = optional || this.inOptionalChain(receiver);
    return { start, end: call.end, text: `(${held} = ${text(receiver)})${chained ? '?.' : ''}[${index}]` };
  }

  /** Whether an expression is part of an optional chain: `a?.b`, `a?.b.c!`, `a?.()`. */
  private inOptionalChain(expression: Ast.Node): boolean {
    const k = this.kind;
    for (let node = expression; ; ) {
      if (node.kind === k.NonNullExpression) node = (node as Ast.NonNullExpression).expression;
      else if (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression || node.kind === k.CallExpression) {
        if ((node as Ast.PropertyAccessExpression).questionDotToken) return true;
        node = (node as Ast.PropertyAccessExpression).expression;
      } else return false;
    }
  }

  /**
   * `startQuery(options?)` becomes `startQuery(artifact, variables, options)`, and
   * `startPages(page, next)` becomes `startPages(artifact, variablesOf, page, next)`,
   * where `variablesOf` computes a page's variables from its page parameter (the
   * default when undefined) and hands back the parameter, defaulted. Arguments the
   * source passes stay where they are, with any rewrites inside them.
   */
  private queryEdit(operation: OperationIR, variables: readonly VariableDef[]): Edit[] {
    const meta = this.operationMeta.get(operation)!;
    const binding = this.artifactBinding(operation);
    const paramName = this.binding(PAGE_PARAM);
    // A page is requested later (loadMore): ambient values (a context, a signal) are read as
    // the component renders, and each page gets what the first one was requested with.
    const captured = meta.pages?.kind === 'pages' ? variables.filter((variable) => variable.ambient) : [];
    const capturedName = (variable: VariableDef) => this.binding(`$nogql_ambient_${variable.name}`);
    const object = variables.length
      ? `{ ${variables.map((variable) => `${variable.name}: ${captured.includes(variable) ? capturedName(variable) : variable.expr}`).join(', ')} }`
      : undefined;
    const next = meta.pages ? meta.call.arguments[0] : meta.options;
    if (!next) return [{ start: operation.argsStart, end: operation.end, text: `(${binding}${object ? `, ${object}` : ''})` }];
    let text = object ?? 'undefined';
    if (meta.pages) {
      // The page parameter is `$nogql_param` here (or a fresh name, see `binding`), and the names it binds are renamed
      // (see `pageParamText`), so the values the component captures keep their names.
      const param = meta.pages.param;
      const entries = object ?? '{}';
      const bindings: string[] = [];
      const bind = (parameter: Ast.ParameterDeclaration) => {
        const pattern = parameter.name;
        const renamed = this.textWithEdits(pattern.getStart(this.sourceFile), pattern.end, this.pageParamEdits(pattern));
        bindings.push(`const ${renamed} = ${paramName};`);
      };
      if (param && param.name.kind !== this.kind.Identifier) bind(param);
      const nextParam = meta.pages.next?.parameters[1];
      if (nextParam && this.nextBound.has(meta.pages)) bind(nextParam);
      // A definition's read takes the argument as resolved here: its defaults, and those
      // inside its destructuring, are evaluated once per run, and what is read is what was sent.
      const definition = meta.pages.kind === 'definition' && param && param.name.kind !== this.kind.Identifier;
      const resolved = definition
        ? `{ ${this.namesBound(param.name).map((name) => `${name.text}: ${this.pageParamText(name)}`).join(', ')} }`
        : paramName;
      if (!param) {
        // An ad-hoc query's read gets what its callback captures as of the call (see `adhocCaptures`).
        const captured = meta.pages.kind === 'adhoc' ? this.adhocCaptures(meta.pages.page) : [];
        const values = captured.map(({ name, value }) => (value === name ? name : `${name}: ${value}`));
        text = `() => [${entries}, ${captured.length ? `{ ${values.join(', ')} }` : 'undefined'}]`;
      } else {
        const head = `${paramName}${this.sourceFile.text.slice(param.name.end, param.end)}`;
        text = bindings.length
          ? `(${head}) => { ${bindings.join(' ')} return [${entries}, ${resolved}]; }`
          : `(${head}) => [${entries}, ${resolved}]`;
      }
    }
    if (meta.pages?.kind === 'definition') {
      // Plain data, so that a module of definitions imports no runtime: what every way of
      // running the definition reads (see the runtime's `CompiledDefinition`).
      const arity = meta.pages.page.parameters.length > 1 ? 1 : 0;
      const param = meta.pages.param;
      return [
        { start: meta.call.getStart(this.sourceFile), end: next.getStart(this.sourceFile), text: `{ artifact: ${binding}, arity: ${arity}, variables: ${text}, read: ` },
        ...(param && (this.hasDefaults(param) || param.name.kind !== this.kind.Identifier) ? [this.resolvedParamEdit(param)] : []),
        { start: next.end, end: meta.call.end, text: ' }' },
      ];
    }
    if (captured.length) text = `((${captured.map(capturedName).join(', ')}) => ${text})(${captured.map((variable) => variable.expr).join(', ')})`;
    const adhoc = meta.pages?.kind === 'adhoc' ? this.capturesEdit(meta.pages.page) : undefined;
    return [{ start: operation.argsStart, end: next.getStart(this.sourceFile), text: `(${binding}, ${text}, ` }, ...(adhoc ? [adhoc] : [])];
  }

  /**
   * An operation's variables as this module computes them: an ambient value (see
   * `AmbientValue`) reads its bindings under the names this module has for them, adding
   * the imports `ambientImports` declares. A page of `startPages()` computes its variables
   * when it is requested: there, ambient values are computed as the component renders.
   */
  ambientVariables(variables: readonly VariableDef[]): VariableDef[] {
    return variables.map((variable) => (variable.ambient ? { ...variable, expr: this.ambientText(variable.ambient) } : variable));
  }

  private ambientText(source: AmbientSource): string {
    const names = source.bindings.map((binding) => this.ambientLocal(binding));
    return source.template.map((part) => (typeof part === 'number' ? names[part]! : part)).join('');
  }

  /** The name a binding of an ambient value has here: its own in its module, a global's, or an import's. */
  private ambientLocal(binding: AmbientBinding): string {
    if (binding.file === this.file || (binding.file === undefined && binding.module === undefined)) return binding.local;
    const key = ambientBindingKey(binding);
    const known = this.ambientImported.get(key);
    // `this.binding` reserves a name per base: two bindings named alike get their own.
    if (known) return known.name;
    let base = `$nogql_${graphqlName(binding.local)}`;
    for (let suffix = 2; this.bindings.has(base); suffix++) base = `$nogql_${graphqlName(binding.local)}_${suffix}`;
    const name = this.binding(base);
    const from = binding.module ?? this.relativeSpecifier(binding.file!);
    this.ambientImported.set(key, { name, from, specifier: `${binding.export} as ${name}` });
    return name;
  }

  /** The imports `ambientVariables` needs, for the top of the compiled module. */
  ambientImports(): string {
    const byModule = new Map<string, string[]>();
    for (const { from, specifier } of this.ambientImported.values()) byModule.set(from, [...(byModule.get(from) ?? []), specifier]);
    return [...byModule].map(([from, specifiers]) => `import { ${specifiers.join(', ')} } from ${JSON.stringify(from)};`).join('');
  }

  /**
   * How this module imports another module of the project: relative, with the file's
   * extension when the module writes its own relative imports with one, else without.
   */
  private relativeSpecifier(file: string): string {
    const k = this.kind;
    const withExtension = this.sourceFile.statements.some((statement) => {
      if (statement.kind !== k.ImportDeclaration && statement.kind !== k.ExportDeclaration) return false;
      const specifier = (statement as Ast.ImportDeclaration).moduleSpecifier;
      return !!specifier && specifier.kind === k.StringLiteral && /^\.\.?\/.*\.[cm]?[jt]sx?$/.test((specifier as Ast.StringLiteral).text);
    });
    let path = relative(dirname(this.file), file).split('\\').join('/');
    if (!withExtension) path = path.replace(/\.(?:d\.)?[cm]?[jt]sx?$/, '');
    return path.startsWith('.') ? path : `./${path}`;
  }

  /**
   * The imports of the generated module that compiled code no longer needs from it:
   * `defineQuery` is compiled away (kept as a type, for `typeof defineQuery`), and
   * `connect` comes from the framework-free core (`core`), the same function. A module of
   * definitions, or a script that only connects, then loads no view library, whatever
   * runtime the generated module binds its hooks to.
   */
  importEdits(core: string | undefined): Edit[] {
    const k = this.kind;
    const out: Edit[] = [];
    for (const statement of this.sourceFile.statements) {
      if (statement.kind !== k.ImportDeclaration) continue;
      const declaration = statement as Ast.ImportDeclaration;
      const clause = declaration.importClause;
      if (clause && clause.phaseModifier === undefined && !clause.name && clause.namedBindings?.kind === k.NamespaceImport) {
        const edits = this.namespaceImportEdits(declaration, clause.namedBindings as Ast.NamespaceImport, core);
        if (edits) out.push(...edits);
        continue;
      }
      // `import type { ... }` and `import defer` (a phase modifier) stay as written.
      if (!clause || clause.phaseModifier !== undefined || clause.name || clause.namedBindings?.kind !== k.NamedImports) continue;
      const kept: string[] = [];
      const types: string[] = [];
      const moved: string[] = [];
      let changed = false;
      for (const specifier of (clause.namedBindings as Ast.NamedImports).elements) {
        const text = this.text(specifier);
        if (specifier.isTypeOnly) {
          types.push(text.replace(/^type\s+/, ''));
          continue;
        }
        // Only a name the generated module exports as defineQuery or connect is resolved.
        const exported = (specifier.propertyName ?? specifier.name) as Ast.Node;
        if (!WATCHED_IMPORTS.has(this.text(exported))) {
          kept.push(text);
          continue;
        }
        let symbol = this.symbolAt(specifier.name);
        if (symbol && symbol.flags & this.host.backend.sync.SymbolFlags.Alias) symbol = this.facts.aliased(symbol);
        const generated = symbol?.declarations.some((handle) => handle.path === this.host.generatedPath) ? symbol!.name : undefined;
        if (generated === DEFINE_QUERY) types.push(text);
        else if (generated === CONNECT && core) moved.push(text);
        else {
          kept.push(text);
          continue;
        }
        changed = true;
      }
      if (!changed) continue;
      const from = this.text(declaration.moduleSpecifier);
      const parts: string[] = [];
      if (moved.length) parts.push(`import { ${moved.join(', ')} } from ${JSON.stringify(core)};`);
      if (kept.length) parts.push(`import { ${[...kept, ...types.map((text) => `type ${text}`)].join(', ')} } from ${from};`);
      else if (types.length) parts.push(`import type { ${types.join(', ')} } from ${from};`);
      out.push({ start: declaration.getStart(this.sourceFile), end: declaration.end, text: parts.join(' ') });
    }
    return out;
  }

  /**
   * `import * as graphql from './graphql'` of the generated module, used only as
   * `graphql.defineQuery(...)` (compiled away), `graphql.connect` (taken from the core) and
   * in types: it becomes `import type * as graphql`, and `graphql.connect` the core's, so
   * the module loads no view library, as with named imports. Any other use keeps it.
   */
  private namespaceImportEdits(declaration: Ast.ImportDeclaration, namespace: Ast.NamespaceImport, core: string | undefined): Edit[] | undefined {
    const k = this.kind;
    const name = namespace.name as Ast.Identifier;
    let symbol = this.symbolAt(name);
    if (!symbol || !(symbol.flags & this.host.backend.sync.SymbolFlags.Alias)) return undefined;
    symbol = this.facts.aliased(symbol);
    if (!symbol.declarations.some((handle) => handle.path === this.host.generatedPath)) return undefined;
    const uses: Ast.Identifier[] = [];
    const visit = (node: Ast.Node) => {
      if (node.kind === k.Identifier && (node as Ast.Identifier).text === name.text && !same(node, name)) uses.push(node as Ast.Identifier);
      node.forEachChild(visit);
    };
    for (const statement of this.sourceFile.statements) if (!same(statement, declaration)) visit(statement);
    this.prefetchSymbols(uses);
    const edits: Edit[] = [];
    const connect = core && this.binding('$nogqlConnect');
    let connected = false;
    for (const use of uses) {
      const own = this.symbolAt(use);
      // Another binding of the same name (a parameter, a local) is not a use.
      if (!own || !same(own.declarations[0]?.resolve(), namespace)) continue;
      const parent = use.parent!;
      // `graphql.Client`, `typeof graphql.defineQuery`: a type, which `import type` keeps.
      if (parent.kind === k.QualifiedName) continue;
      if (parent.kind !== k.PropertyAccessExpression || !same((parent as Ast.PropertyAccessExpression).expression, use)) return undefined;
      const member = this.text((parent as Ast.PropertyAccessExpression).name);
      if (member === DEFINE_QUERY && parent.parent?.kind === k.CallExpression && same((parent.parent as Ast.CallExpression).expression, parent)) continue;
      if (member === CONNECT && connect) {
        edits.push({ start: parent.getStart(this.sourceFile), end: parent.end, text: connect });
        connected = true;
        continue;
      }
      return undefined;
    }
    const from = this.text(declaration.moduleSpecifier);
    const parts = [`import type * as ${name.text} from ${from};`];
    if (connected) parts.push(`import { ${CONNECT} as ${connect} } from ${JSON.stringify(core)};`);
    edits.push({ start: declaration.getStart(this.sourceFile), end: declaration.end, text: parts.join(' ') });
    return edits;
  }

  /** The names a binding pattern binds, in order: `{ a, b: { c = 1 }, ...rest }` binds a, c and rest. */
  private namesBound(name: Ast.Node): Ast.Identifier[] {
    const k = this.kind;
    if (name.kind === k.Identifier) return [name as Ast.Identifier];
    if (name.kind !== k.ObjectBindingPattern && name.kind !== k.ArrayBindingPattern) return [];
    return (name as Ast.ObjectBindingPattern).elements.flatMap((element) =>
      element.kind === k.BindingElement ? this.namesBound((element as Ast.BindingElement).name!) : []);
  }

  /**
   * A definition's parameter in its read, which is given the argument resolved by the
   * variables function: the names it binds, without defaults to evaluate a second time.
   */
  private resolvedParamEdit(param: Ast.ParameterDeclaration): Edit {
    const start = param.getStart(this.sourceFile);
    if (param.name.kind === this.kind.Identifier) {
      const end = (param.type ?? param.questionToken ?? param.name).end;
      return { start, end: param.end, text: this.sourceFile.text.slice(start, end) };
    }
    return { start, end: param.end, text: `{ ${this.namesBound(param.name).map((name) => name.text).join(', ')} }` };
  }

  /**
   * What an ad-hoc query's callback reads from around the call that a statement could
   * change before the response is in, evaluated when the call is made and handed to the
   * read (see `capturesEdit`), so two calls in flight each read their own:
   * - a variable or parameter the callback reads only through property chains
   *   (`settings.limit`, `p.filter.done`): a copy of exactly those properties, as of the
   *   call (a property changed in place afterwards does not reach this call's read);
   * - one it uses otherwise (whole, through brackets, calling a method on it), declared
   *   with `let` or `var` or a parameter: its value as of the call, the object itself;
   * - a name the callback assigns, or a property it writes, stays live.
   */
  private adhocCaptures(callback: FnNode): Capture[] {
    const known = this.captures.get(keyOf(callback));
    if (known) return known;
    const k = this.kind;
    const roots = new Map<string, { declaration: Ast.Node; whole: boolean; written: boolean; paths: string[][] }>();
    const written = (node: Ast.Node): boolean => {
      const parent = node.parent;
      if (!parent) return false;
      if (parent.kind === k.BinaryExpression) {
        const binary = parent as Ast.BinaryExpression;
        return same(this.skipOuter(binary.left), node) && binary.operatorToken.kind >= k.FirstAssignment && binary.operatorToken.kind <= k.LastAssignment;
      }
      if (parent.kind === k.PrefixUnaryExpression || parent.kind === k.PostfixUnaryExpression) {
        const operator = (parent as Ast.PrefixUnaryExpression).operator;
        return operator === k.PlusPlusToken || operator === k.MinusMinusToken;
      }
      return parent.kind === k.DeleteExpression;
    };
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.Identifier && this.isValueReference(node)) {
        const declaration = this.declarationOf(node);
        const kind = declaration?.kind;
        if (declaration && !within(declaration, callback) && (kind === k.VariableDeclaration || kind === k.BindingElement || kind === k.Parameter)) {
          const name = (node as Ast.Identifier).text;
          let root = roots.get(name);
          if (!root) roots.set(name, (root = { declaration, whole: false, written: false, paths: [] }));
          // The longest chain of property reads from the name, with a name each: `settings.nested.size`,
          // `settings?.size`, `settings['size']`, `settings!.size`, `(settings as S).size`. The copy
          // keeps a null or undefined on the way, so an optional read stops where it stopped.
          let top: Ast.Node = node;
          const path: string[] = [];
          for (let parent = top.parent; parent; parent = top.parent) {
            if (this.isWrapper(parent)) top = parent;
            else if (parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, top)) {
              path.push((parent as Ast.PropertyAccessExpression).name.text);
              top = parent;
            } else if (parent.kind === k.ElementAccessExpression && same((parent as Ast.ElementAccessExpression).expression, top)) {
              const key = this.literalKey((parent as Ast.ElementAccessExpression).argumentExpression);
              if (key === undefined) break;
              path.push(key);
              top = parent;
            } else break;
          }
          // A method called on the chain gets the object it is called on: the chain stops before it.
          if (path.length && top.parent?.kind === k.CallExpression && same((top.parent as Ast.CallExpression).expression, top)) path.pop();
          // `const { limit, nested: { size } } = settings`: the names the pattern reads.
          const declared = top.parent?.kind === k.VariableDeclaration && same((top.parent as Ast.VariableDeclaration).initializer, top)
            ? this.patternPaths((top.parent as Ast.VariableDeclaration).name)
            : undefined;
          if (written(top) || (top !== node && written(node))) {
            if (top === node) root.written = true;
            else root.whole = true;
          } else {
            const read = declared ? declared.map((names) => [...path, ...names]) : [path];
            // `const copy = settings`: the object itself.
            if (read.some((names) => !names.length)) root.whole = true;
            else root.paths.push(...read);
          }
        }
      }
      node.forEachChild(visit);
    };
    callback.body && visit(callback.body);
    const out: Capture[] = [];
    for (const [name, root] of [...roots].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (root.written) continue;
      if (!root.whole) out.push({ name, value: this.capturedCopy(name, root.paths) });
      else if (this.isMutableBinding(root.declaration)) out.push({ name, value: name });
    }
    this.captures.set(keyOf(callback), out);
    return out;
  }

  /**
   * The property paths an object binding pattern reads of what it destructures, or
   * undefined when it may read any (a rest element, a computed key, an array pattern,
   * which iterates).
   */
  private patternPaths(pattern: Ast.Node): string[][] | undefined {
    const k = this.kind;
    if (pattern.kind === k.Identifier) return [[]];
    if (pattern.kind !== k.ObjectBindingPattern) return undefined;
    const out: string[][] = [];
    for (const element of (pattern as Ast.ObjectBindingPattern).elements) {
      if (element.dotDotDotToken) return undefined;
      const name = element.name;
      const key = element.propertyName ? this.nameOfProperty(element.propertyName) : name?.kind === k.Identifier ? (name as Ast.Identifier).text : undefined;
      const inner = key === undefined || !name ? undefined : this.patternPaths(name);
      if (!inner) return undefined;
      out.push(...inner.map((names) => [key!, ...names]));
    }
    return out;
  }

  /**
   * An expression that copies the properties at `paths` of `base` as they are now, in the
   * same nesting: `{ limit: settings.limit, nested: { size: settings.nested.size } }`. A
   * value that is null or undefined on the way is kept as it is (the read finds it so).
   */
  private capturedCopy(base: string, paths: readonly (readonly string[])[]): string {
    const ends = new Set(paths.filter((path) => path.length === 1).map((path) => path[0]!));
    const deeper = new Map<string, string[][]>();
    for (const [head, ...rest] of paths) {
      if (!rest.length || ends.has(head!)) continue;
      if (!deeper.has(head!)) deeper.set(head!, []);
      deeper.get(head!)!.push(rest);
    }
    // A name that is not an identifier (`'max-limit'`), and `__proto__`, which a literal would make the prototype.
    const plain = (name: string) => /^[A-Za-z_$][\w$]*$/.test(name) && name !== '__proto__';
    const entries = [...new Set(paths.map((path) => path[0]!))].map((head) => {
      const member = plain(head) ? `${base}.${head}` : `${base}[${JSON.stringify(head)}]`;
      return `${plain(head) ? head : `[${JSON.stringify(head)}]`}: ${ends.has(head) ? member : this.capturedCopy(member, deeper.get(head)!)}`;
    });
    const copy = `${base} == null ? ${base} : { ${entries.join(', ')} }`;
    return /[.[]/.test(base) ? `(${copy})` : copy;
  }

  /** An identifier that names a value where it stands: not a property name, a key or a label. */
  private isValueReference(node: Ast.Node): boolean {
    const k = this.kind;
    const parent = node.parent;
    if (!parent) return false;
    if (parent.kind === k.PropertyAccessExpression) return !same((parent as Ast.PropertyAccessExpression).name, node);
    if (parent.kind === k.PropertyAssignment) return !same((parent as Ast.PropertyAssignment).name, node);
    // A name declared is not one read; what it is initialized with, or defaults to, is.
    if (parent.kind === k.BindingElement) {
      return !same((parent as Ast.BindingElement).name, node) && !same((parent as Ast.BindingElement).propertyName, node);
    }
    if (parent.kind === k.VariableDeclaration || parent.kind === k.Parameter || parent.kind === k.MethodDeclaration ||
        parent.kind === k.PropertyDeclaration || parent.kind === k.PropertySignature || parent.kind === k.GetAccessor || parent.kind === k.SetAccessor) {
      return !same((parent as Ast.VariableDeclaration).name, node);
    }
    if (parent.kind === k.LabeledStatement || parent.kind === k.BreakStatement || parent.kind === k.ContinueStatement) return false;
    if (parent.kind === k.TypeReference || parent.kind === k.QualifiedName || parent.kind === k.TypeQuery) return false;
    if (parent.kind === k.JsxAttribute) return false;
    return true;
  }

  /** A binding that can hold another value later: declared with `let` or `var`, or a parameter. */
  private isMutableBinding(declaration: Ast.Node): boolean {
    const k = this.kind;
    if (declaration.kind === k.Parameter) return true;
    if (declaration.kind !== k.VariableDeclaration && declaration.kind !== k.BindingElement) return false;
    let node: Ast.Node | undefined = declaration;
    while (node && node.kind === k.BindingElement) node = node.parent?.parent;
    if (node?.kind === k.Parameter) return true;
    if (node?.kind !== k.VariableDeclaration) return false;
    return !this.isConstName((declaration as Ast.VariableDeclaration).name);
  }

  /** Hands an ad-hoc query's read the values its call captured: `(query) =>` becomes `(query, { limit }) =>`. */
  private capturesEdit(callback: FnNode): Edit | undefined {
    const captured = this.adhocCaptures(callback);
    const first = callback.parameters[0];
    if (!captured.length || !first) return undefined;
    const object = `{ ${captured.map(({ name }) => name).join(', ')} }`;
    const before = this.sourceFile.text.slice(callback.getStart(this.sourceFile), first.getStart(this.sourceFile));
    // `query => ...`, without parentheses.
    if (!before.includes('(')) return { start: first.getStart(this.sourceFile), end: first.end, text: `(${this.text(first)}, ${object})` };
    return { start: first.end, end: first.end, text: `, ${object}` };
  }

  // ---------------------------------------------------------------------------
  // Provenance, for `nogql why`
  // ---------------------------------------------------------------------------

  private provenanceOf(read: Ast.Node): ReadProvenance {
    const key = keyOf(read);
    let entry = this.provenance.get(key);
    if (!entry) {
      const start = read.getStart(this.sourceFile);
      entry = { start, end: read.end, at: this.nameStart(read) ?? start, callEnd: this.callOf(read)?.end, field: undefined, lands: [] };
      this.provenance.set(key, entry);
    }
    return entry;
  }

  /** Where the name of a property read starts: `name` in `user.name`, `"name"` in `user["name"]`. */
  private nameStart(read: Ast.Node): number | undefined {
    const k = this.kind;
    if (read.kind === k.PropertyAccessExpression) return (read as Ast.PropertyAccessExpression).name.getStart(this.sourceFile);
    if (read.kind === k.ElementAccessExpression) return (read as Ast.ElementAccessExpression).argumentExpression.getStart(this.sourceFile);
    if (read.kind === k.BindingElement) {
      const binding = read as Ast.BindingElement;
      return (binding.propertyName ?? binding.name)?.getStart(this.sourceFile);
    }
    return undefined;
  }

  private recordRead(read: Ast.Node, land: ReadProvenance['lands'][number], structural?: Sync.Symbol): void {
    const entry = this.provenanceOf(read);
    if (structural) {
      land.structural = true;
      const seen = this.structural.some((other) => other.start === entry.start && other.end === entry.end && other.set === land.set && other.key === land.key);
      if (!seen) this.structural.push({
        declarations: declarationKeys(structural),
        start: entry.start,
        end: entry.end,
        field: land.field,
        root: land.root,
        set: land.set,
        key: land.key,
      });
    } else {
      entry.field ??= land.field;
    }
    if (!entry.lands.some((other) => other.set === land.set && other.key === land.key)) entry.lands.push(land);
  }

  private recordUntraced(read: Ast.Node, field: string, lost: Ast.Node, at?: Lost): void {
    const entry = this.provenanceOf(read);
    entry.field ??= field;
    entry.untraced = { start: lost.getStart(this.sourceFile), end: lost.end, text: this.text(lost) };
    if (at) entry.untraced.lost = { file: at.file, start: at.start, end: at.end, text: at.text };
  }

  /**
   * The innermost read of schema data around an offset of this module. A position in
   * the argument list of a called read (`avatar({ size: 48 })`) means that read.
   */
  readAt(offset: number): ReadProvenance | undefined {
    let best: ReadProvenance | undefined;
    const size = (entry: ReadProvenance) => (entry.callEnd ?? entry.end) - entry.start;
    for (const entry of this.provenance.values()) {
      if (offset < entry.start || offset > (entry.callEnd ?? entry.end)) continue;
      if (!best || size(entry) < size(best)) best = entry;
    }
    return best;
  }

  /**
   * `Pick<Todo, 'id' | 'text'>` for a schema type: a type naming a few of its fields,
   * for messages that suggest declaring only what a callback reads.
   */
  private pickHint(typename: string | undefined): string {
    if (!typename) return 'a type that names only those fields';
    const type = this.schema.type(typename);
    const fields = type && 'getFields' in type ? Object.values(type.getFields()).filter((field) => !field.args.length).map((field) => field.name) : [];
    const picked = [...(fields.includes('id') ? ['id'] : []), ...fields.filter((name) => name !== 'id')].slice(0, 2);
    return picked.length ? `Pick<${typename}, ${picked.map((name) => `'${name}'`).join(' | ')}>` : typename;
  }

  /**
   * Who a fragment of this module belongs to, for `print`: the function whose reads it
   * holds and, for a consumer fragment, the function whose query it is read from. For a
   * function literal handed to a project function that calls it, that function and the
   * parameter it is passed as (`calledBy`), and the named function it is written in.
   */
  /**
   * What a definition's variable is computed from besides its argument: the declarations
   * (file and position) of the names its expression reads that are declared outside the
   * definition's function, module constants and imports. Two definitions whose
   * expressions read alike are the same query only when these are the same too: `size`
   * in two modules is two constants. A variable whose expression is not at hand (a
   * condition) and names anything but the function's parameters is told apart by module.
   */
  variableOrigin(operation: OperationIR, variable: VariableDef): string {
    const k = this.kind;
    const fn = this.operationMeta.get(operation)?.pages?.page;
    const node = this.variableNodes.get(variable);
    if (!fn) return operation.file;
    if (!node) {
      const params = new Set(fn.parameters.flatMap((parameter) => this.namesBound(parameter.name).map((name) => name.text)));
      const names = variable.expr.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '').match(/(?<![\w$.])[A-Za-z_$][\w$]*/g) ?? [];
      return names.every((name) => params.has(name) || name === 'null' || name === 'undefined' || name === 'true' || name === 'false') ? '' : operation.file;
    }
    const origins = new Set<string>();
    const visit = (child: Ast.Node) => {
      if (child.kind === k.Identifier && this.isValueReference(child)) {
        const declaration = this.declarationOf(child);
        if (!declaration) origins.add(`?${this.text(child)}`);
        else if (!within(declaration, fn)) {
          let file: Ast.Node | undefined = declaration;
          while (file && file.kind !== k.SourceFile) file = file.parent;
          origins.add(`${(file as Ast.SourceFile | undefined)?.fileName ?? '?'}:${declaration.pos}`);
        }
      }
      child.forEachChild(visit);
    };
    visit(node);
    return [...origins].sort().join(',');
  }

  /**
   * The parameter slot a fragment of a function is the data of, for printing its
   * fixture: the parameter's index, the property of it (a component's prop), and how
   * many lists the data is in there (`todos: readonly Todo[]` is one). Asked only by
   * `print --fixture`, so the types are looked at then.
   */
  fixtureSlotOf(fragment: FragmentIR): { index: number; property: string | undefined; list: number } | undefined {
    const fn = this.fragmentFns.get(fragment);
    const slot = fn && this.entryOf(fn)?.slots.find((candidate) => candidate.fragment === fragment.name);
    const parameter = slot && fn.parameters[slot.index];
    if (!slot || !parameter) return undefined;
    let type: Sync.Type | undefined = this.typeAt(parameter);
    for (const name of slot.path) {
      const base = this.checker.getNonNullableType(type);
      const property = this.checker.getPropertiesOfType(base).find((candidate) => candidate.name === name);
      type = property && this.checker.getTypeOfSymbol([property])[0];
      if (!type) break;
    }
    let list = 0;
    for (let base = type && this.checker.getNonNullableType(type); base && this.facts.isList(base) && list < 8; list++) {
      const [element] = this.checker.getTypeArguments(base as Sync.TypeReference);
      base = element && this.checker.getNonNullableType(element);
    }
    return { index: slot.index, property: slot.path[0], list };
  }

  /**
   * Where the first read that adds a field to each selection set of this module is, for
   * printing a fixture as the type the component narrows to first.
   */
  firstReads(): ReadonlyMap<SelectionSet, number> {
    if (this.firstReadsOf) return this.firstReadsOf;
    const out = new Map<SelectionSet, number>();
    for (const entry of this.provenance.values()) {
      for (const land of entry.lands) {
        if (land.structural) continue;
        const known = out.get(land.set);
        if (known === undefined || entry.at < known) out.set(land.set, entry.at);
      }
    }
    return (this.firstReadsOf = out);
  }

  private firstReadsOf: Map<SelectionSet, number> | undefined;

  ownerOf(fragment: FragmentIR): {
    function: string | undefined;
    readsFrom: string | undefined;
    /** `readsFrom` is a definition (`defineQuery()`), not a function. */
    definition?: true;
    /** `readsFrom` is a context its providers' queries select for. */
    context?: true;
    /** Read from a live query (`api.live(definition)`, the definition is `readsFrom`) held by this name. */
    live?: string;
    /** `readsFrom` is a module-level `computed()` signal of another module, merged into its function's query. */
    signal?: true;
    calledBy?: { function: string; as: string } | undefined;
  } {
    const readsFrom = this.consumers.get(fragment);
    let fn = this.fragmentFns.get(fragment);
    const bound = fn && this.callbackOf(fn)?.bound;
    if (fn && bound) {
      const callee = this.functionName(bound.callee) ?? this.calleeText(bound.node);
      const as = bound.path.length ? pathText(bound.path) : `argument ${bound.index + 1}`;
      return { function: this.ownerName(fn) ?? this.moduleName, readsFrom, calledBy: { function: callee, as } };
    }
    if (!fn && this.signalReaders.has(fragment)) {
      // One per named function that reads the signal, named for it.
      const owner = this.signalReaders.get(fragment);
      return {
        function: owner,
        readsFrom,
        ...(this.definitionConsumers.has(fragment) ? { definition: true as const } : {}),
        ...(this.liveReaders.has(fragment) ? { live: this.liveReaders.get(fragment)! } : { signal: true as const }),
      };
    }
    if (!fn) {
      // A consumer fragment spans the call it reads from: the owner is the function around it.
      const find = (node: Ast.Node): Ast.Node | undefined => {
        if (node.getStart(this.sourceFile) === fragment.start && node.end === fragment.end) return node;
        if (node.getStart(this.sourceFile) > fragment.start || node.end < fragment.end) return undefined;
        return node.forEachChild(find);
      };
      for (let node = find(this.sourceFile)?.parent; node && !fn; node = node.parent) if (this.isFnNode(node)) fn = node;
    }
    return {
      function: fn && (this.functionName(fn) ?? '(anonymous)'),
      readsFrom,
      ...(this.definitionConsumers.has(fragment) ? { definition: true as const } : {}),
      ...(this.contextReaders.has(fragment) ? { context: true as const } : {}),
      ...(this.liveReaders.has(fragment) ? { live: this.liveReaders.get(fragment)! } : this.signalReaders.has(fragment) ? { signal: true as const } : {}),
    };
  }

  /**
   * For what a function reads of a live query as a whole (the fragment of `current.data.value`):
   * the live query as the function names it (`current`, `queries.current`) and whether its data
   * is a list, for `mockLive(current, mock<Todo>(...))` of `print --fixture`. Undefined for any
   * other fragment, and for a part of what the definition returns.
   */
  liveFixtureOf(fragment: FragmentIR): { live: string; list: boolean } | undefined {
    if (!this.liveReaders.has(fragment) || !this.wholeResults.has(fragment)) return undefined;
    const find = (node: Ast.Node): Ast.Node | undefined => {
      if (node.getStart(this.sourceFile) === fragment.start && node.end === fragment.end) return node;
      if (node.getStart(this.sourceFile) > fragment.start || node.end < fragment.end) return undefined;
      return node.forEachChild(find);
    };
    let node = find(this.sourceFile);
    if (!node) return undefined;
    // `queries.current` for a member of a namespace import.
    const parent = node.parent;
    if (parent?.kind === this.kind.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, node)) node = parent;
    const data = this.checker.getTypeOfPropertyOfType(this.typeAt(node), 'data');
    const value = data && this.checker.getTypeOfPropertyOfType(data, 'value');
    return { live: this.text(node), list: !!value && this.facts.isList(this.withoutNullish(value)) };
  }

  /** Every read that starts in a range of this module (a line), in source order. */
  /** The reads whose field lands at a response path of an operation or fragment of this module. */
  readsLandingAt(root: string, path: readonly string[]): ReadProvenance[] {
    return [...this.provenance.values()]
      .filter((entry) => !entry.untraced && entry.lands.some((land) => {
        if (land.structural || land.root.name !== root) return false;
        const at = responsePath(land.root.set, land.set);
        return !!at && at.length + 1 === path.length && at.every((key, index) => key === path[index]) && land.key === path.at(-1);
      }))
      .sort((a, b) => a.at - b.at);
  }

  readsIn(start: number, end: number): ReadProvenance[] {
    return [...this.provenance.values()]
      .filter((entry) => entry.at >= start && entry.at < end)
      .sort((a, b) => a.at - b.at || a.end - b.end);
  }

  /**
   * The calls in a range that are not reads of schema data, for `why` on a line without
   * reads: each with what it is (an array method, a project function, code outside the
   * project), whether schema data goes in or comes out, and whether the compiler follows
   * what it returns. Asking does not change what the analysis reported.
   */
  callsIn(start: number, end: number): LineCall[] {
    const k = this.kind;
    const out: LineCall[] = [];
    const reported = this.diagnostics.length;
    const visit = (node: Ast.Node): void => {
      if (node.end < start || node.getStart(this.sourceFile) > end) return;
      node.forEachChild(visit);
      if (node.kind !== k.CallExpression || this.provenance.has(keyOf(node))) return;
      const call = node as Ast.CallExpression;
      const callee = this.skipOuter(call.expression);
      const member = this.calleeMember(callee);
      const nameNode = member?.nameNode ?? callee;
      const at = nameNode.getStart(this.sourceFile);
      if (at < start || at > end || this.provenance.has(keyOf(call.expression))) return;
      const inputs = [...(member ? [member.receiver] : []), ...call.arguments];
      const data = this.carriedAt(call).length > 0 || inputs.some((input) => this.carriedAt(input).length > 0);
      const list = !!member && this.facts.isList(this.withoutNullish(this.typeAt(member.receiver)));
      // Like `lostAt`: a function of the project only when its code is in sight.
      const own = !this.isExternalCall(call) && this.calleeBodies(call).length > 0;
      const kind = own ? 'function' : list ? 'array' : 'library';
      const name = member ? `.${member.name ?? this.text(nameNode)}()` : `${this.text(callee)}()`;
      const result = data && this.carriedAt(call).length ? this.resolve(call) : undefined;
      const traced = result && (result.targets.length > 0 || !!(result.param || result.members || result.lazy || result.result || result.feed || result.page || result.computed));
      let note: string;
      if (!data) note = `${name} takes and returns no schema data`;
      else if (!result) note = `${name} takes schema data and returns none: reads inside it are explained on their own lines`;
      else if (traced) note = `${name} returns schema data the compiler follows: reads of what it returns are explained where they are read`;
      else note = `${name} returns schema data the compiler cannot follow: ${LOSS_CAUSES[this.lostAt(call).cause](this.lostAt(call))}`;
      // From its name on: `.map((edge) => ...)` rather than the whole chain before it.
      const from = member ? member.nameNode.getStart(this.sourceFile) : call.getStart(this.sourceFile);
      const written = `${member ? '.' : ''}${this.sourceFile.text.slice(from, call.end)}`.replace(/\s+/g, ' ');
      const text = written.length > 60 ? `${written.slice(0, 57)}...` : written;
      out.push({ start: call.getStart(this.sourceFile), end: call.end, at, text, kind, data, traced: !!traced, note });
    };
    visit(this.sourceFile);
    this.diagnostics.length = reported;
    return out.sort((a, b) => a.at - b.at);
  }

  /** An expression's text on one line, cut at 60 characters. */
  private shortText(node: Ast.Node): string {
    const text = this.text(node).replace(/\s+/g, ' ');
    return text.length > 60 ? `${text.slice(0, 57)}...` : text;
  }

  /**
   * Property reads in a range that no query or fragment selects, with the declarations
   * of the property they read: inside a function typed structurally (`{ name: string }`),
   * `why` matches these against the `structural` selections of the callers.
   */
  plainReadsIn(start: number, end: number): { start: number; end: number; at: number; callEnd: number | undefined; field: string; declarations: string[] }[] {
    const k = this.kind;
    const out: { start: number; end: number; at: number; callEnd: number | undefined; field: string; declarations: string[] }[] = [];
    const visit = (node: Ast.Node): void => {
      if (node.end < start || node.getStart(this.sourceFile) > end) return;
      if (node.kind === k.PropertyAccessExpression && !this.provenance.has(keyOf(node))) {
        const name = (node as Ast.PropertyAccessExpression).name;
        const at = name.getStart(this.sourceFile);
        const symbol = at >= start && at <= end ? this.symbolAt(name) : undefined;
        if (symbol && symbol.flags & this.host.backend.sync.SymbolFlags.Property) {
          out.push({ start: node.getStart(this.sourceFile), end: node.end, at, callEnd: this.callOf(node)?.end, field: name.text, declarations: declarationKeys(symbol) });
        }
      } else if (node.kind === k.BindingElement && node.parent.kind === k.ObjectBindingPattern && !this.provenance.has(keyOf(node))) {
        // `{ name }` destructured from a structurally typed value: a read of its property.
        const element = node as Ast.BindingElement;
        const key: Ast.Node | undefined = element.propertyName ?? element.name;
        const field = element.dotDotDotToken || !key ? undefined : this.nameOfProperty(key);
        const at = key ? key.getStart(this.sourceFile) : -1;
        if (field !== undefined && at >= start && at <= end) {
          const symbol = this.checker.getPropertyOfType(this.checker.getNonNullableType(this.typeAt(element.parent)), field);
          if (symbol && symbol.flags & this.host.backend.sync.SymbolFlags.Property) {
            out.push({ start: node.getStart(this.sourceFile), end: node.end, at, callEnd: undefined, field, declarations: declarationKeys(symbol) });
          }
        }
      }
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
    return out.sort((a, b) => a.at - b.at);
  }

  /**
   * `api.fetch`, `preload`, `watch` and `query` are compiled where they are called on
   * what `connect(client)` returned: the definition they run (or the ad-hoc callback) is
   * found at the call. A method taken off the object and called later is not seen as one.
   */
  private checkApiMethods(accesses: readonly Ast.Node[], bindings: readonly Ast.BindingElement[]): void {
    const k = this.kind;
    const methods = new Set(['fetch', 'preload', 'watch', 'query', LIVE]);
    const message = (name: string) =>
      `Call ${name}() on what connect(client) returned, api.${name}(...), instead of taking it off the object: the compiler ` +
      `finds what api.${name}() runs at that call, and what is read from its result would not be fetched otherwise.`;
    for (const access of accesses) {
      // `api.fetch`, or `api['fetch']`: the same method.
      const name = access.kind === k.PropertyAccessExpression
        ? (access as Ast.PropertyAccessExpression).name.text
        : access.kind === k.ElementAccessExpression
          ? this.stringKey((access as Ast.ElementAccessExpression).argumentExpression)
          : undefined;
      if (!name || !methods.has(name)) continue;
      let callee: Ast.Node = access;
      while (callee.parent && this.isWrapper(callee.parent)) callee = callee.parent;
      if (callee.parent?.kind === k.CallExpression && same((callee.parent as Ast.CallExpression).expression, callee)) continue;
      if (!this.facts.isApi(this.typeAt((access as Ast.PropertyAccessExpression).expression))) continue;
      this.report('error', codes.apiMethodNotCalled, access, message(name));
      const holder = callee.parent;
      if (holder?.kind === k.VariableDeclaration && same((holder as Ast.VariableDeclaration).initializer, callee)) this.takenMethods.add(keyOf(holder));
    }
    for (const binding of bindings) {
      const name = this.nameOfProperty(binding.propertyName ?? binding.name);
      if (!name || !methods.has(name) || binding.parent.kind !== k.ObjectBindingPattern) continue;
      if (!this.facts.isApi(this.typeAt(binding.parent))) continue;
      this.report('error', codes.apiMethodNotCalled, binding, message(name));
      this.takenMethods.add(keyOf(binding));
    }
  }

  /** The text of a string literal key (`'fetch'`, `` `fetch` ``), else undefined. */
  private stringKey(key: Ast.Node): string | undefined {
    const node = this.skipOuter(key);
    return node.kind === this.kind.StringLiteral || node.kind === this.kind.NoSubstitutionTemplateLiteral ? (node as Ast.StringLiteral).text : undefined;
  }

  /** Whether a callee names a method reported as taken off `connect(client)` (see `checkApiMethods`). */
  private isTakenMethod(callee: Ast.Node): boolean {
    const name = this.skipOuter(callee);
    if (name.kind !== this.kind.Identifier) return false;
    const declaration = this.declarationOf(name);
    return !!declaration && this.takenMethods.has(keyOf(declaration));
  }

  /**
   * Executor fields compile to operations only where they are called directly; a field
   * read off an executor and called later cannot be tied to a call site.
   */
  private checkExecutorUses(accesses: readonly Ast.Node[], bindings: readonly Ast.BindingElement[]): void {
    const message = (name: string) =>
      `Call "${name}" directly, like ${name}({ ... }): each call of a mutation or subscription field is compiled into its ` +
      'own operation, so the field cannot be stored, passed around or picked at runtime.';
    for (const access of accesses) {
      if (!this.facts.executorKind(this.typeAt((access as Ast.PropertyAccessExpression).expression))) continue;
      const call = this.callOf(access);
      if (call && this.operationsByCall.get(keyOf(call))) continue;
      // A key that names no single field is already reported as such.
      if (access.kind === this.kind.ElementAccessExpression) {
        const key = (access as Ast.ElementAccessExpression).argumentExpression;
        if (this.reported.has(`${codes.executorKey}:${key.getStart(this.sourceFile)}:${key.end}`)) continue;
      }
      this.report('error', codes.executorNotCalled, access, message(this.text(access)));
    }
    for (const binding of bindings) {
      if (!this.facts.executorKind(this.typeAt(binding.parent))) continue;
      this.report('error', codes.executorNotCalled, binding, message(this.text(binding.propertyName ?? binding)));
    }
  }
}
