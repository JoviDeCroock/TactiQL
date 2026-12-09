/**
 * What is asked again after a mutation, with urql's document cache. The cache asks every
 * query of a type in the result again; nogql lets through only those the result cannot have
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
 * named by the result)`, the requests a stricter rule would save.
 *
 * Otherwise the patch already shows what a request would bring: the query is not asked
 * (`patched`, or `holds none of its objects` for a query anchored on another object). An
 * object of the result that carries only its key fields says which object a field links to,
 * nothing about that object: it is never asked for by what it lacks.
 *
 * Anything this cannot tell (a view without the lists, a type the lists do not name) asks,
 * as before: the old rule is always the safe answer.
 */

/** A query's lists, as its artifact carries them. */
export interface Places {
  readonly open?: readonly string[] | undefined;
  readonly reads?: Readonly<Record<string, readonly string[]>> | undefined;
}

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
}

/** What the decision reads of the result. */
export interface Result {
  /** Its keyed objects, by entity key. */
  readonly objects: ReadonlyMap<string, ResultObject>;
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
 * change if links stop counting (`nogql print <mutation>` notes the queries that would).
 */
export const countsAsReturned = (_object: ResultObject): boolean => true;

/** The object only says where a field links: the result carries nothing of it but its key. */
const onlyLinked = (object: ResultObject): boolean => object.fields.size === 0;

/**
 * Whether the result only names objects of a type: each carries nothing but its key fields
 * (`setStatus { assignee { id } }`). A query asked for that alone says so in its rule
 * (`link to Member (Member only named by the result)`): the requests a rule where such links
 * do not count as returned would save (`countsAsReturned`), counted in the request log.
 */
const onlyNamed = (result: Result, type: string): boolean =>
  [...result.objects.values()].every((object) => object.typename !== type || onlyLinked(object));

/** An entry of `reads` the patch never writes: a field with arguments, a list of objects, an object without key fields. */
const unpatched = (entry: string): boolean => /[)\]}]$/.test(entry);
const fieldOf = (entry: string): string => /^[_A-Za-z][_0-9A-Za-z]*/.exec(entry)?.[0] ?? entry;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether a view's artifact carries the lists: one compiled before them is asked as before. */
export const hasPlaces = (places: Places | undefined): boolean => !!places && (places.open !== undefined || places.reads !== undefined);

/** Whether the result has an object the rule can go by: without one, every query of its types is asked, as before. */
export const decidable = (result: Result): boolean => [...result.objects.values()].some(countsAsReturned);

/**
 * Whether a mounted query is asked again after the result: `data` is what it shows (the
 * response as it came, before any patch), `typenames` its artifact's.
 */
export function decide(result: Result, places: Places, typenames: readonly string[] | undefined, data: unknown): Verdict {
  for (const type of result.unkeyed) if (typenames?.includes(type)) return { ask: true, rule: `${type} has no key fields` };
  const open = openPlaces(places);
  const returned = [...result.objects.values()].filter(countsAsReturned);
  // An open place of a type the result only names (each of its objects carries only its key):
  // asked, with words that say so, when nothing else asks (see `onlyNamed`).
  let named: Verdict | undefined;
  for (const object of returned) {
    const rule = open.get(object.typename);
    if (!rule) continue;
    if (!onlyNamed(result, object.typename)) return { ask: true, rule };
    named ??= { ask: true, rule: `${rule} (${object.typename} only named by the result)` };
  }
  let held = 0;
  let verdict: Verdict | undefined;
  const visit = (value: unknown, depth: number): void => {
    if (verdict || depth > 64) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (!isObject(value)) return;
    const key = result.keyOf(value);
    const object = key === undefined ? undefined : result.objects.get(key);
    if (object && countsAsReturned(object) && !onlyLinked(object)) {
      held++;
      const rule = check(result, object, value, places);
      if (rule) verdict = { ask: true, rule };
      if (verdict) return;
    }
    for (const [name, child] of Object.entries(value)) if (name !== '__typename') visit(child, depth + 1);
  };
  visit(data, 0);
  return verdict ?? named ?? { ask: false, rule: held ? 'patched' : 'holds none of its objects' };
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
function check(result: Result, object: ResultObject, shown: Record<string, unknown>, places: Places, depth = 0): string | undefined {
  const type = object.typename;
  const reads = places.reads?.[type];
  // Held somewhere the lists do not say: it cannot be told what the query reads of it.
  if (!reads) return `holds ${type}`;
  for (const entry of reads) {
    const name = fieldOf(entry);
    if (unpatched(entry) || !object.fields.has(name)) return `reads ${type}.${name}`;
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
    const moved = !!target && depth < 16 && isObject(now) && now.__typename === target.typename && !check(result, target, now, places, depth + 1);
    if (!moved) return `${type}.${name} changed`;
  }
  return undefined;
}

/**
 * The open places of a query, by type, with the rule's words: `[Ticket]` a list of it
 * (`[Comment] Ticket.comments`: one that is a field of a keyed object),
 * `Ticket` a link to it from an object nothing anchors, `Ticket ticket(status:)` a root field
 * that takes its key and other arguments, which can stop matching the object.
 */
function openPlaces(places: Places): Map<string, string> {
  const out = new Map<string, string>();
  for (const entry of places.open ?? []) {
    const space = entry.indexOf(' ');
    const [type, rule] = entry.startsWith('[') ? [entry.slice(1, entry.indexOf(']')), `list of ${entry.slice(1, entry.indexOf(']'))}`]
      : space < 0 ? [entry, `link to ${entry}`]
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
const listOf = (insertion: Insertion): string =>
  insertion.parent === undefined ? 'the feed' : insertion.parent === null ? `${insertion.key}` : `${insertion.parentType}.${insertion.key}`;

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
    if ((!object || onlyLinked(object)) && findIn(data, (candidate) => result.keyOf(candidate) === parent)) {
      return { ask: true, rule: `inserts into ${listOf(insertion)}` };
    }
  }
  return decide(result, decided, typenames, data);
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
    if (!object || onlyLinked(object)) return undefined;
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
  return { open: open.filter((entry) => !own.includes(entry)), reads };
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
