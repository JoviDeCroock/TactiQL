/**
 * What is asked again after a mutation, with urql's document cache. The cache asks every
 * query of a type in the result again; tactiql lets through only those the result cannot have
 * patched, decided from the result itself and two lists the compiler writes per query
 * (`open`, `reads`: see refetch-rule.ts in the compiler):
 *
 * - a type of a keyed object in the result has an open place in the query (a list of it, a
 *   link to it from an object the query's arguments do not name, a root field that takes its
 *   key and other arguments): `list of Ticket`, `link to Ticket`, `ticket(status:) may stop matching`;
 * - the query holds an object of the result (same type and key) and reads a field of it the
 *   result's object does not carry, or one the patch never writes (arguments, a list of
 *   objects, an object without key fields): `reads Ticket.timeline`;
 * - the result moves a link the query follows on such an object (or sets it to null) to an
 *   object it carries less of than the query reads there, or to an object of another type
 *   (a union member that changes), at any depth: `Ticket.assignee changed`;
 * - the result holds an object without key fields of a type the query can contain (the patch
 *   writes nothing of it): `Stats has no key fields`.
 *
 * An open place of a type the result only names by key says so: `link to Member (Member only
 * named by the result)`, the requests a stricter rule would save. A link place is not asked
 * for objects the result only names that the query already holds (`heldAlready`).
 *
 * Otherwise the patch already shows what a request would bring: the query is not asked
 * (`patched`, or `holds none of its objects` for a query anchored on another object). An
 * object reached through a nested link that carries only its key fields identifies the
 * target. A mutation returning the object itself, through a list or an unkeyed payload,
 * can change it.
 *
 * Anything this cannot tell (a view without the lists, a type the lists do not name) asks,
 * as before: the old rule is always the safe answer.
 */

/** A query's lists, as its artifact carries them. */
export interface Places {
  /** The query's name: the words of the development check of its `stableUnder` (see `checkStable` in optimistic.ts). */
  readonly name?: string | undefined;
  readonly open?: readonly string[] | undefined;
  readonly reads?: Readonly<Record<string, readonly string[]>> | undefined;
  /** A feed's pages, or a query with `stableUnder`: the arguments down to its list (see `stays`). */
  readonly pagedBy?: readonly string[] | undefined;
  /**
   * A query's `stableUnder`, as its definition writes it (`startQuery({ stableUnder })`,
   * `defineQuery(fn, { stableUnder })`): the fields of its list's items that do not move one.
   * A feed's comes with its pages instead (`FeedOf`).
   */
  readonly stableUnder?: readonly string[] | undefined;
  /**
   * What the query selects under its nullable links, by path (the artifact's `nullable`): where
   * it has `null`, the patch builds the result's object to it (see `apply` in optimistic.ts).
   */
  readonly nullable?: Readonly<Record<string, unknown>> | undefined;
}

/** A feed's pages, decided each: what every loaded page shows, and the fields its author says do not move an item (`stableUnder`). */
export interface FeedOf {
  readonly stableUnder: readonly string[] | undefined;
  readonly pages: readonly unknown[];
  /** A query's list (its `Places.stableUnder`), not a feed's pages: the rule's words say `the list`. */
  readonly list?: true | undefined;
}

/** A query's own `stableUnder` as a feed of one page, its data (see `stays`); undefined without one. */
const ownList = (places: Places, data: unknown): FeedOf | undefined =>
  places.stableUnder ? { stableUnder: places.stableUnder, pages: [data], list: true } : undefined;

/** A keyed object of the result, with the fields the patch writes (see `collectResult` in optimistic.ts). */
export interface ResultObject {
  readonly typename: string;
  readonly keys: Readonly<Record<string, unknown>>;
  readonly fields: ReadonlyMap<string, unknown>;
}

/** Whether a query is asked again, and why: the words of the request log's `cause.rule`. */
export interface Verdict {
  readonly ask: boolean;
  readonly rule: string;
  /**
   * Left alone by a query's `stableUnder` (see `stays`): per item type, the fields it names that
   * the result changed of items the list holds. The development check looks at the list's next
   * answer for them (see `checkStable` in optimistic.ts).
   */
  readonly stable?: ReadonlyMap<string, readonly string[]> | undefined;
}

/** What the decision reads of the result. */
export interface Result {
  /** Its keyed objects, by entity key. */
  readonly objects: ReadonlyMap<string, ResultObject>;
  /** First entity keys on each path through the mutation's payload fields and lists. */
  readonly direct: ReadonlySet<string>;
  /** Its types without key fields (a payload wrapper, a connection). */
  readonly unkeyed: ReadonlySet<string>;
  /** The entity key a field value of a result object points at, if it is a link. */
  readonly refOf: (value: unknown) => string | undefined;
  /** The entity key of an object of query data, by the result's key fields. */
  readonly keyOf: (object: Record<string, unknown>) => string | undefined;
}

/**
 * Whether a keyed object of a result counts as returned. In this version every one does,
 * nested ones too (`setStatus { assignee { id } }` returns a Member): the one predicate to
 * change if links stop counting (`tactiql print <mutation>` notes the queries that would).
 */
export const countsAsReturned = (_object: ResultObject): boolean => true;

/** The result carries nothing of the object but its key fields. */
const keyOnly = (object: ResultObject): boolean => object.fields.size === 0;

/**
 * The object only says where a field links: the result carries nothing of it but its key,
 * and reaches it through a nested link. One the mutation returns directly (through a list
 * or an unkeyed payload) with only its key can have changed (`Result.direct`).
 */
const onlyLinked = (result: Result, key: string, object: ResultObject): boolean => keyOnly(object) && !result.direct.has(key);

/**
 * Whether the result only names objects of a type: each carries nothing but its key fields
 * and is reached through a nested link (`setStatus { assignee { id } }`). A query asked for
 * that alone says so in its rule (`link to Member (Member only named by the result)`): the
 * requests a rule where such links do not count as returned would save (`countsAsReturned`),
 * counted in the request log.
 */
const onlyNamed = (result: Result, type: string): boolean =>
  [...result.objects].every(([key, object]) => object.typename !== type || onlyLinked(result, key, object));

/**
 * Whether a link the result names an object by (`reply { author { id } }`) moves no link of the
 * query: the query's places of the type are links only (not a list, which an object can enter,
 * nor a root field that can stop matching), and every object of the type the result names is
 * one the query already holds (a feed: in a loaded page). The result then says nothing of the
 * type the query does not show: the author it names is one the query has, with what it reads of
 * it. Another object (one the query does not hold) can be what one of its links now points at,
 * and the query is asked, as before.
 */
function heldAlready(result: Result, places: Places, type: string, shown: readonly unknown[]): boolean {
  const own = (places.open ?? []).filter((entry) => entry.startsWith(`[${type}]`) || entry === type || entry.startsWith(`${type} `));
  if (own.some((entry) => entry !== type && !entry.startsWith(`${type} from `))) return false;
  const named = [...result.objects].filter(([, object]) => object.typename === type).map(([key]) => key);
  const held = new Set<string>();
  for (const data of shown) {
    findIn(data, (object) => {
      const key = object.__typename === type ? result.keyOf(object) : undefined;
      if (key !== undefined) held.add(key);
      return false;
    });
  }
  return named.length > 0 && named.every((key) => held.has(key));
}

/** An entry of `reads` the patch never writes: a field with arguments, a list of objects, an object without key fields. */
const unpatched = (entry: string): boolean => /[)\]}]$/.test(entry);
const fieldOf = (entry: string): string => /^[_A-Za-z][_0-9A-Za-z]*/.exec(entry)?.[0] ?? entry;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether the data shows an error of the type, which `typenames` leaves out where it is a union's member (see the compiler's `typenames`). */
export const showsError = (data: unknown, type: string): boolean => type.endsWith('Error') && !!findIn(data, (object) => object.__typename === type);

/** Whether a view's artifact carries the lists: one compiled before them is asked as before. */
export const hasPlaces = (places: Places | undefined): boolean => !!places && (places.open !== undefined || places.reads !== undefined);

/** Whether the result has an object the rule can go by: without one, every query of its types is asked, as before. */
export const decidable = (result: Result): boolean => [...result.objects.values()].some(countsAsReturned);

/**
 * Whether a mounted query is asked again after the result: `data` is what it shows (the
 * response as it came, before any patch), `typenames` its artifact's.
 */
export function decide(result: Result, given: Places, typenames: readonly string[] | undefined, data: unknown, feed: FeedOf | undefined = ownList(given, data)): Verdict {
  for (const type of result.unkeyed) if (typenames?.includes(type) || showsError(data, type)) return { ask: true, rule: `${type} has no key fields` };
  const stayed = feed ? stays(result, given, feed) : { places: given, stable: new Map<string, readonly string[]>() };
  if (typeof stayed === 'string') return { ask: true, rule: stayed };
  const verdict = decided(result, stayed.places, data, feed);
  return feed?.list && stayed.stable.size && !verdict.ask ? { ...verdict, stable: stayed.stable } : verdict;
}

function decided(result: Result, places: Places, data: unknown, feed: FeedOf | undefined): Verdict {
  const open = openPlaces(places);
  const returned = [...result.objects.values()].filter(countsAsReturned);
  // An open place of a type the result only names (each of its objects carries only its key):
  // asked, with words that say so, when nothing else asks (see `onlyNamed`); not where the
  // place is a link and the query already holds every object of the type the result names
  // (see `heldAlready`).
  let named: Verdict | undefined;
  let kept: string | undefined;
  for (const object of returned) {
    const rule = open.get(object.typename);
    if (!rule) continue;
    if (!onlyNamed(result, object.typename)) return { ask: true, rule };
    if (named || object.typename === kept) continue;
    if (heldAlready(result, places, object.typename, feed ? feed.pages : [data])) kept ??= object.typename;
    else named = { ask: true, rule: `${rule} (${object.typename} only named by the result)` };
  }
  let held = 0;
  let verdict: Verdict | undefined;
  const members = membersIn(places.nullable);
  // `path`: where the value is, as the query's shapes name it (by member below an interface or union).
  const visit = (value: unknown, depth: number, path: string): void => {
    if (verdict || depth > 64) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1, path);
      return;
    }
    if (!isObject(value)) return;
    const here = members.has(path) && typeof value.__typename === 'string' ? `${path}|${value.__typename}` : path;
    const key = result.keyOf(value);
    const object = key === undefined ? undefined : result.objects.get(key);
    if (key !== undefined && object && countsAsReturned(object) && (object.fields.size > 0 || result.direct.has(key))) {
      held++;
      const rule = check(result, object, value, places, 0, here);
      if (rule) verdict = { ask: true, rule };
      if (verdict) return;
    }
    for (const [name, child] of Object.entries(value)) if (name !== '__typename') visit(child, depth + 1, at(here, name));
  };
  visit(data, 0, '');
  return verdict ?? named ?? { ask: false, rule: held ? 'patched' : kept ? `holds the ${kept} the result names` : 'holds none of its objects' };
}

/**
 * Graphcache's ask (see `ruled` in optimistic.ts). A normalized cache writes what the result
 * carries of an object into every query that holds it, and keeps the old value of each field it
 * does not carry. A query that holds an object of the result (as `decide` counts one), wherever
 * (a list's item too), and shows a field of it the result does not carry, or one the patch never
 * writes, is asked again: the rule's words as `tactiql print` has them (`reads Todo.text`,
 * `reads Todo.comments[]`, `reads Todo.assignee` for a link, `reads Todo.address{}` for an object
 * without keys, `reads Todo.timeline(…)`), or undefined. `data` is what the query
 * shows. A link the result moves the cache follows itself: it asks a query whose new object
 * lacks a field the query reads.
 */
export function heldStale(result: Result, data: unknown, places?: Places): string | undefined {
  let words: string | undefined;
  // An object of a type the query holds by key (`reads` names each): a link, not an object without keys.
  const keyed = (shown: Record<string, unknown>) => typeof shown.__typename === 'string' && (result.keyOf(shown) !== undefined || !!places?.reads?.[shown.__typename]);
  findIn(data, (value) => {
    const key = result.keyOf(value);
    const object = key === undefined ? undefined : result.objects.get(key);
    if (key === undefined || !object || !countsAsReturned(object) || (object.fields.size === 0 && !result.direct.has(key))) return false;
    for (const [name, shown] of Object.entries(value)) {
      if (name === '__typename' || Object.hasOwn(object.keys, name)) continue;
      // Carried: the patch writes it. A list of objects with keys never is (`collectResult` keeps
      // no list of them), carried or not: asked, as print asks it (`carriedWhole`).
      if (object.fields.has(name)) continue;
      // Not carried, whatever it is (a link to an object with keys, a list of them too): asked.
      // The mutation may have changed it, and the cache writes only what the result carries.
      // The compiler aliases a field read with arguments (`timeline_63f06fd0`).
      const field = fieldOfKey(name);
      // In print's words: `timeline(…)` (print names the arguments), `comments[]`, `address{}`, `author` (a link).
      const entry = field !== name ? `${field}(…)` : Array.isArray(shown) && shown.some((item) => isObject(item) || Array.isArray(item)) ? `${name}[]` : isObject(shown) && !keyed(shown) ? `${name}{}` : name;
      words = `reads ${object.typename}.${entry}`;
      return true;
    }
    return false;
  });
  return words;
}

/**
 * Graphcache's ask for an open place it does not follow (see `ruled` in optimistic.ts). A
 * normalized cache reads a query again for what the result wrote of objects the query holds; a
 * link that is null, or a list that is empty, holds none, so nothing the result writes reaches
 * it: `activeOrder` stays null after `addItemToOrder` made the order (urql's document cache asks
 * such a query by the result's types, see `decide`). A query is asked, in the rule's words (`link
 * to Order from Customer`), when an open place of a type of the result is empty where the query
 * shows it: a link the artifact names by the type of the object it is on and its response key
 * (`Order from Customer.activeOrder`) that is null on such an object, a list of a keyed object's
 * field (`[Order] Customer.orders`) that holds no object. The query can hold an object of the
 * type elsewhere (`lastOrder`, past `orders`): nothing the result writes reaches the empty place.
 * (Graphcache asks a query itself when the object is new to it and it lets go of the others of the
 * type: the caller leaves alone a query it saw the cache send after the result, see `ruled`.)
 * A list the artifact does not pin to a field (`[Order]`: the root's, one with arguments) and a
 * link of an artifact compiled before the response keys (`Order from Customer`) are found by the
 * type alone, as before: the query is asked when it shows no object of the type anywhere. A place
 * the result writes itself is not asked: it carries an object the query holds, of a type the
 * place hangs from, with a link to an object of the type (a list's field, for a list). `shown`:
 * what the query shows, each page of a feed. `removed`: the keys of what the call removes, which
 * belong in no place.
 */
export function nullPlace(result: Result, places: Places, shown: readonly unknown[], removed?: ReadonlySet<string>): string | undefined {
  // An object the call removes (`remove`) belongs in no list or link: an empty one is not asked for it.
  const types = new Set([...result.objects].filter(([key, object]) => countsAsReturned(object) && !removed?.has(key)).map(([, object]) => object.typename));
  const held = new Set<string>();
  const holds = new Set<string>();
  for (const data of shown) {
    findIn(data, (value) => {
      if (typeof value.__typename === 'string') holds.add(value.__typename);
      const key = result.keyOf(value);
      if (key !== undefined) held.add(key);
      return false;
    });
  }
  let named: string | undefined;
  for (const entry of places.open ?? []) {
    const place = placeOf(entry);
    if (!place || !types.has(place.type) || writes(result, place, held)) continue;
    // Where the query shows the place, what is there; where it shows none of it (`activeCustomer:
    // null`), or the artifact does not say where, whether it shows an object of the type anywhere.
    const there = place.sites ? emptyAt(shown, place.type, place.sites, place.list) : undefined;
    if (there === false || (there === undefined && holds.has(place.type))) continue;
    if (!onlyNamed(result, place.type)) return place.rule;
    named ??= `${place.rule} (${place.type} only named by the result)`;
  }
  return named;
}

/**
 * The types and the links of an `open` entry's `from` (`Customer.activeOrder,Query.viewer`), a key
 * written once after the types that hold the link under it (`Customer,Query.activeOrder`: both at
 * `activeOrder`); no links for one written without keys (`Customer,Query`).
 */
function linkFrom(from: string): { types: string[]; sites?: { type: string; key: string }[] } {
  const parts = from.split(',');
  if (!parts.some((part) => part.includes('.'))) return { types: parts };
  const sites: { type: string; key: string }[] = [];
  let waiting: string[] = [];
  for (const part of parts) {
    const dot = part.indexOf('.');
    if (dot < 0) {
      waiting.push(part);
      continue;
    }
    const key = part.slice(dot + 1);
    for (const type of [...waiting, part.slice(0, dot)]) sites.push({ type, key });
    waiting = [];
  }
  return { types: [...new Set(sites.map((site) => site.type))], sites };
}

/**
 * Whether the query shows no object of `type` at one of these places: on an object of the site's
 * type, the key there and `null` or an object of another type (a link), or a list with none of the
 * type in it (`list`); false where it shows the places and each holds one; undefined where it shows
 * none of them (the object that would hold one is not shown, `activeCustomer: null`, or the field is
 * left out, `@include`): the caller then goes by the type alone. The data's root has no
 * `__typename`: each link is looked for on it by its key, a root field's or not (another type's
 * key that holds none there asks once more, never less).
 */
function emptyAt(shown: readonly unknown[], type: string, sites: readonly { type: string; key: string }[], list: boolean): boolean | undefined {
  const of = (value: unknown) => isObject(value) && (value.__typename === undefined || value.__typename === type);
  let found = false;
  const empty = (object: Record<string, unknown>, key: string): boolean => {
    if (!Object.hasOwn(object, key)) return false;
    found = true;
    const value = object[key];
    return list ? !(Array.isArray(value) && value.some(of)) : !of(value);
  };
  for (const data of shown) {
    if (isObject(data) && !list && sites.some((site) => empty(data, site.key))) return true;
    if (findIn(data, (object) => sites.some((site) => object.__typename === site.type && empty(object, site.key)))) return true;
  }
  return found ? false : undefined;
}

/** An entry of `open` (see `openPlaces`) as `nullPlace` reads it; none for a root field that can stop matching. */
function placeOf(entry: string): { type: string; rule: string; from: readonly string[]; field?: string; list: boolean; sites?: { type: string; key: string }[] } | undefined {
  if (entry.startsWith('[')) {
    const type = entry.slice(1, entry.indexOf(']'));
    const owner = entry.slice(entry.indexOf(']') + 1).trim();
    const dot = owner.indexOf('.');
    // A list of a keyed object's field has no arguments: its response key is the field's name.
    return { type, rule: `list of ${type}`, list: true, from: dot > 0 ? [owner.slice(0, dot)] : [],
      ...(dot > 0 ? { field: owner.slice(dot + 1), sites: [{ type: owner.slice(0, dot), key: owner.slice(dot + 1) }] } : {}) };
  }
  const space = entry.indexOf(' ');
  if (space < 0) return { type: entry, rule: `link to ${entry}`, from: [], list: false };
  if (!entry.slice(space + 1).startsWith('from ')) return undefined;
  const type = entry.slice(0, space);
  const { types, sites } = linkFrom(entry.slice(space + 6));
  return { type, rule: `link to ${type} from ${types.join(', ')}`, from: types, list: false, ...(sites ? { sites } : {}) };
}

/** Whether the result writes the place where the query has it: an object the query holds, of a type the place hangs from, carrying the list or a link to an object of the place's type. */
function writes(result: Result, place: { type: string; from: readonly string[]; field?: string }, held: ReadonlySet<string>): boolean {
  const refs = (value: unknown): string[] => Array.isArray(value) ? value.flatMap(refs) : [result.refOf(value)].filter((ref): ref is string => ref !== undefined);
  return [...result.objects].some(([key, object]) => place.from.includes(object.typename) && held.has(key) &&
    (place.field !== undefined ? object.fields.has(place.field) : [...object.fields.values()].some((value) => refs(value).some((ref) => result.objects.get(ref)?.typename === place.type))));
}

/**
 * An object of the result the query holds: what of it the query reads that the patch does
 * not show (the rule's words), or undefined. The one walk of the rule: what the query reads
 * of the object's type (`reads`, every place of the query at once), over what the result
 * carries of it; where a link of it moves to another object, the same over what the result
 * carries of that one, as deep as links go. `shown` is what the query has in the object's
 * place, which the patch builds on: a new object goes where the query had one of its type
 * (a member of another type, or one where it had none, has nothing to build on: the patch
 * keeps what was there and the query is asked).
 */
function check(result: Result, object: ResultObject, shown: Record<string, unknown>, places: Places, depth = 0, path?: string): string | undefined {
  const type = object.typename;
  const reads = places.reads?.[type];
  // Held somewhere the lists do not say: it cannot be told what the query reads of it.
  if (!reads) return `holds ${type}`;
  for (const entry of reads) {
    const name = fieldOf(entry);
    // The entry as the compiler wrote it (`timeline(first:)`, `address{}`): `tactiql print`'s words.
    // A list the result carries whole (`reactionGroups[]`, see `wholeList` in optimistic.ts) the patch writes as it is.
    const whole = entry === `${name}[]` && Array.isArray(object.fields.get(name));
    if ((unpatched(entry) && !whole) || !object.fields.has(name)) return `reads ${type}.${entry}`;
    const written = object.fields.get(name);
    const now = shown[name];
    const ref = result.refOf(written);
    if (ref === undefined) {
      // Set to null where the query has an object: asked (the patch shows null; a request says why).
      if (written === null && isObject(now)) return `${type}.${name} changed`;
      continue;
    }
    // The same object: decided where the query holds it.
    if (isObject(now) && result.keyOf(now) === ref) continue;
    const target = result.objects.get(ref);
    const where = path === undefined ? undefined : at(path, name);
    // Set where the query has null: the patch builds the object to what the query selects there,
    // when the result carries all of it (the query's shape at that place, `nullable`).
    if (now === null && target && where !== undefined && builds(result, target, places.nullable?.[where], depth)) continue;
    const moved = !!target && depth < 16 && isObject(now) && now.__typename === target.typename && !check(result, target, now, places, depth + 1, where === undefined ? undefined : members(places, where, now));
    if (!moved) return `${type}.${name} changed`;
  }
  return undefined;
}

export const at = (path: string, name: string) => (path ? `${path}.${name}` : name);

/** A shape by member of an interface or union (`{ '|User': { ... } }`). */
export const byMember = (shape: Readonly<Record<string, unknown>>): boolean => {
  const keys = Object.keys(shape);
  return keys.length > 0 && keys.every((key) => key.startsWith('|'));
};

/** Where the query's shapes go on by member (`path|Type`): an item or a link of an interface or union. */
const memberPaths = new WeakMap<object, ReadonlySet<string>>();
export function membersIn(shapes: Readonly<Record<string, unknown>> | undefined): ReadonlySet<string> {
  if (!shapes) return new Set();
  let found = memberPaths.get(shapes);
  if (found) return found;
  const paths = new Set<string>();
  for (const [path, shape] of Object.entries(shapes)) {
    for (let bar = path.indexOf('|'); bar !== -1; bar = path.indexOf('|', bar + 1)) paths.add(path.slice(0, bar));
    if (isObject(shape) && byMember(shape)) paths.add(path);
  }
  memberPaths.set(shapes, (found = paths));
  return found;
}

/** The shapes' path of an object at `path`: by its member where the shapes go on by member. */
const members = (places: Places, path: string, object: Record<string, unknown>): string =>
  membersIn(places.nullable).has(path) && typeof object.__typename === 'string' ? `${path}|${object.__typename}` : path;

/**
 * Whether the patch builds the result's object to the query's shape where the query has null:
 * the result carries every field the shape has (an object below: null, or one it builds too).
 * No shape: the patch keeps the null, and the query is asked.
 */
function builds(result: Result, object: ResultObject, shape: unknown, depth: number): boolean {
  if (!isObject(shape) || depth >= 16) return false;
  const template = byMember(shape) ? shape[`|${object.typename}`] : shape;
  if (!isObject(template)) return false;
  for (const [name, below] of Object.entries(template)) {
    if (name === '__typename' || Object.hasOwn(object.keys, name)) continue;
    if (!object.fields.has(name)) return false;
    const written = object.fields.get(name);
    if (!isObject(below)) continue;
    if (written === null) continue;
    const ref = result.refOf(written);
    const target = ref === undefined ? undefined : result.objects.get(ref);
    if (!target || !builds(result, target, below, depth + 1)) return false;
  }
  return true;
}

/**
 * The open places of a query, by type, with the rule's words: `[Ticket]` a list of it
 * (`[Comment] Ticket.comments`: one that is a field of a keyed object), `Member from Ticket`
 * (or `Member`, compiled before the types were written) a link to it from objects of those types,
 * `Ticket` a link to it from an object nothing anchors, `Ticket ticket(status:)` a root field
 * that takes its key and other arguments, which can stop matching the object.
 */
function openPlaces(places: Places): Map<string, string> {
  const out = new Map<string, string>();
  for (const entry of places.open ?? []) {
    const space = entry.indexOf(' ');
    const [type, rule] = entry.startsWith('[') ? [entry.slice(1, entry.indexOf(']')), `list of ${entry.slice(1, entry.indexOf(']'))}`]
      : space < 0 ? [entry, `link to ${entry}`]
        : entry.slice(space + 1).startsWith('from ') ? [entry.slice(0, space), `link to ${entry.slice(0, space)} from ${linkFrom(entry.slice(space + 6)).types.join(', ')}`]
        : [entry.slice(0, space), `${entry.slice(space + 1)} may stop matching`];
    if (!out.has(type)) out.set(type, rule);
  }
  return out;
}

/** A list an `insert` adds to, as the mutation names it (see `decideChanged`). */
export interface Insertion {
  /** The entity key of the list's object; `null` the root's list, `undefined` a feed's. */
  readonly parent: string | null | undefined;
  /** The type of the list's object. */
  readonly parentType?: string | undefined;
  /** The list's response key in its object. */
  readonly key: string | undefined;
  /** The type of its items. */
  readonly type: string;
  readonly at: 'start' | 'end';
}

/** What a mutation that inserts or removes changes beside its result's objects. */
export interface Changed {
  /** What `remove` hides from every list: entity key, typename. */
  readonly removed: ReadonlyMap<string, string>;
  readonly inserts: readonly Insertion[];
}

/** `Ticket.comments`, `todos` (the root's), `the feed`: the list an insertion adds to. */
export const listOf = (insertion: Insertion): string =>
  insertion.parent === undefined ? 'the feed' : insertion.parent === null ? `Query.${fieldOfKey(insertion.key)}` : `${insertion.parentType}.${fieldOfKey(insertion.key)}`;

/** The field a response key reads: the compiler aliases a field read with arguments `todos_63f06fd0`. */
const fieldOfKey = (key: string | undefined): string => (key ?? '').replace(/_[0-9a-f]{8}$/, '');

/**
 * The rule for a mutation that inserts or removes (see `decide`), after its result: a query
 * that holds what it removes is asked (`Ticket removed`: the server says what it shows now,
 * none or another object); one that holds the list an insert adds to is asked (`inserts into
 * Ticket.comments`: the server decides where the item goes, and what else of the list
 * changed) unless the result carries that list whole and the patch shows it (see `carried`);
 * one that holds the list's object, which the result only names or does not carry, is asked
 * too (what else of it changed, a count, is the server's to say). The rest is the rule's.
 * `holds` says whether the query's data has an insertion's list, as the patch finds it;
 * `raw` is the result's data.
 */
export function decideChanged(
  result: Result,
  places: Places,
  typenames: readonly string[] | undefined,
  data: unknown,
  changed: Changed,
  holds: (insertion: Insertion) => boolean,
  raw: unknown,
  feed: FeedOf | undefined = ownList(places, data),
): Verdict {
  if (changed.removed.size) {
    const removed = findIn(data, (object) => {
      const key = result.keyOf(object);
      return key !== undefined && changed.removed.has(key);
    });
    if (removed) return { ask: true, rule: `${changed.removed.get(result.keyOf(removed)!)} removed` };
  }
  let decided = places;
  for (const insertion of changed.inserts) {
    if (holds(insertion)) {
      const proven = carried(result, decided, data, insertion, raw);
      if (!proven) return { ask: true, rule: `inserts into ${listOf(insertion)}` };
      decided = proven;
      continue;
    }
    const parent = insertion.parent;
    if (typeof parent !== 'string') continue;
    const object = result.objects.get(parent);
    if ((!object || keyOnly(object)) && findIn(data, (candidate) => result.keyOf(candidate) === parent)) {
      return { ask: true, rule: `inserts into ${listOf(insertion)}` };
    }
  }
  return decide(result, decided, typenames, data, feed);
}

/**
 * Whether the result carries the list an insert adds to whole, as the query shows it: then
 * the patch (the insert, at its end of the list, and the result's values for each item) is
 * what a request would bring, and the query's lists, with this one taken as patched, are
 * returned. It has to be the query's only place of the item type (the compiler names it:
 * `[Comment] Ticket.comments`), held under the one object the insert names; the result's
 * list is the query's with one new item at the insert's end; every object of the type in the
 * result is in it; and each item carries every field the query shows of an item (fields with
 * a value, not objects: an empty list shows none, and is asked). Anything else is undefined:
 * the list is asked.
 */
function carried(result: Result, places: Places, data: unknown, insertion: Insertion, raw: unknown): Places | undefined {
  const { parent, parentType, key: field, type } = insertion;
  if (typeof parent !== 'string' || !parentType || !field) return undefined;
  const open = places.open ?? [];
  const own = open.filter((entry) => entry.startsWith(`[${type}]`) || entry === type || entry.startsWith(`${type} `));
  if (!own.length || own.some((entry) => entry !== `[${type}] ${parentType}.${field}`)) return undefined;
  const holders = (value: unknown) => allIn(value, (object) => object.__typename === parentType && Array.isArray(object[field]));
  const shownBy = holders(data);
  if (!shownBy.length || shownBy.some((object) => result.keyOf(object) !== parent)) return undefined;
  const given = holders(raw).filter((object) => result.keyOf(object) === parent);
  if (!given.length) return undefined;
  const keysOf = (list: unknown): string[] | undefined => {
    const keys = (list as unknown[]).map((item) => (isObject(item) ? result.keyOf(item) : undefined));
    return keys.some((key) => key === undefined) ? undefined : (keys as string[]);
  };
  const shown = shownBy[0]![field] as unknown[];
  const before = keysOf(shown);
  if (!before || shownBy.some((object) => !sameKeys(keysOf(object[field]), before))) return undefined;
  const after = keysOf(given[0]![field]);
  if (!after || given.some((object) => !sameKeys(keysOf(object[field]), after))) return undefined;
  const added = after.filter((key) => !before.includes(key));
  if (added.length !== 1 || !sameKeys(after, insertion.at === 'end' ? [...before, added[0]!] : [added[0]!, ...before])) return undefined;
  for (const [key, object] of result.objects) if (object.typename === type && !after.includes(key)) return undefined;
  // What the query shows of an item: every item has it (one selection).
  const shape = shown.find(isObject);
  if (!shape) return undefined;
  const names = Object.keys(shape).filter((name) => name !== '__typename');
  for (const key of after) {
    const object = result.objects.get(key);
    if (!object || keyOnly(object)) return undefined;
    const item = (shown.find((each) => isObject(each) && result.keyOf(each) === key) ?? shape) as Record<string, unknown>;
    for (const name of names) {
      if (name in object.keys) continue;
      const value = item[name];
      if (isObject(value) || (Array.isArray(value) && value.some((each) => typeof each === 'object' && each !== null))) return undefined;
      if (!object.fields.has(name)) return undefined;
    }
  }
  const reads = { ...places.reads };
  if (reads[parentType]) reads[parentType] = reads[parentType]!.filter((entry) => entry !== `${field}[]`);
  reads[type] = names.filter((name) => !(name in result.objects.get(after[0]!)!.keys));
  return { ...places, open: open.filter((entry) => !own.includes(entry)), reads };
}

const sameKeys = (a: readonly string[] | undefined, b: readonly string[]): boolean => !!a && a.length === b.length && a.every((key, index) => key === b[index]);

/** The first object in data (depth first) that matches. */
function findIn(value: unknown, matches: (object: Record<string, unknown>) => boolean, depth = 0): Record<string, unknown> | undefined {
  if (depth > 64) return undefined;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findIn(item, matches, depth + 1);
      if (found) return found;
    }
    return undefined;
  }
  if (!isObject(value)) return undefined;
  if (matches(value)) return value;
  for (const [name, child] of Object.entries(value)) {
    if (name === '__typename') continue;
    const found = findIn(child, matches, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/** Every object in data that matches. */
function allIn(value: unknown, matches: (object: Record<string, unknown>) => boolean): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  findIn(value, (object) => {
    if (matches(object)) out.push(object);
    return false;
  });
  return out;
}

/**
 * A feed's own list after a mutation (see `decide`): a list of its items is asked whenever the
 * result has one, as any list, unless the feed says which fields of its items do not move one
 * (`stableUnder`) and every item of the result is one the feed holds (in a loaded page), with
 * more than its key, whose every field the result carries is shown by the feed with the same
 * value, or is stable and not one the feed is paged by (`pagedBy`: the server filters by it).
 * Then nothing enters, leaves or moves in the feed, and its items are checked as the objects of
 * a query are, by what the feed shows of them: the lists are returned without that list. The
 * rule's words otherwise (`list of Todo (Todo.text is not in stableUnder)`).
 */
function stays(result: Result, places: Places, feed: FeedOf): { places: Places; stable: Map<string, readonly string[]> } | string {
  const stable = feed.stableUnder;
  const open = places.open ?? [];
  const where = feed.list ? 'the list' : 'the feed';
  const changed = new Map<string, readonly string[]>();
  let out = places;
  for (const type of new Set([...result.objects.values()].map((object) => object.typename))) {
    // Only the feed's list, a list nothing else names: any other place of the type asks as before.
    const own = open.filter((entry) => entry.startsWith(`[${type}]`) || entry === type || entry.startsWith(`${type} `));
    if (!stable || own.length !== 1 || own[0] !== `[${type}]`) continue;
    const shown = new Map<string, Record<string, unknown>>();
    for (const page of feed.pages) {
      for (const item of allIn(page, (object) => object.__typename === type)) {
        const key = result.keyOf(item);
        // Read in two places (one list with two sets of arguments), it shows what each selects.
        if (key !== undefined) shown.set(key, { ...shown.get(key), ...item });
      }
    }
    const names = new Set<string>();
    const moving = new Set<string>();
    for (const [key, object] of result.objects) {
      if (object.typename !== type) continue;
      const label = `${type} ${Object.values(object.keys).join(' ')}`;
      if (onlyLinked(result, key, object)) return `list of ${type} (${label} only named by the result)`;
      // Returned itself with only its key: it can have changed, and the result does not say how.
      if (keyOnly(object)) return `list of ${type} (${label} is returned with only its key)`;
      const item = shown.get(key);
      if (!item) return `list of ${type} (${label} is not in ${where})`;
      for (const [name, value] of object.fields) {
        const now = item[name];
        const ref = result.refOf(value);
        const same = name in item && (ref === undefined ? value === now : isObject(now) && result.keyOf(now) === ref);
        if (same) continue;
        if (places.pagedBy?.includes(name)) return `list of ${type} (${where} is ${feed.list ? 'filtered' : 'paged'} by ${name})`;
        if (!stable.includes(name)) return `list of ${type} (${type}.${name} is not in stableUnder)`;
        moving.add(name);
      }
      for (const name of Object.keys(item)) if (name !== '__typename' && !(name in object.keys)) names.add(name);
    }
    out = { ...out, open: (out.open ?? []).filter((entry) => entry !== `[${type}]`), reads: { ...out.reads, [type]: [...names] } };
    if (moving.size) changed.set(type, [...moving].sort());
    // Nothing enters, leaves or moves: a link from its items alone is as a link from an object
    // a query's arguments name (a change of it is a change of the item, which the result carries).
    for (const entry of out.open ?? []) {
      const [linked, from] = entry.split(' from ');
      if (!linked || from === undefined || linkFrom(from).types.join(',') !== type) continue;
      // What the feed shows of the linked objects, by the key fields the result has for the type
      // (none in the result: none is held, nothing to read).
      const sample = [...result.objects.values()].find((object) => object.typename === linked);
      const fields = new Set<string>();
      for (const page of sample ? feed.pages : []) {
        for (const object of allIn(page, (candidate) => candidate.__typename === linked)) {
          for (const name of Object.keys(object)) if (name !== '__typename' && !(name in sample!.keys)) fields.add(name);
        }
      }
      out = { ...out, open: (out.open ?? []).filter((each) => each !== entry), reads: { ...out.reads, [linked]: [...fields] } };
    }
  }
  return { places: out, stable: changed };
}
