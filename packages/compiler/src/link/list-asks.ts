/**
 * What a mutation call's `insert`, `remove` and `patch` ask again, and where a `<Later>` part mounts after it, for
 * `tactiql print` and the request log: the lists it inserts into or removes from, the fields it patches, and the
 * queries that read them.
 */
import type { RefetchOption } from '../analysis/mutation-options.ts';
import {
  isAbstractType,
  Kind,
  parse,
  TypeInfo,
  visit,
  visitWithTypeInfo,
} from 'graphql';
import type { SchemaModel } from '../schema/schema.ts';
import { refetchText } from './refetch-rule.ts';
import { countsAsReturned, type QueryPlaces, type ResultEntities, sorted } from './query-places.ts';

/** A field a mutation call's `patch` writes, and the queries that read it (for `tactiql print`). */
export interface PatchReach {
  /** `Todo.commentCount`; `Query.openCount` for the root's own values. */
  readonly field: string;
  readonly queries: readonly string[];
  /** The mutation's result carries the field on objects of the type it returns: where the patch names one, the result's value wins. */
  readonly carried: boolean;
}

/**
 * The queries that read each field `patch` writes: at run time those that show a patched
 * object (the root: every one of them) are asked again once the mutation succeeds, unless
 * the result carries the field. A field no query reads changes nothing on screen.
 */
export function patchReaches(
  schema: SchemaModel,
  writes: Readonly<Record<string, readonly string[]>>,
  entities: ResultEntities | undefined,
  queries: readonly { readonly name: string; readonly document: string }[],
): PatchReach[] {
  const wanted = new Set(Object.entries(writes).flatMap(([type, fields]) => fields.map((field) => `${type}.${field}`)));
  const readers = new Map<string, Set<string>>([...wanted].map((field) => [field, new Set<string>()]));
  for (const query of queries) {
    const info = new TypeInfo(schema.schema);
    visit(parse(query.document), visitWithTypeInfo(info, {
      Field(node) {
        const parent = info.getParentType();
        if (!parent) return;
        // A field read on an interface or union is read on each of its object types.
        const owners = isAbstractType(parent) ? schema.schema.getPossibleTypes(parent).map((type) => type.name) : [parent.name];
        for (const owner of owners) readers.get(`${owner}.${node.name.value}`)?.add(query.name);
      },
    }));
  }
  return [...wanted].map((field) => {
    const [type, name] = field.split('.') as [string, string];
    return { field, queries: [...readers.get(field)!].sort(), carried: !!entities?.[type]?.fields.includes(name) };
  });
}

/**
 * A list a mutation call inserts into, as `tactiql print` and the request log name it:
 * `Query.todos` (a root list, with `key` its response key: the arguments it is read with),
 * `Ticket.comments` (a list of an object), or `the feed` (`insert: { into: feed }`).
 */
export interface InsertTarget {
  readonly list: string;
  /** The type of its items. */
  readonly type: string;
  /** A root list's response key (`todos_63f06fd0`): the queries that select it hold the list. */
  readonly key?: string | undefined;
  /** `into: feed`: the pages operations of the feed, where the compiler follows it to its every `startPages()`. */
  readonly feeds?: readonly string[] | undefined;
  /**
   * Asked nothing again, in the request log's words: an insert with `refetch: false` whose
   * result has an object to take the row's place.
   */
  readonly quiet?: string | undefined;
  /** Quiet, but an end insert into a list its `first` bounds: asked when it shows all of it (the number, or true where it is no literal). */
  readonly full?: number | true | undefined;
  /** At the end of a `{ previous }` feed the compiler cannot tell the paging of: asked unless it pages by cursor. */
  readonly appends?: 'unknown' | undefined;
  /** Where the result can have no object to insert (`createThread.thread is not null`): the list is asked only when it has one (see `insertedAt`). */
  readonly when?: string | undefined;
  /** Asked again whatever `refetch` says: a page reads what the row changes and the client cannot write (`LabelConnection.totalCount`, TACTIQL1363). */
  readonly asks?: string | undefined;
  /**
   * `remove: { from: list }` of a list read from one query's data where the call names it
   * (`issue.labels(...)`, `issue` of `startQuery()` in the same module): that query shows the list
   * when the call runs, so it is asked, where another that can hold the list may be.
   */
  readonly heldBy?: string | undefined;
}

/** The request log's rule for an insert at the end of a `{ previous }` feed paged by cursor. */
export const appendedRule = 'appended at the end of a { previous } feed';

export const unlessCursor = 'asked unless the feed pages by cursor (then the row is the newest and nothing is asked)';

/** The request log's rule for the row of a subscription's event (`insert` of a subscription). */
export const eventRule = (at: 'start' | 'end' | undefined) => `an event's row: it is at ${at === undefined ? 'insert.at' : `the ${at}`} until the list is next asked`;

/**
 * What each event of a subscription with `insert` or `remove` does to the lists on screen, as
 * `tactiql print` says it: the row goes in (or out) and nothing is asked.
 */
export function eventLines(field: string, call: { readonly insertsInto?: readonly InsertTarget[] | undefined; readonly removes?: readonly string[] | undefined; readonly removesFromFeed?: readonly string[] | undefined; readonly removesFromFeeds?: readonly string[] | undefined; readonly removesFromLists?: readonly InsertTarget[] | undefined; readonly unbrought?: readonly string[] | undefined }): string[] {
  const lines: string[] = [];
  for (const target of call.insertsInto ?? []) {
    const name = target.feeds?.length ? `the feed (${target.feeds.join(', ')})` : target.list;
    const at = target.quiet?.match(/at the (start|end)/)?.[1];
    lines.push(`# each ${field} event inserts into ${name}${at ? ` at its ${at}` : ''}: asked again: nothing (${target.quiet ?? eventRule(undefined)})`);
    if (target.full !== undefined) {
      lines.push(`#   where it shows ${target.full === true ? 'as many items as first asks for' : `the ${target.full} items first: ${target.full} asks for`}, the row is not shown: the server's list would not have it either`);
    }
  }
  if (call.removes?.length) lines.push(`# each ${field} event removes the ${call.removes.join(' or ')} it names from every list on screen: asked again: nothing`);
  if (call.removesFromFeed?.length) {
    const feeds = call.removesFromFeeds?.length ? ` (${call.removesFromFeeds.join(', ')})` : '';
    lines.push(`# each ${field} event removes the ${call.removesFromFeed.join(' or ')} it names from the feed${feeds}: asked again: nothing`);
  }
  for (const target of call.removesFromLists ?? []) lines.push(`# each ${field} event removes the ${target.type.replace(/ \| /g, ' or ')} it names from ${target.list}: asked again: nothing`);
  if (call.unbrought?.length) {
    // An event asks nothing again: a read it cannot carry shows the former value until something asks.
    // The object types `refetch` takes: the owner of a field, or the members of an interface or union.
    const types = [...new Set(call.unbrought.flatMap((each) => /members of \w+ \(([^)]+)\)/.exec(each)?.[1]?.split(', ') ?? [/^[_A-Za-z]\w*(?=\.)/.exec(each)?.[0] ?? []].flat()))];
    lines.push(`# a ${field} event cannot bring what queries read of: ${call.unbrought.join(', ')}; a screen that shows it keeps the former value ` +
      `where an event changes it (development warns where an event moves a link): refetch: [${types.map((type) => `'${type}'`).join(', ')}] asks the queries that hold one`);
  }
  return lines;
}

/** The request log's rule for a quiet insert with `refetch: false` (`Inserted.quiet` at run time). */
export const promisedRule = (at: 'start' | 'end' | undefined) => `you said refetch: false; the row is at ${at === undefined ? 'insert.at' : `the ${at}`} until the list is next asked`;

/** Whether the call's inserts ask again whatever `refetch` says: some list is not quiet, or is bounded. */
export function insertsAsk(call: PatchCall): boolean {
  if (!call.inserts) return false;
  const targets = call.insertsInto ?? [];
  return !targets.length || targets.some((target) => target.quiet === undefined || target.full !== undefined);
}

/**
 * The lists of a call's inserts (the compiler's checks of them), once each. `feedsOf` names the
 * pages operations a feed comes from, or nothing where the compiler cannot follow it to each.
 */
export function insertTargets<Check extends {
  readonly field: string;
  readonly type: string;
  readonly parents: readonly string[];
  readonly key?: string | undefined;
  readonly feed?: unknown;
  readonly place?: 'start' | 'end' | undefined;
  readonly previous?: true | undefined;
  readonly first?: number | true | undefined;
  readonly event?: unknown;
}>(
  checks: readonly Check[],
  root: string,
  feedsOf: (check: Check) => readonly string[] | undefined = () => undefined,
  /** `refetch: false`, and whether the result has an object of the type to take the row's place: undefined without `refetch: false`. */
  promised?: (check: Check) => boolean,
  /** An end insert into a `{ previous }` feed: whether that feed pages by cursor (asked nothing), undefined where the compiler cannot tell. */
  appendsTo?: (check: Check) => boolean | undefined,
  /** Where the result can have no object to insert, by type (see `insertedAt`): `when` on the target. */
  inserted: Readonly<Record<string, { readonly when?: string | undefined }>> = {},
  /** Why the list is asked again whatever `refetch` says (TACTIQL1363): a page reads what the row changes. */
  counted: (check: Check) => string | undefined = () => undefined,
): InsertTarget[] {
  const out = new Map<string, InsertTarget>();
  for (const check of checks) {
    const feeds = check.feed ? feedsOf(check) : undefined;
    const asks = check.event ? undefined : counted(check);
    // As the runtime decides (`Inserted.quiet`): refetch: false with an object in the result. (The end of a { previous }
    // feed is quiet too where it pages by cursor, which the run time knows by its parameter: print says asked.)
    // An event's row is the server's: it asks nothing, wherever it goes.
    const promise = !!check.event || (!asks && promised?.(check));
    const appends = check.event ? false : check.feed && check.previous && check.place === 'end' ? appendsTo?.(check) : false;
    const quiet = check.event ? { quiet: eventRule(check.place) } : promise ? { quiet: promisedRule(check.place) } : appends ? { quiet: appendedRule } : appends === undefined ? { appends: 'unknown' as const } : {};
    const full = promise && !check.feed && check.place !== 'start' && check.first !== undefined ? { full: check.first } : {};
    // A result that can have null in place of the object (a create the server refused) inserts nothing then, and asks nothing.
    const when = inserted[check.type]?.when;
    const target: InsertTarget = check.feed
      ? { list: 'the feed', type: check.type, ...(feeds ? { feeds: sorted(feeds) } : {}), ...quiet, ...(when ? { when } : {}) }
      : { list: `${check.parents.join(' | ')}.${check.field}`, type: check.type, ...(check.parents.length === 1 && check.parents[0] === root && check.key ? { key: check.key } : {}), ...quiet, ...full, ...(when ? { when } : {}), ...(asks ? { asks } : {}) };
    const id = `${target.list} ${target.key ?? ''} ${target.feeds?.join() ?? ''}`;
    // The same list twice: asked where either is.
    const before = out.get(id);
    out.set(id, before && (before.quiet === undefined || target.quiet === undefined) ? { ...target, quiet: undefined, full: undefined, appends: before.appends ?? target.appends } : target);
  }
  return [...out.values()].map((target) => Object.fromEntries(Object.entries(target).filter(([, value]) => value !== undefined)) as unknown as InsertTarget);
}

/**
 * The lists of a call's `remove: { from: list }` read from query data (the compiler's checks of
 * them), once each: the list, the types it takes out of it, and why it is asked again whatever
 * `refetch` says. A list a definition returns has no field: it is named as written.
 */
export function removeTargets<Check extends { readonly field: string; readonly into: string; readonly parents: readonly string[]; readonly key?: string | undefined; readonly removes?: readonly string[] | undefined }>(
  checks: readonly Check[],
  root: string,
  counted: (check: Check) => string | undefined = () => undefined,
  heldBy: (check: Check) => string | undefined = () => undefined,
): InsertTarget[] {
  const out = new Map<string, InsertTarget>();
  for (const check of checks) {
    const asks = counted(check);
    const held = heldBy(check);
    const target: InsertTarget = {
      list: check.field ? `${check.parents.join(' | ')}.${check.field}` : check.into,
      type: (check.removes ?? []).join(' | '),
      ...(check.parents.length === 1 && check.parents[0] === root && check.key ? { key: check.key } : {}),
      ...(asks ? { asks } : {}),
      ...(held !== undefined ? { heldBy: held } : {}),
    };
    const id = `${target.list} ${target.key ?? ''}`;
    // The same list removed from twice, from the data of two queries (or once of none): neither holds it surely.
    const before = out.get(id);
    if (before && before.heldBy !== target.heldBy) {
      const { heldBy: _, ...rest } = target;
      out.set(id, rest);
    } else out.set(id, target);
  }
  return [...out.values()];
}

/** The response keys a query's document selects at its root (`todos_63f06fd0`, `viewer`). */
const rootKeysOf = (() => {
  const known = new Map<string, ReadonlySet<string>>();
  return (document: string): ReadonlySet<string> => {
    let keys = known.get(document);
    if (!keys) {
      keys = new Set();
      try {
        for (const definition of parse(document).definitions) {
          if (definition.kind !== Kind.OPERATION_DEFINITION) continue;
          for (const selection of definition.selectionSet.selections) if (selection.kind === Kind.FIELD) (keys as Set<string>).add(selection.alias?.value ?? selection.name.value);
        }
      } catch { /* not a document: no keys */ }
      known.set(document, keys);
    }
    return keys;
  };
})();

/**
 * Whether a query can hold the list `list` of `type` (`Issue.labels`, `Issue | PullRequest.labels`
 * for a field of several types): read without arguments, with them, or as a connection's edges or nodes.
 */
const holdsList = (places: QueryPlaces | undefined, type: string, list: string) => {
  const place = places?.open.get(type);
  if (!place) return false;
  const dot = list.lastIndexOf('.');
  const each = list.includes(' | ') ? list.slice(0, dot).split(' | ').map((parent) => `${parent}${list.slice(dot)}`) : [list];
  return [list, ...each].some((one) => place.lists.has(one) || place.held.has(one));
};

/**
 * Why a query is asked again for a list the call inserts into, as the runtime asks it (`inserts
 * into Query.todos`): a root list where the query selects it with the same arguments; a list of
 * an object, or the feed, where the query can hold it (the data and the feed decide).
 */
export function insertReasons(targets: readonly InsertTarget[], query: { readonly name: string; readonly typenames: readonly string[]; readonly places?: QueryPlaces | undefined; readonly pagedBy?: readonly string[] | undefined; readonly document?: string | undefined }): { asked: 'yes' | 'may'; why: string }[] {
  const reasons: { asked: 'yes' | 'may'; why: string }[] = [];
  // A result that can have no object to insert (`createThread { thread: null, errors }`) inserts nothing and asks nothing.
  const push = (target: InsertTarget, asked: 'yes' | 'may', why: string, when?: string) => {
    const conditions = [when, target.when].filter(Boolean);
    reasons.push({ asked: conditions.length ? 'may' : asked, why: conditions.length ? `${why} (when ${conditions.join(' and ')})` : why });
  };
  for (const target of targets) {
    if (target.quiet !== undefined && target.full === undefined) continue;
    if (target.full !== undefined) {
      const bound = target.full === true ? 'as many items as first asks for' : `the ${target.full} items first: ${target.full} asks for`;
      const holds = target.key !== undefined ? !!query.document && rootKeysOf(query.document).has(target.key) : holdsList(query.places, target.type, target.list);
      if (holds) push(target, 'may', `inserts into ${target.list}`, `it shows ${bound}`);
      continue;
    }
    if (target.key !== undefined) {
      if (query.document && rootKeysOf(query.document).has(target.key)) push(target, 'yes', `inserts into ${target.list}`);
    } else if (target.list === 'the feed') {
      // A feed the compiler follows to its startPages(): that one, no other.
      if (target.appends) {
        if (target.feeds ? target.feeds.includes(query.name) : query.pagedBy && query.typenames.includes(target.type)) {
          const conditions = [target.feeds ? 'it pages by offset' : 'it is the feed the call inserts into, and pages by offset', target.when].filter(Boolean);
          reasons.push({ asked: 'may', why: `inserts into the feed (when ${conditions.join(' and ')}: by cursor the row is the newest and nothing is asked)` });
        }
      } else if (target.feeds) {
        if (target.feeds.includes(query.name)) push(target, 'yes', 'inserts into the feed');
      } else if (query.pagedBy && query.typenames.includes(target.type)) push(target, 'may', 'inserts into the feed', 'it is the feed the call inserts into');
    } else if (holdsList(query.places, target.type, target.list)) {
      const parent = target.list.slice(0, target.list.lastIndexOf('.'));
      push(target, 'may', `inserts into ${target.list}`, `it holds the ${parent.includes(' | ') ? 'object' : parent} the call inserts into`);
    }
  }
  return reasons;
}

/**
 * Why a query is asked again for a list the call's `remove: { from: list }` takes an object out
 * of: a root list where the query selects it, a list of an object where the query can hold it.
 * `counted`: only those asked whatever `refetch` says (TACTIQL1363), with that reason.
 */
export function removeReasons(targets: readonly InsertTarget[], query: { readonly name?: string | undefined; readonly typenames: readonly string[]; readonly places?: QueryPlaces | undefined; readonly document?: string | undefined }, counted = false): { asked: 'yes' | 'may'; why: string }[] {
  const reasons: { asked: 'yes' | 'may'; why: string }[] = [];
  for (const target of targets) {
    if (counted && !target.asks) continue;
    const parent = target.list.slice(0, target.list.lastIndexOf('.'));
    // A list of an object: where the query can hold that list.
    const holds = target.key !== undefined
      ? !!query.document && rootKeysOf(query.document).has(target.key)
      : target.type.split(' | ').some((type) => holdsList(query.places, type, target.list));
    if (!holds) continue;
    const why = `${target.type} removed from ${target.list}${counted ? `: ${target.asks}` : ''}`;
    // A root list the query selects, or the query whose data the call read the list from: it shows the list.
    const surely = target.key !== undefined || (target.heldBy !== undefined && target.heldBy === query.name);
    reasons.push(surely ? { asked: 'yes', why } : { asked: 'may', why: `${why} (when it holds the ${parent.includes(' | ') ? 'object' : parent} the call removes from)` });
  }
  return reasons;
}

/** What a mutation call says about what is asked again after it: its `refetch`, and whether it inserts into a list. */
export interface PatchCall {
  readonly refetch?: RefetchOption | undefined;
  readonly inserts?: boolean | undefined;
  /** The lists it inserts into: a query that holds one is asked again, whatever `refetch` says. */
  readonly insertsInto?: readonly InsertTarget[] | undefined;
  /** The types of the objects its `remove` takes out of lists: a query that holds one is asked again. */
  readonly removes?: readonly string[] | undefined;
  /** The types its `remove: { from: feed }` takes out of that feed only: the feed is asked again, no other query. */
  readonly removesFromFeed?: readonly string[] | undefined;
  /** The pages operations of those feeds, where the compiler follows each to its `startPages()`. */
  readonly removesFromFeeds?: readonly string[] | undefined;
  /** The lists read from query data its `remove: { from: list }` takes objects out of: a query that holds one is asked again. */
  readonly removesFromLists?: readonly InsertTarget[] | undefined;
}

/** Whether a query that shows a field of the patch is asked again once the mutation succeeds, and why. */
export interface PatchAsk {
  readonly query: string;
  readonly asked: 'yes' | 'no' | 'may';
  readonly why: string;
}

export const typesText = (types: readonly string[]) => `[${types.map((type) => `'${type}'`).join(', ')}]`;

/**
 * Per query that reads a field the patch writes: whether the runtime asks it again once the
 * mutation succeeds. As the runtime decides: an insert in the call asks whatever `refetch`
 * says; `refetch: false` asks none; a list of types asks the queries that can hold one of
 * them; without `refetch` each is asked. Where the result carries the field, only the data
 * says (the patched object may be the one it returns); a `refetch` the compiler cannot read
 * is decided when the call runs.
 */
export function patchAsks(reach: PatchReach, call: PatchCall, typenamesOf: (query: string) => readonly string[]): PatchAsk[] {
  const refetch = call.refetch ?? { kind: 'none' as const };
  return reach.queries.map((query) => {
    let ask: PatchAsk;
    if (insertsAsk(call) && refetch.kind !== 'none') ask = { query, asked: 'yes', why: `patch writes ${reach.field}: the call inserts into a list, which asks again whatever refetch says` };
    else if (refetch.kind === 'false') ask = { query, asked: 'no', why: 'refetch: false' };
    else if (refetch.kind === 'types' && !refetch.types.length) ask = { query, asked: 'no', why: 'refetch: [] names no type' };
    else if (refetch.kind === 'types') {
      const held = typenamesOf(query).filter((type) => refetch.types.includes(type));
      ask = held.length
        ? { query, asked: 'yes', why: `refetch: ${typesText(refetch.types)} names ${held.join(', ')}` }
        : { query, asked: 'no', why: `it holds none of the types refetch: ${typesText(refetch.types)} names` };
    } else if (refetch.kind === 'unknown') {
      ask = { query, asked: 'may', why: `refetch is \`${refetch.text}\`, decided when the call runs: asked unless it is false or a list of types the query cannot hold` };
    } else ask = { query, asked: 'yes', why: `patch writes ${reach.field}` };
    if (ask.asked === 'yes' && reach.carried) {
      const [type, name] = reach.field.split('.');
      ask = {
        query,
        asked: 'may',
        why: `not when the patched ${type} is the one the result returns: the result carries ${name}, and its value shows; another ${type} is asked`,
      };
    }
    return ask;
  });
}

/** `tactiql print`'s lines for a mutation call's `patch`. */
export function patchLines(field: string, reaches: readonly PatchReach[], call: PatchCall = {}, typenamesOf: (query: string) => readonly string[] = () => []): string[] {
  if (!reaches.length) return [];
  const refetch = call.refetch ?? { kind: 'none' as const };
  const inserting = insertsAsk(call);
  const then = inserting && refetch.kind !== 'none'
    ? `refetch: ${refetchText(refetch)}, but the call inserts into a list, so on success the queries that show a field it writes are asked again`
    : refetch.kind === 'false' || (refetch.kind === 'types' && !refetch.types.length)
      ? `refetch: ${refetchText(refetch)}, so none is asked again: what it writes shows until a request sent after the mutation answers for each query (refetch(query), a poll, new variables)`
      : refetch.kind === 'types'
        ? `on success the queries that show a field it writes and can hold a type refetch: ${typesText(refetch.types)} names are asked again`
        : refetch.kind === 'unknown'
          ? `refetch is \`${refetch.text}\`, decided when the call runs: on success the queries that show a field it writes may be asked again`
          : 'on success the queries that show a field it writes are asked again';
  const lines = [`# patch of ${field}: shown while it runs, taken back if it fails; ${then}`];
  for (const reach of reaches) {
    if (!reach.queries.length) {
      lines.push(`#   ${reach.field}: read by no query, so it changes nothing on screen`);
      continue;
    }
    const asks = patchAsks(reach, call, typenamesOf);
    const said = (ask: PatchAsk) => ask.asked === 'yes' ? `asked again: ${ask.why}` : ask.asked === 'no' ? `not asked again: ${ask.why}` : `may be asked again: ${ask.why}`;
    // What the header says already goes without saying; otherwise each query says what happens to it.
    const plain = (ask: PatchAsk) => (ask.asked === 'yes' && (refetch.kind === 'none' || inserting)) ||
      (ask.asked === 'no' && !inserting && (refetch.kind === 'false' || (refetch.kind === 'types' && !refetch.types.length)));
    const first = asks[0]!;
    if (asks.every(plain)) lines.push(`#   ${reach.field}: read by ${reach.queries.join(', ')}`);
    else if (asks.every((ask) => ask.asked === first.asked && ask.why === first.why)) lines.push(`#   ${reach.field}: read by ${reach.queries.join(', ')} (${said(first)})`);
    else lines.push(`#   ${reach.field}: read by ${asks.map((ask) => (plain(ask) ? ask.query : `${ask.query} (${said(ask)})`)).join(', ')}`);
  }
  return lines;
}

/** What makes a cached result from before a mutation call older: a query that mounts later with one asks once. */
export interface LaterMount {
  /** Per type: the keyed objects the result returns, the objects `remove` takes out, the types `refetch` names. */
  readonly types: readonly string[];
  /** Per field: what `patch` writes beside the result (a query that holds the type but reads none of these keeps its cache). */
  readonly fields: readonly string[];
  /** The call inserts into a list: the queries that can hold what it inserts. */
  readonly inserts?: true;
  /** Of `types`, those the result names by key alone (`subject { id }` of an interface): `tactiql print` counts them when there are many. */
  readonly keyOnly?: readonly string[];
}

/**
 * What the run time marks older when the call succeeds (`patched` in optimistic.ts): a query
 * not mounted then, whose cached result is from before it, asks once on its next mount
 * (request log: `stale: patch`). The result's objects count per type: the result may change
 * what it does not carry, as the rule says of a query on screen. `patch` counts per field.
 */
export function laterMount(entities: ResultEntities | undefined, call: PatchCall, reaches: readonly PatchReach[]): LaterMount | undefined {
  // A call that says nothing beyond its result: urql's document cache lets go of what it would ask, as without tactiql.
  const removed = [...(call.removes ?? []), ...(call.removesFromFeed ?? []), ...(call.removesFromLists ?? []).flatMap((target) => target.type.split(' | '))];
  if (!reaches.length && !call.refetch && !removed.length && !call.inserts) return undefined;
  const types = new Set(Object.entries(entities ?? {}).filter(([type, entity]) => countsAsReturned(type, entity)).map(([type]) => type));
  for (const type of removed) types.add(type);
  if (call.refetch?.kind === 'types') for (const type of call.refetch.types) types.add(type);
  const fields = reaches.filter((reach) => reach.queries.length && !types.has(reach.field.split('.')[0]!)).map((reach) => reach.field);
  const keyOnly = [...types].filter((type) => entities?.[type]?.fields.every((name) => entities[type]!.keys.includes(name)));
  return types.size || fields.length || call.inserts
    ? { types: sorted(types), fields: sorted(fields), ...(call.inserts ? { inserts: true as const } : {}), ...(keyOnly.length ? { keyOnly: sorted(keyOnly) } : {}) }
    : undefined;
}

/** More types than this that a result names by key alone are counted in `tactiql print`, not named. */
const NAMED_BY_KEY = 5;

/**
 * `tactiql print`'s line for `laterMount`. Types the result names by key alone are counted when
 * there are more than a few (`subject: Node` of GitHub's `addComment` names hundreds).
 */
export function laterMountLine(later: LaterMount | undefined): string[] {
  if (!later) return [];
  const counted = (later.keyOnly?.length ?? 0) > NAMED_BY_KEY ? new Set(later.keyOnly) : undefined;
  const named = counted ? later.types.filter((type) => !counted.has(type)) : later.types;
  const byKey = counted ? `any of ${counted.size} types the result names by key alone (tactiql print --json lists them)` : '';
  const what = [
    ...(later.types.length ? [`can hold ${[...named, ...(byKey ? [byKey] : [])].join(' or ')}`] : []),
    ...(later.fields.length ? [`reads ${later.fields.join(' or ')}`] : []),
    ...(later.inserts ? ['can hold what it inserts'] : []),
  ].join(', or ');
  // urql's document cache lets go of what it would ask; what a cache keeps is asked as older (request log: `stale: patch`).
  return [`# a query not mounted when it succeeds that ${what} asks once when it next mounts with a cached result from before it`];
}
