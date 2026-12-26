/**
 * Overlays from literals and results: the objects with key fields a result or an optimistic value
 * names, by their entity key.
 */
import { type Entity, type EntityFields, Ref, Refs, type Store } from './model.ts';

// ---------------------------------------------------------------------------
// Overlays from literals and results
// ---------------------------------------------------------------------------

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A response key the compiler gave a field read with arguments: the field's name and a hash of the arguments. */
export const ALIAS = /^(.+)_[0-9a-f]{8}$/;

/** In what `apply` collects for memoization: a value written whole the result did not carry, at the entity and response key that follow. */
export const UNCARRIED = Symbol('uncarried');

/** What a value gives for a response key: the field, or for a field read with arguments (`avatar_1a2b3c4d`), the value written once for all of them. */
export function valueAt(value: Record<string, unknown>, name: string): unknown {
  // `in` first: a value may be query data, whose development guard throws on fields it does not select.
  if (name in value) return value[name];
  const alias = ALIAS.exec(name);
  return alias && alias[1]! in value ? value[alias[1]!] : undefined;
}

export const entityKey = (typename: string, values: readonly unknown[]) => `${typename}:${JSON.stringify(values)}`;

/**
 * The objects with key fields in a result (`fields` lists what the operation selects on
 * each type that patches): each with the fields the result has of those. A field holding
 * another such object points at it; one holding an object without key fields, or a list
 * of objects, is not patched (only the objects inside it are) unless the compiler says the result has all of it.
 */
export function collectResult(data: unknown, fields: EntityFields, out: Map<string, Entity>, direct?: Set<string>): string | undefined {
  if (Array.isArray(data)) {
    for (const item of data) collectResult(item, fields, out, direct);
    return undefined;
  }
  if (!isObject(data)) return undefined;
  const typename = data.__typename;
  const type = typeof typename === 'string' ? fields[typename] : undefined;
  const values = type?.keys.map((name) => data[name]);
  const keyed = !!type?.keys.length && !values!.some((value) => value === undefined || value === null);
  const key = keyed ? entityKey(typename as string, values!) : undefined;
  if (key !== undefined) direct?.add(key);
  let entity = key === undefined ? undefined : out.get(key);
  if (key !== undefined && !entity) {
    entity = { typename: typename as string, keys: Object.fromEntries(type!.keys.map((name, index) => [name, values![index]])), fields: new Map() };
    out.set(key, entity);
  }
  const patched = new Set(type?.fields);
  for (const [name, value] of Object.entries(data)) {
    if (name === '__typename') continue;
    // Payload wrappers and lists lead to the objects returned by the mutation. A field
    // below a keyed object leads to a relationship of that object instead.
    const child = collectResult(value, fields, out, keyed ? undefined : direct);
    if (!entity || !patched.has(name) || type!.keys.includes(name)) continue;
    if (child !== undefined) entity.fields.set(name, new Ref(child));
    else if (value === null || !(isObject(value) || (Array.isArray(value) && value.some((item) => isObject(item) || Array.isArray(item))))) {
      entity.fields.set(name, value);
    } else if (wholeList(value, fields) || type!.objects?.includes(name)) {
      // A list of objects without keys (or in an event, one such object) the compiler lists as carried (every
      // query reads no more of it than the result has): written whole, in place of the query's.
      entity.fields.set(name, value);
    }
  }
  return key;
}

/**
 * A list a field the result's object carries holds, written whole (see `collectResult`): no
 * object in it, at any depth, is one with key fields, which the patch writes by key instead.
 */
function wholeList(value: unknown, fields: EntityFields): boolean {
  if (!Array.isArray(value)) return false;
  const plain = (each: unknown, depth: number): boolean => {
    if (depth > 64) return false;
    if (Array.isArray(each)) return each.every((item) => plain(item, depth + 1));
    if (!isObject(each)) return true;
    if (typeof each.__typename === 'string' && fields[each.__typename]?.keys.length) return false;
    return Object.values(each).every((field) => plain(field, depth + 1));
  };
  return plain(value, 0);
}

/**
 * The typenames in a mutation's result that the patch does not write by key and does not write
 * whole: those below a list it writes whole (see `wholeList`) are written with it.
 */
export function unkeyedIn(data: unknown, fields: EntityFields, out = new Set<string>()): Set<string> {
  if (Array.isArray(data)) for (const item of data) unkeyedIn(item, fields, out);
  else if (isObject(data)) {
    const typename = typeof data.__typename === 'string' ? data.__typename : undefined;
    const type = typename === undefined ? undefined : fields[typename];
    if (typename !== undefined && !type?.keys.length) out.add(typename);
    const keyed = !!type?.keys.length && type.keys.every((name) => data[name] !== undefined && data[name] !== null);
    for (const [name, value] of Object.entries(data)) {
      if (name === '__typename') continue;
      if (keyed && type!.fields.includes(name) && wholeList(value, fields)) continue;
      unkeyedIn(value, fields, out);
    }
  }
  return out;
}

/** The key of an object `remove` names or `insert` shows, by the key fields the compiler listed for its type. */
export function keyOf(object: unknown, fields: EntityFields | undefined, fallback?: string): { typename: string; key: string; keys: Record<string, unknown> } | undefined {
  if (!isObject(object)) return undefined;
  const typename = typeof object.__typename === 'string' ? object.__typename : fallback;
  const names = typename === undefined ? undefined : fields?.[typename]?.keys;
  if (!names?.length) return undefined;
  const values = names.map((name) => object[name]);
  if (values.some((value) => value === undefined || value === null)) return undefined;
  return { typename: typename!, key: entityKey(typename!, values), keys: Object.fromEntries(names.map((name, index) => [name, values[index]])) };
}

export function rebuildTypenames(store: Store): void {
  store.typenames = new Map();
  for (const overlay of store.overlays) {
    for (const entity of overlay.entities.values()) {
      store.typenames.set(entity.typename, Object.keys(entity.keys));
      // The items of a list written as references: found by their keys in each query's list.
      for (const field of entity.fields.values()) {
        if (!(field instanceof Refs)) continue;
        for (const [typename, keys] of Object.entries(field.typenames)) if (!store.typenames.has(typename)) store.typenames.set(typename, keys);
      }
    }
    for (const entity of overlay.removed.values()) store.typenames.set(entity.typename, Object.keys(entity.keys));
    for (const scoped of overlay.scoped) {
      store.typenames.set(scoped.typename, Object.keys(scoped.keys));
      const owner = scoped.owner;
      if (owner && !store.typenames.has(owner.typename)) store.typenames.set(owner.typename, owner.keys);
      const parent = scoped.list?.parentType;
      if (parent) store.typenames.set(parent.typename, parent.keys);
    }
    for (const inserted of overlay.inserts) {
      if (inserted.parentType) store.typenames.set(inserted.parentType.typename, inserted.parentType.keys);
      if (inserted.owner && !store.typenames.has(inserted.owner.typename)) store.typenames.set(inserted.owner.typename, inserted.owner.keys);
    }
  }
}
