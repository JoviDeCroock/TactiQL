/**
 * The intermediate representation the analyzer produces: selection sets rooted in
 * either an operation (a `startQuery()` call) or a fragment (a function parameter
 * that receives schema data).
 */

/**
 * When a selection is needed. `null` means always. Otherwise it is a set of JavaScript
 * boolean expressions, any of which being true requires the selection; they get hoisted
 * into a single `@include` variable.
 */
export type Condition = null | Set<string>;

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
  /** Printed GraphQL arguments including parentheses, or an empty string. */
  args: string;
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
  /**
   * JavaScript source text evaluated where the query starts. For a mutation or
   * subscription, values written in the call's arguments are evaluated right there.
   */
  expr: string;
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
