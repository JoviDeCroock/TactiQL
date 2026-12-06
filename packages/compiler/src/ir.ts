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
  /** Name of the operation variable driving `@include`, assigned when finalizing. */
  include?: string | undefined;
}

export interface SpreadNode {
  name: string;
  /** File whose analysis defines the fragment. */
  file: string;
  cond: Condition;
  include?: string | undefined;
}

export interface VariableDef {
  name: string;
  /** Printed GraphQL input type, e.g. `[ID!]!`. */
  type: string;
  /** JavaScript source text evaluated where the query starts. */
  expr: string;
}

export interface OperationIR {
  kind: 'operation';
  operation: 'query';
  name: string;
  file: string;
  set: SelectionSet;
  variables: VariableDef[];
  /** Range of the `startQuery()` call in the source file. */
  start: number;
  end: number;
  /** Offset right after the callee, where the compiled arguments get written. */
  argsStart: number;
}

export interface FragmentIR {
  kind: 'fragment';
  name: string;
  on: string;
  file: string;
  set: SelectionSet;
  start: number;
  end: number;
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
