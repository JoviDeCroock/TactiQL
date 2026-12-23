/**
 * The lists of `insert` and `remove`: an object a mutation or a subscription's event shows in a
 * list (a list read from query data, a feed, a list a definition handed out) or hides from lists
 * until those lists are asked again. The store of mutations (optimistic.ts) hands each overlay's
 * lists to this part, which `installLists()` (lists.ts) puts in the runtime's slot.
 */
import { gql, stringifyVariables, type Client } from '@urql/core';
import { isTemporaryKey, TEMPORARY_KEY } from './again.ts';
import { unguarded } from './guard.ts';
import { artifactOf, type OperationArtifact } from './index.ts';
import { now } from './ledger.ts';
import {
  ALIAS, asArray, byMember, coming, confirm, contains, entityKey, entityOf, fieldsNamed, isObject, keyOf, memberOf, memos, nameOfDocument,
  overlayFor, patched, rebuildTypenames, sameContext, storeOf, typenamesIn, update, valueAt, valueOf,
  type Alias, type Entity, type EntityFields, type EventLists, type FeedOrigin, type FeedTarget, type FieldNode, type Inserted, type ListAt,
  type Merged, type Overlay, type Request, type Scoped, type Shapes, type Store, type ValueNode,
} from './optimistic.ts';
import { because, currentReason, lastTag, skippedBy } from './reasons.ts';
import { feedOf, feedsShowing, pathTo, watch, type Asked, type FeedInfo, type GivenPage, type Place } from './views.ts';

declare const process: { env: { NODE_ENV?: string } };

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
 * The lists of one pass over a key's data: those of an object that inserts add to, and those a
 * `remove: { from }` hides its object from.
 */
function pass({ data, merged, typenames, shapes, used, key, variables, visit, at }: Pass) {
  /** The keys of the lists this application's inserts made, by list: those of the list each came from, and its objects'. */
  const madeKeys = new Map<readonly unknown[], { has(key: string | undefined): boolean }>();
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
  const growing = (base: readonly unknown[], edges: boolean): Growing => {
    const keys = madeKeys.get(base) ?? keysOf(base, edges, typenames);
    const added = new Set<string | undefined>();
    return { base, front: [], back: [], added, has: (key) => added.has(key) || keys.has(key) };
  };
  /** The first item of the list as the inserts so far made it that passes `test`. */
  const findIn = (list: Growing, test: (item: unknown) => boolean): unknown => {
    for (let index = list.front.length - 1; index >= 0; index--) if (test(list.front[index])) return list.front[index];
    return list.base.find(test) ?? list.back.find(test);
  };
  const lastOf = (list: Growing): unknown => (list.back.length ? list.back.at(-1) : list.base.length ? list.base.at(-1) : list.front[0]);
  const firstOf = (list: Growing): unknown => (list.front.length ? list.front.at(-1) : list.base.length ? list.base[0] : list.back[0]);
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
        if (Array.isArray(list)) add((growth.plain ??= growing(list, false)), where, inserted, false, undefined, shaped);
        else if (isObject(list) && (Array.isArray(list.edges) || Array.isArray(list.nodes))) {
          // A connection: its edges and its nodes, whichever the query reads, each gain the object.
          if (Array.isArray(list.edges)) add((growth.edges ??= growing(list.edges, true)), at(where, 'edges'), inserted, true, list, at(shaped, 'edges'));
          if (Array.isArray(list.nodes)) add((growth.nodes ??= growing(list.nodes, false)), at(where, 'nodes'), inserted, false, undefined, at(shaped, 'nodes'));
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

  /**
   * The inserted object put at the list's start or end: unless the list has it, or the value lacks
   * a field its items select. `path` is where the list is; `shaped` the same with its members, under
   * which the query's shapes are (`node|Project.todos.nodes.tags`, a feed's page asked by key).
   */
  const add = (list: Growing, path: string, inserted: Inserted, edges: boolean, connection?: Record<string, unknown>, shaped = path): void => {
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
  };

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
  return { insertInto, removeFrom };
}

/** The lists a call's `remove` and `insert` change: the objects it hides from every list, from one list, and those it shows. */
function overlayLists(store: Store, artifact: OperationArtifact, request: Request, seq: number): { removed: Map<string, Entity>; scoped: Scoped[]; inserts: Inserted[] } {
  holdKeys(store.client);
  const removed = new Map<string, Entity>();
  const scoped: Scoped[] = [];
  const remove = request.remove;
  // `remove: { from, value }`: the compiler wrote a feed as `{ feed, type, edge }`, a list read from query data as an
  // insert's (`{ parent, key, type, edge }`, `{ list, type, edge }`). Null where the page read none: nothing to hide.
  const from = isObject(remove) && 'from' in remove && 'value' in remove && !('__typename' in remove) ? remove.from : undefined;
  if (isObject(from) && !('feed' in from)) {
    const read = readListOf(store, from, artifact.entities);
    for (const item of read ? asArray((remove as Record<string, unknown>).value) : []) {
      const found = keyOf(item, artifact.entities);
      if (found) scoped.push({ seq, entity: found.key, typename: found.typename, keys: found.keys, list: read });
    }
  } else if (isObject(from)) {
    const shows = 'feed' in from ? feedOf(from.feed) : undefined;
    for (const item of shows?.keys.length ? asArray((remove as Record<string, unknown>).value) : []) {
      const found = keyOf(item, artifact.entities);
      if (found) scoped.push({ seq, entity: found.key, typename: found.typename, keys: found.keys, feed: from.feed, client: store.client, origin: originOf(shows!), pages: shows!.keys, owner: shows!.given?.owner });
    }
  } else if (from === undefined) {
    for (const item of asArray(remove)) {
      const found = keyOf(item, artifact.entities);
      if (found) removed.set(found.key, { typename: found.typename, keys: found.keys, fields: new Map() });
    }
  }
  const inserts: Inserted[] = [];
  const insert = request.insert;
  const into = insert?.into;
  const value = insert?.value;
  if (isObject(into) && isObject(value) && typeof into.type === 'string') {
    const at = insert!.at === 'end' ? 'end' : 'start';
    const found = keyOf(value, artifact.entities, into.type);
    const feed = 'feed' in into ? into.feed : undefined;
    // `into: timeline`, a list a definition handed out: where it shows now, found by identity.
    const listed = 'list' in into ? listPlaceOf(store, into.list) : undefined;
    const parent = feed !== undefined ? undefined
      : listed ? (listed.place.path.length ? keyOf(listed.parent, artifact.entities) : null)
      : into.parent === null ? null : keyOf(into.parent, artifact.entities);
    const shows = feed !== undefined ? feedOf(feed) : undefined;
    // Its object without key fields: the list at its place.
    const place = listed && parent === undefined ? listed.place : undefined;
    if (found && (feed !== undefined ? shows?.keys.length : parent !== undefined || place)) {
      // A list bounded by `first` that shows that many: the server's list does not have an item past its end.
      const bound = at === 'end' && feed === undefined && isObject(into.args) && typeof into.args.first === 'number' ? into.args.first : undefined;
      const server = listed ? listed.server : feed === undefined ? serverListOf(into) : {};
      const full = bound !== undefined && request.refetch === false && shownLength(store, { parent: parent === null ? null : parent?.key, place, key: listed ? listed.key : typeof into.key === 'string' ? into.key : undefined, variables: listed ? listed.variables : variablesOf(into), argumentValues: argumentValuesOf(into), ...server }) >= bound ? bound : undefined;
      inserts.push({
        seq,
        parent: parent === null ? null : parent?.key,
        parentType: parent ? { typename: parent.typename, keys: Object.keys(parent.keys) } : undefined,
        place,
        key: listed ? listed.key : typeof into.key === 'string' ? into.key : undefined,
        variables: listed ? listed.variables : variablesOf(into),
        argumentValues: argumentValuesOf(into),
        ...server,
        feed,
        client: store.client,
        origin: shows && originOf(shows),
        owner: shows?.given?.owner,
        edge: typeof into.edge === 'string' ? into.edge : undefined,
        ...(isObject(insert!.edge) ? { edgeFields: insert!.edge } : {}),
        type: into.type,
        value,
        entity: found.key,
        at,
        // Not where a page reads what the row changes and the client cannot write (the connection's count, its cursors).
        quiet: (at === 'end' && !!shows?.appends) || (request.refetch === false && full === undefined && !artifact.counted?.insert),
        appended: at === 'end' && !!shows?.appends,
        called: lastTag(store.client),
        ...(insert!.existing === true ? { existing: true as const } : {}),
        promised: request.refetch === false,
        full,
        ...(request.event ? { event: true as const } : {}),
        page: shows && insertPage(shows, at),
      });
    }
  }
  return { removed, scoped, inserts };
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

/**
 * The page of a feed an insert shows in, by its key: the first page, or with `at: 'end'`
 * the last one once every page of its list is loaded (while there are more, the end is not
 * on screen). Looked up when the overlay applies, so the item appears when the last page loads.
 */
function pageOf(inserted: Inserted): number | undefined {
  const feed = destinationOf(inserted.client, inserted.feed, inserted.origin);
  if (!feed) return inserted.at === nearEnd(!!inserted.origin?.backward) ? inserted.origin?.first : undefined;
  return insertPage(feed, inserted.at);
}

/** The end of a feed's list its page one holds: the start, or for a `{ previous }` feed (a chat opened at its newest message) the end. */
const nearEnd = (backward: boolean): 'start' | 'end' => (backward ? 'end' : 'start');

/**
 * The page an insert at `at` shows in, by its key: page one at the end of the list it holds
 * (at once: that end is loaded by definition), the last page loaded at the other end once
 * nothing is left to load there (`hasMore`, or a `{ previous }` feed's `hasPrevious`, false).
 * Where in the page it goes is `at`'s: its start or its end.
 */
function insertPage(feed: Pick<FeedInfo, 'keys' | 'hasMore' | 'backward'>, at: 'start' | 'end'): number | undefined {
  if (at === nearEnd(!!feed.backward)) return feed.keys[0];
  return feed.hasMore ? undefined : feed.keys.at(-1);
}

/**
 * The feed an insert names as its call site shows it now, when that is still the list it
 * showed when the mutation was called (the same first page); undefined once it shows another.
 */
function feedNow(inserted: Inserted): FeedInfo | undefined {
  const feed = feedOf(inserted.feed);
  return feed && (!inserted.origin || feed.keys[0] === inserted.origin.first) ? feed : undefined;
}

/**
 * The list a mutation was called for, as a feed shows it now: the feed it named while that
 * still shows the list, else another mounted feed that does (another reader of the same
 * arguments), the one with the most pages loaded. Undefined when none shows it.
 */
function destinationOf(client: Client, feed: unknown, origin: FeedOrigin | undefined): FeedInfo | undefined {
  const named = feedOf(feed);
  if (named && (!origin || named.keys[0] === origin.first)) return named;
  if (!origin) return undefined;
  let best: FeedInfo | undefined;
  for (const other of feedsShowing(client, origin.first)) if (!best || other.keys.length > best.keys.length) best = other;
  return best;
}

/** The list a feed shows, as an insert's destination: decided when the mutation is called. */
function originOf(feed: FeedInfo): FeedOrigin {
  return { first: feed.keys[0]!, backward: !!feed.backward, within: feed.within, list: feed.list, given: feed.given && givenTarget(feed.given) };
}

/** Page one handed over by a parent with key fields (or the root): its object as an entity key. */
function givenTarget(given: GivenPage): FeedOrigin['given'] {
  if (given.place) return { place: given.place, key: given.key, except: given.except };
  const owner = given.owner;
  const parent = given.parent === null ? null : owner && keyOf(given.parent, { [owner.typename]: { keys: owner.keys, fields: [] } }, owner.typename)?.key;
  return parent === undefined ? undefined : { parent, key: given.key, except: given.except };
}

/**
 * The list an insert into a feed goes to for a page of it. Page one of a nested feed is
 * its parent's data: the item goes into the list of the parent's object, where the
 * parent's query shows it, and not into the feed's own later pages (`except`).
 */
function feedTargetOf(inserted: Inserted, page: number | undefined): FeedTarget | undefined {
  if (page === undefined) return undefined;
  const feed = feedNow(inserted);
  // The call site shows another list now: the item stays where it was put, at the start of
  // the list the feed showed then (its parent's object, or its first page wherever it shows).
  const origin = feed ? originOf(feed) : inserted.origin;
  if (!origin) return undefined;
  if (origin.given && page === origin.first) return origin.given;
  return { page, within: origin.within, list: origin.list };
}

/**
 * Every list of a feed a `remove: { from: feed }` hides its object from: the pages of the
 * list the feed showed when the mutation was called (the pages it has loaded since, while it
 * still shows that list), page one of a nested feed in its parent's object.
 */
function scopedTargetsOf(client: Client, scoped: Scoped): FeedTarget[] {
  const { origin } = scoped;
  if (!origin) return [];
  const feed = destinationOf(client, scoped.feed, origin);
  const pages = feed ? feed.keys : scoped.pages ?? [];
  const out: FeedTarget[] = pages.map((page) => (origin.given && page === origin.first ? origin.given : { page, within: origin.within, list: origin.list }));
  // Another feed whose page one is the same list: the object leaves its pages too.
  if (!origin.given && !origin.within) {
    const store = storeOf(client);
    const mine = pageListOf(store, origin.first, origin.list);
    for (const other of mine ? otherFeeds(store, origin.first) : []) {
      const theirs = pageListOf(store, other.keys[0]!, other.list);
      if (theirs?.id === mine!.id) for (const page of other.keys) out.push({ page, within: undefined, list: other.list });
    }
  }
  return out;
}

/** The root feeds on screen other than the one whose page one is `first`. */
function otherFeeds(store: Store, first: number): FeedInfo[] {
  const out = new Set<FeedInfo>();
  for (const view of store.views) for (const [key] of view.shown()) if (key !== first) for (const feed of feedsShowing(store.client, key)) if (!feed.given && !feed.within) out.add(feed);
  return [...out];
}

/**
 * Page one of another feed that is the same list as the page an insert at its feed's near end goes into: the same
 * root field read with the same argument values (a feed whose tag is a prop beside one with the literal). The item
 * shows there too, at the same end. Undefined for any other key.
 */
function mirrorPage(inserted: Inserted, target: FeedTarget, key: number): FeedTarget | undefined {
  const backward = !!inserted.origin?.backward;
  if (!('page' in target) || target.page === key || target.within || inserted.at !== nearEnd(backward)) return undefined;
  const other = feedsShowing(inserted.client, key).find((feed) => !feed.given && !feed.within && !!feed.backward === backward);
  if (!other) return undefined;
  const store = storeOf(inserted.client);
  const mine = pageListOf(store, target.page, target.list);
  const theirs = mine && pageListOf(store, key, other.list);
  return theirs && theirs.id === mine!.id ? { page: key, within: undefined, list: theirs.name } : undefined;
}

/** A root feed's page: the response key of its list, its field, and the list as the server knows it (its field and argument values). */
function pageListOf(store: Store, key: number, list: string | undefined): { name: string; field: string; id: string } | undefined {
  let data: unknown;
  for (const view of store.views) for (const [shown, value] of view.shown()) if (shown === key) data = value;
  if (!isObject(data)) return undefined;
  const names = list !== undefined ? [list].filter((name) => name in data) : Object.keys(data).filter((name) => {
    const value = data[name];
    return Array.isArray(value) || (isObject(value) && (Array.isArray(value.edges) || Array.isArray(value.nodes)));
  });
  if (names.length !== 1) return undefined;
  const asked = store.variables.get(key);
  const field = asked?.document && fieldsOf(asked.document).get(names[0]!)?.[0];
  return field ? { name: names[0]!, field: field.name.value, id: `${field.name.value} ${valuesOf(field, asked!.variables, undefined)}` } : undefined;
}

/**
 * The page an insert into a feed refetches: the one it shows in, or the first while the
 * end is not loaded (the feed starts over from there).
 */
function refetchedPageOf(inserted: Inserted): number | undefined {
  return pageOf(inserted) ?? inserted.origin?.first;
}

/**
 * Whether the key is a page of a feed after the one an insert of the overlay has asked again
 * (a nested feed's page one through its parent's query). An item more in a page moves where it
 * ends, so the parameter of each page after it is known once that page is in: the feed asks
 * them then, one by one (`settle` in pages.ts), and a request with the old parameter would be
 * for a page nothing shows. The feed asks them whatever that page brings (see `owe`).
 */
function follows(overlay: Overlay, key: number): boolean {
  return overlay.inserts.some((inserted) => {
    if (inserted.quiet || inserted.feed === undefined) return false;
    const feed = destinationOf(inserted.client, inserted.feed, inserted.origin);
    const page = feed && refetchedPageOf(inserted);
    if (page === undefined) return false;
    const at = feed!.keys.indexOf(page);
    return at >= 0 && feed!.keys.indexOf(key) > at;
  });
}

/**
 * Whether the key is a page of a forward feed before the loaded last page an insert of the
 * overlay put its row at the end of: an item at the end moves none of their boundaries, so
 * they are not asked for it (as an append to a `{ previous }` feed asks none of its pages);
 * what else the result changed on them, it patches.
 */
function precedes(overlay: Overlay, key: number): boolean {
  return overlay.inserts.some((inserted) => {
    if (inserted.quiet || inserted.feed === undefined || inserted.at !== 'end' || inserted.origin?.backward) return false;
    const page = pageOf(inserted);
    const feed = page === undefined ? undefined : destinationOf(inserted.client, inserted.feed, inserted.origin);
    const index = feed ? feed.keys.indexOf(key) : -1;
    return index >= 0 && index < feed!.keys.indexOf(page!);
  });
}

/**
 * A successful insert into a feed tells each feed showing its list that the pages after the
 * one it asks again (see `follows`) are owed a request after that page's next answer to a
 * request sent after the call (`called`): one with the same members (the server put the row
 * elsewhere) would leave them as they were.
 */
function owe(overlay: Overlay): void {
  for (const inserted of overlay.inserts) {
    const page = inserted.quiet || inserted.feed === undefined ? undefined : refetchedPageOf(inserted);
    if (page === undefined) continue;
    const named = feedOf(inserted.feed);
    for (const feed of new Set([...(named ? [named] : []), ...feedsShowing(inserted.client, inserted.origin?.first ?? page)])) {
      if (feed.keys.indexOf(page) >= 0 && feed.keys.indexOf(page) < feed.keys.length - 1) feed.owe?.(page, inserted.called ?? 0);
    }
  }
}

/** Whether a query's variables are those the insert's list was read with (by name, or where a fragment reads it, by the field's arguments). */
function sameVariables(inserted: ListAt, asked: Asked | undefined): boolean {
  const variables = asked?.variables;
  if (inserted.argumentValues) {
    const fields = asked?.document && fieldsNamed(asked.document).get(inserted.key!);
    if (!fields) return true;
    return fields.some((field) => Object.entries(inserted.argumentValues!).every(([path, value]) => stringifyVariables(argumentAt(field, path, variables)) === value));
  }
  if (!inserted.variables || !variables) return true;
  return Object.entries(inserted.variables).every(([name, value]) => stringifyVariables(variables[name]) === value);
}

/**
 * The response keys of an object that show a list (see `ListAt.values`): the fields of its name the query's document
 * reads with the same argument values, whatever their aliases. Where the list has no values, or the query no document,
 * its response key with the same variables, as the code wrote it.
 */
function namesOf(list: ListAt, object: Record<string, unknown>, asked: Asked | undefined): string[] {
  const fields = list.values !== undefined && list.field !== undefined && asked?.document ? fieldsOf(asked.document) : undefined;
  if (!fields?.size) return list.key !== undefined && list.key in object && sameVariables(list, asked) ? [list.key] : [];
  // A key that is not the compiler's alias (`todos_filter: todos(…)`, written by hand) names its field by the node it has here.
  const named = list.key !== undefined && list.field === list.key ? fields.get(list.key)?.[0]?.name.value : undefined;
  const field = named ?? list.field;
  const out: string[] = [];
  for (const name of Object.keys(object)) {
    if (fields.get(name)?.some((node) => node.name.value === field && valuesOf(node, asked!.variables, list.defaults) === list.values)) out.push(name);
  }
  return out;
}

/** The values a field of a document has for its arguments with the query's variables, as one string (see `ListAt.values`). */
function valuesOf(field: FieldNode, variables: Readonly<Record<string, unknown>> | undefined, defaults: ListAt['defaults']): string {
  const args: Record<string, unknown> = {};
  for (const argument of field.arguments ?? []) args[argument.name.value] = valueOf(argument.value, variables);
  return argumentsKey(args, defaults);
}

const stripped = new WeakMap<object, Map<string, FieldNode[]>>();

/**
 * A query's fields by response key: from its document, or for one compiled without it (`persisted.stripDocuments`), from
 * the fields with arguments the compiler wrote beside it (`OperationArtifact.fields`).
 */
function fieldsOf(document: Asked['document'] & object): Map<string, FieldNode[]> {
  const found = fieldsNamed(document);
  if (found.size) return found;
  let fields = stripped.get(document);
  if (!fields) {
    const text = artifactOf(document)?.fields;
    stripped.set(document, (fields = text ? fieldsNamed(gql(`{ ${text} }`)) : found));
  }
  return fields;
}

/** Argument values as one string: as urql writes variables (keys sorted, undefined left out), with the defaults where one is absent. */
function argumentsKey(args: unknown, defaults: ListAt['defaults']): string {
  let out: unknown = isObject(args) ? args : {};
  // Shorter paths first: a default object of an argument, then the defaults of its fields.
  for (const path of Object.keys(defaults ?? {}).sort((a, b) => a.split('.').length - b.split('.').length)) out = filled(out, path.split('.'), defaults![path]);
  return stringifyVariables(out);
}

const filled = (value: unknown, steps: readonly string[], fallback: unknown): unknown => {
  if (!isObject(value) || Array.isArray(value)) return value;
  const [step, ...rest] = steps as [string, ...string[]];
  if (!rest.length) return value[step] === undefined ? { ...value, [step]: fallback } : value;
  const inner = value[step];
  const next = filled(inner, rest, fallback);
  return next === inner ? value : { ...value, [step]: next };
};

/** What a list read in `into` (or `remove: { from }`) is on the server: its field's name and argument values (see `ListAt.values`). */
function serverListOf(into: Record<string, unknown>): Pick<ListAt, 'field' | 'values' | 'defaults'> {
  if (typeof into.key !== 'string') return {};
  const field = ALIAS.exec(into.key)?.[1];
  const defaults = isObject(into.defaults) ? into.defaults : undefined;
  // Without `args` or `defaults` (compiled before they were written out, or a field read without arguments that has no
  // defaults): by its response key, as then. A compiled read without arguments has its field's name as its key, and a
  // read with them an alias, so the key alone is that list.
  if (!('args' in into) && defaults === undefined) return {};
  return { field: field ?? into.key, values: argumentsKey(into.args, defaults), ...(defaults ? { defaults } : {}) };
}

/** The value a field's arguments have at a path (`filter.status`), with the query's variables. */
function argumentAt(field: FieldNode, path: string, variables: Readonly<Record<string, unknown>> | undefined): unknown {
  const [name, ...rest] = path.split('.');
  const argument = field.arguments?.find((candidate) => candidate.name.value === name);
  let value: unknown = argument ? valueOf(argument.value, variables) : undefined;
  for (const step of rest) value = isObject(value) || Array.isArray(value) ? (value as Record<string, unknown>)[step] : undefined;
  return value;
}

/** Whether a key's data has the list an insert names. */
function hasList(store: Store, inserted: Inserted, key: number, data: unknown): boolean {
  let parent = inserted.parent;
  let name = inserted.key;
  if (inserted.feed !== undefined) {
    const target = feedTargetOf(inserted, refetchedPageOf(inserted));
    if (!target) return false;
    if ('page' in target) return target.page === key || mirrorPage(inserted, target, key) !== undefined;
    if (target.except(key)) return false;
    if ('place' in target) return target.place.key === key;
    parent = target.parent;
    name = target.key;
  } else if (inserted.place) return inserted.place.key === key;
  if (!isObject(data) || name === undefined) return false;
  // A feed's page one in its parent's object: by its response key. Any other list: as `namesOf` finds it.
  const has = inserted.feed !== undefined ? (object: Record<string, unknown>) => name! in object : (object: Record<string, unknown>) => namesOf(inserted, object, store.variables.get(key)).length > 0;
  if (parent === null) return has(data);
  const search = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(search);
    if (!isObject(value)) return false;
    if (entityOf(value, store.typenames) === parent && has(value)) return true;
    return Object.values(value).some(search);
  };
  return search(data);
}

/** The items of a list's value: a list, or a connection's nodes (its edges' or its own). */
function itemsOf(value: unknown): readonly unknown[] | undefined {
  if (Array.isArray(value)) return value;
  if (!isObject(value)) return undefined;
  if (Array.isArray(value.edges)) return value.edges.map((edge) => (isObject(edge) ? edge.node : edge));
  return Array.isArray(value.nodes) ? value.nodes : undefined;
}

/** The lists outside a feed (see `ListAt`) that a query key's data shows: each as its items. */
function listsIn(store: Store, list: ListAt, key: number, data: unknown): (readonly unknown[])[] {
  const name = list.key;
  if (name === undefined || !isObject(data)) return [];
  if (list.place) {
    if (list.place.key !== key) return [];
    let at: unknown = data;
    for (const step of list.place.path) at = isObject(at) || Array.isArray(at) ? (at as Record<string | number, unknown>)[step] : undefined;
    const items = isObject(at) ? itemsOf(at[name]) : undefined;
    return items ? [items] : [];
  }
  const asked = store.variables.get(key);
  const found: (readonly unknown[])[] = [];
  const collect = (object: Record<string, unknown>) => {
    for (const each of namesOf(list, object, asked)) {
      const items = itemsOf(object[each]);
      if (items) found.push(items);
    }
  };
  if (list.parent === null) {
    collect(data);
    return found;
  }
  const search = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(search);
    if (!isObject(value)) return;
    if (entityOf(value, store.typenames) === list.parent) collect(value);
    Object.values(value).forEach(search);
  };
  search(data);
  return found;
}

/** How many items the list shows at most on screen now (0 where it shows nowhere). */
function shownLength(store: Store, list: ListAt): number {
  let most = 0;
  for (const view of store.views) for (const [key, data] of view.shown()) for (const items of listsIn(store, list, key, data)) most = Math.max(most, items.length);
  return most;
}

const broken = new WeakSet<Inserted>();

/**
 * Development: the list's first answer from after a call that inserted with `refetch: false`
 * checks the developer's word, that the server's list has the object at `at`. Said once per
 * insert when it has it elsewhere, or not at all.
 */
function checkPromise(store: Store, overlay: Overlay, key: number, data: unknown): void {
  for (const inserted of overlay.inserts) {
    if (!inserted.promised || !inserted.quiet || broken.has(inserted)) continue;
    const lists = inserted.feed !== undefined ? feedListsIn(data) : listsIn(store, inserted, key, data);
    if (!lists.length) continue;
    const itemKey = (item: unknown) => (isObject(item) ? entityOf(item, store.typenames) : undefined);
    const holding = lists.find((items) => items.some((item) => itemKey(item) === inserted.entity));
    // A feed's page that does not hold it: another page may (or, at the end of a feed with more to load, none yet).
    if (!holding && inserted.feed !== undefined) continue;
    const index = holding ? holding.findIndex((item) => itemKey(item) === inserted.entity) : -1;
    const expected = inserted.at === 'start' ? 0 : holding ? holding.length - 1 : -1;
    if (holding && index === expected) continue;
    broken.add(inserted);
    // The list by its field (a feed's as its page's document has it), else its response key; left out where neither is known.
    const name = inserted.field ?? inserted.key ?? (inserted.feed !== undefined ? pageListOf(store, key, inserted.origin?.list)?.field : undefined);
    const list = `${inserted.type} list${name !== undefined ? ` ${name}` : ''}`;
    if (inserted.event) {
      console.warn(
        `tactiql: an event of ${overlay.name} inserted ${inserted.entity} at the ${inserted.at} of ${list}, ` +
          `and the server's list ${holding ? `has it at ${index} of ${holding.length}` : 'does not have it'}: the list shows the server's order now. ` +
          'Insert at the end the server adds to (a newest-last list: at: \'end\'), or into a list ordered as the events come.',
      );
      continue;
    }
    console.warn(
      `tactiql: ${overlay.name} inserted ${inserted.entity} at the ${inserted.at} of ${list} with refetch: false, ` +
        `and the server's list ${holding ? `has it at ${index} of ${holding.length}` : 'does not have it'}. With refetch: false the row stays where ` +
        'insert.at put it until the list is next asked: leave refetch: false out where the server may put it elsewhere (a filter, another order).',
    );
  }
}

/** A feed page's lists: each list or connection in its data, as its items. */
function feedListsIn(data: unknown): (readonly unknown[])[] {
  const found: (readonly unknown[])[] = [];
  const search = (value: unknown): void => {
    if (Array.isArray(value)) {
      found.push(value);
      return value.forEach(search);
    }
    if (!isObject(value)) return;
    const items = Array.isArray(value.edges) || Array.isArray(value.nodes) ? itemsOf(value) : undefined;
    if (items) found.push(items);
    Object.values(value).forEach(search);
  };
  search(data);
  return found;
}

/**
 * A feed shows a page it did not show when the overlays last changed (it loaded one, or
 * started over): the page an insert into it shows in may be another now (the last page
 * came in), which is known once the feed shows its new pages. Checked after the current
 * task; the views render again if it moved.
 */
function feedsMoved(store: Store, key: number): void {
  if (store.movingFeeds) return;
  const feeds = store.overlays.flatMap((overlay) => overlay.inserts).filter((inserted) => inserted.feed !== undefined);
  if (!feeds.length || feeds.every((inserted) => destinationOf(inserted.client, inserted.feed, inserted.origin)?.keys.includes(key))) return;
  store.movingFeeds = true;
  setTimeout(() => {
    store.movingFeeds = false;
    let moved = false;
    for (const inserted of store.overlays.flatMap((overlay) => overlay.inserts)) {
      if (inserted.feed === undefined) continue;
      const page = pageOf(inserted);
      if (page !== inserted.page) moved = true;
      inserted.page = page;
    }
    if (moved) update(store);
  }, 0);
}

/** The feed `insert.into` names, as `startPages()` handed it out: its page keys, first to last (see pages.ts). */
/** Whether a path in data is the one a place names. */
const sameTrail = (trail: readonly (string | number)[], path: readonly (string | number)[]) =>
  trail.length === path.length && trail.every((step, index) => step === path[index]);

/**
 * Where a list a definition handed out shows (`insert: { into: timeline }`, timeline =
 * `startQuery(timelineQuery, id)`), found by identity in what the mounted views show (as
 * received, or as last patched): the object it is a field of, its response key, the query
 * key and path to that object, and the values the field's argument variables have in that
 * query (a list read with other values is another list). Undefined when nothing shows it:
 * a fallback the code made (`?? []`), or a view that is gone.
 */
/**
 * The list `remove.from` names, as the compiler wrote it (see `insert.into`): where it shows,
 * found as an insert's is. Undefined where its parent has no key on screen or it shows nowhere.
 */
function readListOf(store: Store, from: Record<string, unknown>, entities: OperationArtifact['entities']): Scoped['list'] {
  const listed = 'list' in from ? listPlaceOf(store, from.list) : undefined;
  const parent = listed ? (listed.place.path.length ? keyOf(listed.parent, entities) : null) : from.parent === null ? null : keyOf(from.parent, entities);
  const place = listed && parent === undefined ? listed.place : undefined;
  if (parent === undefined && !place) return undefined;
  return {
    parent: parent === null ? null : parent?.key,
    parentType: parent ? { typename: parent.typename, keys: Object.keys(parent.keys) } : undefined,
    place,
    key: listed ? listed.key : typeof from.key === 'string' ? from.key : undefined,
    variables: listed ? listed.variables : variablesOf(from),
    argumentValues: argumentValuesOf(from),
    ...(listed ? listed.server : serverListOf(from)),
  };
}

function listPlaceOf(store: Store, list: unknown): { parent: unknown; key: string; place: Place; variables: Record<string, string> | undefined; server: Pick<ListAt, 'field' | 'values'> } | undefined {
  const target = unguarded(list);
  if (typeof target !== 'object' || target === null) return undefined;
  for (const view of store.views) {
    for (const [key, data] of view.shown()) {
      const patched = typeof data === 'object' && data !== null ? memos.get(data)?.value : undefined;
      const shown = [data, ...(patched !== undefined && patched !== data ? [patched] : [])];
      for (const each of shown) {
        const path = pathTo(each, target, []);
        const name = path?.at(-1);
        if (!path || typeof name !== 'string') continue;
        const at = path.slice(0, -1);
        const parent = at.reduce<unknown>((value, step) => (isObject(value) || Array.isArray(value) ? (value as Record<string, unknown>)[step] : undefined), each);
        const asked = store.variables.get(key);
        const names = new Set<string>();
        const collect = (node: ValueNode) => {
          if (node.kind === 'Variable' && node.name) names.add(node.name.value);
          for (const item of node.values ?? []) collect(item);
          for (const field of node.fields ?? []) collect(field.value);
        };
        const fields = asked?.document ? fieldsOf(asked.document).get(name) ?? [] : [];
        for (const field of fields) for (const argument of field.arguments ?? []) collect(argument.value);
        const variables = names.size ? Object.fromEntries([...names].map((variable) => [variable, stringifyVariables(asked?.variables?.[variable])])) : undefined;
        // What the list is on the server, from the field the query read it with.
        const server = fields[0] ? { field: fields[0].name.value, values: valuesOf(fields[0], asked?.variables, undefined) } : {};
        return { parent, key: name, place: { key, path: at }, variables, server };
      }
    }
  }
  return undefined;
}

/**
 * The variables the read in `insert.into` gave its arguments, as urql writes them: the
 * compiler passes the argument object the code computed (`args`) and, in `paths`, each
 * path into it paired with the variable the query sends for it.
 */
function variablesOf(into: Record<string, unknown>): Record<string, string> | undefined {
  const { args, paths } = into;
  if (!Array.isArray(paths) || !paths.length) return undefined;
  const out: Record<string, string> = {};
  for (let index = 0; index + 1 < paths.length; index += 2) {
    let value: unknown = args;
    for (const step of String(paths[index]).split('.')) value = isObject(value) || Array.isArray(value) ? (value as Record<string, unknown>)[step] : undefined;
    out[String(paths[index + 1])] = stringifyVariables(value);
  }
  return out;
}

/**
 * The values the read in `insert.into` gave the field's arguments where a fragment reads
 * the list: `fields` lists the paths into the argument object (`args`) the compiler found
 * variables at.
 */
function argumentValuesOf(into: Record<string, unknown>): Record<string, string> | undefined {
  const { args, fields } = into;
  if (!Array.isArray(fields) || !fields.length) return undefined;
  const out: Record<string, string> = {};
  for (const path of fields) {
    let value: unknown = args;
    for (const step of String(path).split('.')) value = isObject(value) || Array.isArray(value) ? (value as Record<string, unknown>)[step] : undefined;
    out[String(path)] = stringifyVariables(value);
  }
  return out;
}

/** The request log's words for a page of a `{ previous }` feed an item was appended to (see `Inserted.quiet`). */
const APPENDED = "appended at the end of a { previous } feed";

/** Whether the key is a page of a feed a quiet insert of the overlay went into (see `Inserted.quiet`). */
function appendedTo(overlay: Overlay, key: number): boolean {
  return quietRule(overlay, key) !== undefined;
}

/** The request log's words for a page of a feed a quiet insert went into (see `Inserted.quiet`), or undefined. */
function quietRule(overlay: Overlay, key: number): string | undefined {
  const inserted = overlay.inserts.find((each) => each.quiet && !!destinationOf(each.client, each.feed, each.origin)?.keys.includes(key));
  if (!inserted) return undefined;
  return inserted.event ? eventRule(inserted.at) : inserted.promised ? promisedRule(inserted.at) : APPENDED;
}

/** The request log's words for a list an event of a subscription went into, as `tactiql print` says them. */
const eventRule = (at: 'start' | 'end') => `an event's row: it is at the ${at} until the list is next asked`;

/** The request log's words for a list a call inserted into with `refetch: false`, as `tactiql print` says them. */
const promisedRule = (at: 'start' | 'end') => `you said refetch: false; the row is at the ${at} until the list is next asked`;

const identities = new WeakMap<object, number>();

let identity = 0;

const idOf = (value: unknown) => {
  if (!isObject(value) && !Array.isArray(value)) return JSON.stringify(value ?? null);
  let id = identities.get(value as object);
  if (id === undefined) identities.set(value as object, (id = ++identity));
  return `#${id}`;
};

/** Which list an event's insert names: its feed, or its parent's key (by key fields), field and arguments. */
function listIdOf(into: Record<string, unknown>, fields: EntityFields | undefined): string {
  if ('feed' in into) return `feed ${idOf(into.feed)}`;
  if ('list' in into) return `list ${idOf(into.list)}`;
  const parent = into.parent === null ? 'root' : keyOf(into.parent, fields)?.key ?? idOf(into.parent);
  return `${parent} ${String(into.key)} ${JSON.stringify(into.args ?? null)}`;
}

/** The event's object of the list's type: what the field returns, or a field of it (a payload's), as a mutation's result takes an insert's place. */
function eventObject(root: unknown, type: string, fields: EntityFields | undefined): Record<string, unknown> | undefined {
  const candidates = isObject(root) ? [root, ...Object.values(root).filter(isObject)] : [];
  const keyed = candidates.filter((candidate) => keyOf(candidate, fields, type) !== undefined);
  // Of the list's type where it says so (a payload's `reply` beside its `thread`); a member of an interface or union otherwise.
  return keyed.find((candidate) => candidate.__typename === type) ?? keyed[0];
}

/**
 * `insert` of a subscription: each event's object shows in the list at `at`, once (a row the
 * list has, the one a mutation of this page inserted too, is not added again), and nothing is
 * asked. The events of one stream into one list join one overlay, held on the list until a
 * request sent after the latest event answers for it; under `<Later>`, on a query whose parts
 * are still coming, until the part shows the list. A list bounded by `first` that shows all of
 * it gets nothing at its end: the server's list would not have the row either.
 */
function eventInsert(store: Store, artifact: OperationArtifact, root: unknown, data: unknown, lists: EventLists, context: string): void {
  const into = lists.insert!.into;
  if (!isObject(into) || typeof into.type !== 'string') return;
  const object = eventObject(root, into.type, artifact.entities);
  if (!object) return;
  const at = lists.insert!.at === 'end' ? 'end' : 'start';
  const fresh = overlayFor(store, artifact, { insert: { into, value: object, at }, refetch: false, event: true, context });
  const inserted = fresh.inserts[0];
  if (!inserted) return;
  if (inserted.full !== undefined) {
    if (process.env.NODE_ENV !== 'production' && !lists.full) {
      lists.full = true;
      console.warn(
        `tactiql: an event of ${artifact.name} goes at the end of a ${inserted.type} list bounded by first: ${inserted.full}, which shows all of it, ` +
          'so it is not shown: the server\'s list would not have it either. A list that grows as events come is a feed: startPages() with { previous }, read from its end.',
      );
    }
    return;
  }
  const id = listIdOf(into, artifact.entities);
  const held = lists.overlays.get(id) as Overlay | undefined;
  if (held && store.overlays.includes(held)) {
    if (!held.inserts.some((each) => each.entity === inserted.entity)) held.inserts.push(inserted);
    // Only data from a request sent after the latest event lets the list go.
    held.settled = store.clock;
    held.wrote = now(store.client);
    patched(store, [inserted.type]);
    for (const view of store.views) {
      for (const [key, shown] of view.shown()) {
        if (!hasList(store, inserted, key, shown) || !sameContext(store, held, key)) continue;
        held.held.add(key);
        held.lists.add(key);
      }
    }
    for (const key of coming(store, [inserted.type])) {
      if (!sameContext(store, held, key)) continue;
      held.held.add(key);
      held.lists.add(key);
    }
    rebuildTypenames(store);
    update(store);
    return;
  }
  confirm(store, fresh, artifact, root, data, false);
  if (store.overlays.includes(fresh)) lists.overlays.set(id, fresh);
}

/**
 * `remove` of a subscription: `true` takes the event's object (or the keyed object of its
 * payload) out of every list, a typename the object of that type the event's ID names, and
 * `{ from: feed }` takes it out of that feed only. Nothing is asked.
 */
function eventRemove(store: Store, artifact: OperationArtifact, root: unknown, data: unknown, remove: unknown, context: string): void {
  let request: unknown;
  if (remove === true) request = [root, ...(isObject(root) ? Object.values(root) : [])].find((candidate) => isObject(candidate) && keyOf(candidate, artifact.entities));
  else if (typeof remove === 'string') {
    const keys = artifact.entities?.[remove]?.keys;
    if (keys?.length === 1 && (typeof root === 'string' || typeof root === 'number')) request = { __typename: remove, [keys[0]!]: root };
  } else if (isObject(remove) && 'from' in remove) {
    const value = [root, ...(isObject(root) ? Object.values(root) : [])].find((candidate) => isObject(candidate) && keyOf(candidate, artifact.entities));
    if (value) request = { from: remove.from, value };
  }
  if (request === undefined) return;
  const overlay = overlayFor(store, artifact, { remove: request, refetch: false, event: true, context });
  confirm(store, overlay, artifact, root, data, false);
}

/**
 * A `remove` (from every list) whose result has none of the types it removes (`deleteTodo`
 * answers `true`): the cache's rule is not asked, and so says nothing. The queries on screen
 * that can hold a type it removes, but hold none of the objects it removes, are not asked for
 * it; the request log says so (`it holds no Todo the call removes`), as `tactiql print` says
 * they are asked when they do. Where the result has one, the cache's rule decides and says.
 */
function leftByRemove(store: Store, overlay: Overlay, data: unknown, shown: ReadonlyMap<number, unknown>): void {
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
function carries(inserted: Inserted, value: unknown, fields: EntityFields | undefined): boolean {
  const typename = typeof inserted.value.__typename === 'string' ? inserted.value.__typename : inserted.type;
  const candidates = isObject(value) ? [value, ...Object.values(value).filter(isObject)] : [];
  const candidate = candidates.find((each) => keyOf(each, fields)?.typename === typename);
  return !!candidate && Object.keys(inserted.value).every((name) => name in candidate);
}

/** Whether the result has null at every place the artifact says an insert's object is (see `OperationArtifact.inserted`). */
function insertsNothing(artifact: OperationArtifact, type: string, data: unknown): boolean {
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
function reconciled(inserted: Inserted, value: unknown, fields: EntityFields | undefined, kept?: boolean): Inserted {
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
function follow(store: Store, owner: Overlay, inserted: Inserted, to: Inserted, fields: EntityFields | undefined): void {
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

/**
 * By client: each temporary key an insert's answer replaced, with the server's value of that key field, for the latest
 * `SERVER_KEYS` inserts: a row read before the answer (a closure, a component's state) names the object by its
 * temporary key later. A string cannot be held weakly, so how long one may is a number: a long-lived screen that inserts
 * keeps no more.
 */
const serverKeys = new WeakMap<Client, Map<string, unknown>>();
const SERVER_KEYS = 256;

const serverKeysOf = (client: Client): Map<string, unknown> => serverKeys.get(client) ?? serverKeys.set(client, new Map()).get(client)!;

/** How many temporary keys a client sends as the server's (see `serverKeys`). For tests. */
export const serverKeyCount = (client: Client): number => serverKeys.get(client)?.size ?? 0;

/** A copy of `value` with each string `keys` has replaced by its value there, through arrays and plain objects (not a `File`). */
function swapped(value: unknown, keys: ReadonlyMap<string, unknown>): unknown {
  if (typeof value === 'string') return keys.has(value) ? keys.get(value) : value;
  if (!Array.isArray(value) && !(isObject(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value)))) return value;
  const out: Record<string, unknown> = Array.isArray(value) ? [...value] as never : { ...value };
  for (const name in out) out[name] = swapped(out[name], keys);
  return out;
}

const holding = new WeakSet<Client>();

/**
 * The client's `mutation` from its first mutation on, in an app that loaded this part (calls.ts), or its first `insert`
 * or `remove`: a mutation tactiql's executor calls (`tactiqlMutation` in its context) whose variables hold a temporary
 * key goes through `held`. A key kept across a reload (`localStorage`, a URL) reaches the check on a fresh client too.
 * The executor calls it before the mutation's own overlay starts: a mutation never waits on its own insert. Wrapped here,
 * in the part an app with inserts loads, as the store wraps the client's other methods: an app without them ships none of it.
 */
function holdKeys(client: Client): void {
  if (holding.has(client)) return;
  holding.add(client);
  const mutation = client.mutation;
  client.mutation = ((query: Parameters<Client['mutation']>[0], variables: Record<string, unknown>, context?: Record<string, unknown>) =>
    (context?.tactiqlMutation && held(client, (sent) => mutation.call(client, query, sent, context), variables, nameOfDocument(query as never) ?? 'A mutation')) ||
    mutation.call(client, query, variables, context)) as Client['mutation'];
}

/**
 * Sends a mutation (`send`, `name` its operation) whose variables hold a temporary key (`temporaryId()`, at any depth)
 * with the server's key in its place: at once where the insert that made it was answered, else once every such insert
 * is answered. Where one failed, or its answer has no object to take the key from, nothing is sent: what it returns
 * answers with an error that says why, and the call fails as when the server refuses it. Undefined where the variables
 * hold no temporary key: the caller sends them. A temporary key no insert has is sent as it is (development says so).
 *
 * The wait is on the overlays (`watch`, as `startQuery(todo)` of a row an insert shows waits): it ends with the inserts'
 * answers, whatever happens to the component that called. Several waiting on one insert are sent in the order they were called.
 */
function held<T>(client: Client, send: (variables: Record<string, unknown>) => T, variables: Record<string, unknown>, name: string): T | undefined {
  const keys: string[] = (JSON.stringify(variables).match(new RegExp(`"${TEMPORARY_KEY}\\d+"`, 'g')) ?? []).map((key) => JSON.parse(key));
  if (!keys.length) return undefined;
  const store = storeOf(client);
  const known = serverKeysOf(client);
  const waiting = keys.flatMap((key) => {
    const running = known.has(key) ? [] : store.overlays.flatMap((overlay) => {
      const inserted = !overlay.confirmed && overlay.inserts.find((each) => each.entity.includes(JSON.stringify(key)));
      return inserted ? [{ key, overlay, type: inserted.type }] : [];
    });
    if (process.env.NODE_ENV !== 'production' && !known.has(key) && !running.length) {
      console.warn(`tactiql: ${name} is sent with ${key}, a key from temporaryId() of no insert that runs or was answered: the server has no object with that key.`);
    }
    return running;
  });
  const go = () => send(swapped(variables, known) as Record<string, unknown>);
  if (!waiting.length) return go();
  const why = currentReason();
  const wait = new Promise<Error | undefined>((resolve) => {
    const stop = watch(client, {
      shown: () => [],
      loading: () => false,
      reexecute: () => false,
      changed() {
        if (waiting.some(({ overlay }) => !overlay.confirmed && store.overlays.includes(overlay))) return;
        stop();
        const lost = waiting.find(({ key }) => !known.has(key));
        resolve(lost && new Error(
          `tactiql: ${name} was not sent: ${lost.key} is the key of the row ${lost.overlay.name} inserts, which ` +
            (lost.overlay.confirmed ? `answered with no ${lost.type} to take the server's key from.` : 'failed.'),
        ));
      },
    });
  });
  // What the mutation executor listens to: the error, or the result of the mutation sent once the keys are in.
  return { subscribe: (next: (result: unknown) => void) => void wait.then((error) => (error ? next({ error }) : (because(why!, go) as { subscribe(next: unknown): void }).subscribe(next))) } as T;
}

/** What the store of mutations asks of the lists (see `installLists`). */
export const lists = {
  pass,
  overlay: overlayLists,
  hasList,
  follows,
  precedes,
  owe,
  checkPromise,
  feedsMoved,
  pageOf,
  appendedTo,
  quietRule,
  eventInsert,
  eventRemove,
  leftByRemove,
  carries,
  insertsNothing,
  reconciled,
  follow,
  holdKeys,
};
export type Lists = typeof lists;
