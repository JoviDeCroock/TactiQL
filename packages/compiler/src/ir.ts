/**
 * The intermediate representation the analyzer produces: selection sets rooted in
 * either an operation (a `startQuery()` call) or a fragment (a function parameter
 * that receives schema data).
 */

import type { FnNode } from './analysis/analysis-types.ts';
import type { Ast } from './checker/backend.ts';
import type { RefetchOption } from './analysis/mutation-options.ts';
import type { Lazy } from './checker/text-reads.ts';

/**
 * When a selection is needed. `null` means always. Otherwise it is a set of guards,
 * any of which being true requires the selection. In an operation the guards are
 * JavaScript boolean expressions that get hoisted into a single `@include` variable;
 * in a fragment they identify guard arguments (see `FragmentArgument`).
 */
export type Condition = null | Set<string>;

/**
 * A GraphQL argument value. Kept structured rather than printed so that variables can
 * be substituted when fragments are specialized for the arguments they receive.
 */
export type ArgValue =
  | { readonly kind: 'constant'; readonly text: string }
  | { readonly kind: 'variable'; readonly name: string }
  | { readonly kind: 'list'; readonly items: readonly ArgValue[] }
  | { readonly kind: 'object'; readonly fields: readonly Argument[] };

export interface Argument {
  readonly name: string;
  readonly value: ArgValue;
}

export const constant = (text: string): ArgValue => ({ kind: 'constant', text });

const variableIn = (value: ArgValue): boolean =>
  value.kind === 'variable' ||
  (value.kind === 'list' && value.items.some(variableIn)) ||
  (value.kind === 'object' && value.fields.some(dependsOnVariable));

/** Whether an argument's value depends on a variable (a fragment argument, in a fragment). */
export const dependsOnVariable = (argument: Argument): boolean => variableIn(argument.value);

export interface SelectionSet {
  /** Name of the composite GraphQL type this set selects on. */
  type: string;
  fields: Map<string, FieldNode>;
  /** Inline fragments by type condition, produced by `__typename` narrowing. */
  inline: Map<string, SelectionSet>;
  spreads: Map<string, SpreadNode>;
}

export interface FieldNode {
  /** Response key: the field name, or a generated alias when the field has arguments. */
  key: string;
  name: string;
  /** Arguments in printing order; the alias is a hash of how they print. */
  args: readonly Argument[];
  set: SelectionSet | undefined;
  cond: Condition;
  /**
   * Name of the variable driving `@include`, assigned when finalizing: an operation
   * variable in an operation, a guard argument in a fragment.
   */
  include?: string | undefined;
  /** Why the field is selected when no code reads it, shown by `tactiql print`: `selected for the cache`. */
  note?: string | undefined;
  /** The pages operation of the nested feed whose first page this field is (`first page of <name>`). */
  firstPageOf?: OperationIR | undefined;
  /**
   * Written whole in an optimistic value (a list or object of a type without key fields under an
   * object with them, or a field with arguments): linking selects below it what the project's
   * queries read there, and a field with arguments once per set of literal arguments they read it
   * with (none without such a read), so the result carries what each query shows.
   */
  whole?: true | undefined;
  /**
   * An object of a type without key fields, read with arguments, patched in an optimistic value
   * (`labels: { totalCount: n + 1 }`): linking repeats what is written below it once per set of
   * literal arguments the project's queries read it with, so the result carries each.
   */
  perSet?: true | undefined;
}

/**
 * What a `lazy()` / `dynamic()` call imports: the specifier as written, and the module it is written in. `loader`: where the function
 * that imports it starts there, for a call other than React's `lazy()`: a bundler may give the import inside `dynamic()` a chunk of its
 * own (Next.js does), so only that function loads the code the component renders with. -1: not one the module can keep a hold of.
 */
export interface LoadedCode {
  readonly specifier: string;
  readonly file: string;
  readonly loader?: number;
}

export interface SpreadNode {
  name: string;
  /** File whose analysis defines the fragment. */
  file: string;
  cond: Condition;
  include?: string | undefined;
  /** What the caller passes for the parameters of the function that owns the fragment. */
  passed: PassedValues;
  /** Range of the (first) place the fragment is spread from, in the root's file. */
  start: number;
  end: number;
  /**
   * The other places that spread it with the same values (they are one spread), by range in the
   * root's file: for reporting the guard around each (see `why.ts`), not for what is selected.
   */
  sites?: readonly { start: number; end: number }[] | undefined;
  /**
   * The JSX elements rendering the function by name that spread it here (spreads passing the
   * same values are one), by the offset after their attributes: where compiled code passes a
   * site of its own response keys (see `KeyPlan` in link.ts). Absent for a call.
   */
  elements?: readonly number[] | undefined;
  /**
   * Spread at a JSX site inside `<Later>`: the label of the part of the response it is
   * (`@defer(label:)`, see `LaterSite` in analysis-results.ts). Each such site is a spread of its own.
   */
  defer?: string | undefined;
  /** Fragment arguments, set on linked selection sets printed with the RFC syntax. */
  bindings?: readonly Argument[] | undefined;
  /** The `lazy()` / `dynamic()` call the component is loaded through (`lazy(() => import('./Details'))`), for `tactiql why`. */
  through?: string | undefined;
  /** What that call imports (see link/lazy-code.ts). */
  loads?: LoadedCode | undefined;
  /**
   * Spread where a callback is called with the data: the compiler's own bookkeeping of
   * what the callback reads, merged into the set when it can be (see `isMerged` in inlined-fragments.ts).
   */
  merge?: true | undefined;
  /**
   * What a caller reads through a function the callee returns (`later()()`): the caller's
   * module makes the fragment only when it reads through it, so a missing one selects nothing.
   */
  optional?: true | undefined;
  /**
   * The data spread on may be of an earlier render (`Target.late`: `useMemo(() => query.todo, [])`): a condition the fragment
   * reads its fields under holds as of now, not as of the query that brought the data, so linking widens each that is not a literal.
   */
  late?: true | undefined;
  /**
   * Context providers (`<Ctx.Provider value>`, `<Ctx value>`) the site is rendered inside
   * in the root's function: an ambient value of the fragment that reads one of those
   * contexts would differ from what the operation computes.
   */
  providers?: readonly ProviderSite[] | undefined;
  /**
   * Writes to module-level values the root's function does while it renders, after its
   * query starts and before the site renders: an ambient value of the fragment that reads
   * one was computed before it (see `checkWrites` in ambient-values.ts).
   */
  writes?: readonly AmbientWrite[] | undefined;
}

/** The hidden prop compiled code hands `<Later>`: the objects its parts arrive on (see `laterEdits` in compiled-calls.ts). */
export const LATER_PROP = '$parts';

/** The name of the hidden prop a JSX site passes its own response keys in (see `KeyPlan` in link.ts). */
export const KEYS_PROP = '$tactiql';

/** A write to a module-level value (see `SpreadNode.writes`). */
export interface AmbientWrite {
  /** The binding written below, by `ambientBindingKey`. */
  readonly binding: string;
  /** The property path below it to the object written (`*`: a name the compiler cannot tell). */
  readonly path: readonly string[];
  /** The names written in that object; `*`: any. */
  readonly names: readonly string[] | '*';
  /** The write as written, for messages. */
  readonly text: string;
  /** Its module, when not the root's: a function the spread is rendered through does it (see `renderedAround`). */
  readonly file?: string | undefined;
  readonly start: number;
  readonly end: number;
}

/** A module-level value an ambient value reads, and the property path below it. */
export interface AmbientPlace {
  readonly binding: string;
  readonly path: readonly string[];
}

export interface ProviderSite {
  /** The context's binding, by `ambientBindingKey`. */
  readonly context: string;
  /** Its name, for messages. */
  readonly name: string;
  /** Its module, when not the root's: a function the spread is handed to renders it (see `providersAround`). */
  readonly file?: string | undefined;
  /** Its props are spread (`<Ctx {...rest}>`): whatever they hold, it provides the context. */
  readonly spread?: true | undefined;
  readonly start: number;
  readonly end: number;
}

/**
 * A fragment argument: a parameter slot of the function owning the fragment that is
 * not schema data, supplied by whoever calls the function.
 */
export interface ArgSlot {
  /** Parameter index. */
  readonly index: number;
  /** Property path inside the parameter; empty when the parameter itself is the value. */
  readonly path: readonly string[];
}

/** Identifies a slot. Structural, so a key containing a dot (`'a.b'`) is not the path `a.b`. */
export const slotKey = (slot: ArgSlot): string => JSON.stringify([slot.index, ...slot.path]);

/** Key in `PassedValues.values`: a positional argument, or one property of it. */
export const passedValueKey = (index: number, property?: string): string =>
  JSON.stringify(property === undefined ? [index] : [index, property]);

/**
 * How a fragment uses a slot: its value inside field arguments, or as an `@include`
 * guard. A positive guard (`guard`) and a negative one (`not`) are separate arguments
 * because only `@include` is ever printed.
 */
export type ArgUse = 'value' | 'guard' | 'not';

export interface FragmentArgument {
  readonly name: string;
  readonly slot: ArgSlot;
  readonly use: ArgUse;
  /** Printed GraphQL input type; `Boolean!` for guards. */
  readonly type: string;
  /** GraphQL default: the value when a caller passes everything but the slot itself. */
  readonly default: ArgValue | undefined;
  /**
   * The slot's defaults, one per level of its path: the parameter's first. What the
   * fragment gets when a caller leaves out a whole level (the parameter, an enclosing
   * object) depends on all of them; `default` is the last one's GraphQL value. For an
   * argument passed through to a child, levels the function itself leaves without a
   * default take the child's (see `link.ts`).
   */
  readonly defaults: SlotDefaults;
  /**
   * A value computed from several slots and literals (`size: n * 2`, `big ? 64 : 32`):
   * `slot` and `defaults` are its first leaf's. Whoever spreads the fragment computes it
   * from what it passes for each leaf (see `link.ts`).
   */
  readonly computed?: ComputedArgument | undefined;
}

/**
 * JavaScript over a fragment's slots, with side-effect-free operators only: `template`
 * holds operator and literal text (made by the compiler, never copied from the source),
 * and the index of a leaf in `leaves` where a slot's value goes.
 */
export interface ComputedArgument {
  readonly template: readonly (string | number)[];
  readonly leaves: readonly { readonly slot: ArgSlot; readonly defaults: SlotDefaults; readonly label: string }[];
}

/** JavaScript text as an operand: a name, number or string as it is, anything else in parentheses. */
export const atomicText = (text: string): string => (/^(?:[\w$.]+|"(?:[^"\\]|\\.)*")$/.test(text) ? text : `(${text})`);

/** Adjacent text parts of a template, joined. */
export function joinParts(parts: readonly (string | number)[]): (string | number)[] {
  const out: (string | number)[] = [];
  for (const part of parts) {
    if (typeof part === 'string' && typeof out.at(-1) === 'string') out[out.length - 1] += part;
    else out.push(part);
  }
  return out;
}

/** Identifies a computed argument by what it computes. */
export const computedKey = (computed: ComputedArgument): string =>
  JSON.stringify([computed.template, computed.leaves.map((leaf) => [slotKey(leaf.slot), defaultsKey(leaf.defaults)])]);

/** A computed argument as the source would write it, with each leaf by its label (and a global without the `globalThis.` the template reads it by). */
export const computedText = (computed: ComputedArgument): string =>
  computed.template.map((part) => (typeof part === 'number' ? computed.leaves[part]!.label : part.replace(/\bglobalThis\./g, ''))).join('');

/**
 * The advice for a field argument computed from a prop and a value every query can
 * compute (`n + CFG.size`): the same words whether the child computes it (TACTIQL1005)
 * or the value is passed to it beside a prop (TACTIQL1012).
 */
export const mixedArgumentAdvice = (value: string, prop: string): string =>
  'a field argument is computed from props or from values every query can compute, not from both. ' +
  `Pass "${value}" in as a prop too, from the component that starts the query as "${prop}" is, or compute the value there and pass the result as a prop.`;

/** A JavaScript value known at compile time. */
export type JsLiteral = null | boolean | number | string | readonly JsLiteral[] | { readonly [key: string]: JsLiteral };

/** The default a slot gets in the function's destructuring, as far as it matters. */
export type SlotDefault =
  | { readonly kind: 'none' }
  | { readonly kind: 'literal'; readonly value: JsLiteral }
  | { readonly kind: 'dynamic'; readonly text: string };

/** Defaults along a slot's path, one per level: `path.length + 1` of them. */
export type SlotDefaults = readonly SlotDefault[];

export const defaultsKey = (defaults: SlotDefaults): string => JSON.stringify(defaults);

/**
 * What a caller passes for one parameter slot, classified in the caller's own root: a
 * literal, an expression the operation can hoist into a variable, one of the calling
 * fragment's own slots (passed through), or something not known when the query starts.
 * `timely` is false when the call runs in a nested function (an event handler, say),
 * where a guard evaluated as the query starts may not hold any more.
 */
export type PassedValue =
  | { readonly kind: 'literal'; readonly value: JsLiteral }
  | {
      readonly kind: 'hoist';
      /** Source text that evaluates to the value without throwing, wherever the query starts. */
      readonly expr: string;
      readonly hint: string | undefined;
      readonly timely: boolean;
      /**
       * The guards on the way to the call that can be hoisted too, as one condition;
       * or, without such guards, that a value which may be missing by its declared
       * type is there.
       */
      readonly when: string | undefined;
      /** Some guard on the way to the call cannot be hoisted and may be about this value. */
      readonly unsure: boolean;
    }
  | { readonly kind: 'slot'; readonly slot: ArgSlot; readonly label: string; readonly defaults: SlotDefaults; readonly timely: boolean }
  /** Computed from the calling fragment's own slots (`n={count + 1}`): see `ComputedArgument`. */
  | { readonly kind: 'computed'; readonly computed: ComputedArgument; readonly timely: boolean }
  /**
   * A value every query can compute for itself (see `AmbientValue`), passed by a function
   * that is not where the query starts (`<Avatar user={todo.author} size={CFG.size} />`
   * in a component that receives data): each operation computes it where it starts, as
   * when the child reads it itself. Its type is the child's argument's.
   */
  | { readonly kind: 'ambient'; readonly value: Omit<AmbientValue, 'name' | 'type'> }
  /**
   * An object literal written at the call, in a function that is not where the query
   * starts (`options={{ size: CFG.size }}`, `options={{ size }}`): what each member is,
   * followed member by member into the child's destructuring with its defaults.
   */
  | { readonly kind: 'object'; readonly members: readonly (readonly [string, PassedValue])[]; readonly text: string; readonly start: number; readonly end: number }
  | {
      readonly kind: 'unknown';
      /**
       * `default`: nothing is passed, and the default that applies is not a literal.
       * `definition`: passed by a reader of the definition `definition`, whose query has only its argument.
       * `whole`: not passed by name, only a spread attribute could hold it (`<Inner {...props} />`).
       * `cloned`: a `cloneElement()` the element may reach may set it (`text`: that call).
       */
      readonly reason: 'cloned' | 'late' | 'local' | 'spread' | 'computed' | 'written' | 'throws' | 'opaque' | 'default' | 'definition' | 'whole';
      readonly definition?: string;
      readonly text: string;
      /** The live query whose reader passes it (`local` only): its variables are computed where it runs. */
      readonly live?: string | undefined;
      /** The part of it no query can compute where it starts (`local` only), when that is not all of it. */
      readonly part?: string | undefined;
      /** The function of the module that starts the query this data comes from (`local` only), when it is not the one passing it. */
      readonly startsIn?: string | undefined;
      /**
       * `late` only: what the value is computed from that no query can know where it starts, the query's own data
       * (`todo.text.length`) or the index a list's method gives each item (`i * 8 + 8` in `todos.map((t, i) => ...)`).
       */
      readonly from?: { readonly kind: 'data' | 'index'; readonly text: string; readonly method?: string } | undefined;
      /** `spread` only: the edits that move the property after the spread that may override it. */
      readonly fix?: PassedFix | undefined;
      readonly start: number;
      readonly end: number;
    };

/** Edits that make a passed value one the query can know, applied as they are. */
export interface PassedFix {
  readonly description: string;
  readonly edits: readonly { readonly file: string; readonly start: number; readonly end: number; readonly text: string }[];
}

export interface PassedValues {
  /** By positional index or by property of a positional argument; see `passedValueKey`. */
  readonly values: ReadonlyMap<string, PassedValue>;
  /** Positional arguments written as object literals (JSX props always are). */
  readonly literal: ReadonlySet<number>;
  /** Of those, the ones with a spread (`{...rest}`): properties not listed are unknown. */
  readonly open: ReadonlySet<number>;
  /** The `cloneElement()` that may set any prop of this element: properties not listed are unknown. */
  readonly cloned?: { readonly text: string } | undefined;
  /** Where the element starts, when it may reach code that clones it with props of its own (see `staysAsWritten` and `elementReach`). */
  readonly leaves?: number | undefined;
  /** Positional arguments from this index on are unknown (`f(...args)`, callbacks). */
  readonly restFrom: number | undefined;
}

export interface VariableDef {
  name: string;
  /** Printed GraphQL input type, e.g. `[ID!]!`. */
  type: string;
  /**
   * JavaScript source text evaluated where the query starts. For a mutation or
   * subscription, values written in the call's arguments are evaluated right there.
   */
  expr: string;
  /** Printed GraphQL default value, used when the expression evaluates to `undefined`. */
  default?: string | undefined;
  /**
   * Set on a variable a fragment's ambient value becomes (see `AmbientValue`): `expr` is
   * the expression as the reader writes it, and the owner's module computes it from
   * `template`, importing the bindings it reads.
   */
  ambient?: AmbientSource | undefined;
}

/**
 * A module-level binding an ambient value reads, which the module that starts the query
 * imports to compute it: a `const` of the project (`file`), an export of a library
 * (`module`, as the reader imports it), or a global.
 */
export interface AmbientBinding {
  /** Module of the project declaring it. */
  readonly file?: string | undefined;
  /** Library module it is imported from (`react`), by the specifier the reader writes. */
  readonly module?: string | undefined;
  /** The name it is exported under; undefined for a project binding its module does not export, or a global. */
  readonly export: string | undefined;
  /** The name it is declared with in its module (a global's name). */
  readonly local: string;
  /**
   * A project binding its module does not export: where `export ` goes so that it does (the
   * start of its `const` statement), when that is all it takes.
   */
  readonly exportAt?: number | undefined;
  /** What declares it, when not a variable: a class whose static the value reads (`Config.size`). */
  readonly declares?: 'class' | undefined;
}

/** Identifies a binding: the same one, however a module imports it. */
export const ambientBindingKey = (binding: AmbientBinding): string =>
  binding.file !== undefined ? `${binding.file}#${binding.local}` : binding.module !== undefined ? `${binding.module}:${binding.export}` : `global:${binding.local}`;

/** How a module that starts a query computes an ambient value, and where it is read. */
export interface AmbientSource {
  /** JavaScript text, with each binding at its index in `bindings`. */
  readonly template: readonly (string | number)[];
  readonly bindings: readonly AmbientBinding[];
  /** The contexts it reads (`useContext(CurrencyContext)`), by name: only a component or hook can. */
  readonly contexts: readonly string[];
  /** The binding of each of those contexts (by `ambientBindingKey`), in the same order. */
  readonly contextKeys: readonly string[];
  /** Where it is read: the module, and the range of the expression. */
  readonly file: string;
  readonly start: number;
  readonly end: number;
}

/**
 * A value inside a fragment that every operation including it can compute for itself,
 * where its query starts (an "ambient" value): a module-level constant, a read of a
 * module-level signal, a context read with `useContext(Ctx)` or `use(Ctx)`, and
 * expressions over them and literals. It needs no fragment argument: each operation
 * spreading the fragment gets a variable of its own computed from it.
 */
export interface AmbientValue extends AmbientSource {
  /** The variable the fragment's reads use for it; linking replaces it with the operation's. */
  readonly name: string;
  /** Printed GraphQL input type; `Boolean!` for a guard. */
  readonly type: string;
  /** The source text as the reader writes it, for messages. */
  readonly text: string;
  /** What the variable is, in the reader's terms (`!!(detailed)` for a guard on `detailed`), for `tactiql print`. */
  readonly expr: string;
  /** The name of the operation variable it becomes, before uniquing. */
  readonly hint: string;
  /** The module-level values it reads, where the compiler can tell (see `SpreadNode.writes`). */
  readonly places?: readonly AmbientPlace[] | undefined;
  /** Set for the condition of an `@include` (`!!(details.value)`), not a field argument. */
  readonly guard?: boolean | undefined;
  /**
   * The live queries (`api.live()`) it reads a signal of: their own operation cannot compute
   * it (a query cannot depend on its own result), see `link.ts`.
   */
  readonly lives?: readonly AmbientLive[] | undefined;
}

/** A live query an ambient value reads: its name, and where its definition's callback starts. */
export interface AmbientLive {
  readonly name: string;
  readonly file: string;
  readonly at: number;
}

/** Identifies an ambient value: the same expression of the same bindings, of the same type. */
export const ambientKey = (value: Pick<AmbientValue, 'template' | 'bindings' | 'type'>): string =>
  JSON.stringify([value.type, value.template, value.bindings.map(ambientBindingKey)]);

export type OperationType = 'query' | 'mutation' | 'subscription';

export interface OperationIR {
  kind: 'operation';
  operation: OperationType;
  name: string;
  file: string;
  set: SelectionSet;
  variables: VariableDef[];
  /** Range of the `startQuery()` call, or of the `executor.field(...)` call, in the source file. */
  start: number;
  end: number;
  /** Offset right after the callee, where the compiled arguments get written. */
  argsStart: number;
  /** How the runtime finds the objects of a mutation's optimistic value (see optimistic.ts). */
  optimistic?: OptimisticShape | undefined;
  /** How the runtime finds the objects of a mutation call's `patch` option: a typed patch (see optimistic.ts). */
  patch?: OptimisticShape | undefined;
  /** The fields `patch` writes, by type (key fields left out): what `tactiql print` says it reaches. */
  patchWrites?: Readonly<Record<string, readonly string[]>> | undefined;
  /** The fields the optimistic value of a mutation that returns a scalar writes, by type (key fields left out): it selects nothing. */
  optimisticWrites?: Readonly<Record<string, readonly string[]>> | undefined;
  /** An optimistic value or `patch` the compiler refused (an error says why), by its range: it may write any type's fields. */
  writesNotKnown?: { option: 'optimistic' | 'patch'; start: number; end: number }[] | undefined;
  /** A mutation call's `refetch`, as far as the compiler can tell (see `refetchOption`). */
  refetch?: RefetchOption | undefined;
  /**
   * A query's `stableUnder`, as its definition writes it (`startQuery({ stableUnder })`,
   * `defineQuery(fn, { stableUnder })`): the fields, and where the array is written (the
   * compiler checks them against the query's lists, TACTIQL1373). Unset where it writes none.
   */
  stableUnder?: { readonly fields: readonly string[]; readonly start: number; readonly end: number } | undefined;
  /** A subscription's `refetch` (the types whose queries refetch on each event): whether its events ask a list whose count a page reads (TACTIQL1364). */
  eventRefetch?: RefetchOption | undefined;
  /** Whether a mutation call inserts into a list. */
  insertCall?: boolean | undefined;
  /** A mutation or subscription call with `insert` or `remove`: its module installs the runtime's lists (`installLists()`). */
  changesLists?: true | undefined;
  /** A mutation call's `remove`: the types of the objects it removes (a query that holds one is asked again). */
  removeCall?: readonly string[] | undefined;
  /** The types a mutation call's `remove: { from: feed }` takes out of that feed only. */
  removeFromFeed?: readonly string[] | undefined;
  /** Where the feeds of `remove: { from: feed }` come from, asked once the module is resolved. */
  removeFeeds?: readonly Lazy<FeedOrigin>[] | undefined;
  /** `remove: { from: list, value }` of lists read from query data: each list, and the types it takes out of it. */
  removeLists?: InsertCheck[] | undefined;
  /** Key fields of the types the options of a mutation call name (`remove`, `insert`), for the runtime. */
  entities?: Record<string, { keys: readonly string[]; fields: readonly string[] }> | undefined;
  /** Set on the operation of `const <name> = defineQuery(...)`: the definition's name. */
  definition?: string | undefined;
  /**
   * Set on the pages operation of a feed whose first page comes with its parent: the
   * response keys from the root to the entity its pages are read from, the entity's key
   * fields and type, how it is reached (`root`, `node`, `refetchFrom`, `config:<field>`, `path`),
   * and the operation or fragment page one is selected in.
   */
  feed?: { path: readonly string[]; keys: readonly string[]; type: string; via: string; parent: string } | undefined;
  /**
   * Set on the pages operation of a nested feed whose entity has no key lookup (`via:
   * 'path'`): later pages read it again by the path each parent query took to it. The
   * operation itself is never sent; linking a parent builds one per route (see
   * `derivedRoutes` in operation-link.ts) from `entity`, what the page function reads of the entity.
   * `advice` is what TACTIQL1165 says to write when a route cannot be replayed.
   */
  derived?: { entity: SelectionSet; advice: string } | undefined;
  /**
   * Set on a pages operation that linking built for a route (see `derived`): the feed's
   * own pages operation, the parent and the path (`viewer.project(id: $id)`).
   */
  route?: { feed: OperationIR; parent: string; path: string } | undefined;
  /**
   * Why the operation's variables are not computed while a component renders (a
   * definition, `api.query()`, a mutation or subscription sent from a handler): no
   * ambient value of it may read a context.
   */
  outsideRender?: string | undefined;
  /** A mutation call with `insert`: what its value writes, checked against what the list's items read once the project is linked. */
  inserts?: InsertCheck[] | undefined;
  /** A mutation call whose optimistic value writes a field whole: checked against what the project's queries read there once it is linked. */
  values?: ValueCheck[] | undefined;
  /**
   * Set on a subscription call that shares an earlier call's operation (the same field with the same arguments in
   * the same function, see `shareSubscriptions` in module-analysis.ts): that operation, whose name this one takes.
   * Its call is compiled with that operation's artifact; it is not among its module's operations.
   */
  sharedWith?: OperationIR | undefined;
}

/**
 * A field an optimistic value writes whole under an object with key fields (`reactionGroups`, a list
 * of a type without key fields; `reactors(first: 0)`, a field with arguments): what it writes has to
 * have every field the project's queries read there, on each type the object can be, or a query
 * cannot show it (see `insertDiagnostics` in insert-plans.ts).
 */
export interface ValueCheck {
  /** `addReaction()`, for messages. */
  readonly where: string;
  /** The path to the field in the value (`subject.reactionGroups`). */
  readonly path: string;
  readonly field: string;
  /** The types of the object that holds it (each a query may read it on). */
  readonly parents: readonly string[];
  readonly start: number;
  readonly end: number;
  /** The objects written for it: list items, the object, or what a function of its arguments returns. */
  readonly values: readonly WrittenObject[];
  /** Query data written for it (`g`, an item of the list on screen), as written, and where it comes from. */
  readonly data: readonly { readonly text: string; readonly sources: Lazy<readonly DataSource[]> }[];
  /**
   * Fields with arguments written as one value (not a function of the arguments), at or below
   * it: one value is right only where the project reads the field with one set of arguments.
   */
  readonly plain: readonly ValuePlain[];
  /** An object patched per set of arguments (`perSet`): only its arguments are checked, the rest of what queries read there stays. */
  readonly part?: true;
}

/** A field with arguments an optimistic value writes as one value: the types it is a field of, and where. */
export interface ValuePlain {
  readonly owners: readonly string[];
  readonly field: string;
  readonly start: number;
  readonly end: number;
}

/**
 * An object an insert's value writes (or one item of a list in it): its type, where it is
 * written, and per field the objects the field may hold. A field whose list is empty holds
 * a scalar, `null`, `[]` or query data: it fills whatever the list's items read below it.
 */
export interface WrittenObject {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly fields: ReadonlyMap<string, readonly WrittenObject[]>;
  /**
   * Fields whose value is query data (`author: viewer`): as written, and where that data
   * comes from once the module is resolved (the root and the response keys to it), which
   * has to select what the list's items read under the field.
   */
  readonly data?: ReadonlyMap<string, readonly { readonly text: string; readonly sources: Lazy<readonly DataSource[]> }[]>;
  /** The value is query data itself (`value: label`): it has to select what the list's items read. */
  readonly whole?: { readonly text: string; readonly sources: Lazy<readonly DataSource[]> } | undefined;
}

/**
 * Where query data comes from: a query or fragment, and the response keys from its root to it;
 * for the pages operation of a feed read again by the path (`OperationIR.derived`), from its entity.
 */
export interface DataSource {
  readonly root: RootIR;
  readonly path: readonly string[];
}

/**
 * The list `insert.into` names and what `insert.value` writes: the value has to have every
 * field the list's items read, or the list cannot show it (see `Compiler.insertDiagnostics`).
 * The list is a field of the root or of `parents` under the response key `key` (known once
 * the module is resolved, for arguments read like a query reads them), or the list of a
 * feed's pages operation.
 */
export interface InsertCheck {
  /** `reply()`, for messages. */
  readonly where: string;
  /** How `insert.into` is written. */
  readonly into: string;
  readonly field: string;
  /** The type of the list's items (a connection's nodes). */
  readonly type: string;
  readonly parents: readonly string[];
  key?: string | undefined;
  /** `into: feed`: where the feed comes from, asked once the module is resolved. */
  readonly feed?: Lazy<FeedOrigin> | undefined;
  /** A list a definition returns: the module of the definition and the consumer fragment spread where the list lands. */
  readonly definition?: readonly { readonly file: string; readonly spread: string }[] | undefined;
  /** Where `insert.into` is written, for a note when the feed cannot be followed or the list is asked whatever `refetch` says. */
  readonly at?: { readonly start: number; readonly end: number } | undefined;
  /** `insert.at` as written ('start' where it is left out, as the runtime reads it); undefined where it is not a literal. */
  readonly place?: 'start' | 'end' | undefined;
  /** A feed read from its end (`{ previous }`): an insert at its end asks nothing again. */
  readonly previous?: true | undefined;
  /** The list's `first` argument: a number written as one, true where it is given otherwise. An end insert into a list that shows all of it is asked. */
  first?: number | true | undefined;
  /** The value as written: one object, or one per arm of a conditional. */
  readonly values: readonly WrittenObject[];
  /**
   * Every arm of the value is query data (`value: label`): an object the server has already, so
   * no result has to take its place, and `refetch: false` holds whatever the mutation returns.
   * The runtime is told so by `existing: true` beside the value.
   */
  readonly existing?: true | undefined;
  /** `insert.edge` as written (`{ starredAt: now }`): the edge fields it gives, checked against those the list's edges are read with. */
  readonly edge?: { readonly fields: readonly string[]; readonly text: string } | undefined;
  /**
   * `insert` of a subscription: each event's object goes into the list, so the subscription
   * selects what the list's items read of it. `field`: the payload's field that is the object,
   * undefined where the event is the object.
   */
  readonly event?: { readonly field: string | undefined } | undefined;
  /** `remove: { from: list, value }`: the types of the objects it takes out of this list (and no other). */
  readonly removes?: readonly string[] | undefined;
  /**
   * The query data the list is read from where it is named (`issue` of `issue.labels(...)`),
   * asked once the module is resolved: the query it comes from shows the list when the call runs.
   */
  readonly held?: Lazy<readonly DataSource[]> | undefined;
}

/**
 * Where a feed comes from: the `startPages()` calls whose pages hold its list, and the
 * parameters it is handed in as (`{ feed }: { feed: Feed }`), followed through the callers
 * of their function once the project is linked (see `Compiler.feedsOf`).
 */
export interface FeedOrigin {
  readonly pages: readonly { readonly file: string; readonly start: number }[];
  readonly params: readonly { readonly fn: FnNode; readonly index: number; readonly path: readonly string[] }[];
  /**
   * The contexts it is read from (`useContext(FeedContext)!`, `.feed` of what a context holds,
   * through a hook returning it), followed to what each provider of the context gives as its
   * value at `path` once the project is linked.
   */
  readonly contexts?: readonly { readonly declaration: Ast.VariableDeclaration; readonly path: readonly string[] }[] | undefined;
  /** Something it may come from that the compiler cannot follow (a context, a value it cannot see made), as written. */
  readonly lost?: string | undefined;
}

/**
 * What the runtime gets for each object written in an optimistic value: its typenames' key
 * fields (none for an object without them, a payload: it only leads to the objects inside
 * it), and its nested objects. A mutation that returns a scalar takes objects that say
 * their type: `typed` has the shape of each, by typename.
 */
export interface OptimisticShape {
  keys: Record<string, readonly string[]>;
  fields?: Record<string, OptimisticShape>;
  typed?: Record<string, OptimisticShape>;
  /** Of a value whose arms are types that one shape cannot say (`owner` is a User on one and a Team on the other): the shape of each, by the `__typename` written. */
  members?: Record<string, OptimisticShape>;
  /** Lists of objects written from the list itself (`todo.labels.filter(...)`): references, with their items' key fields by typename. */
  lists?: Record<string, Record<string, readonly string[]>>;
  /**
   * Fields written as values (see `OptimisticValue`): a list or object of a type without key
   * fields, or a field with arguments, by name.
   */
  values?: Record<string, OptimisticValue>;
}

/**
 * A field of an object with key fields written as a value in an optimistic value. `whole`: a
 * list, or a field with arguments that is not an object, which replaces what each query shows,
 * built to what that query selects below it; otherwise an object of a type without key fields,
 * whose written fields are patched (`values` and `fields` below it, like an object's). `args`: a
 * field with arguments, which each query reads under a response key of its own: the value is the
 * same for every set of arguments, or a function the runtime calls with each set (for an object
 * patched, the object it returns is patched under each).
 */
export interface OptimisticValue {
  whole?: true;
  args?: true;
  /** Below an object patched field by field: its own values, and the objects with key fields in it. */
  values?: Record<string, OptimisticValue>;
  fields?: Record<string, OptimisticShape>;
}

/**
 * What a query selects under a nullable object field, by response key: 0 for a leaf or list, the shape below for an
 * object; for an object of an interface or union, one shape per member by `|` and its typename (`{ '|User': { ... } }`).
 */
export interface NullableShape {
  readonly [key: string]: 0 | NullableShape;
}

/** The local binding compiled code declares for an operation's artifact. */
export function artifactBinding(operation: OperationIR): string {
  return `$tactiql_${operation.name}`;
}

export interface FragmentIR {
  kind: 'fragment';
  name: string;
  on: string;
  file: string;
  set: SelectionSet;
  /** Arguments the fragment's own reads use; linking adds those passed through to children. */
  arguments: FragmentArgument[];
  start: number;
  end: number;
  /**
   * Set on a consumer fragment, which holds what a call reads of the data the called
   * function's own query fetches: that function's name. Linking merges its selections
   * into the set it is spread on instead of printing it.
   */
  consumer?: string;
  /** Values of its reads that every operation computes for itself (see `AmbientValue`). */
  ambient?: AmbientValue[];
}

export type RootIR = OperationIR | FragmentIR;

export function createSelectionSet(type: string): SelectionSet {
  return { type, fields: new Map(), inline: new Map(), spreads: new Map() };
}

export function mergeCondition(current: Condition | undefined, next: Condition): Condition {
  if (current === undefined) return next;
  if (current === null || next === null) return null;
  return new Set([...current, ...next]);
}

/** Visits every selection set reachable without crossing fragment spreads. */
export function walkSelectionSets(set: SelectionSet, visit: (set: SelectionSet) => void): void {
  visit(set);
  for (const field of set.fields.values()) if (field.set) walkSelectionSets(field.set, visit);
  for (const inline of set.inline.values()) walkSelectionSets(inline, visit);
}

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

/**
 * An ambient value as the module starting the query computes it, with each binding by the
 * name its module exports it under (`useContext(Locale).locale`, whatever the reader
 * imports them as): for `tactiql print`.
 */
export const ambientText = (source: Pick<AmbientSource, 'template' | 'bindings'>): string => {
  const text = source.template.map((part) => {
    if (typeof part === 'string') return part;
    const binding = source.bindings[part]!;
    return binding.export !== undefined && binding.export !== 'default' ? binding.export : binding.local;
  }).join('');
  // A `const` the reader reads it through is put in parentheses: none are needed around the whole.
  if (!text.startsWith('(') || !text.endsWith(')')) return text;
  let depth = 0;
  for (let index = 0; index < text.length - 1; index++) {
    if (text[index] === '(') depth++;
    else if (text[index] === ')' && --depth === 0) return text;
  }
  return text.slice(1, -1);
};
