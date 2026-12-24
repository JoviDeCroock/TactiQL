/**
 * For a query's artifact: what it selects under each nullable object field an optimistic value
 * could fill in, and under each list `insert` can add to, so the runtime can build or show an
 * object the query has `null` or nothing for.
 */
import { getNamedType, getNullableType, isCompositeType, isListType, isNonNullType, isObjectType, Kind, parse, type FieldNode, type FragmentDefinitionNode, type GraphQLObjectType, type SelectionSetNode } from 'graphql';
import type { NullableShape } from '../ir.ts';
import type { SchemaModel } from '../schema/schema.ts';

/**
 * For a query's artifact: what it selects under each nullable object field that an
 * optimistic value could fill in while the query has `null` there (an author being
 * assigned), by response path (response keys from the root, lists left out). The
 * runtime only knows a result's shape from its data, and `null` has none: with this,
 * it shows the overlay's object when the overlay has every key the query selects
 * there, and keeps the `null` otherwise.
 *
 * Only fields an optimistic value can write a nested object into: without arguments,
 * on an object type with key fields, of an object type with key fields. Fragments are
 * flattened for that type, and selections under `@include`/`@skip` count as selected,
 * so a shape never has fewer keys than the data could: the runtime then asks the
 * overlay for more, never shows less. A field below whose type is abstract has no one
 * shape: its path is left out.
 *
 * Also, at the path of a list `insert` can add to (lists of objects of the root or of an
 * object with key fields, and a connection's `edges`), what each item selects: the
 * runtime builds the new item to it, also where the list is empty. A list of an interface
 * or union has one per type its items can be, at `path|Type`, and the paths below it start
 * there (`ticket.timeline|AgentReply.attachments`). Below such an item, every list of objects
 * has its items' shape too, also under an object without key fields (`todos.details.labels`):
 * a new item's value builds them where the list is empty.
 */
export function nullableShapes(
  schema: SchemaModel,
  document: string,
  keyFieldsOf: (type: string) => readonly string[],
): Record<string, NullableShape> | undefined {
  const parsed = parse(document, { noLocation: true });
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of parsed.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
  const operation = parsed.definitions.find((definition) => definition.kind === Kind.OPERATION_DEFINITION);
  const root = schema.schema.getQueryType();
  if (!operation || operation.operation !== 'query' || !root) return undefined;

  const applies = (condition: string | undefined, type: GraphQLObjectType) =>
    !condition || condition === type.name || (schema.isAbstract(condition) && schema.possibleTypes(condition).includes(type.name));
  /** The fields selected on `type` by these selection sets, by response key. */
  const collect = (type: GraphQLObjectType, sets: readonly (SelectionSetNode | undefined)[]) => {
    const fields = new Map<string, FieldNode[]>();
    const visit = (set: SelectionSetNode | undefined, seen: Set<string>) => {
      for (const selection of set?.selections ?? []) {
        if (selection.kind === Kind.FIELD) {
          const key = selection.alias?.value ?? selection.name.value;
          fields.set(key, [...(fields.get(key) ?? []), selection]);
        } else if (selection.kind === Kind.INLINE_FRAGMENT) {
          if (applies(selection.typeCondition?.name.value, type)) visit(selection.selectionSet, seen);
        } else {
          const fragment = fragments.get(selection.name.value);
          if (fragment && !seen.has(fragment.name.value) && applies(fragment.typeCondition.name.value, type)) {
            visit(fragment.selectionSet, new Set([...seen, fragment.name.value]));
          }
        }
      }
    };
    for (const set of sets) visit(set, new Set());
    return fields;
  };
  /**
   * What `nodes` select on an object of `type`. An object of an interface or union is a shape per
   * member, by `|` and its typename (`{ '|User': { ... }, '|Team': { ... } }`): a new object is
   * complete or not by what the query selects on its own member. `abstract`: an edge's node of an
   * interface or union is 0, its shapes are by type (`edges.node|AgentReply`).
   */
  const shapeOf = (type: GraphQLObjectType, nodes: readonly FieldNode[], abstract = false): NullableShape | undefined => {
    const shape: Record<string, 0 | NullableShape> = {};
    for (const [key, fields] of collect(type, nodes.map((node) => node.selectionSet))) {
      const definition = type.getFields()[fields[0]!.name.value];
      const named = definition && getNamedType(definition.type);
      if (!named || !isCompositeType(named) || isListType(getNullableType(definition.type))) shape[key] = 0;
      else if (!isObjectType(named) && abstract) shape[key] = 0;
      else if (!isObjectType(named)) {
        const members = byMember(named.name, fields);
        if (!members) return undefined;
        shape[key] = members;
      } else {
        const nested = shapeOf(named, fields);
        if (!nested) return undefined;
        shape[key] = nested;
      }
    }
    return shape;
  };

  /** What `fields` select on each member of an interface or union, by `|` and its typename. */
  const byMember = (abstract: string, fields: readonly FieldNode[]): NullableShape | undefined => {
    const members: Record<string, NullableShape> = {};
    for (const possible of schema.possibleTypes(abstract)) {
      const object = schema.schema.getType(possible);
      const member = isObjectType(object) ? shapeOf(object, fields) : undefined;
      if (!member) return undefined;
      members[`|${possible}`] = member;
    }
    return Object.keys(members).length ? members : undefined;
  };

  const shapes: Record<string, NullableShape> = {};
  /** `item`: the path is in an item of a list insert can add to, whose lists below a new item builds. */
  const walk = (type: GraphQLObjectType, sets: readonly (SelectionSetNode | undefined)[], path: string, item = false) => {
    const keyed = keyFieldsOf(type.name).length > 0;
    for (const [key, fields] of collect(type, sets)) {
      const definition = type.getFields()[fields[0]!.name.value];
      const named = definition && getNamedType(definition.type);
      if (!named || !isCompositeType(named)) continue;
      const at = path ? `${path}.${key}` : key;
      const list = isListType(getNullableType(definition.type));
      // A connection's items: its `nodes`, or the `node` of each of its `edges`.
      const items = (list && key === 'nodes') || (!list && key === 'node' && /(^|\.)edges$/.test(path));
      if (!isObjectType(named)) {
        // A list of an interface or union insert can add to: what its items select per type they
        // can be (`timeline|AgentReply`, `activity.edges.node|AgentReply`), and the lists below, by those
        // paths; an object of one under an item, the lists below it (`todos.related|User.todos`).
        // A nullable link of a keyed object to one, every member keyed: its shape per member, for an
        // optimistic value that writes an object where the data has null (`todo.related`).
        if (!list && !items && keyed && !definition.args.length && !isNonNullType(definition.type)) {
          const members = schema.possibleTypes(named.name);
          const shape = members.length && members.every((member) => keyFieldsOf(member).length) ? byMember(named.name, fields) : undefined;
          if (shape) shapes[at] = shape;
        }
        // A root field of one, where a feed's later pages read their parent (`node(id:)`, the
        // config's `refetch` field, a path through a union): the lists below each member, as
        // below an item, so an optimistic value is built where such a page has none.
        if (keyed || !path || items || item) {
          for (const possible of schema.possibleTypes(named.name)) {
            const object = schema.schema.getType(possible);
            if (!isObjectType(object)) continue;
            // A single object's shape is in its item's (by member): only the lists below it here.
            const shape = list || items ? shapeOf(object, fields) : undefined;
            if (shape) shapes[`${at}|${possible}`] = shape;
            walk(object, fields.map((field) => field.selectionSet), `${at}|${possible}`, item || list || items);
          }
        }
        continue;
      }
      if (keyed && !definition.args.length && !isNonNullType(definition.type) && !isListType(definition.type) && keyFieldsOf(named.name).length) {
        const shape = shapeOf(named, fields);
        if (shape) shapes[at] = shape;
      }
      // The items of a list `insert` can add to (one of the root or of a keyed object, or a
      // connection's edges or nodes): what a new item has to have where the list is still empty.
      // Below one of its items, any list of objects: the new item's value builds its items too.
      const insertable = list && (keyed || !path || items || item || (key === 'edges' && !!named.getFields().node));
      if (insertable) {
        const shape = shapeOf(named, fields, key === 'edges');
        if (shape) shapes[at] = shape;
      }
      walk(named, fields.map((field) => field.selectionSet), at, item || insertable || items);
    }
  };
  walk(root, [operation.selectionSet], '');
  return Object.keys(shapes).length ? shapes : undefined;
}
