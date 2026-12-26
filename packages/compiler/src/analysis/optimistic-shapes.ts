/**
 * One shape for what a call may write in several ways: the arms of a condition, the objects of one type a patch
 * names, the arms of a value inside an object.
 *
 * A shape says how each field a literal of a type may write is read, never that the literal writes it: the runtime
 * goes by the fields the literal of the call has, and looks each up. So the shape of several literals has every field
 * any of them writes, and a field two of them write is merged the same way below it. One field of one type is always
 * one kind of thing, so nothing is lost. Two types can have a field of one name that is an object with key fields on
 * one and a value (see `OptimisticValue`) on the other: no shape says both, and the name is given to `clash`.
 */
import type { OptimisticShape, OptimisticValue } from '../ir.ts';

/** Is told each field that is of one kind in one shape and of another in the other. */
export type Clash = (field: string) => void;

/** The shape of all of them. */
export function mergeShapes(shapes: readonly OptimisticShape[], clash: Clash): OptimisticShape {
  return shapes.length ? shapes.reduce((a, b) => mergeTwo(a, b, clash)) : { keys: {} };
}

function mergeTwo(a: OptimisticShape, b: OptimisticShape, clash: Clash): OptimisticShape {
  const below = (one: OptimisticShape, other: OptimisticShape) => mergeTwo(one, other, clash);
  const fields = merged(a.fields, b.fields, below);
  const typed = merged(a.typed, b.typed, below);
  const lists = merged(a.lists, b.lists, (one, other) => ({ ...one, ...other }));
  const values = merged(a.values, b.values, (one, other, name) => mergeValues(one, other, clash, name));
  const of = [fields, lists, values];
  for (const name of new Set(of.flatMap((each) => Object.keys(each ?? {})))) {
    if (of.filter((each) => each && Object.hasOwn(each, name)).length > 1) clash(name);
  }
  return {
    keys: { ...a.keys, ...b.keys },
    ...(fields ? { fields } : {}),
    ...(typed ? { typed } : {}),
    ...(lists ? { lists } : {}),
    ...(values ? { values } : {}),
  };
}

/** The value of both, of the field `name`: what is written in either below it. */
export function mergeValues(a: OptimisticValue, b: OptimisticValue, clash: Clash, name: string): OptimisticValue {
  // Of two types: written whole on one and patched on the other, or patched by its arguments on one of them only.
  if (a.whole !== b.whole || (!a.whole && a.args !== b.args)) clash(name);
  const fields = merged(a.fields, b.fields, (one, other) => mergeTwo(one, other, clash));
  const values = merged(a.values, b.values, (one, other, field) => mergeValues(one, other, clash, field));
  for (const field of Object.keys(fields ?? {})) if (values && Object.hasOwn(values, field)) clash(field);
  return { ...a, ...b, ...(values ? { values } : {}), ...(fields ? { fields } : {}) };
}

/** Both records, a name of both merged; undefined where neither has any, which the artifact then leaves out. */
function merged<T>(a: Record<string, T> | undefined, b: Record<string, T> | undefined, both: (a: T, b: T, name: string) => T): Record<string, T> | undefined {
  if (!a || !b) return a ?? b;
  const out = { ...a };
  for (const [name, value] of Object.entries(b)) out[name] = Object.hasOwn(a, name) ? both(a[name]!, value, name) : value;
  return out;
}
