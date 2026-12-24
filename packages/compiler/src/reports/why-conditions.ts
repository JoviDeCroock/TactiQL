/**
 * The conditions a printed document puts on the way to a field (`@include` and `@skip`, of a field or of a fragment
 * spread), and the fields along a response path, read from the document alone: for `tactiql why` and the guards an
 * operation drops.
 */
import { Kind, parse, type DirectiveNode, type DocumentNode, type FieldNode, type FragmentDefinitionNode, type SelectionSetNode } from 'graphql';
import type { WhyCondition } from './why.ts';

/**
 * The `@include` and `@skip` variables on each way to a field in a printed document, by
 * response path: one list per place the field is selected. Undefined when it is not there.
 */
/** Where a condition is in a printed document: in a fragment, by the response keys from its root to the field, or the spread it is on. */
export interface ConditionAt {
  variable: string;
  include: boolean;
  fragment?: string;
  keys: readonly string[];
  spread?: string;
}

export function conditionsAlong(document: string, path: readonly string[], cache: Map<string, DocumentNode | null>): ConditionAt[][] | undefined {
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
export function fieldsAlong(document: string, path: readonly string[], cache: Map<string, DocumentNode | null>): FieldNode[] {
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
