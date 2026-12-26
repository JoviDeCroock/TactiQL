/**
 * What is asked again after a mutation, with urql's document cache: the two lists a query's
 * artifact carries for it (`open`, `reads`), and the compiler's version of the run-time rule,
 * by type, for `tactiql print <mutation>`.
 *
 * Every object of a query's response is in one of two kinds of place:
 *
 * - *anchored*: named by the query's own arguments. A root field that takes the type's key
 *   fields and nothing else (`ticket(id:)`, `node(id:)`), a `refetch` entry of the config, or an object an
 *   anchored one links to through a field without arguments (`ticket(id:).assignee`). Which
 *   object is there cannot change without the object that links to it changing, so a result
 *   that returns that object says it.
 * - *open*: anything else that can hold the type: a list of it, a link to it from an object
 *   that is not anchored (`viewer`, `notification.ticket`), a root field that takes the key
 *   and other arguments (`ticket(id:, status:)`, which answers null once the ticket's status
 *   changes). A result cannot say that another object, or none, now stands there.
 *
 * `open` lists the keyed types with an open place: `[Comment] Ticket.comments` for each list
 * that is a field without arguments of a keyed object (with the type's other open places: a
 * result that carries such a list whole can be proven to patch it), `[Ticket]` for a list of
 * any other kind (the root's, one with arguments), `Member from Query.viewer,Ticket.assignee` for a
 * link from objects of those types that nothing anchors, by each object's type and the link's
 * response key (written once for types next to each other that share it: `Actor from
 * ClosedEvent,LabeledEvent.actor`) (where the run time finds the link null: see `nullPlace` in the runtime's rule),
 * `Ticket ticket(status:)` for a root field with
 * other arguments than the key. `reads` lists, per keyed type held anchored, what the query reads there: a field the
 * patch can write (`subject`, `assignee`), or one it never writes, with a mark: arguments
 * (`timeline(first:)`), a list of objects (`watchers[]`), an object without key fields
 * (`address{}`). Key fields and `__typename` are left out: a result's object always has them.
 *
 * Read from the document, so it costs no type checker work.
 */
import type { RefetchOption } from '../analysis/mutation-options.ts';
import { carriedWhole, countsAsReturned, fieldOfEntry, type QueryPlaces, type ResultEntities, sorted, unpatched } from './query-places.ts';
import { withArticle } from '../shared/nouns.ts';
import { insertReasons, insertsAsk, patchAsks, type PatchCall, type PatchReach, removeReasons, typesText, unlessCursor } from './list-asks.ts';

/** What `tactiql print <mutation>` says of one query. */
export interface AfterMutation {
  /** The query. */
  readonly query: string;
  /** `patched`: nothing asked; `asked`: asked again (`why` says when and why). */
  readonly outcome: 'patched' | 'asked';
  /** Each reason it is asked again, in the words of the request log's `cause.rule`, with when. */
  readonly why: readonly { readonly rule: string; readonly when?: string; readonly type: string }[];
  /**
   * The types the query would no longer be asked again for if links in the result stopped
   * counting as returned (a possible future rule): set when every reason is such a type.
   */
  readonly onlyLinked?: readonly string[];
  /**
   * Patched: links of the objects it holds that the result can set, over another object or
   * over null, to an object it carries less of than the query reads there (`Ticket.assignee`,
   * when the result selects `assignee { id }`): the run time asks again when it does.
   * (Set to the object the query already has there, or over null to one the result carries
   * whole, the patch shows it.)
   */
  readonly unlessMoved?: readonly string[];
  /**
   * A feed asked again for its list alone: the fields the result changes, which its
   * `startPages(..., { stableUnder })` would have to name for it to be left alone; or the
   * ones it is paged by (`pagedBy`), which no `stableUnder` makes stable.
   */
  readonly feed?: ({ readonly stableUnder: readonly string[]; readonly declared?: FeedStable | undefined } | { readonly pagedBy: readonly string[] }) & {
    /** A query's list, with the `stableUnder` its definition declares (not a feed's pages): the words say `a query`. */
    readonly list?: true | undefined;
  };
  /**
   * Asked: types the result returns only where an interface or union can be one, of which the
   * query reads only fields the result could carry for it, as it does where the mutation's
   * code narrows to that type (see `forTheCache` in added-fields.ts): narrowed, it would be updated.
   */
  readonly narrow?: readonly string[];
}

/**
 * Whether the query holds a type in a list the artifact names by the type alone (`[Todo]`: one of
 * the root, one with arguments, one under an object without key fields; see `compactPlaces`):
 * the list a query's `stableUnder` can leave alone (see `stays` in the runtime's rule).
 */
export const rootList = (places: QueryPlaces | undefined, type: string): boolean => {
  const place = places?.open.get(type);
  return !!place?.list && place.lists.has('');
};

/** The cache the project runs on: urql's document cache, or Graphcache (a normalized one). */
export type MutationCache = 'document' | 'graphcache';

/** A feed's `stableUnder` as its `startPages()` call writes it (`none`: it has none); unset where the compiler cannot read it. */
export type FeedStable = readonly string[] | 'none';

/**
 * What a feed asked for its list alone says (see `stays` in the runtime's rule): definite where
 * its call writes its `stableUnder` (none: asked as any list), else the data decides.
 */
export function feedNote(feed: NonNullable<AfterMutation['feed']>): { readonly may: boolean; readonly text: string; readonly when?: string } {
  // A query's list says it in a feed's words, of its list.
  const [a, loaded, shows] = feed.list ? ['a query', 'its list does not hold', 'the list shows'] : ['a feed', 'the feed has not loaded', 'the feed shows'];
  if ('pagedBy' in feed) return { may: false, text: feed.list ? `a query whose list is filtered by ${feed.pagedBy.join(', ')}: asked whatever its stableUnder says` : `a feed paged by ${feed.pagedBy.join(', ')}: asked whatever its stableUnder says` };
  const fields = feed.stableUnder.join(', ');
  const declared = feed.declared;
  if (declared === 'none') return { may: false, text: `${a} without stableUnder: one naming ${fields} would leave it alone` };
  if (declared) {
    const missing = feed.stableUnder.filter((field) => !declared.includes(field));
    if (missing.length) {
      const when = `when the result has an item ${loaded}, or its ${missing.join(' or ')} is not what ${shows}`;
      return { may: true, when, text: `${a} whose stableUnder does not name ${missing.join(', ')}: asked ${when}` };
    }
    const when = `when the result has an item ${loaded}`;
    return { may: true, when, text: `${a} whose stableUnder names ${fields}: asked ${when}` };
  }
  return { may: true, when: `unless its stableUnder names ${fields}`, text: `a feed: left alone where its stableUnder names what of ${fields} the mutation changes` };
}

/** `Ticket` → `the ticket`, for the line `asked again when it holds the ticket`. */
export const theObject = (type: string) => `the ${type.charAt(0).toLowerCase()}${type.slice(1)}`;

/** The condition on a type the result holds only where its data has one; the request log's `skipped` says `the result names no Member` otherwise. */
const resultNames = (type: string) => `when the result names ${withArticle(type)}`;

/** The condition on a link to an object the result only names: asked where the query does not hold that one already. */
const heldNames = (type: string) => `when the result names another ${type} than it holds`;

/**
 * The rule by type, for each query that can hold a type of the mutation's result (urql's
 * document cache asks no other query again): what the run time decides when the query holds
 * the result's objects. A query that holds none of them where it reads them (a ticket query
 * mounted on another id) is not asked again at run time either.
 */
export function afterMutation(
  entities: ResultEntities | undefined,
  typenames: readonly string[],
  queries: readonly { readonly name: string; readonly typenames: readonly string[]; readonly places?: QueryPlaces | undefined; readonly pagedBy?: readonly string[] | undefined; readonly stableUnder?: FeedStable | undefined; readonly listedBy?: readonly string[] | undefined }[],
  directResultTypes: readonly string[] = [],
  namedTypes: readonly string[] = [],
  abstractTypes: readonly string[] = [],
  itemFields: (query: string, type: string) => readonly string[] | undefined = () => undefined,
  whole: { readonly lists: readonly string[]; readonly only: readonly string[] } = { lists: [], only: [] },
): AfterMutation[] {
  const onlyLinked = (type: string, entity: ResultEntities[string]): boolean =>
    !directResultTypes.includes(type) && entity.fields.every((name) => entity.keys.includes(name));
  const wholeSet = new Set(whole.lists);
  // The result's own types: the call's options add theirs to `entities` (an insert's parent
  // object), which the result does not return, and the run time goes by the result's data.
  const returned = Object.entries(entities ?? {}).filter(([type, entity]) => typenames.includes(type) && entity.keys.length && countsAsReturned(type, entity));
  // Without a keyed object the rule does not apply: every query of its types is asked again, as before.
  if (!returned.length) return [];
  // The patch writes nothing of an object without key fields (but inside a list it writes whole): a query that can hold its type is asked again.
  const unkeyed = typenames.filter((type) => !entities?.[type]?.keys.length && !whole.only.includes(type));
  const out: AfterMutation[] = [];
  for (const query of queries) {
    if (![...returned.map(([type]) => type), ...unkeyed].some((type) => query.typenames.includes(type))) continue;
    const why: { rule: string; when?: string; type: string }[] = [];
    const places = query.places;
    for (const type of unkeyed) if (query.typenames.includes(type)) why.push({ rule: `${type} has no key fields`, type });
    for (const [type, entity] of returned) {
      if (!query.typenames.includes(type)) continue;
      const open = places?.open.get(type);
      // A type the mutation does not return itself (`assignee`'s Member) is in the result only
      // when its data has one: urql's document cache asks by the types it finds there.
      // One every result names (a non-null link of what it returns) is there whatever the data.
      // So is one it returns only where an interface or union can be one (`subject: Node`).
      const named = directResultTypes.length && (!directResultTypes.includes(type) || abstractTypes.includes(type)) && !namedTypes.includes(type) ? { when: resultNames(type) } : {};
      if (!places) {
        why.push({ rule: `returns ${type}`, type, ...named });
        continue;
      }
      if (open?.list) why.push({ rule: `list of ${type}`, type, ...named });
      else if (open) {
        // Links alone, to an object the result only names: the run time leaves them where the
        // query already holds the object it names (no link moved; see `heldAlready` there).
        const held = !open.filtered.size && onlyLinked(type, entity) ? { when: heldNames(type) } : named;
        if (open.from.size) why.push({ rule: `link to ${type} from ${sorted(open.from).join(', ')}`, type, ...held });
        for (const field of sorted(open.filtered)) why.push({ rule: `${field} may stop matching`, type, ...named });
      }
      if (open) continue;
      const read = places.reads.get(type);
      // A nested key-only link identifies its target. A directly returned object can have changed.
      if (!read || onlyLinked(type, entity)) continue;
      const when = `when it holds ${theObject(type)}`;
      for (const entry of sorted(read)) {
        if (!carriedWhole(entity, type, entry, wholeSet)) why.push({ rule: `reads ${type}.${entry}`, when, type });
      }
    }
    if (!why.length) {
      // A link the result sets to an object it carries less of than the query reads there shows what it lacks.
      const moved = places ? returned.flatMap(([type, entity]) => onlyLinked(type, entity) ? [] : [...(places.links.get(type) ?? [])]
        .filter(([field, targets]) => entity.fields.includes(field) && targets.some((target) => {
          const read = places.reads.get(target);
          return !!read?.size && (!entities?.[target] || [...read].some((entry) => !carriedWhole(entities[target]!, target, entry, wholeSet)));
        }))
        .map(([field]) => `${type}.${field}`)) : [];
      out.push({ query: query.name, outcome: 'patched', why, ...(moved.length ? { unlessMoved: sorted(new Set(moved)) } : {}) });
      continue;
    }
    // The reasons that hold whatever object the query holds: a read of an object it may not hold is no request a
    // stricter rule would save where it does not hold it (`places_WatchersQuery` after setStatus(t2): `list of Member` alone).
    const always = why.filter((each) => !each.when?.startsWith('when it holds'));
    const linked = [...new Set(always.map((each) => each.type))];
    const onlyLinks = linked.length > 0 && linked.every((type) => !!entities?.[type] && onlyLinked(type, entities[type]));
    const narrow = why.every((each) => each.when) ? sorted(new Set(why.filter((each) => abstractTypes.includes(each.type)).map((each) => each.type)))
      .filter((type) => why.filter((each) => each.type === type).every((each) => each.when?.startsWith('when it holds') && each.rule.startsWith(`reads ${type}.`) && !unpatched(each.rule.slice(`reads ${type}.`.length)))) : [];
    out.push({
      query: query.name, outcome: 'asked', why, ...(onlyLinks ? { onlyLinked: linked } : {}), ...(narrow.length ? { narrow } : {}),
      // A query's list with the stableUnder its definition declares is decided as a feed's pages are.
      ...feedOf(query.pagedBy ?? query.listedBy, why, entities, onlyLinked, query.stableUnder, (type) => itemFields(query.name, type), !query.pagedBy && query.listedBy ? places : undefined),
    });
  }
  return out;
}

/**
 * The rule with Graphcache, a normalized cache (`heldStale` in the runtime's rule): it writes
 * what the result carries of an object into every query that holds it, and keeps the old value
 * of each field it does not carry. A query that can hold a type of the result and selects a field
 * of it the result does not carry (`selections`: what the query selects on the type, wherever it
 * holds one) is asked again once when it holds the object; otherwise it is updated from the
 * result. That includes a list or a link to objects with keys (`reads Issue.comments[]`): the
 * mutation may have added to the list or moved the link, and the cache writes only what the
 * result carries (see `carriedWhole`). What the cache does follow itself is a link or a list the
 * result does carry: it asks a query whose data it no longer has whole.
 */
export function afterMutationGraphcache(
  entities: ResultEntities | undefined,
  typenames: readonly string[],
  queries: readonly { readonly name: string; readonly typenames: readonly string[]; readonly places?: QueryPlaces | undefined }[],
  directResultTypes: readonly string[],
  abstractTypes: readonly string[],
  selections: (query: string, type: string) => readonly string[] | undefined,
  whole: { readonly lists: readonly string[] } = { lists: [] },
): AfterMutation[] {
  const onlyLinked = (type: string, entity: ResultEntities[string]): boolean =>
    !directResultTypes.includes(type) && entity.fields.every((name) => entity.keys.includes(name));
  const wholeSet = new Set(whole.lists);
  const returned = Object.entries(entities ?? {}).filter(([type, entity]) => typenames.includes(type) && entity.keys.length && countsAsReturned(type, entity));
  const out: AfterMutation[] = [];
  for (const query of queries) {
    const held = returned.filter(([type]) => query.typenames.includes(type));
    if (!held.length) continue;
    const why: { rule: string; when: string; type: string }[] = [];
    for (const [type, entity] of held) {
      // A root field that takes the key and other arguments can stop matching the object: the cache keeps the link.
      for (const field of sorted(query.places?.open.get(type)?.filtered ?? [])) why.push({ rule: `${field} may stop matching`, when: `when it holds ${theObject(type)}`, type });
      // A null link or an empty list holds nothing the result writes: the cache does not read the
      // query again (the run time's `nullPlace`), unless the result carries the place itself.
      for (const open of nullPlacesOf(query.places, type, returned)) why.push({ ...open, type });
      // A nested key-only link identifies its target: the cache writes nothing of it.
      if (onlyLinked(type, entity)) continue;
      for (const entry of selections(query.name, type) ?? []) {
        if (!carriedWhole(entity, type, entry, wholeSet)) why.push({ rule: `reads ${type}.${entry}`, when: `when it holds ${theObject(type)}`, type });
      }
    }
    if (!why.length) {
      out.push({ query: query.name, outcome: 'patched', why });
      continue;
    }
    // Narrowed in the code, the result would carry the fields it can for these types (see `forTheCache` in added-fields.ts).
    // A null link or an empty list is asked whatever the result carries: narrowing changes the reads alone.
    const reads = (type: string) => why.filter((each) => each.type === type && !each.rule.startsWith('list of ') && !each.rule.startsWith('link to '));
    const narrow = sorted(new Set(why.map((each) => each.type))).filter((type) => abstractTypes.includes(type) && reads(type).length > 0 &&
      reads(type).every((each) => each.rule.startsWith(`reads ${type}.`) && !unpatched(each.rule.slice(`reads ${type}.`.length))));
    out.push({ query: query.name, outcome: 'asked', why, ...(narrow.length ? { narrow } : {}) });
  }
  return out;
}

/**
 * The open places of a type a query is asked for under Graphcache where it shows no object of the
 * type (the run time's `nullPlace`), each in its words (`list of Order`, `link to Order from
 * Query`) and when: a list of a keyed object's field when it holds none (`when it shows no Order
 * in Customer.orders`: empty), a link when it holds none (`when it shows no Order at
 * Customer.activeOrder`: null), a list the run time cannot find in the data (the root's, one with
 * arguments) when the query holds no object of the type. A place the result writes itself (an
 * object it returns of a type the place hangs from, carrying the list's field or a link to the
 * type) is left out.
 */
function nullPlacesOf(places: QueryPlaces | undefined, type: string, returned: readonly (readonly [string, ResultEntities[string]])[]): { rule: string; when: string }[] {
  const open = places?.open.get(type);
  if (!open) return [];
  const entity = (holder: string) => returned.find(([each]) => each === holder)?.[1];
  if (open.list && open.lists.has('')) return [{ rule: `list of ${type}`, when: `when it holds no ${type}` }];
  const out: { rule: string; when: string }[] = [];
  const lists = sorted(open.lists).filter((list) => {
    const dot = list.indexOf('.');
    return !entity(list.slice(0, dot))?.fields.includes(list.slice(dot + 1));
  });
  if (lists.length) out.push({ rule: `list of ${type}`, when: `when it shows no ${type} in ${lists.join(' or ')}` });
  if (!open.from.size) return out;
  const written = [...open.from].some((holder) => entity(holder)?.fields.some((field) => places!.links.get(holder)?.get(field)?.includes(type)));
  if (!written) out.push({ rule: `link to ${type} from ${sorted(open.from).join(', ')}`, when: `when it shows no ${type} at ${sorted(new Set(open.sites.values())).join(' or ')}` });
  return out;
}

/**
 * A feed's pages asked again for their list alone (see `stays` in the runtime's rule): the
 * fields of the result's items its `stableUnder` would have to name, or those it is paged by.
 */
function feedOf(
  pagedBy: readonly string[] | undefined,
  why: readonly { readonly rule: string; readonly type: string }[],
  entities: ResultEntities | undefined,
  onlyLinked: (type: string, entity: ResultEntities[string]) => boolean,
  declared?: FeedStable | undefined,
  itemFields: (type: string) => readonly string[] | undefined = () => undefined,
  list?: QueryPlaces | undefined,
): Pick<AfterMutation, 'feed'> {
  if (!pagedBy) return {};
  const items = new Set(why.filter((reason) => reason.rule === `list of ${reason.type}`).map((reason) => reason.type));
  // A link from its items alone, to an object the result only names: held as an anchored one once the items stay.
  const fromItems = (reason: { readonly rule: string; readonly type: string }) => {
    const from = reason.rule.startsWith(`link to ${reason.type} from `) ? reason.rule.slice(`link to ${reason.type} from `.length) : undefined;
    const entity = entities?.[reason.type];
    return !!from && items.has(from) && (!entity || onlyLinked(reason.type, entity));
  };
  if (!items.size || !why.every((reason) => items.has(reason.type) || fromItems(reason))) return {};
  // A query's list: only one the artifact names by its type alone (`[Todo]`, see `rootList`), as the run time's `stays` takes it.
  if (list && [...items].some((type) => !rootList(list, type))) return {};
  const fields = new Set<string>();
  for (const type of items) {
    const entity = entities?.[type];
    // An item the result carries only the key of (named, or returned with only its key) is asked as before.
    if (!entity || entity.fields.every((name) => entity.keys.includes(name))) return {};
    for (const field of entity.fields) if (!entity.keys.includes(field)) fields.add(field);
    // Without a stableUnder the result carries none of what the feed shows of its items; with
    // one, it would (see `carriedFields`), and they would have to be stable too.
    if (declared === 'none') for (const field of itemFields(type) ?? []) if (!entity.keys.includes(field)) fields.add(field);
  }
  const paged = sorted([...fields].filter((field) => pagedBy.includes(field)));
  const marked = list ? { list: true as const } : {};
  return { feed: paged.length ? { pagedBy: paged, ...marked } : { stableUnder: sorted(fields), ...(declared ? { declared } : {}), ...marked } };
}

/**
 * What a mutation's result carries for other queries with urql's document cache, by type: for
 * each query the rule asks again only because the result lacks fields it reads of an object it
 * holds by key (`reads Todo.text` when it holds the todo), those fields. None for a query asked
 * again whatever the result carries (a list of the type, a link from an object not reached by
 * key), nor of a type it reads with arguments or as a list there (asked when it holds that
 * object all the same). Carried, they leave that query alone, or asked only on a condition of
 * the data (`when the result names a User`).
 */
export function carriedFields(
  rows: readonly AfterMutation[],
  itemFields: (query: string, type: string) => readonly string[] | undefined = () => undefined,
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const carry = (type: string, field: string) => {
    let fields = out.get(type);
    if (!fields) out.set(type, (fields = new Set()));
    fields.add(field);
  };
  for (const row of rows) {
    // A feed asked for its list alone, which its `stableUnder` can leave alone: only where the
    // result carries every field it shows of the items it holds (see `stays` in the runtime).
    if (row.outcome === 'asked' && row.feed && 'stableUnder' in row.feed && row.feed.declared !== 'none') {
      const items = [...new Set(row.why.filter((reason) => reason.rule === `list of ${reason.type}`).map((reason) => reason.type))];
      const fields = items.map((type) => itemFields(row.query, type));
      if (fields.every((each) => each !== undefined)) items.forEach((type, index) => fields[index]!.forEach((field) => carry(type, field)));
      continue;
    }
    if (row.outcome !== 'asked' || row.why.some((reason) => !reason.when)) continue;
    const entries = row.why
      .filter((reason) => reason.when?.startsWith('when it holds') && reason.rule.startsWith(`reads ${reason.type}.`))
      .map((reason) => ({ type: reason.type, entry: reason.rule.slice(`reads ${reason.type}.`.length) }));
    const stuck = new Set(entries.filter(({ entry }) => unpatched(entry)).map(({ type }) => type));
    for (const { type, entry } of entries) if (!stuck.has(type)) carry(type, fieldOfEntry(entry));
  }
  return out;
}

/**
 * Whether a query is asked for its list alone though its author wrote a `stableUnder` that names
 * every field this mutation's own result has of its items: carrying the rest of what the list
 * shows leaves it alone. One that names fewer is asked whatever is carried when those change.
 * `starts`: what the `startPages()` calls of a feed definition declare, by the query's name.
 */
export function declaredStable(row: AfterMutation, starts: ReadonlyMap<string, readonly (readonly string[])[]>): boolean {
  if (row.outcome !== 'asked' || !row.feed || !('stableUnder' in row.feed)) return false;
  const { declared, stableUnder } = row.feed;
  const written = declared === undefined ? starts.get(row.query) ?? [] : declared === 'none' ? [] : [declared as readonly string[]];
  return written.some((fields) => stableUnder.every((field) => fields.includes(field)));
}

/**
 * The clauses on each member of an interface or union the result may name, with the same rule
 * but for the member (`when the result names a Bot: link to Bot from Issue`, the same for a User):
 * one clause, `when the result names a Bot or a User: link to it from Issue`.
 */
function mergeNamed<R extends { readonly rule: string; readonly when?: string | undefined; readonly type: string }>(why: readonly R[]): R[] {
  const out: R[] = [];
  const groups = new Map<string, { types: string[]; index: number }>();
  for (const reason of why) {
    const at = new RegExp(`\\b${reason.type}\\b`);
    if (reason.when !== resultNames(reason.type) || !at.test(reason.rule)) {
      out.push(reason);
      continue;
    }
    const template = reason.rule.replace(at, '\u0000');
    const group = groups.get(template);
    if (group) group.types.push(reason.type);
    else {
      groups.set(template, { types: [reason.type], index: out.length });
      out.push(reason);
    }
  }
  for (const [template, { types, index }] of groups) {
    if (types.length < 2) continue;
    const listed = `${types.slice(0, -1).map(withArticle).join(', ')} or ${withArticle(types.at(-1)!)}`;
    out[index] = { ...out[index]!, when: `when the result names ${listed}`, rule: template.replace('\u0000', 'it') };
  }
  return out;
}

/** The lines `tactiql print <mutation>` prints after the document. */
export function afterMutationLines(field: string, rows: readonly AfterMutation[], others: number, cache: MutationCache = 'document'): string[] {
  if (!rows.length) return [];
  const lines = [`# after ${field}, with ${cache === 'graphcache' ? 'Graphcache' : "urql's document cache"} (mounted queries):`];
  for (const row of rows) {
    if (row.outcome === 'patched') {
      const unless = row.unlessMoved ? ` (asked again when the result sets ${row.unlessMoved.join(' or ')} to another object than it has, carrying less of it than the query reads)` : '';
      lines.push(`#   ${row.query}: updated from the result${unless}`);
      continue;
    }
    // One line per query: the reasons that always hold first, then each condition with its reasons.
    const groups = new Map<string, string[]>();
    for (const reason of mergeNamed(row.why)) {
      const rules = groups.get(reason.when ?? '') ?? [];
      if (!rules.includes(reason.rule)) rules.push(reason.rule);
      groups.set(reason.when ?? '', rules);
    }
    const parts = [...groups].sort(([a], [b]) => (a ? 1 : 0) - (b ? 1 : 0)).map(([when, rules]) => `${when ? `${when}: ` : ''}${rules.join(', ')}`);
    const feed = row.feed ? ` (${feedNote(row.feed).text})` : '';
    lines.push(`#   ${row.query}: asked again${parts[0]!.startsWith('when ') ? ' ' : ': '}${parts.join('; ')}${feed}`);
  }
  if (others) lines.push(`#   (${others} other quer${others === 1 ? 'y holds' : 'ies hold'} none of its types: never asked again)`);
  const narrowed = rows.filter((row) => row.narrow);
  if (narrowed.length) {
    lines.push(`# an interface or union in the result carries what other queries read only of the types the code narrows it to:`);
    for (const row of narrowed) lines.push(`#   ${row.query}: updated from the result where the code narrows what ${field} returns to ${row.narrow!.join(' or ')} (\`if (x.__typename === '${row.narrow![0]}')\`)`);
  }
  const notes = rows.filter((row) => row.onlyLinked);
  if (notes.length) {
    lines.push('# note, about a possible future rule where links in a result do not count as returned:');
    for (const row of notes) {
      const types = row.onlyLinked!;
      // The words of the run time's `cause.rule` for such a request.
      const holds = row.why.some((each) => each.when?.startsWith('when it holds'));
      lines.push(`#   ${row.query}: ${types.join(', ')} only named by the result${holds ? ' (where it holds none of the objects it reads)' : ''}`);
    }
  }
  return lines;
}

/** Whether a query is asked again once a mutation call succeeds, and each reason. */
export interface MutationAsk {
  readonly query: string;
  readonly asked: 'yes' | 'no' | 'may';
  readonly why: readonly string[];
}

/**
 * Per query of the project: whether it is asked again once a mutation call succeeds, with
 * urql's document cache, from all the call says. Without `refetch`, the cache's rule
 * (`afterMutation`; a reason with a condition is "may"); with `false` or `[]` none; with a
 * list of types the queries that can hold one; one the compiler cannot read "may". An insert
 * asks again whatever `refetch` says; the patch asks the queries that show a field it writes
 * (`patchAsks`). "yes" where any reason asks, "may" where one might, else "no".
 * `rule`: the cache's rule as the project's cache has it, where the caller computed it (with
 * Graphcache, `afterMutationGraphcache`: a query the rule does not name is asked by none of it).
 */
/**
 * Whether a reason is an empty list or a null link (`list of Ticket`, asked where it shows none) of
 * a type the call removes (`remove`): an object the call removes belongs in no place, and the run
 * time's `nullPlace` does not ask it for one. Print and the snapshot leave such a reason out.
 */
export function placeOfRemoved(why: { readonly rule: string; readonly when?: string | undefined }, removes: readonly string[] | undefined): boolean {
  return /^when it (holds|shows) no /.test(why.when ?? '') && (removes ?? []).some((type) => why.rule === `list of ${type}` || why.rule.startsWith(`link to ${type} from `));
}

export function mutationAsks(
  call: PatchCall & {
    readonly entities?: ResultEntities | undefined;
    readonly typenames: readonly string[];
    readonly directResultTypes?: readonly string[] | undefined;
    readonly namedResultTypes?: readonly string[] | undefined;
    readonly abstractResultTypes?: readonly string[] | undefined;
  },
  queries: readonly { readonly name: string; readonly typenames: readonly string[]; readonly places?: QueryPlaces | undefined; readonly pagedBy?: readonly string[] | undefined; readonly document?: string | undefined }[],
  reaches: readonly PatchReach[] = [],
  rule?: { readonly cache: MutationCache; readonly rows: readonly AfterMutation[] },
): MutationAsk[] {
  const refetch = call.refetch ?? { kind: 'none' as const };
  const inserting = insertsAsk(call);
  // An insert asks its own list, not what the cache's rule would: `refetch` decides those.
  const rows = refetch.kind === 'none' || refetch.kind === 'unknown'
    ? rule?.rows ?? afterMutation(call.entities, call.typenames, queries, call.directResultTypes, call.namedResultTypes, call.abstractResultTypes)
    : [];
  const byType = rule?.cache !== 'graphcache';
  const typenamesOf = (name: string) => queries.find((query) => query.name === name)?.typenames ?? [];
  return queries.map((query) => {
    const reasons: { asked: 'yes' | 'may'; why: string }[] = [];
    const row = rows.find((each) => each.query === query.name);
    // What the cache's rule asks: every query of the result's types where the rule does not apply.
    // A feed asked for its list alone is left alone where its stableUnder names what the mutation changes: the data decides.
    // Definite where its call writes its stableUnder (none: asked as any list).
    const feed = row?.feed && !('pagedBy' in row.feed) ? feedNote(row.feed) : undefined;
    const kept = row?.why.filter((why) => !placeOfRemoved(why, call.removes));
    const ruled: { asked: 'yes' | 'may'; why: string }[] = row
      ? row.outcome === 'asked'
        ? kept!.map((why) => ({
            asked: why.when || feed?.may ? 'may' as const : 'yes' as const,
            why: why.when ? `${why.rule} (${why.when})` : feed ? `${why.rule} (${feed.text})` : why.rule,
          }))
        // In the request log's words (`Ticket.assignee changed`).
        : (row.unlessMoved ?? []).map((link) => ({ asked: 'may' as const, why: `${link} changed (when the result sets it to another object than it has, carrying less of it than the query reads)` }))
      : byType && !rows.length && query.typenames.some((type) => call.typenames.includes(type))
        ? [{ asked: 'yes' as const, why: `it can hold ${query.typenames.filter((type) => call.typenames.includes(type)).join(', ')}` }]
        : [];
    // `remove`: a query that holds the removed object is asked again, by the runtime's words.
    for (const type of call.removes ?? []) {
      if (query.typenames.includes(type)) ruled.push({ asked: 'may', why: `${type} removed (when it holds ${theObject(type)} the call removes)` });
    }
    // `remove: { from: feed }`: that feed alone.
    for (const type of call.removesFromFeed ?? []) {
      if (!query.pagedBy || !query.typenames.includes(type)) continue;
      // A feed the compiler follows: that one, where it holds the object (as a remove from every list).
      if (!call.removesFromFeeds) ruled.push({ asked: 'may', why: `${type} removed (when it is the feed the call removes from)` });
      else if (call.removesFromFeeds.includes(query.name)) ruled.push({ asked: 'may', why: `${type} removed (when it holds ${theObject(type)} the call removes)` });
    }
    if (refetch.kind === 'none') reasons.push(...ruled);
    // `remove: { from: list }`: the query that holds that list; whatever `refetch` says where a page reads its count (TACTIQL1363).
    reasons.push(...removeReasons(call.removesFromLists ?? [], query, refetch.kind !== 'none'));
    // What the patch asks of this query: with a list of types in `refetch`, that list says it alone.
    const patched = refetch.kind === 'types' && !inserting ? [] : reaches.flatMap((reach) => patchAsks(reach, call, typenamesOf)).filter((ask) => ask.query === query.name && ask.asked !== 'no');
    if (refetch.kind === 'unknown') {
      reasons.push(...ruled.map((reason) => ({ asked: 'may' as const, why: `${reason.why}, unless refetch (\`${refetch.text}\`) says otherwise` })));
      // A list of types asks every query that can hold one of them, whatever the result: beside the rule's own reasons (a null place).
      if (!patched.length && query.typenames.length) {
        reasons.push({ asked: 'may', why: `refetch is \`${refetch.text}\`, decided when the call runs: a list of types asks the queries that can hold one (this one holds ${query.typenames.join(', ')})` });
      }
    } else if (refetch.kind === 'types') {
      const held = query.typenames.filter((type) => refetch.types.includes(type));
      if (held.length) reasons.push({ asked: 'yes', why: `refetch: ${typesText(refetch.types)} names ${held.join(', ')}` });
    }
    for (const ask of patched) reasons.push({ asked: ask.asked as 'yes' | 'may', why: ask.why });
    // The lists the call inserts into: asked whatever `refetch` says, unless the insert is quiet.
    reasons.push(...insertReasons(call.insertsInto ?? [], query));
    const asked = reasons.some((reason) => reason.asked === 'yes') ? 'yes' : reasons.length ? 'may' : 'no';
    return { query: query.name, asked, why: [...new Set(reasons.filter((reason) => asked !== 'yes' || reason.asked === 'yes').map((reason) => reason.why))] };
  });
}

/** A query that keeps an older value after a mutation, and the fields: the result does not have them and nothing asks (see `keptAfter`). */
export interface KeptAfter {
  readonly query: string;
  readonly fields: readonly string[];
}

/**
 * After a call that says itself what is asked again (`refetch: false`, a list of types): the
 * queries it leaves alone that show a field of an object it returns which its result does not
 * have, and its `patch` does not write. If the mutation changed that field on the server, such
 * a query shows the old value until it is next asked. The compiler cannot know what a mutation
 * changes; it names the fields, and the code reads (or writes optimistically) the ones that do.
 */
export function keptAfter(
  operation: PatchCall & {
    readonly entities?: ResultEntities | undefined;
    readonly typenames: readonly string[];
    readonly directResultTypes?: readonly string[] | undefined;
    readonly patch?: Readonly<Record<string, readonly string[]>> | undefined;
  },
  asks: readonly MutationAsk[],
  selections: (query: string, type: string) => readonly string[] | undefined,
): KeptAfter[] {
  const kind = operation.refetch?.kind ?? 'none';
  if (kind !== 'false' && kind !== 'types') return [];
  // An object the result only names (`author { id }`) is a link: the call returned another object, not a changed one.
  const returned = Object.entries(operation.entities ?? {}).filter(([type, entity]) => operation.typenames.includes(type) && entity.keys.length &&
    (!operation.directResultTypes?.length || operation.directResultTypes.includes(type) || entity.fields.some((name) => !entity.keys.includes(name))));
  return asks.flatMap(({ query, asked }) => {
    if (asked === 'yes') return [];
    const fields = returned.flatMap(([type, entity]) => (selections(query, type) ?? [])
      .filter((entry) => (unpatched(entry) || !entity.fields.includes(entry)) && !operation.patch?.[type]?.includes(fieldOfEntry(entry)))
      .map((entry) => `${type}.${entry}`));
    return fields.length ? [{ query, fields }] : [];
  });
}

/** `tactiql print`'s lines for `keptAfter`. */
export function keptLines(kept: readonly KeptAfter[]): string[] {
  if (!kept.length) return [];
  return ['# not in the result, so if the mutation changes them these queries show the old value until they are next asked (read the field from the result, or name it in optimistic):',
    ...kept.map(({ query, fields }) => `#   ${query}: ${fields.join(', ')}`)];
}

export const refetchText = (refetch: RefetchOption) =>
  refetch.kind === 'false' ? 'false' : refetch.kind === 'types' ? typesText(refetch.types) : refetch.kind === 'unknown' ? `\`${refetch.text}\`` : 'none';

/**
 * `tactiql print`'s lines for what is asked again after a mutation call that gives `refetch`,
 * in place of the cache's rule (`afterMutationLines`), which applies only without it: `false`
 * asks nothing (an insert's list still is), a list of types the queries that can hold one of
 * them, and one the compiler cannot read is decided when the call runs.
 */
export function refetchLines(
  field: string,
  call: PatchCall,
  queries: readonly { readonly name: string; readonly typenames: readonly string[] }[],
  rows: readonly AfterMutation[],
): string[] | undefined {
  const refetch = call.refetch;
  if (!refetch || refetch.kind === 'none') return undefined;
  const inserting = insertsAsk(call);
  const none = refetch.kind === 'types' && !refetch.types.length;
  if ((refetch.kind === 'false' || none) && call.insertsInto?.length) {
    // Each list it inserts into: left alone where the insert is quiet (`Inserted.quiet`), else asked to confirm the row.
    const lines = [refetch.kind === 'false'
      ? `# after ${field}: refetch: false, so no query is asked again${inserting ? ' but where the list the call inserts into is asked' : ''}:`
      : `# after ${field}: refetch: [], so ${inserting ? 'the inserted list is asked to confirm the row; nothing else' : 'no query is asked again'}:`];
    for (const target of call.insertsInto) {
      const name = target.list;
      // A result that can have null in place of the object asks nothing then (a create the server refused).
      const when = target.when ? ` when ${target.when}` : '';
      if (target.appends) lines.push(`#   ${name}: ${unlessCursor}${target.when ? `; only ${when.trim()}` : ''}`);
      else if (target.asks) lines.push(`#   ${name}: asked again${when}: ${target.asks} (TACTIQL1363)`);
      else if (target.quiet === undefined) {
        lines.push(refetch.kind === 'false'
          ? `#   ${name}: asked again: the result has no ${target.type} to take the row's place (TACTIQL1360)`
          : `#   ${name}: asked again to confirm the row${when} (refetch: false would leave it at insert.at)`);
      } else if (target.full === undefined) lines.push(`#   ${name}: not asked again: ${target.quiet}`);
      else lines.push(`#   ${name}: asked when it shows ${target.full === true ? 'as many items as first asks for' : `the ${target.full} items first: ${target.full} asks for`}${target.when ? ` and ${target.when}` : ''} (the row at the end would not be in its answer), else not asked again: ${target.quiet}`);
    }
    return lines;
  }
  const counted = (call.removesFromLists ?? []).filter((target) => target.asks);
  if ((refetch.kind === 'false' || none) && counted.length) {
    // A list the call removes from whose count a page reads: asked whatever refetch says.
    return [`# after ${field}: refetch: ${refetchText(refetch)}, so no query is asked again but where the list the call removes from is asked:`,
      ...counted.map((target) => `#   ${target.list}: asked again: ${target.asks} (TACTIQL1363)`)];
  }
  if (refetch.kind === 'false' || (refetch.kind === 'types' && !refetch.types.length)) {
    return [`# after ${field}: refetch: ${refetchText(refetch)}, so no query is asked again${inserting ? ' but the list the call inserts into' : ''}`];
  }
  if (refetch.kind === 'types') {
    const asked = queries.filter((query) => query.typenames.some((type) => refetch.types.includes(type)));
    const lines = [`# after ${field}: refetch: ${typesText(refetch.types)}, so the queries that can hold one of them are asked again${inserting ? ', and the list the call inserts into' : ''}:`];
    // In the request log's words (`cause.rule`).
    for (const query of asked) lines.push(`#   ${query.name}: refetch: ${typesText(refetch.types)} names ${query.typenames.filter((type) => refetch.types.includes(type)).join(', ')}`);
    const others = queries.length - asked.length;
    if (others) lines.push(`#   (${others} other ${others === 1 ? 'query holds' : 'queries hold'} none of them: not asked again)`);
    return lines;
  }
  const asked = rows.filter((row) => row.outcome === 'asked');
  const lines = [`# after ${field}: refetch is \`${refetch.text}\`, decided when the call runs: false asks no query again, a list of types the queries that can hold one of them` +
    (asked.length ? ", and undefined what urql's document cache asks again:" : '')];
  for (const row of asked) lines.push(`#   ${row.query}: may be asked again`);
  return lines;
}
