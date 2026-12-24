/**
 * One pass over a key's data (see `Pass`): the objects inserts add to the lists it shows, built to
 * what the list's items select, and the objects a `remove: { from }` hides from them.
 */
import { byMember, entityKey, entityOf, type FeedTarget, type Inserted, isObject, memberOf, type Merged, type Scoped, type Shapes, valueAt } from '../optimistic.ts';
import type { Asked } from '../views.ts';
import { feedTargetOf, mirrorPage, pageOf, scopedTargetsOf } from './feeds.ts';
import { namesOf, sameTrail } from './read-lists.ts';

/** What an application of the overlays (optimistic.ts `apply`) hands the lists: its pass over the data. */
export interface Pass {
  readonly data: unknown;
  readonly merged: Merged;
  readonly typenames: ReadonlyMap<string, readonly string[]>;
  readonly shapes: Shapes | undefined;
  readonly used: unknown[];
  readonly key: number | undefined;
  readonly variables: Asked | undefined;
  readonly visit: (value: unknown, path: string, trail?: readonly (string | number)[], typed?: string) => unknown;
  readonly at: (path: string, name: string) => string;
}

/**
 * A list inserts add to in one pass over an object (see `insertInto`): the items put at its start
 * (the last first) and at its end kept beside it, and the list made once after the pass, not once
 * per insert (a copy of a list as long as the events made it, per event, grew with their cube).
 */
interface Growing {
  readonly base: readonly unknown[];
  readonly front: unknown[];
  readonly back: unknown[];
  readonly added: Set<string | undefined>;
  has(key: string | undefined): boolean;
}

/** The first item of the list as the inserts so far made it that passes `test`. */
const findIn = (list: Growing, test: (item: unknown) => boolean): unknown => {
  for (let index = list.front.length - 1; index >= 0; index--) if (test(list.front[index])) return list.front[index];
  return list.base.find(test) ?? list.back.find(test);
};
const lastOf = (list: Growing): unknown => (list.back.length ? list.back.at(-1) : list.base.length ? list.base.at(-1) : list.front[0]);
const firstOf = (list: Growing): unknown => (list.front.length ? list.front.at(-1) : list.base.length ? list.base[0] : list.back[0]);

/**
 * The inserted object put at the list's start or end: unless the list has it, or the value lacks
 * a field its items select. `path` is where the list is; `shaped` the same with its members, under
 * which the query's shapes are (`node|Project.todos.nodes.tags`, a feed's page asked by key).
 */
function add(pass: Pass, list: Growing, path: string, inserted: Inserted, edges: boolean, connection?: Record<string, unknown>, shaped = path): void {
  const { data, merged, typenames, shapes, used, visit, at } = pass;
  const typename = typeof inserted.value.__typename === 'string' ? inserted.value.__typename : inserted.type;
  const itemOf = (item: unknown) => (edges && isObject(item) ? item.node : item);
  // Removed by a call made after the one that inserts it.
  if ((merged.removed.get(inserted.entity) ?? -1) > inserted.seq) return;
  if (list.has(inserted.entity)) return;
  const sample = findIn(list, (item) => isObject(itemOf(item)) && (itemOf(item) as Record<string, unknown>).__typename === typename);
  // The query's shape of this type's items (a list of an interface or union has one per type), or of every item, or another item.
  const typed = `${shaped}|${typename}`;
  const form = isObject(sample) ? sample : shapes?.[typed] ?? shapes?.[shaped] ?? findIn(list, (item) => isObject(item));
  if (!isObject(form)) {
    inserted.unshaped ??= shaped;
    return;
  }
  let missing: string | undefined;
  /**
   * The item built to `template` (another item of the list, or the query's shape of its items): `shape`
   * is the query's shape at this level where there is one, which gives a field of an interface or union
   * per member (`{ '|User': { ... } }`), for a value whose member is not the one the template has.
   */
  const build = (
    value: Record<string, unknown>,
    template: Readonly<Record<string, unknown>>,
    where: string,
    type: string,
    shape: Readonly<Record<string, unknown>> | undefined,
  ): Record<string, unknown> | undefined => {
    const out: Record<string, unknown> = {};
    for (const name of Object.keys(template)) {
      if (name === '__typename') {
        out[name] = typeof value.__typename === 'string' ? value.__typename : type;
        continue;
      }
      const given = valueAt(value, name);
      if (given === undefined) {
        missing ??= name;
        return undefined;
      }
      const nested = template[name];
      const shaped = shape?.[name];
      const child = at(where, name);
      if (given === null) {
        out[name] = null;
        continue;
      }
      const member = isObject(given) && typeof given.__typename === 'string' ? given.__typename : '';
      // The template's own object where it is of the value's member; otherwise the query's shape, for that member.
      const same = isObject(nested) && !byMember(nested) && (typeof nested.__typename !== 'string' || !member || nested.__typename === member);
      const general: Readonly<Record<string, unknown>> | undefined = same
        ? undefined
        : isObject(shaped) ? shaped : isObject(nested) ? nested : nested === null ? shapes?.[child] : undefined;
      const form = same ? (nested as Readonly<Record<string, unknown>>) : general && memberOf(general, member);
      if (general && !form) {
        // A member the query's shape has nothing for.
        missing ??= name;
        return undefined;
      }
      if (form) {
        if (!isObject(given)) return undefined;
        const typed = general && byMember(general);
        const below = isObject(shaped) ? memberOf(shaped, member) : undefined;
        // Query data with another selection (the viewer, read elsewhere) is the same object where this data has it.
        const before = missing;
        let built = build(given, form, typed ? `${child}|${member}` : child, member, below);
        if (!built && (built = found(given, form))) missing = before;
        if (!built) return undefined;
        out[name] = built;
      } else if (Array.isArray(given) && given.some((item) => isObject(item))) {
        // A list of objects: each item built to what the list's items select, like the value itself.
        const items: Record<string, unknown>[] = [];
        for (const item of given) {
          const itemType = isObject(item) && typeof item.__typename === 'string' ? item.__typename : '';
          const sample = Array.isArray(nested) ? nested.find((each) => isObject(each) && each.__typename === itemType) : undefined;
          const itemShape = shapes?.[`${child}|${itemType}`] ?? shapes?.[child];
          const itemForm = itemShape ?? (isObject(sample) ? sample : undefined);
          const built = isObject(item) && isObject(itemForm) ? build(item, itemForm, shapes?.[`${child}|${itemType}`] ? `${child}|${itemType}` : child, itemType, itemShape) : undefined;
          if (!built) {
            missing ??= name;
            return undefined;
          }
          items.push(built);
        }
        out[name] = items;
      } else out[name] = given;
    }
    return out;
  };
  /** An object of the value that is query data with another selection: the same object where this data has it. */
  const found = (given: Record<string, unknown>, form: Readonly<Record<string, unknown>>): Record<string, unknown> | undefined => {
    const target = entityOf(given, typenames) ?? keyOfTypename(given);
    if (target === undefined) return undefined;
    let match: Record<string, unknown> | undefined;
    const search = (value: unknown): void => {
      if (match) return;
      if (Array.isArray(value)) value.forEach(search);
      else if (isObject(value)) {
        if ((entityOf(value, typenames) ?? keyOfTypename(value)) === target && Object.keys(form).every((name) => name in value)) match = value;
        else Object.values(value).forEach(search);
      }
    };
    search(data);
    return match;
  };
  // An edge's node: the sample's, what the query selects on a node of this type (a connection of an
  // interface or union has one per type), or the node of another edge only when it is of this type.
  const node = at(shaped, 'node');
  const nodeTyped = `${node}|${typename}`;
  const edgeNode = isObject(sample) ? sample.node : undefined;
  const itemForm = edges
    ? isObject(edgeNode) ? edgeNode : shapes?.[nodeTyped] ?? (isObject(form.node) && (typeof form.node.__typename !== 'string' || form.node.__typename === typename) ? form.node : shapes?.[node])
    : form;
  const itemPath = edges ? (!isObject(edgeNode) && shapes?.[nodeTyped] ? nodeTyped : node) : !isObject(sample) && shapes?.[typed] ? typed : shaped;
  const itemShape = edges ? shapes?.[nodeTyped] ?? shapes?.[node] : shapes?.[typed] ?? shapes?.[shaped];
  let item: Record<string, unknown> | undefined;
  if (isObject(itemForm)) item = build(inserted.value, itemForm, itemPath, typename, itemShape);
  if (item && edges) {
    const edge: Record<string, unknown> = {};
    for (const name of Object.keys(form)) {
      if (name === '__typename') edge[name] = inserted.edge;
      else if (name === 'cursor') edge[name] = cursorBeside(inserted.at === 'end' ? lastOf(list) : firstOf(list), inserted.at, connection);
      else if (name === 'node') edge[name] = item;
      // A field of the edge's own (`starredAt`): what insert.edge gives for it, built to the query's shape where it is an object.
      else if (inserted.edgeFields && valueAt(inserted.edgeFields, name) !== undefined) {
        const given = valueAt(inserted.edgeFields, name);
        const template = form[name];
        edge[name] = isObject(given) && isObject(template)
          ? build(given, template, at(shaped, name), typeof given.__typename === 'string' ? given.__typename : String(template.__typename ?? ''), shapes?.[at(shaped, name)])
          : given;
        if (edge[name] === undefined) {
          missing ??= name;
          item = undefined;
          break;
        }
      } else {
        missing ??= name;
        item = undefined;
        break;
      }
    }
    if (item) item = edge;
  }
  if (!item) {
    inserted.missing ??= missing ?? '(an object field)';
    return;
  }
  inserted.shown = true;
  used.push('inserted', inserted.entity, inserted.value, path);
  // What other mutations write of the object (a patch of the row the insert shows) applies to it too.
  item = visit(item, path, undefined, itemPath) as Record<string, unknown>;
  (inserted.at === 'end' ? list.back : list.front).push(item);
  list.added.add(inserted.entity);
}

/**
 * The cursor of an edge inserted at `at`: its neighbour's (the edge that was last, or first),
 * so a page asked from it asks what it would have asked without the row; with no neighbour,
 * the connection's `pageInfo.endCursor` (`startCursor`) where the query selects it and it is
 * set; else the empty string. The server's answer gives the row its own.
 */
const cursorBeside = (neighbour: unknown, at: 'start' | 'end', connection: Record<string, unknown> | undefined): string => {
  if (isObject(neighbour) && typeof neighbour.cursor === 'string') return neighbour.cursor;
  const info = connection?.pageInfo;
  const cursor = isObject(info) ? info[at === 'end' ? 'endCursor' : 'startCursor'] : undefined;
  return typeof cursor === 'string' ? cursor : '';
};

/** Without the overlays' typenames: by `id`, for nested query data the overlays do not name. */
const keyOfTypename = (object: Record<string, unknown>): string | undefined =>
  typeof object.__typename === 'string' && object.id != null ? entityKey(object.__typename, [object.id]) : undefined;

/**
 * The lists of one pass over a key's data: those of an object that inserts add to, and those a
 * `remove: { from }` hides its object from.
 */
export function pass(given: Pass) {
  const { merged, typenames, used, key, variables, at } = given;
  /** The keys of the lists this application's inserts made, by list: those of the list each came from, and its objects'. */
  const madeKeys = new Map<readonly unknown[], { has(key: string | undefined): boolean }>();
  const growing = (base: readonly unknown[], edges: boolean): Growing => {
    const keys = madeKeys.get(base) ?? keysOf(base, edges, typenames);
    const added = new Set<string | undefined>();
    return { base, front: [], back: [], added, has: (key) => added.has(key) || keys.has(key) };
  };
  /**
   * The inserts by the object whose list they go into (`null`: the root's), and those found
   * another way (a feed's page, a place in the data), indexed once an application: an object
   * looks at the inserts that can go into its lists, in their order, not at every insert.
   */
  let insertIndex: { readonly byParent: Map<string | null, Inserted[]>; readonly other: Inserted[]; readonly order: Map<Inserted, number> } | undefined;
  const insertsAt = (own: string | undefined, path: string): readonly Inserted[] => {
    if (!insertIndex) {
      const index = (insertIndex = { byParent: new Map<string | null, Inserted[]>(), other: [] as Inserted[], order: new Map<Inserted, number>() });
      merged.inserts.forEach((inserted, at) => {
        index.order.set(inserted, at);
        if (inserted.feed !== undefined || inserted.place) index.other.push(inserted);
        else if (inserted.parent !== undefined) {
          const those = index.byParent.get(inserted.parent);
          if (those) those.push(inserted);
          else index.byParent.set(inserted.parent, [inserted]);
        }
      });
    }
    const index = insertIndex;
    const found = [index.other, (!path && index.byParent.get(null)) || [], (own !== undefined && index.byParent.get(own)) || []].filter((those) => those.length);
    if (found.length < 2) return found[0] ?? [];
    return found.flat().sort((a, b) => index.order.get(a)! - index.order.get(b)!);
  };
  /** The list the inserts made: once, after the pass. */
  const made = (list: Growing): readonly unknown[] => {
    if (!list.front.length && !list.back.length) return list.base;
    const next = [...list.front.slice().reverse(), ...list.base, ...list.back];
    insertCopies += next.length;
    madeKeys.set(next, list);
    return next;
  };

  /** Where each insert into a feed shows, looked up once per pass. */
  const targets = new Map<Inserted, FeedTarget | undefined>();
  /** The page of another feed this key is that each insert into a feed shows in too (see `mirrorPage`), once per pass. */
  const mirrors = new Map<Inserted, FeedTarget | undefined>();

  /** The list of this object a feed's target is, when it is one (see `FeedTarget`). */
  const listIn = (target: FeedTarget, object: Record<string, unknown>, own: string | undefined, path: string, trail: readonly (string | number)[] | undefined): string | undefined => {
    if ('page' in target) {
      if (path !== (target.within ?? '') || key === undefined || target.page !== key) return undefined;
      // A feed's page: the one list of its root, or for a nested feed the list it names in the entity.
      const lists = target.list !== undefined ? [target.list].filter((field) => field in object) : Object.keys(object).filter((field) => {
        const value = object[field];
        return Array.isArray(value) || (isObject(value) && (Array.isArray(value.edges) || Array.isArray(value.nodes)));
      });
      return lists.length === 1 ? lists[0] : undefined;
    }
    if ('place' in target) {
      // Page one of a nested feed whose parent has no key fields: the list at its place in the parent's query.
      if (key !== target.place.key || !trail || trail.length !== target.place.path.length || trail.some((step, index) => step !== target.place.path[index])) return undefined;
      return target.key;
    }
    // Page one of a nested feed: the list of its parent's object, where the parent's query shows it.
    if (!(target.parent === null ? !path : own !== undefined && own === target.parent)) return undefined;
    if (key !== undefined && target.except(key)) return undefined;
    return target.key;
  };

  /** Where each `remove: { from: feed }` hides its object: every page of the feed, looked up once per pass. */
  const scopedTargets = new Map<Scoped, FeedTarget[]>();

  /** The lists of this object a `remove: { from }` hides its object from: a feed's, or the list read from query data it names. */
  const removeFrom = (object: Record<string, unknown>, own: string | undefined, path: string, trail: readonly (string | number)[] | undefined): Record<string, unknown> => {
    let out = object;
    for (const scoped of merged.scoped) {
      let names: (string | undefined)[];
      const read = scoped.list;
      if (read) {
        // A list read from query data: found as an insert's is, by its parent (or its place) and the read's arguments.
        if (read.place) names = key === read.place.key && trail && sameTrail(trail, read.place.path) ? [read.key] : [];
        else names = (read.parent === null ? !path : own !== undefined && own === read.parent) ? namesOf(read, out, variables) : [];
      } else {
        let found = scopedTargets.get(scoped);
        if (!found) scopedTargets.set(scoped, (found = scopedTargetsOf(scoped.client!, scoped)));
        names = found.map((target) => listIn(target, out, own, path, trail));
      }
      for (const name of names) {
        if (name === undefined) continue;
        const list = out[name];
        const other = (item: unknown) => {
          const object = isObject(item) && isObject(item.node) ? item.node : item;
          return !isObject(object) || entityOf(object, typenames) !== scoped.entity;
        };
        let next: unknown;
        if (Array.isArray(list)) {
          const kept = list.filter(other);
          next = kept.length === list.length ? list : kept;
        } else if (isObject(list) && (Array.isArray(list.edges) || Array.isArray(list.nodes))) {
          // A connection: its edges and its nodes, whichever the query reads.
          let connection = list;
          for (const field of ['edges', 'nodes'] as const) {
            const items = connection[field];
            if (!Array.isArray(items)) continue;
            const kept = items.filter(other);
            if (kept.length !== items.length) connection = { ...connection, [field]: kept };
          }
          next = connection;
        } else continue;
        if (next === list) continue;
        used.push('removed', at(path, name), scoped.entity);
        if (out === object) out = { ...object };
        out[name] = next;
      }
    }
    return out;
  };

  /**
   * The lists of this object (or of the root, or of a feed's page) that inserts add to. `typed`
   * is the path with its members (see `visit`), under which the query's shapes are found.
   */
  const insertInto = (object: Record<string, unknown>, own: string | undefined, path: string, trail: readonly (string | number)[] | undefined, typed = path): Record<string, unknown> => {
    // The lists the inserts add to, by field: a list, or a connection's edges and nodes.
    const lists = new Map<string, { plain?: Growing; edges?: Growing; nodes?: Growing }>();
    for (const inserted of insertsAt(own, path)) {
      insertLooks++;
      let names: readonly string[];
      if (inserted.feed !== undefined) {
        if (!targets.has(inserted)) targets.set(inserted, feedTargetOf(inserted, pageOf(inserted)));
        const target = targets.get(inserted);
        if (!target) continue;
        let name = listIn(target, object, own, path, trail);
        if (name === undefined && key !== undefined) {
          // Page one of another feed that is the same list: the item shows there too.
          if (!mirrors.has(inserted)) mirrors.set(inserted, mirrorPage(inserted, target, key));
          const mirror = mirrors.get(inserted);
          if (mirror) name = listIn(mirror, object, own, path, trail);
        }
        if (name === undefined) continue;
        names = [name];
      } else if (inserted.place) {
        if (key !== inserted.place.key || !trail || !sameTrail(trail, inserted.place.path)) continue;
        names = [inserted.key!];
      } else if (inserted.parent === null ? !path : own !== undefined && own === inserted.parent) {
        // Every field of the object that is the list: one query may read it under two response keys.
        names = namesOf(inserted, object, variables);
      } else continue;
      for (const name of names) {
        const list = object[name];
        const where = at(path, name);
        const shaped = at(typed, name);
        let growth = lists.get(name);
        if (!growth) lists.set(name, (growth = {}));
        if (Array.isArray(list)) add(given, (growth.plain ??= growing(list, false)), where, inserted, false, undefined, shaped);
        else if (isObject(list) && (Array.isArray(list.edges) || Array.isArray(list.nodes))) {
          // A connection: its edges and its nodes, whichever the query reads, each gain the object.
          if (Array.isArray(list.edges)) add(given, (growth.edges ??= growing(list.edges, true)), at(where, 'edges'), inserted, true, list, at(shaped, 'edges'));
          if (Array.isArray(list.nodes)) add(given, (growth.nodes ??= growing(list.nodes, false)), at(where, 'nodes'), inserted, false, undefined, at(shaped, 'nodes'));
        }
      }
    }
    let out = object;
    for (const [name, growth] of lists) {
      const list = object[name];
      let next = list;
      if (growth.plain) next = made(growth.plain);
      else if (isObject(list)) {
        const edges = growth.edges && made(growth.edges);
        if (edges && edges !== list.edges) next = { ...(next as Record<string, unknown>), edges };
        const nodes = growth.nodes && made(growth.nodes);
        if (nodes && nodes !== list.nodes) next = { ...(next as Record<string, unknown>), nodes };
      }
      if (next === list) continue;
      if (out === object) out = { ...object };
      out[name] = next;
    }
    return out;
  };
  return { insertInto, removeFrom };
}

/** How many items of a list an insert computed the entity key of, to tell whether the list has its object. For tests. */
let insertKeys = 0;

export const insertKeysComputed = (): number => insertKeys;

/** For tests: the items copied into the lists inserts made, a count that must not grow with each insert's list. */
let insertCopies = 0;

export const insertItemsCopied = (): number => insertCopies;

/** For tests: the inserts looked at for the objects of query data, a count that must not grow with the inserts for each object. */
let insertLooks = 0;

export const insertsLookedAt = (): number => insertLooks;

/**
 * The entity keys of a list's items (an edge's node's where `edges`), by the list: what an insert
 * looks its object up in, instead of a scan of the list for each insert. A list is never changed
 * in place, so its keys are computed once and kept for as long as the list is, from one
 * application of the overlays to the next.
 */
const listKeys = new WeakMap<readonly unknown[], { typenames: ReadonlyMap<string, readonly string[]>; edges: boolean; keys: ReadonlySet<string | undefined> }>();

function keysOf(list: readonly unknown[], edges: boolean, typenames: ReadonlyMap<string, readonly string[]>): ReadonlySet<string | undefined> {
  const known = listKeys.get(list);
  if (known && known.typenames === typenames && known.edges === edges) return known.keys;
  const keys = new Set<string | undefined>();
  for (const item of list) {
    const value = edges && isObject(item) ? item.node : item;
    if (!isObject(value)) continue;
    insertKeys++;
    keys.add(entityOf(value, typenames));
  }
  listKeys.set(list, { typenames, edges, keys });
  return keys;
}
