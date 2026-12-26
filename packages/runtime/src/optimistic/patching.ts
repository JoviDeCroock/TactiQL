/**
 * Patching: the data a query key shows, its response data with the overlays that apply to it.
 */
import type { Client } from '@urql/core';
import { contextOf } from '../directives.ts';
import { features } from '../features.ts';
import { artifactOf } from '../index.ts';
import type { Values } from '../written-values.ts';
import { type Asked, originals, type Place, type View } from '../views.ts';
import { membersIn } from '../refetch-rule.ts';
import { unbuilt } from './warnings.ts';
import { listsPart, writtenPart } from './mutations.ts';
import { ALIAS, entityKey, isObject } from './entities.ts';
import { stores, unshaped } from './operations.ts';
import { byArguments, type DocumentNode, type Entity, type FieldNode, type Inserted, type Overlay, Ref, type Scoped, type Shapes, type Store, type ValueNode, Written, writtenAt } from './model.ts';

// ---------------------------------------------------------------------------
// Patching
// ---------------------------------------------------------------------------

export interface Merged {
  /** Per object, per field: the value of the latest overlay that writes it. */
  fields: Map<string, Map<string, unknown>>;
  entities: Map<string, Entity>;
  /** Objects no list shows, with the `seq` of the latest overlay that removes each: an insert made before it is hidden too. */
  removed: Map<string, number>;
  /** Objects lists show, in the order the mutations started. */
  inserts: Inserted[];
  /** Objects hidden from one feed. */
  scoped: Scoped[];
}

/** The overlays' fields per object, later overlays winning per field. */
export function merge(overlays: readonly Overlay[]): Merged {
  const fields = new Map<string, Map<string, unknown>>();
  const entities = new Map<string, Entity>();
  const removed = new Map<string, number>();
  const inserts: Inserted[] = [];
  const scoped: Scoped[] = [];
  for (const overlay of overlays) {
    for (const [key, entity] of overlay.entities) {
      entities.set(key, entity);
      let merged = fields.get(key);
      if (!merged) fields.set(key, (merged = new Map()));
      for (const [name, value] of entity.fields) merged.set(name, value);
    }
    for (const key of overlay.removed.keys()) removed.set(key, Math.max(removed.get(key) ?? -1, overlay.seq));
    inserts.push(...overlay.inserts);
    scoped.push(...overlay.scoped);
  }
  return { fields, entities, removed, inserts, scoped };
}

/** Equality by value, for JSON data, overlay values and `Ref`s. */
export function equal(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.hasOwn(b, key) && equal((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

export const entityOf = (object: Record<string, unknown>, typenames: ReadonlyMap<string, readonly string[]>): string | undefined => {
  const typename = object.__typename;
  if (typeof typename !== 'string') return undefined;
  const keys = typenames.get(typename);
  if (!keys) return undefined;
  const values = keys.map((name) => object[name]);
  return values.some((value) => value === undefined || value === null) ? undefined : entityKey(typename, values);
};

/** A query's shape of a field of an interface or union: one shape per member, by `|` and its typename. */
export function byMember(shape: Readonly<Record<string, unknown>>): boolean {
  const keys = Object.keys(shape);
  return keys.length > 0 && keys.every((key) => key.startsWith('|'));
}

/** The shape of the member `typename` where `shape` is one per member; `shape` itself otherwise. */
export function memberOf(shape: Readonly<Record<string, unknown>>, typename: string): Readonly<Record<string, unknown>> | undefined {
  if (!byMember(shape)) return shape;
  const member = shape[`|${typename}`];
  return isObject(member) ? member : undefined;
}

/**
 * `data` with the merged overlays applied, sharing every part that does not change.
 * Only fields the data has are written, so a query never gets a field it did not
 * select. A field that points at another object of the overlay points there when the
 * data already shows that object, or when the overlay has every field the data's
 * object has (which is what the query selected there); otherwise it stays. Where the
 * data has `null`, the query's shape there (`shapes`, by response path) says what it
 * selected. `used` collects the overlay values applied, and where, for memoization:
 * the result is a function of the data and of `used`, so equal `used` means an equal
 * result.
 *
 * Lists leave out the objects `remove` names (and edges whose `node` is one), and show
 * what `insert` adds where it names them (`key` is the query key, for a feed's page;
 * `variables` those of its query, which a list read with variables has to have), built
 * to exactly what the list's items select: an item it has, or the query's shape of its
 * items where it has none. A value that lacks one of those fields is not shown. The
 * overlays apply in the order their mutations were called: an object a later call
 * removes is hidden, also where an earlier one inserts it.
 */
export function apply(
  data: unknown,
  merged: Merged,
  typenames: ReadonlyMap<string, readonly string[]>,
  shapes: Shapes | undefined,
  used: unknown[],
  key?: number,
  variables?: Asked,
): unknown {
  const at = (path: string, name: string) => (path ? `${path}.${name}` : name);
  // The query's document, which names it where a written value cannot show (`unshaped`).
  const document = variables?.document;

  const removedItem = (item: unknown): boolean => {
    if (!isObject(item)) return false;
    const own = entityOf(item, typenames);
    if (own !== undefined && merged.removed.has(own)) return true;
    const node = item.node;
    const inner = isObject(node) ? entityOf(node, typenames) : undefined;
    return inner !== undefined && merged.removed.has(inner);
  };

  // Where in the data a pass is, for an insert into a list known by its place (see `placeOf`).
  const placed = merged.scoped.length > 0 || merged.inserts.some((inserted) => inserted.feed !== undefined || inserted.place !== undefined);
  // A `patch` of the root: the top of the data is that object.
  let root: string | undefined;
  for (const [entityKey, entity] of merged.entities) if (isRoot(entity)) root = entityKey;
  // The query's shapes name what is under an item of an interface or union by its member
  // (`feed.edges.node|Poll.viewerVote`): `typed` is the path that way, for looking them up.
  const members = membersIn(shapes);
  const visit = (value: unknown, path: string, trail: readonly (string | number)[] | undefined = undefined, typed = path): unknown => {
    if (Array.isArray(value)) {
      let out: unknown[] | undefined;
      for (let index = 0; index < value.length; index++) {
        const item = value[index];
        if (merged.removed.size && removedItem(item)) {
          out ??= value.slice(0, index);
          used.push('removed', path, index);
          continue;
        }
        const next = visit(item, path, trail && [...trail, index], typed);
        if (out) out.push(next);
        else if (next !== item) {
          out = value.slice(0, index);
          out.push(next);
        }
      }
      if (out) originals.set(out, value);
      return out ?? value;
    }
    if (!isObject(value)) return value;
    const own = root !== undefined && value === data ? root : entityOf(value, typenames);
    const fields = own === undefined ? undefined : merged.fields.get(own);
    const here = members.has(typed) && typeof value.__typename === 'string' ? `${typed}|${value.__typename}` : typed;
    let out = value;
    for (const name of Object.keys(value)) {
      const current = value[name];
      const found = writtenAt(fields, name);
      const next = found
        ? write(found.field, current, own, name, at(path, name), trail && [...trail, name], at(here, name))
        : visit(current, at(path, name), trail && [...trail, name], at(here, name));
      if (next === current) continue;
      if (out === value) out = { ...value };
      out[name] = next;
    }
    if (merged.inserts.length) out = lists!.insertInto(out, own, path, trail, here);
    if (merged.scoped.length) out = lists!.removeFrom(out, own, path, trail);
    if (out !== value) originals.set(out, value);
    return out;
  };

  /** What a written field shows in place of `current`, the data at `path` (`name` its response key there). */
  const write = (field: unknown, current: unknown, own: string | undefined, name: string, path: string, trail: readonly (string | number)[] | undefined, typed: string): unknown => {
    if (field instanceof Ref) return point(field, current, path, typed);
    if (field instanceof Written) return values().shown(field, current, own, name, path, trail, typed);
    used.push(own, name, field);
    return equal(field, current) ? current : field;
  };

  const point = (field: Ref, current: unknown, path: string, typed = path): unknown => {
    const target = field.entity;
    const form: Readonly<Record<string, unknown>> | undefined = isObject(current) ? current : current === null ? shapes?.[typed] : undefined;
    if (!form) {
      if (current === null) unshaped(document, typed, 'null');
      return current;
    }
    if (isObject(current) && entityOf(current, typenames) === target) return visit(current, path, undefined, typed);
    const built = build(target, form, path, typed);
    if (built === undefined) return form === current ? visit(current, path, undefined, typed) : current;
    used.push(field);
    return built;
  };

  /**
   * The overlay's object `target` with exactly the keys `template` has (the data's
   * object, or the query's shape where the data has none), if the overlay has them all.
   * None where the data's object is of another type (a union or interface member that
   * changes): what the query selects on the new type is not the former object's fields, so
   * the data keeps the former object until a request brings the new one.
   */
  const build = (target: string, form: Readonly<Record<string, unknown>>, path: string, typed = path): Record<string, unknown> | undefined => {
    const entity = merged.entities.get(target);
    if (!entity) return undefined;
    // The query's shape of a link to an interface or union, where the data has null: the one of the entity's member.
    const template = memberOf(form, entity.typename);
    if (!template) return undefined;
    if (typeof template.__typename === 'string' && template.__typename !== entity.typename) return undefined;
    // Below a link of an interface or union, the query's shapes are by the member (`todo.related|User.author`).
    if (byMember(form)) typed = `${typed}|${entity.typename}`;
    const fields = merged.fields.get(target);
    const out: Record<string, unknown> = {};
    for (const name of Object.keys(template)) {
      if (name === '__typename') out[name] = entity.typename;
      else if (Object.hasOwn(entity.keys, name)) out[name] = entity.keys[name];
      else {
        const found = writtenAt(fields, name);
        if (!found) {
          unbuilt?.push({ path: typed, typename: entity.typename, field: ALIAS.exec(name)?.[1] ?? name });
          return undefined;
        }
        const field = found.field;
        used.push(target, name, field);
        if (field instanceof Written) {
          const shown = values().built(field, template[name], target, name, path, typed);
          if (shown === undefined) return undefined;
          out[name] = shown;
        } else if (!(field instanceof Ref)) out[name] = field;
        else {
          const where = at(path, name);
          const shaped = at(typed, name);
          const nested = template[name];
          const form: Readonly<Record<string, unknown>> | undefined = isObject(nested) ? nested : nested === null ? shapes?.[shaped] : undefined;
          if (!form) {
            if (nested === null) unshaped(document, shaped, 'null');
            return undefined;
          }
          const child = isObject(nested) && entityOf(nested, typenames) === field.entity ? visit(nested, where, undefined, shaped) : build(field.entity, form, where, shaped);
          if (child === undefined) return undefined;
          out[name] = child;
        }
      }
    }
    return out;
  };

  // What an optimistic value or `patch` wrote other than values and references (written-values.ts): only overlays made with it installed have any.
  let written: ReturnType<Values['pass']> | undefined;
  const values = () => (written ??= writtenPart().pass({ typenames, shapes, used, variables, visit, write, at }));
  // The lists inserts add to and a `remove: { from }` hides objects from (lists.ts): only overlays made with them installed have any.
  const lists = merged.inserts.length || merged.scoped.length ? listsPart().pass({ data, merged, typenames, shapes, used, key, variables, visit, at }) : undefined;
  return visit(data, '', placed ? [] : undefined);
}

/** What an insert into a feed keeps of the list the feed showed when the mutation was called. */
export interface FeedOrigin {
  readonly first: number;
  /** A `{ previous }` feed: its page one holds the list's end (see `insertPage`). */
  readonly backward: boolean;
  readonly within: string | undefined;
  readonly list: string | undefined;
  /** Page one handed over by the parent: the parent's object (`null`: the root), as an entity key, or its place. */
  readonly given: GivenTarget | undefined;
}

export type GivenTarget =
  | { readonly parent: string | null; readonly key: string; readonly except: (key: number) => boolean }
  | { readonly place: Place; readonly key: string; readonly except: (key: number) => boolean };

/** Where an insert into a feed shows: a page of the feed, or the list of the object page one of a nested feed came with. */
export type FeedTarget = { readonly page: number; readonly within: string | undefined; readonly list: string | undefined } | GivenTarget;

const fieldsByKey = new WeakMap<DocumentNode, Map<string, FieldNode[]>>();

/** The fields of a document by response key, in its operation and its fragments. */
export function fieldsNamed(document: DocumentNode): Map<string, FieldNode[]> {
  let found = fieldsByKey.get(document);
  if (found) return found;
  const fields = new Map<string, FieldNode[]>();
  const names = artifactOf(document)?.names;
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!isObject(node)) return;
    if (node.kind === 'Field') {
      const field = node as unknown as FieldNode;
      const sent = field.alias?.value ?? field.name.value;
      const key = names?.[sent] ?? sent;
      let list = fields.get(key);
      if (!list) fields.set(key, (list = []));
      list.push(field);
    }
    const set = node.selectionSet as { selections?: unknown } | undefined;
    if (set) visit(set.selections);
    if (node.kind === 'Document') visit(node.definitions);
  };
  visit(document);
  fieldsByKey.set(document, (found = fields));
  return found;
}

export function valueOf(node: ValueNode, variables: Readonly<Record<string, unknown>> | undefined): unknown {
  switch (node.kind) {
    case 'Variable': return variables?.[node.name!.value];
    case 'IntValue': return Number.parseInt(String(node.value), 10);
    case 'FloatValue': return Number.parseFloat(String(node.value));
    case 'NullValue': return null;
    case 'ListValue': return node.values!.map((item) => valueOf(item, variables));
    case 'ObjectValue': return Object.fromEntries(node.fields!.map((field) => [field.name.value, valueOf(field.value, variables)]));
    default: return node.value;
  }
}

/** Where a list outside a feed is: what `hasList` and `listsIn` go by. */
export type ListAt = Pick<Inserted, 'parent' | 'place' | 'key' | 'variables' | 'argumentValues' | 'field' | 'values' | 'defaults'>;

/** Whether data has any object the entities name. */
export function contains(data: unknown, entities: ReadonlyMap<string, Entity>, typenames: ReadonlyMap<string, readonly string[]>, top = true): boolean {
  // The root (a `patch` of `Query`): at the top of a query's data, where it has a field written.
  if (top && isObject(data) && [...entities.values()].some((entity) => isRoot(entity) && [...entity.fields.keys()].some((name) => name in data))) return true;
  if (Array.isArray(data)) return data.some((item) => contains(item, entities, typenames, false));
  if (!isObject(data)) return false;
  const key = entityOf(data, typenames);
  if (key !== undefined && entities.has(key)) return true;
  return Object.values(data).some((value) => contains(value, entities, typenames, false));
}

/** Whether an object of data shows a written field: under its name, or one with arguments under an alias of it. */
const shows = (object: Record<string, unknown>, name: string, field: unknown): boolean =>
  name in object || (byArguments(field) && Object.keys(object).some((key) => ALIAS.exec(key)?.[1] === name));

/** The query root, as a `patch` of `Query` names it: an object without key fields. */
export const isRoot = (entity: Entity): boolean => Object.keys(entity.keys).length === 0;

/**
 * The first field of `entities` that data shows, as `Type.field` (the root's at the top of
 * the data): where a `patch` the result does not carry shows, and so why the key is asked again.
 */
export function writesShown(data: unknown, entities: ReadonlyMap<string, Entity>, typenames: ReadonlyMap<string, readonly string[]>): string | undefined {
  if (isObject(data)) {
    for (const entity of entities.values()) {
      if (!isRoot(entity)) continue;
      for (const name of entity.fields.keys()) if (name in data) return `${entity.typename}.${name}`;
    }
  }
  const inner = (value: unknown): string | undefined => {
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = inner(item);
        if (found) return found;
      }
      return undefined;
    }
    if (!isObject(value)) return undefined;
    const own = entityOf(value, typenames);
    const entity = own === undefined ? undefined : entities.get(own);
    if (entity) for (const [name, field] of entity.fields) if (shows(value, name, field)) return `${entity.typename}.${name}`;
    for (const child of Object.values(value)) {
      const found = inner(child);
      if (found) return found;
    }
    return undefined;
  };
  return inner(data);
}

export const applicable = (store: Store, key: number, except?: Overlay, confirmedOnly = false): Overlay[] =>
  store.overlays.filter((overlay) => overlay !== except && (overlay.confirmed ? overlay.held.has(key) : !confirmedOnly) && sameContext(store, overlay, key));

/** What each query key was asked in (`contextOf`), by the variables the store saw it sent with. */
const contexts = new WeakMap<Asked, string>();

/**
 * Whether an overlay applies to a key's data by the values of the config's operation directives:
 * those its mutation or event was sent with, and those the key was asked with. A key the store has
 * not seen sent yet is taken to be in the same.
 */
export function sameContext(store: Store, overlay: Overlay, key: number): boolean {
  const asked = store.variables.get(key);
  if (!asked) return true;
  let context = contexts.get(asked);
  if (context === undefined) contexts.set(asked, (context = contextOf(asked.document, asked.variables)));
  return context === overlay.context;
}

export const patchWith = (store: Store, key: number, data: unknown, overlays: readonly Overlay[]): unknown =>
  overlays.length ? apply(data, merge(overlays), store.typenames, shapesOf(store, key), [], key, store.variables.get(key)) : data;

/**
 * The query's shapes of a key (its artifact's `nullable`): as `patch` last had them, else as a
 * mounted view's artifact has them. A view that rendered before any overlay passed none to
 * `patch` (it returns at once), and a mutation without an optimistic value renders nothing
 * before its result: what the result shows where the query has null is decided with these.
 */
export function shapesOf(store: Store, key: number, view?: View): Shapes | undefined {
  const known = store.shapes.get(key);
  if (known) return known;
  if (view) return view.places?.nullable as Shapes | undefined;
  for (const each of store.views) {
    const nullable = each.places?.nullable;
    if (nullable && [...each.shown()].some(([shown]) => shown === key)) return nullable as Shapes;
  }
  return undefined;
}

interface Memo {
  version: number;
  key: number;
  used: unknown[];
  value: unknown;
}
export const memos = new WeakMap<object, Memo>();

/**
 * The data a query key shows: its response data with the overlays that apply to it.
 * The same object as long as equal overlay values apply (whichever overlay they come
 * from, pending or confirmed), so memoized components and effect dependencies do not
 * churn; `data` itself when none does.
 */

export function patch<T>(client: Client, key: number, data: T, shapes?: Shapes): T {
  const store = stores.get(client);
  if (!store?.overlays.length || typeof data !== 'object' || data === null) return data;
  store.shapes.set(key, shapes);
  features.lists?.feedsMoved(store, key);
  const memo = memos.get(data);
  // Patching keeps the shape: an object stays an object.
  if (memo && memo.version === store.version && memo.key === key) return memo.value as T;
  const overlays = applicable(store, key);
  const used: unknown[] = [];
  const value = overlays.length ? apply(data, merge(overlays), store.typenames, shapes, used, key, store.variables.get(key)) : data;
  if (memo && memo.key === key && equal(memo.used, used)) {
    memo.version = store.version;
    return memo.value as T;
  }
  memos.set(data, { version: store.version, key, used, value });
  return value as T;
}

/**
 * Whether a key's data holds an object that a remove the server confirmed (a mutation's `remove`, `remove: { from }`, an
 * event's) hides there: the data is from before the removal, and the server's rows after it have moved up since.
 */
export function removedIn(client: Client, key: number, data: unknown): boolean {
  const store = stores.get(client);
  if (!store?.overlays.length || typeof data !== 'object' || data === null) return false;
  const removing = applicable(store, key, undefined, true).filter((overlay) => overlay.removed.size || overlay.scoped.length);
  if (!removing.length) return false;
  // The removals alone: what they hide is all `used` records.
  const used: unknown[] = [];
  apply(data, { ...merge(removing), fields: new Map(), entities: new Map(), inserts: [] }, store.typenames, shapesOf(store, key), used, key, store.variables.get(key));
  return used.length > 0;
}

/** How many overlays a client has: pending ones, and confirmed ones some query still shows. For tests. */
export function overlayCount(client: Client): number {
  return stores.get(client)?.overlays.length ?? 0;
}

/** How many temporary keys of answered inserts a client's overlays still follow to the server's (`aliases`). For tests. */
export function aliasCount(client: Client): number {
  return stores.get(client)?.aliases.size ?? 0;
}
