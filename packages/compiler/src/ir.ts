/**
 * The intermediate representation the analyzer produces: selection sets rooted in
 * either an operation (a `startQuery()` call) or a fragment (a function parameter
 * that receives schema data).
 */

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
  /** Why the field is selected when no code reads it, shown by `nogql print`: `selected for the cache`. */
  note?: string | undefined;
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
  /** Fragment arguments, set on linked selection sets printed with the RFC syntax. */
  bindings?: readonly Argument[] | undefined;
  /**
   * Spread where a callback is called with the data: the compiler's own bookkeeping of
   * what the callback reads, merged into the set when it can be (see `isMerged` in link.ts).
   */
  merge?: true | undefined;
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
}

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
  | {
      readonly kind: 'unknown';
      /** `default`: nothing is passed, and the default that applies is not a literal. */
      readonly reason: 'late' | 'local' | 'spread' | 'computed' | 'written' | 'throws' | 'opaque' | 'default';
      readonly text: string;
      readonly start: number;
      readonly end: number;
    };

export interface PassedValues {
  /** By positional index or by property of a positional argument; see `passedValueKey`. */
  readonly values: ReadonlyMap<string, PassedValue>;
  /** Positional arguments written as object literals (JSX props always are). */
  readonly literal: ReadonlySet<number>;
  /** Of those, the ones with a spread (`{...rest}`): properties not listed are unknown. */
  readonly open: ReadonlySet<number>;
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
}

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
  /** Key fields of the types the options of a mutation call name (`remove`, `insert`), for the runtime. */
  entities?: Record<string, { keys: readonly string[]; fields: readonly string[] }> | undefined;
  /** Set on the operation of `const <name> = defineQuery(...)`: the definition's name. */
  definition?: string | undefined;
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
}

/** What a query selects under a nullable object field, by response key: 0 for a leaf or list, the shape below for an object. */
export interface NullableShape {
  readonly [key: string]: 0 | NullableShape;
}

/** The local binding compiled code declares for an operation's artifact. */
export function artifactBinding(operation: OperationIR): string {
  return `$nogql_${operation.name}`;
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
