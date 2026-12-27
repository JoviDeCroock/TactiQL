/**
 * One shape for what a call may write in several ways: the arms of a condition, the objects of one type a patch
 * names, the arms of a value inside an object.
 *
 * A shape says how each field a literal of a type may write is read, never that the literal writes it: the runtime
 * goes by the fields the literal of the call has, and looks each up. So the shape of several literals has every field
 * any of them writes, and a field two of them write is merged the same way below it. One field of one type is always
 * one kind of thing, so nothing is lost. Two types can have one name for two things: `owner` is a User on one and a Team on
 * the other, or a text; or one of the types has no key fields, and only leads to the objects inside it. Then each type has
 * its own shape (`members`), which the runtime picks by the literal's `__typename`. In a value (see `OptimisticValue`) no
 * shape says both, and the name is given to `clash`.
 */
import { getNamedType, getNullableType, isCompositeType, isListType } from 'graphql';
import type { OptimisticShape, OptimisticValue } from '../ir.ts';
import type { SchemaModel } from '../schema/schema.ts';

/** `clash` is told each field that is of one kind in one value and of another in the other. */
export interface Merging {
  readonly schema: SchemaModel;
  clash(field: string): void;
}

/** The types the literal a shape was made of can be, where its `keys` do not name them: a type without key fields. */
const typesOf = new WeakMap<OptimisticShape, readonly string[]>();

export function ofTypes(shape: OptimisticShape, types: readonly string[]): OptimisticShape {
  typesOf.set(shape, types);
  return shape;
}

const typesIn = (shape: OptimisticShape) => typesOf.get(shape) ?? Object.keys(shape.keys);

/** The shape of all of them. */
export function mergeShapes(shapes: readonly OptimisticShape[], merging: Merging): OptimisticShape {
  return shapes.length ? shapes.reduce((a, b) => mergeTwo(a, b, merging)) : { keys: {} };
}

function mergeTwo(a: OptimisticShape, b: OptimisticShape, merging: Merging): OptimisticShape {
  const below = (one: OptimisticShape, other: OptimisticShape) => mergeTwo(one, other, merging);
  if (a.members || b.members || differ(a, b, merging.schema)) return { keys: {}, members: merged(byType(a), byType(b), below)! };
  const fields = merged(a.fields, b.fields, below);
  const typed = merged(a.typed, b.typed, below);
  const lists = merged(a.lists, b.lists, (one, other) => ({ ...one, ...other }));
  const values = merged(a.values, b.values, (one, other, name) => mergeValues(one, other, merging, name));
  return ofTypes({
    keys: { ...a.keys, ...b.keys },
    ...(fields ? { fields } : {}),
    ...(typed ? { typed } : {}),
    ...(lists ? { lists } : {}),
    ...(values ? { values } : {}),
  }, [...new Set([...typesIn(a), ...typesIn(b)])]);
}

/** The shape of each type alone. */
function byType(shape: OptimisticShape): Record<string, OptimisticShape> {
  return shape.members ?? Object.fromEntries(typesIn(shape).map((type) =>
    [type, ofTypes({ ...shape, keys: Object.hasOwn(shape.keys, type) ? { [type]: shape.keys[type]! } : {} }, [type])]));
}

/** Whether one shape cannot say what is written of a type of `a` and of another type of `b`. */
function differ(a: OptimisticShape, b: OptimisticShape, schema: SchemaModel): boolean {
  const names = [...new Set([a, b].flatMap(({ fields, lists, values }) => [fields, lists, values].flatMap((each) => Object.keys(each ?? {}))))];
  return typesIn(a).some((one) => typesIn(b).some((other) => {
    if (one === other) return false;
    if (Object.hasOwn(a.keys, one) !== Object.hasOwn(b.keys, other)) return true;
    return names.some((name) => fieldsDiffer(schema, [one, other], name));
  }));
}

/** Whether a field is of another type, a list or with arguments on some of the types that have it and not on the others. */
export function fieldsDiffer(schema: SchemaModel, types: readonly string[], name: string): boolean {
  return new Set(types.flatMap((type) => {
    const field = schema.field(type, name);
    if (!field) return [];
    const named = getNamedType(field.type);
    return `${isCompositeType(named) ? named.name : ''}|${isListType(getNullableType(field.type))}|${field.args.length > 0}`;
  })).size > 1;
}

/** The value of both, of the field `name`: what is written in either below it. */
export function mergeValues(a: OptimisticValue, b: OptimisticValue, merging: Merging, name: string): OptimisticValue {
  // Of two types: written whole on one and patched on the other, or patched by its arguments on one of them only.
  if (a.whole !== b.whole || (!a.whole && a.args !== b.args)) merging.clash(name);
  const fields = merged(a.fields, b.fields, (one, other) => mergeTwo(one, other, merging));
  const values = merged(a.values, b.values, (one, other, field) => mergeValues(one, other, merging, field));
  for (const field of Object.keys(fields ?? {})) if (values && Object.hasOwn(values, field)) merging.clash(field);
  return { ...a, ...b, ...(values ? { values } : {}), ...(fields ? { fields } : {}) };
}

/** Both records, a name of both merged; undefined where neither has any, which the artifact then leaves out. */
function merged<T>(a: Record<string, T> | undefined, b: Record<string, T> | undefined, both: (a: T, b: T, name: string) => T): Record<string, T> | undefined {
  if (!a || !b) return a ?? b;
  const out = { ...a };
  for (const [name, value] of Object.entries(b)) out[name] = Object.hasOwn(a, name) ? both(a[name]!, value, name) : value;
  return out;
}
