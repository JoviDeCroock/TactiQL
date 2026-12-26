/**
 * What a subscription's event writes of the objects and lists without key fields it holds (a price, a place): nothing
 * finds them on screen, so each is written whole, in place of what a query shows of the object that holds it. An event
 * asks nothing again: what it cannot write so keeps its former value on screen, which `tactiql print` has to say.
 */
import { getNamedType, getNullableType, isAbstractType, isCompositeType, isListType, isObjectType, type GraphQLSchema } from 'graphql';
import type { Argument, ArgValue, FieldNode, FragmentIR, SelectionSet } from '../../ir.ts';

export interface EventReads {
  readonly schema: GraphQLSchema;
  keysOf(type: string): readonly string[];
  /** What the project's queries read on a type and on the interfaces it implements: `name`, or `name(args)`. */
  entriesOf(type: string): readonly { readonly owner: string; readonly entry: string }[];
  argumentsRead(owner: string, entry: string): readonly Argument[] | undefined;
}

export const isVariable = (value: ArgValue): boolean =>
  value.kind === 'variable' || (value.kind === 'list' && value.items.some(isVariable)) || (value.kind === 'object' && value.fields.some((field) => isVariable(field.value)));

const concreteTypes = (schema: GraphQLSchema, name: string): string[] => {
  const type = schema.getType(name);
  return isAbstractType(type) ? schema.getPossibleTypes(type).map((each) => each.name) : isObjectType(type) ? [name] : [];
};

/** The name of an entry of `entriesOf`, without its arguments. */
const nameOf = (entry: string) => entry.replace(/\(.*$/s, '');

/**
 * Whether an event can carry all the project's queries read on `type`, an object without key fields, and below it: no
 * object with key fields (which is written by its key, on its own), no argument only the query knows, and no object
 * of a type inside itself.
 */
export function carriesReads(reads: EventReads, type: string, above: ReadonlySet<string> = new Set()): boolean {
  if (above.has(type)) return false;
  const inner = new Set([...above, type]);
  return concreteTypes(reads.schema, type).every((member) => !reads.keysOf(member).length && reads.entriesOf(member).every(({ owner, entry }) => {
    const object = reads.schema.getType(member);
    const field = isObjectType(object) ? object.getFields()[nameOf(entry)] : undefined;
    if (!field) return true;
    if (entry.includes('(') && reads.argumentsRead(owner, entry)?.some((arg) => isVariable(arg.value))) return false;
    const named = getNamedType(field.type);
    return !isCompositeType(named) || carriesReads(reads, named.name, inner);
  }));
}

/** Whether queries read the field on objects of the type. */
export const isRead = (reads: EventReads, type: string, field: string): boolean => reads.entriesOf(type).some(({ entry }) => nameOf(entry) === field);

/**
 * Of the objects with key fields an event holds, the fields of a type without them (`Todo.place`) that every event
 * writes whole, wherever it holds an object of the type; and those queries read that it cannot write, a list of objects
 * with key fields too. A place reads through fragments: `whole` has the fields filled with what queries read below.
 */
export function eventValues(
  reads: EventReads,
  root: SelectionSet,
  fragments: ReadonlyMap<string, FragmentIR>,
  whole: ReadonlySet<FieldNode>,
): { written: ReadonlySet<string>; unbrought: readonly string[] } {
  const { schema } = reads;
  const written = new Set<string>();
  const left = new Set<string>();
  const ids = new Map<SelectionSet, number>();
  const seen = new Set<string>();
  /** The fields without arguments the sets select on an object of the type, by name, through fragments. */
  const fieldsAt = (type: string, sets: readonly SelectionSet[]) => {
    const at = new Map<string, FieldNode[]>();
    const through = new Set<SelectionSet>();
    const collect = (set: SelectionSet) => {
      if (through.has(set) || !concreteTypes(schema, set.type).includes(type)) return;
      through.add(set);
      for (const field of set.fields.values()) at.set(field.key, [...(at.get(field.key) ?? []), field]);
      for (const inline of set.inline.values()) collect(inline);
      for (const spread of set.spreads.keys()) if (fragments.has(spread)) collect(fragments.get(spread)!.set);
    };
    sets.forEach(collect);
    return at;
  };
  const below = (nodes: readonly FieldNode[]) => nodes.flatMap((node) => node.set ?? []);
  const keyedInside = (type: string, sets: readonly SelectionSet[]): boolean => concreteTypes(schema, type).some((member) =>
    reads.keysOf(member).length > 0 || [...fieldsAt(member, sets).values()].some((nodes) => below(nodes).length > 0 && keyedInside(nodes[0]!.set!.type, below(nodes))));
  const visit = (type: string, sets: readonly SelectionSet[]) => {
    for (const member of concreteTypes(schema, type)) {
      const id = `${member} ${sets.map((set) => ids.get(set) ?? (ids.set(set, ids.size), ids.size - 1)).join()}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const fields = (schema.getType(member) as { getFields?: () => Record<string, { type: Parameters<typeof getNamedType>[0] }> }).getFields!();
      for (const [key, nodes] of fieldsAt(member, sets)) {
        const { name } = nodes[0]!;
        const definition = fields[name];
        const inner = below(nodes);
        if (!definition || !inner.length) continue;
        const named = getNamedType(definition.type)!.name;
        visit(named, inner);
        if (key !== name || nodes[0]!.args.length || !reads.keysOf(member).length) continue;
        const keyed = concreteTypes(schema, named).some((each) => reads.keysOf(each).length > 0);
        // A link: the object is written by its key, and what points at it with it.
        if (keyed && !isListType(getNullableType(definition.type as never))) continue;
        const place = `${member}.${name}`;
        if (!keyed && nodes.some((node) => whole.has(node)) && !keyedInside(named, inner)) written.add(place);
        else left.add(place);
      }
    }
  };
  for (const field of root.fields.values()) if (field.set) visit(field.set.type, [field.set]);
  return {
    written: new Set([...written].filter((place) => !left.has(place))),
    unbrought: [...left].filter((place) => isRead(reads, ...(place.split('.') as [string, string]))),
  };
}
