/**
 * What a call's result does to its inserts and removes: the object the server returned in place of
 * the inserted one, and a `remove` whose result has none of the types it removes.
 */
import { type Alias, contains, type EntityFields, type Inserted, isObject, keyOf, nameOfDocument, type Overlay, type Store, typenamesIn } from '../optimistic.ts';
import { skippedBy } from '../reasons.ts';
import type { OperationArtifact } from '../index.ts';
import { unguarded } from '../guard.ts';
import { isTemporaryKey } from '../again.ts';
import { SERVER_KEYS, serverKeysOf } from './temporary-keys.ts';

/**
 * A `remove` (from every list) whose result has none of the types it removes (`deleteTodo`
 * answers `true`): the cache's rule is not asked, and so says nothing. The queries on screen
 * that can hold a type it removes, but hold none of the objects it removes, are not asked for
 * it; the request log says so (`it holds no Todo the call removes`), as `tactiql print` says
 * they are asked when they do. Where the result has one, the cache's rule decides and says.
 */
export function leftByRemove(store: Store, overlay: Overlay, data: unknown, shown: ReadonlyMap<number, unknown>): void {
  const types = new Set([...overlay.removed.values()].map((entity) => entity.typename));
  if (!types.size) return;
  const returned = typenamesIn(data);
  if ([...types].some((type) => returned.has(type))) return;
  const said = new Set<number>();
  for (const view of store.views) {
    for (const [key] of view.shown()) {
      if (said.has(key) || overlay.lists.has(key) || contains(shown.get(key), overlay.removed, store.typenames)) continue;
      const held = [...types].filter((type) => view.typenames?.includes(type));
      const asked = store.variables.get(key);
      const name = held.length && asked?.document ? nameOfDocument(asked.document) : undefined;
      if (!name) continue;
      said.add(key);
      skippedBy(store.client, overlay.why?.after, name, asked!.variables ?? {}, `it holds no ${held.join(', ')} the call removes`);
    }
  }
}

/**
 * Whether the result has an object of the inserted value's type that takes its place (see `reconciled`),
 * with every field the value writes: one it lacks (a field with arguments, which no result carries under
 * the value's name) would keep the value's.
 */
export function carries(inserted: Inserted, value: unknown, fields: EntityFields | undefined): boolean {
  const typename = typeof inserted.value.__typename === 'string' ? inserted.value.__typename : inserted.type;
  const candidates = isObject(value) ? [value, ...Object.values(value).filter(isObject)] : [];
  const candidate = candidates.find((each) => keyOf(each, fields)?.typename === typename);
  return !!candidate && Object.keys(inserted.value).every((name) => name in candidate);
}

/** Whether the result has null at every place the artifact says an insert's object is (see `OperationArtifact.inserted`). */
export function insertsNothing(artifact: OperationArtifact, type: string, data: unknown): boolean {
  const paths = artifact.inserted?.[type];
  if (!paths?.length) return false;
  return paths.every((path) => {
    let at: unknown = data;
    for (const key of path) {
      if (at === null) return true;
      if (!isObject(at)) return false;
      at = at[key];
    }
    return at === null;
  });
}

/**
 * An insert once its mutation succeeded: the object it returned (the root field's, or
 * the one of that type in a payload wrapper) takes the place of the value, at the same
 * place in the list, so a list that has it already (a refetch brought it in meanwhile)
 * shows it once. Fields the result does not have keep the value's. `kept`: the result lacks a field the
 * list reads (see `keepsValue` in optimistic.ts), and the row keeps every field of the value, under the
 * result's key, until the list answers.
 */
export function reconciled(inserted: Inserted, value: unknown, fields: EntityFields | undefined, kept?: boolean): Inserted {
  const typename = typeof inserted.value.__typename === 'string' ? inserted.value.__typename : inserted.type;
  const candidates = isObject(value) ? [value, ...Object.values(value).filter(isObject)] : [];
  for (const candidate of candidates) {
    const found = keyOf(candidate, fields);
    if (!found || found.typename !== typename) continue;
    return { ...inserted, value: kept ? { ...inserted.value, ...found.keys } : settled(inserted.value, candidate, fields), entity: found.key };
  }
  return inserted;
}

/**
 * The result's object over the inserted value (`over`), but an object the result names by another
 * key than the value's (`author: viewer`, and the server set another author) keeps none of the
 * value's fields: they are another object's. The row then takes them from data on screen, or lacks
 * them, and its list is asked (see `keepsValue` in optimistic.ts).
 */
function settled(base: Record<string, unknown>, top: Record<string, unknown>, fields: EntityFields | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [name, value] of Object.entries(top)) {
    // `in` first: the value may hold query data, whose development guard throws on fields it does not select.
    const under = name in base ? base[name] : undefined;
    const other = isObject(under) && isObject(value) && keyOf(under, fields)?.key !== keyOf(value, fields)?.key;
    out[name] = isObject(under) && isObject(value) && !other ? settled(under, value, fields) : value;
  }
  return out;
}

/**
 * The server returned an object for an inserted one: what other mutations do to the
 * inserted object (a `remove` of the row the insert showed, a patch of it) is done to the
 * returned one too, while their overlays live. Mutations called later with the temporary
 * key get the same while the insert's overlay lives (`aliases`), and a mutation whose
 * variables hold the temporary key is sent with the server's (`serverKeys`, see `held`).
 */
export function follow(store: Store, owner: Overlay, inserted: Inserted, to: Inserted, fields: EntityFields | undefined): void {
  const found = keyOf(to.value, fields, to.type);
  if (!found) return;
  const value = unguarded(inserted.value);
  const known = serverKeysOf(store.client);
  for (const name in found.keys) {
    if (!isTemporaryKey(value[name])) continue;
    known.set(value[name] as string, found.keys[name]);
    // The latest ones: the oldest goes (see `SERVER_KEYS`).
    if (known.size > SERVER_KEYS) known.delete(known.keys().next().value!);
  }
  const alias: Alias = { owner, typename: found.typename, key: found.key, keys: found.keys };
  store.aliases.set(inserted.entity, alias);
  for (const other of store.overlays) if (other !== owner) aliased(other, inserted.entity, alias);
}

/** What `follow` adds to one overlay: the returned object, removed or patched as the inserted one is. */
function aliased(overlay: Overlay, from: string, alias: Alias): void {
  if (overlay.removed.has(from) && !overlay.removed.has(alias.key)) {
    overlay.removed.set(alias.key, { typename: alias.typename, keys: alias.keys, fields: new Map() });
  }
  for (const each of overlay.scoped) {
    if (each.entity === from && !overlay.scoped.some((other) => other.entity === alias.key && other.feed === each.feed && other.list === each.list)) {
      overlay.scoped = [...overlay.scoped, { ...each, entity: alias.key, typename: alias.typename, keys: alias.keys }];
    }
  }
  const entity = overlay.entities.get(from);
  if (entity && !overlay.entities.has(alias.key)) {
    overlay.entities.set(alias.key, { typename: alias.typename, keys: alias.keys, fields: entity.fields });
  }
}
