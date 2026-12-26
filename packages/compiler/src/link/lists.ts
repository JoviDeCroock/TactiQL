/**
 * The lists of a paged operation: the pages it selects, for merging one into the next.
 */
import {
  getNamedType,
  getNullableType,
  isListType,
  isObjectType,
  Kind,
  parse,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type SelectionSetNode,
} from 'graphql';
import type { SchemaModel } from '../schema/schema.ts';

/**
 * The lists a feed's pages operation selects outside lists whose items have key fields: the
 * response keys from the root to each (a connection's `edges`, when its `node` has key
 * fields). The runtime shows each object of these once across a feed's pages when the page
 * function's value does not hold its list as the data has it (`list.map((todo) => ({ ...todo }))`).
 */
export function pageLists(schema: SchemaModel, document: string, keyFieldsOf: (type: string) => readonly string[]): string[][] {
  const parsed = parse(document, { noLocation: true });
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of parsed.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
  const operation = parsed.definitions.find((definition) => definition.kind === Kind.OPERATION_DEFINITION);
  const root = schema.schema.getQueryType();
  if (!operation || operation.operation !== 'query' || !root) return [];

  // An abstract type's items are keyed when one of the types it can be is.
  const keyed = (type: GraphQLNamedType) =>
    (schema.isAbstract(type.name) ? schema.possibleTypes(type.name) : [type.name]).some((name) => keyFieldsOf(name).length > 0);
  /** The fields selected by these selection sets (fragments and inline fragments included), by response key. */
  const collect = (sets: readonly (SelectionSetNode | undefined)[]) => {
    const fields = new Map<string, FieldNode[]>();
    const visit = (set: SelectionSetNode | undefined, seen: ReadonlySet<string>) => {
      for (const selection of set?.selections ?? []) {
        if (selection.kind === Kind.FIELD) {
          const key = selection.alias?.value ?? selection.name.value;
          fields.set(key, [...(fields.get(key) ?? []), selection]);
        } else if (selection.kind === Kind.INLINE_FRAGMENT) visit(selection.selectionSet, seen);
        else {
          const fragment = fragments.get(selection.name.value);
          if (fragment && !seen.has(fragment.name.value)) visit(fragment.selectionSet, new Set([...seen, fragment.name.value]));
        }
      }
    };
    for (const set of sets) visit(set, new Set());
    return fields;
  };

  const lists: string[][] = [];
  // The selections at a path are the same whichever of an abstract type's types led to it: each type is walked once there.
  const walked = new Set<string>();
  const walk = (type: GraphQLObjectType, sets: readonly (SelectionSetNode | undefined)[], path: readonly string[]) => {
    const place = `${type.name}:${path.join('.')}`;
    if (walked.has(place)) return;
    walked.add(place);
    for (const [key, fields] of collect(sets)) {
      const definition = type.getFields()[fields[0]!.name.value];
      if (!definition) continue;
      const named = getNamedType(definition.type);
      const at = [...path, key];
      if (isListType(getNullableType(definition.type))) {
        // A connection's edges: keyed by their node.
        const node = key === 'edges' && isObjectType(named) ? named.getFields().node : undefined;
        if ((keyed(named) || (node && keyed(getNamedType(node.type)))) && !lists.some((list) => list.join('.') === at.join('.'))) lists.push(at);
      } else if (isObjectType(named)) walk(named, fields.map((field) => field.selectionSet), at);
      else if (schema.isAbstract(named.name)) {
        // `node(id) { ... on User { todos } }`: the fields of each type it can be.
        for (const name of schema.possibleTypes(named.name)) {
          const possible = schema.schema.getType(name);
          if (isObjectType(possible)) walk(possible, fields.map((field) => field.selectionSet), at);
        }
      }
    }
  };
  walk(root, [operation.selectionSet], []);
  return lists;
}
