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
 *   object it carries less of than the query reads there: `Ticket.assignee changed`;
 * - the result holds an object without key fields of a type the query can contain (the patch
 *   writes nothing of it): `Stats has no key fields`.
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

/** An entry of `reads` the patch never writes: a field with arguments, a list of objects, an object without key fields. */
const unpatched = (entry: string): boolean => /[)\]}]$/.test(entry);
const fieldOf = (entry: string): string => /^[_A-Za-z][_0-9A-Za-z]*/.exec(entry)?.[0] ?? entry;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether a view's artifact carries the lists: one compiled before them is asked as before. */
export const hasPlaces = (places: Places | undefined): boolean => !!places && (places.open !== undefined || places.reads !== undefined);

/** Whether the result has an object the rule can go by: without one, every query of its types is asked, as before. */
export const decidable = (result: Result): boolean => [...result.objects.values()].some(countsAsReturned);

/**
 * Whether the result's object has every field `shown` (an object of query data) has, and the
 * same of what its links point at: the patch then shows it in `shown`'s place.
 */
function covers(result: Result, object: ResultObject | undefined, shown: Record<string, unknown>, depth = 0): boolean {
  if (!object || depth > 16) return false;
  for (const [name, value] of Object.entries(shown)) {
    if (name === '__typename' || name in object.keys) continue;
    if (!object.fields.has(name)) return false;
    if (Array.isArray(value)) {
      if (value.some((item) => typeof item === 'object' && item !== null)) return false;
      continue;
    }
    if (!isObject(value)) continue;
    const written = object.fields.get(name);
    if (written === null) continue;
    const ref = result.refOf(written);
    if (ref === undefined) return false;
    if (result.keyOf(value) !== ref && !covers(result, result.objects.get(ref), value, depth + 1)) return false;
  }
  return true;
}

/**
 * Whether a mounted query is asked again after the result: `data` is what it shows (the
 * response as it came, before any patch), `typenames` its artifact's.
 */
export function decide(result: Result, places: Places, typenames: readonly string[] | undefined, data: unknown): Verdict {
  for (const type of result.unkeyed) if (typenames?.includes(type)) return { ask: true, rule: `${type} has no key fields` };
  const open = openPlaces(places);
  const returned = [...result.objects.values()].filter(countsAsReturned);
  for (const object of returned) {
    const rule = open.get(object.typename);
    if (rule) return { ask: true, rule };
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
      verdict = check(result, object, value, places);
      if (verdict) return;
    }
    for (const [name, child] of Object.entries(value)) if (name !== '__typename') visit(child, depth + 1);
  };
  visit(data, 0);
  return verdict ?? { ask: false, rule: held ? 'patched' : 'holds none of its objects' };
}

/** An object of the result the query holds: what of it the query reads that the patch does not bring. */
function check(result: Result, object: ResultObject, shown: Record<string, unknown>, places: Places): Verdict | undefined {
  const type = object.typename;
  const reads = places.reads?.[type];
  // Held somewhere the lists do not say: it cannot be told what the query reads of it.
  if (!reads) return { ask: true, rule: `holds ${type}` };
  for (const entry of reads) {
    const name = fieldOf(entry);
    if (unpatched(entry) || !object.fields.has(name)) return { ask: true, rule: `reads ${type}.${name}` };
    const written = object.fields.get(name);
    const now = shown[name];
    const ref = result.refOf(written);
    if (ref !== undefined) {
      if (isObject(now) && result.keyOf(now) === ref) continue;
      // Moved to another object, or set where the query had none: the query may lack what it reads of it.
      if (!isObject(now) || !covers(result, result.objects.get(ref), now)) return { ask: true, rule: `${type}.${name} changed` };
    } else if (written === null && isObject(now)) {
      return { ask: true, rule: `${type}.${name} changed` };
    }
  }
  return undefined;
}

/**
 * The open places of a query, by type, with the rule's words: `[Ticket]` a list of it,
 * `Ticket` a link to it from an object nothing anchors, `Ticket ticket(status:)` a root field
 * that takes its key and other arguments, which can stop matching the object.
 */
function openPlaces(places: Places): Map<string, string> {
  const out = new Map<string, string>();
  for (const entry of places.open ?? []) {
    const space = entry.indexOf(' ');
    const [type, rule] = entry.startsWith('[') ? [entry.slice(1, -1), `list of ${entry.slice(1, -1)}`]
      : space < 0 ? [entry, `link to ${entry}`]
        : [entry.slice(0, space), `${entry.slice(space + 1)} may stop matching`];
    if (!out.has(type)) out.set(type, rule);
  }
  return out;
}
