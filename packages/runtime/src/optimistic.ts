/**
 * Optimistic updates: while a mutation called with `optimistic` runs, the objects its
 * literal names show the values it gives, in every mounted query and feed of the
 * client. The store keeps a stack of overlays per urql client, ordered by when their
 * mutations started; `patch` applies them where `startQuery()` and `startPages()` hand
 * out data, copying only along the paths to the objects they change.
 *
 * The hard part is letting go. A mutation that succeeded leaves its overlay in place,
 * holding the values the server returned, until each query that shows the object has
 * data at least as new as the mutation: data that agrees with it (rule 1), data from a
 * request sent after the mutation settled (rule 2), or no one showing the query any
 * more (rule 3). A query with data from before that disagrees, and nothing newer on
 * its way, is requested again, once (rule 4, and the fetch that swallowed the cache's
 * refetch: urql drops a request for a query that is in flight already). While a
 * request from before is still on its way, the overlay stays, even over data that
 * agrees, so its late answer cannot bring the old value back. And while an earlier
 * mutation that writes the same field is still running, a confirmed overlay stays
 * over it: letting go would show the earlier one's value again. When that one
 * settles, the later overlay needs data from after that, as if it had just settled.
 *
 * That needs to know which request a result answers: urql can have two requests for
 * one query in flight (a fetch, and the refetch the cache asks for once a mutation
 * returns), and they can answer in any order. While any overlay exists, the store
 * gives each query operation a stamp that its result carries along (the operation's
 * context is copied, not replaced, on the way through the exchanges), and numbers it
 * when it reaches the exchanges on the client's `operations$`. Requests from before
 * the first overlay carry no stamp, and neither do requests of code that does not go
 * through the client's methods; stamps of an earlier run of overlays are as good as
 * none. Such a request is from before, and whether one may still be on its way is known
 * from what the views last received (stale, or still fetching) and from seeing it pass.
 *
 * Nothing here repeats without new input: a result is classified once, as it arrives;
 * a key is requested again only when nothing newer is on its way, and at most once per
 * overlay and settle (of the overlay's own mutation, or of an earlier one it covers)
 * that reaches the network; one urql drops because the key is in flight is asked again
 * only after that request answers, which is new input. The reviews a settle schedules
 * run once.
 *
 * With no overlay, nothing of this runs: `patch` returns the data it is given. The
 * client is left as it is until its first mutation; from then on its query operations
 * carry when they went to the network, for the staleness rule (see `mark`, `watch`).
 *
 * Overlays come from more than `optimistic`. Every mutation result and subscription event
 * patches the objects with key fields it has (`artifact.entities` lists the fields it
 * selects for that) into what is on screen: a confirmed overlay without a pending phase,
 * kept only where the data on screen does not agree yet. `remove` hides objects from
 * every list, `insert` shows one in a list, and a mutation that returns a scalar can name
 * the objects it changes (a typed patch): all of them overlays like the others, taken
 * back on failure, let go by the same rules. Overlays apply in the order their mutations
 * were called, so a `remove` hides what an earlier `insert` shows. An insert's list is
 * refetched whatever it shows, and once the mutation returned, the object it returned
 * takes the inserted value's place. What `refetch` allows decides which keys rule 4 asks
 * again, and which of the cache's refetches pass (see `instrument`).
 *
 * A patch also makes the cached results of its types older than it: a query or feed that
 * mounts later with such a result asks the network once (see `watch`).
 */
import { makeOperation, stringifyVariables, type Client, type Operation, type OperationResult } from '@urql/core';
import { onPush, pipe, subscribe, type Source } from 'wonka';
import { unguarded } from './guard.ts';
import type { OperationArtifact } from './index.ts';
import { contextOf } from './directives.ts';

import { because, currentReason, listen, onScreen, sentAfterMutation, skippedBy, tagOf, tagRequests, type RequestTag } from './reasons.ts';
import { now, onSuperseded, passedSince, passedTick, stamp, withPromise } from './ledger.ts';
import { decidable, decide, decideChanged, hasPlaces, heldStale, listOf, membersIn, nullPlace, type Changed, type FeedOf, type Places, type Result, type Verdict } from './refetch-rule.ts';

declare const process: { env: { NODE_ENV?: string } };

/**
 * What the compiler passes, in the artifact of a mutation called with `optimistic`,
 * for each object written in the literal: how to identify it, and which of its fields
 * hold other objects written in the literal.
 */
export interface OptimisticShape {
  /**
   * Key field names by typename: one entry for an object type, one per possible type of
   * an abstract one. Empty for a payload without key fields, which only leads to `fields`.
   */
  readonly keys: Readonly<Record<string, readonly string[]>>;
  /** Fields whose value is an object literal, with that object's shape. */
  readonly fields?: Readonly<Record<string, OptimisticShape>>;
  /** On a mutation that returns a scalar: the shape of each object the literal names, by its `__typename`. */
  readonly typed?: Readonly<Record<string, OptimisticShape>>;
  /**
   * Lists of objects written from the list itself (`todo.labels.filter(...)`), with their items' key
   * fields by typename: references to objects on screen, which each query shows from its own items.
   */
  readonly lists?: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
  /** Fields written as values (a list or object of a type without key fields, a field with arguments), by name. */
  readonly values?: Readonly<Record<string, OptimisticValue>>;
}

/**
 * A field of an object with key fields written as a value. `whole`: a list, or a field with
 * arguments that is not an object, which replaces what each query shows, built to what that query
 * selects; otherwise an object without key fields, whose written fields are patched. `args`: a
 * field with arguments, read under a response key per set of them (`reactors_1a2b3c4d`): one
 * value for all, or a function the runtime calls with each set (an object patched under each).
 */
export interface OptimisticValue {
  readonly whole?: true;
  readonly args?: true;
  readonly values?: Readonly<Record<string, OptimisticValue>>;
  readonly fields?: Readonly<Record<string, OptimisticShape>>;
}

/** What the compiler lists per typename for patching results: key fields, and the fields a result's object patches. */
export type EntityFields = Readonly<Record<string, { readonly keys: readonly string[]; readonly fields: readonly string[] }>>;

/**
 * What a query selects under a nullable object field, by response key: 0 for a leaf or a list, the shape below for an object.
 * A field of an interface or union in the shape of a list's items has a shape per member, by `|` and its typename
 * (`related: { '|User': { __typename: 0, id: 0, name: 0 }, '|Team': { ... } }`).
 */
export interface NullableShape {
  readonly [key: string]: 0 | NullableShape;
}

/** A query's shapes per nullable object field, by response path (see `OperationArtifact.nullable`). */
type Shapes = Readonly<Record<string, NullableShape>>;

/** A field whose value is another object of the overlay, by its entity key. */
class Ref {
  readonly entity: string;
  constructor(entity: string) {
    this.entity = entity;
  }
}

/**
 * A list field written from the list itself: the entity keys of its objects, in order. Each
 * query shows it from its own objects of the list, where it has every one of them.
 */
class Refs {
  /** Each item's entity key, `null` for an item that is `null` (a list of nullable items): it keeps its place. */
  readonly entities: readonly (string | null)[];
  /** The key fields of the items' typenames. */
  readonly typenames: Readonly<Record<string, readonly string[]>>;
  constructor(entities: readonly (string | null)[], typenames: Readonly<Record<string, readonly string[]>>) {
    this.entities = entities;
    this.typenames = typenames;
  }
}

/**
 * A field written whole: a list of objects without key fields, or a field with arguments. Each
 * query shows it built to what it selects there, from `carried` (once the result is in: the
 * result's value by response key) where the result has that key, else from the written value
 * (whose functions of arguments are called with each read's arguments).
 */
class Whole {
  readonly written: unknown;
  readonly args: boolean;
  readonly carried: ReadonlyMap<string, unknown> | undefined;
  constructor(written: unknown, args: boolean, carried?: ReadonlyMap<string, unknown>) {
    this.written = written;
    this.args = args;
    this.carried = carried;
  }
}

/** An object without key fields written in an object with them: its fields, patched where a query shows the object. */
class Part {
  readonly fields: ReadonlyMap<string, unknown>;
  constructor(fields: ReadonlyMap<string, unknown>) {
    this.fields = fields;
  }
}

/**
 * An object without key fields read with arguments, patched under each response key a query reads
 * it with (`labels_1a2b3c4d`): `written` (an object, or a function of the arguments), and once the
 * result is in, what it carries by response key.
 */
class Parts {
  readonly written: unknown;
  readonly value: OptimisticValue;
  readonly carried: ReadonlyMap<string, Part> | undefined;
  constructor(written: unknown, value: OptimisticValue, carried?: ReadonlyMap<string, Part>) {
    this.written = written;
    this.value = value;
    this.carried = carried;
  }
}

/** Whether a written field is one with arguments, which queries read under an alias of its name. */
const byArguments = (field: unknown): boolean => (field instanceof Whole && field.args) || field instanceof Parts;

/** The field of an object's written fields a response key shows: the field itself, or one with arguments under an alias (`reactors_1a2b3c4d`). */
function writtenAt(fields: ReadonlyMap<string, unknown> | undefined, key: string): { readonly field: unknown } | undefined {
  if (!fields) return undefined;
  if (fields.has(key)) return { field: fields.get(key) };
  const alias = ALIAS.exec(key);
  const field = alias ? fields.get(alias[1]!) : undefined;
  return byArguments(field) ? { field } : undefined;
}

/** An object the overlay names: its typename and key values, and the fields it sets. */
interface Entity {
  typename: string;
  keys: Record<string, unknown>;
  fields: Map<string, unknown>;
}

/** An object `insert` shows in a list while its overlay applies. */
interface Inserted {
  /** The overlay's `seq`: a `remove` of the same object by a later call hides it, one by an earlier call does not. */
  readonly seq: number;
  /** The list: a field of the object with this entity key, or of the root (`null`), by response key; or a feed's page. */
  readonly parent: string | null | undefined;
  /** The parent's typename and key fields: how to recognize it in data. */
  readonly parentType: { readonly typename: string; readonly keys: readonly string[] } | undefined;
  /**
   * A list a definition handed out whose object has no key fields: the query key whose data
   * shows it, and the path to the object the list is a field of (see `listPlaceOf`).
   */
  readonly place?: Place | undefined;
  readonly key: string | undefined;
  /**
   * The values the read in `into` gave the variables of its arguments, by variable name
   * (as urql writes them): the list is the field of a query started with these, not every
   * list under the same response key. Undefined when the arguments are literals (they are
   * in the response key) or the compiler could not pair them with the query's variables.
   */
  readonly variables: Readonly<Record<string, string>> | undefined;
  /**
   * The values the read in `into` gave the field's arguments, by path into the arguments
   * (`limit`, `filter.status`), where a fragment reads the list: its variables are named by
   * each query that spreads it, so the list is the field of a query whose document gives
   * the field these values.
   */
  readonly argumentValues: Readonly<Record<string, string>> | undefined;
  /**
   * `into: feed`: what `startPages()` handed out. Where the item shows is looked up when
   * the overlay applies (see `feedTargetOf`): a page of the feed, or for page one of a
   * nested feed the list of its parent's object.
   */
  readonly feed: unknown;
  /** The client of the mutation: the feeds of its list are looked for on it. */
  readonly client: Client;
  /**
   * `into: feed`: the list the feed showed when the mutation was called, which is where the
   * item goes whatever the call site shows later (another issue, other arguments): its first
   * page's key, and for a nested feed whose page one its parent handed over, the parent's
   * object and the list's response key in it (see `feedTargetOf`).
   */
  readonly origin?: FeedOrigin | undefined;
  /** The key fields of the type a nested feed belongs to, when no overlay names that type (its page one is its parent's). */
  readonly owner?: { readonly typename: string; readonly keys: readonly string[] } | undefined;
  /** The connection's edge typename, when the list is a connection's `edges`. */
  readonly edge: string | undefined;
  /** `insert.edge`: the edge's own fields (`{ starredAt }`), which the server's edge has beside its node and cursor. */
  readonly edgeFields?: Record<string, unknown> | undefined;
  /** The list's item type, which the value is unless it says otherwise. */
  readonly type: string;
  readonly value: Record<string, unknown>;
  readonly entity: string;
  readonly at: 'start' | 'end';
  /**
   * Its list is not asked again: `at: 'end'` into a `{ previous }` feed that pages by cursors
   * (see `FeedInfo.appends`: an item appended at the end the feed opened with changes none of
   * its pages but that one), or a call that says `refetch: false` (`promised`). The server's
   * object takes the value's place, and the row stays at `at` until the list is next asked.
   * Not quiet after all where the result has no object of the list's type to take the value's
   * place (see `carries`), or where a list bounded by `first` shows all of it (`full`).
   */
  quiet: boolean;
  /** The call said `refetch: false`: the developer's word that the server's list has the object at `at` (checked in development by the list's next answer, see `checkPromise`). */
  readonly promised: boolean;
  /** At the end of a `{ previous }` feed paged by cursor: quiet whatever the result has (see `FeedInfo.appends`). */
  readonly appended: boolean;
  /** The value is query data (`value: label`, the compiler says so): the server's object already, which needs none in the result to stay quiet. */
  readonly existing?: true | undefined;
  /** A subscription event's object (`subscription.field(args, { insert })`): the server's, asked nothing. */
  readonly event?: true | undefined;
  /** A list bounded by `first` that shows that many items: an item at its end is past it, and the list is asked. */
  readonly full?: number | undefined;
  /** Into a feed: the page it showed in when the overlays last changed (see `feedsMoved`). */
  page?: number | undefined;
  /** Development: whether it was shown in a list, and the field it lacked where a list it was not shown in selects one. */
  shown?: boolean;
  missing?: string;
  /** Development: the path an empty list was looked up under where the query has no shape of its items to build the object to. */
  unshaped?: string;
}

/**
 * An object `remove: { from }` hides from one list while its overlay applies: a feed's
 * (`feed`), or a list read from query data (`list`: a connection's edges and nodes both).
 */
interface Scoped {
  readonly seq: number;
  readonly entity: string;
  readonly typename: string;
  readonly keys: Record<string, unknown>;
  /** What `startPages()` handed out. */
  readonly feed?: unknown;
  readonly client?: Client | undefined;
  /** The list the feed showed when the mutation was called, and its page keys then: where the object is hidden whatever the call site shows later. */
  readonly origin?: FeedOrigin | undefined;
  readonly pages?: readonly number[] | undefined;
  /** A list read from query data, found as an insert's is (see `ListAt`), and the typename and key fields of the object it is a field of. */
  readonly list?: (ListAt & { readonly parentType: Inserted['parentType'] }) | undefined;
  /** The key fields of the type a nested feed belongs to (its page one is its parent's). */
  readonly owner?: { readonly typename: string; readonly keys: readonly string[] } | undefined;
}

interface Overlay {
  /** Order of the mutation's start: later overlays win per field. */
  readonly seq: number;
  readonly name: string;
  /**
   * The values of the config's operation directives its mutation or event was sent with
   * (`contextOf`): it applies to the results asked in the same, never to one in another country.
   */
  readonly context: string;
  readonly shape: OptimisticShape | undefined;
  readonly literal: unknown;
  entities: Map<string, Entity>;
  /** Objects hidden from every list while the overlay applies (`remove`). */
  readonly removed: Map<string, Entity>;
  /** Objects hidden from one feed's lists while the overlay applies (`remove: { from: feed, value }`). */
  scoped: Scoped[];
  /** Why it asks for a key again once confirmed (see reasons.ts): its mutation, as that result settled. */
  why?: Omit<RequestTag, 'id'> | undefined;
  /** Objects shown in a list while the overlay applies (`insert`): the server's object in place of the value once it returned one. */
  inserts: Inserted[];
  /**
   * Keys that show a list the overlay inserts into: an insert refetches its list, so data
   * that agrees with the overlay does not let it go there, only data from after it settled.
   */
  readonly lists: Set<number>;
  /** Whether a key the overlay holds once it settled may be asked again (rule 4): what `refetch` allows. */
  readonly asks: (key: number) => boolean;
  /** The call said `refetch: false`: a key showing a value written whole the result did not carry is not asked either. */
  readonly keeps: boolean;
  /** Keys the result patched in full (see refetch-rule.ts): rule 4 does not ask them either. */
  skips?: ReadonlySet<number> | undefined;
  /** A typed patch: data from before that agrees does not let it go where it shows its objects; the server's values are not in the result. */
  readonly strict: boolean;
  /** The objects of the call's `patch` option, as written (the root with no key fields). */
  readonly patched: ReadonlyMap<string, Entity>;
  /** The call's `patch` option as written. */
  readonly patch: unknown;
  /** The objects `optimistic` names, without those of `patch`: what its warnings are about. */
  readonly own: ReadonlyMap<string, Entity>;
  /**
   * Once confirmed: the objects of `patch` with the fields the result does not carry. Where
   * data shows one of those, data from before that agrees does not let the overlay go (the
   * server's values are not in the result), and the key is asked again.
   */
  uncarried?: ReadonlyMap<string, Entity> | undefined;
  /** Once confirmed: why each key that shows a field of `patch` the result does not carry is asked again (`cause.rule`). */
  rules?: ReadonlyMap<number, string> | undefined;
  confirmed: boolean;
  /**
   * The store's clock when the mutation's result came out of the exchanges, or when an
   * earlier mutation that writes the same fields settled after that: data has to be
   * newer than this to replace the overlay.
   */
  settled: number;
  /** The client's ledger tick (`now`) when `settled` was set: what `passedSince` compares with. */
  wrote: number;
  /** Once confirmed: the query keys it still applies to. */
  readonly held: Set<number>;
  /** Per held key: how many results from requests sent after the mutation settled arrived. */
  readonly later: Map<number, number>;
  /** Keys requested again since `settled`: each at most once. */
  readonly asked: Set<number>;
  /**
   * Another mutation that writes the same fields ran at the same time. Their results
   * say what the server held after each, not in which order it ran them, so data that
   * agrees does not let go where it shows the object (a normalized cache such as
   * Graphcache shows the result that answered last): only data from after `settled` does.
   */
  contested: boolean;
  /**
   * An earlier call that writes the same fields answered after this one: the answers came in
   * another order than the calls, so they do not tell which order the server ran them in, and
   * the keys are asked once the last of them answered, also those the result patched in full.
   * Answered in the order of the calls, the last answer is the last edit's, as if they had not
   * overlapped: nothing more is asked for the order.
   */
  reordered?: boolean;
}

/** What the store knows about the requests of one query key, by the store's clock. */
interface KeyState {
  /** Network requests sent while the store was active, not answered yet: by stamp. */
  pending: Set<number>;
  /** A request from before the store became active may still be on its way: the view was loading then. */
  unknown: boolean;
  /** The stamp of the request the data on screen answers; -1 for one from before the store was active. */
  answer: number;
  /**
   * The latest stamp of a request whose answer came from the network and so reached the
   * cache: what the cache hands out for the key after that is at least as new.
   */
  cached: number;
  /**
   * Answers that reached the cache but not the view (see `answered`), by stamp, -1 for a
   * request from before: they count once the view gets what the cache has.
   */
  inCache: number[];
}

/**
 * What a query operation carries in its context while the store is active: which run of
 * overlays stamped it, and when it reached the exchanges (-1 until it does).
 */
interface Stamp {
  at: number;
  readonly run: number;
}

/**
 * A mounted `startQuery()` call site or `startPages()` feed. Views register while
 * mounted, whether or not any overlay exists, so a mutation can reach what is on screen.
 */
export interface View {
  /** The object types the view's query can contain (`artifact.typenames`): what `refetch: ['Todo']` reaches. */
  readonly typenames?: readonly string[] | undefined;
  /** Where the view's query can hold each keyed type (its artifact's `open` and `reads`): whether a result patched it in full. */
  readonly places?: Places | undefined;
  /** The query keys this view shows, with the response data it last received for each. */
  shown(): Iterable<readonly [key: number, data: unknown]>;
  /** Whether the view last received a result for the key that is being refreshed, or none yet. */
  loading(key: number): boolean;
  /** The overlays changed: render again if what this view shows changes. */
  changed(): void;
  /**
   * Requests the key again from the network, keeping what is shown until it is in.
   * False when the view cannot now (a feed that is not mounted yet).
   */
  reexecute(key: number): boolean;
  /**
   * Whether what the view shows for the key is an older result than the last it received:
   * a feed holds a page's new result back until its chain of pages is consistent. The
   * overlays stay over what it shows until it shows the new one (see `displayed`).
   */
  holds?(key: number): boolean;
  /**
   * A feed: the fields of its items whose change does not move one (`stableUnder`), which its
   * pages are decided by together (see `stays` in refetch-rule.ts).
   */
  stableUnder?(): readonly string[] | undefined;
  /**
   * Keys the view loads to show in place of what it shows (`keepPrevious`: new arguments):
   * their answers may predate a mutation that settles meanwhile, so its overlay holds them too.
   */
  replacing?(): Iterable<number>;
  /** Keys whose response is still arriving in parts (`<Later>`): an event's insert waits there for its list. */
  coming?(): Iterable<number>;
}

interface Store {
  readonly client: Client;
  overlays: Overlay[];
  /** Bumped whenever what `patch` returns may change. */
  version: number;
  readonly views: Set<View>;
  /**
   * Per mounted view: the keys it showed that the staleness rule has decided for this
   * mount (see `watch`). A key the view shows that is not in it yet is checked once.
   */
  readonly decided: Map<View, Set<number>>;
  /** Set while a check of the views' keys is queued (see `checkSoon`), or of the pages of feeds inserted into (`feedsMoved`). */
  checking: boolean;
  movingFeeds: boolean;
  /** Per query key: the requests that went to the network and have not answered yet (see `fresh`). */
  readonly wire: Map<number, Set<Sent>>;
  /** Per result from the network the client delivered: the requests of its key whose response had come then (see `fresh`). */
  readonly delivered: WeakMap<OperationResult, readonly Sent[]>;
  /** The variables and document each query key was last received with. */
  readonly variables: Map<number, Asked>;
  readonly policies: Map<number, string | undefined>;
  /** Counts the operations seen on `operations$` while active. */
  clock: number;
  /** Counts the times the store became active: stamps of an earlier run are not numbered any more. */
  run: number;
  keys: Map<number, KeyState>;
  /** Stops listening to `operations$` and stamping operations; set while there are overlays. */
  stop: (() => void) | undefined;
  /** Key fields by typename, over every overlay: how to recognize their objects in data. */
  typenames: Map<string, readonly string[]>;
  /** The nullable shapes of the query each key belongs to, as `patch` was given them. */
  shapes: Map<number, Shapes | undefined>;
  /**
   * Keys asked again because a result from before a mutation disagreed with it, with
   * the overlays that asked: the ask counts for them once its request is sent (urql
   * drops it when a request for the key is in flight; that one's answer comes first).
   */
  readonly reexecuting: Map<number, Overlay[]>;
  notifying: boolean;
  /**
   * The client's ledger tick (ledger.ts `stamp`) of the latest patch; by it, when each typename
   * was last patched, and when each key last had data from the network.
   */
  tick: number;
  readonly patchedAt: Map<string, number>;
  /**
   * Development: per key a query's `stableUnder` left alone after a mutation that changed a field
   * it names, what its lists of the type showed then; the next answer from the network checks the
   * declaration (see `checkStable`).
   */
  readonly stableChecks: Map<number, StableCheck>;
  /**
   * When each field a `patch` wrote (`Ticket.commentCount`, the root's `Query.openCount`) was
   * last written: a key is older than that only where its data shows the field (see `stale`).
   */
  readonly fieldsPatchedAt: Map<string, { readonly typename: string; readonly field: string; readonly root: boolean; tick: number }>;
  readonly freshAt: Map<number, number>;
  /**
   * The latest patches of types, oldest first (at most `HISTORY`), with what the refetch rule
   * reads of a mutation's result: data from before one that the rule leaves alone is not older
   * for it (see `stale`). `historyFrom`: the tick of the newest patch no longer in it.
   */
  readonly history: Patched[];
  historyFrom: number;
  /** Mutations with a `refetch` option running: while there are, the cache's refetches wait a microtask (see `instrument`). */
  filtering: number;
  readonly claims: Claim[];
  readonly buffer: Operation[];
  /** While overlays exist: the run whose stamp each query operation gets (see `activate`). */
  stamping: number | undefined;
  /** From the first patch on: query operations carry when they went to the network (see `mark`). */
  tracking: boolean;
  /** The client's own two entry points for operations, and what replaces them, while they are wrapped (see `instrument`). */
  wrapped: Wrapped | undefined;
  /** Temporary keys of inserted objects the server returned an object for, while the insert's overlay lives (see `follow`). */
  readonly aliases: Map<string, Alias>;
  /** Mutations started and not settled, and what waits until none is (see `emptyAnswer`). */
  mutations: number;
  idle: (() => void)[];
  /** Query keys a request went to the network for while a mutation ran, until an answer with data or a teardown (see `emptyAnswer`). */
  readonly during: Set<number>;
  /** Query keys whose empty answer is asked again: until that request is sent, and then until it answers. */
  readonly reasked: Map<number, 'waiting' | 'sent'>;
  /**
   * Query keys whose refetch after a mutation was left out: the result patched them (see
   * refetch-rule.ts), or the call said `refetch: false` or named other types. urql's document
   * cache let go of their cached result as it asked, so it does not ask them after the next
   * mutation: while any is here, every mutation's refetches are filtered, and the next one
   * that would have asked them asks them itself (`ruled`).
   */
  readonly dropped: Set<number>;
  /**
   * Views that left the screen, kept for their keys' next mount, oldest first (see `retire`):
   * at most `RETIRED` of them.
   */
  readonly retired: Set<Retired>;
}

/**
 * A view that left the screen while urql's document cache held its keys: what it showed of
 * each, as it last received it. A mutation decides for it as for a mounted view (`decideViews`):
 * where the rule leaves it alone, the cache lets go of its result all the same (`store.dropped`),
 * and the key's next mount is answered by `refill` with this data and the confirmed patches over
 * it, as the view would show it had it stayed mounted. Anything that would have asked a mounted
 * view drops it, and that mount asks, as it does without one.
 */
interface Retired extends View {
  readonly data: ReadonlyMap<number, unknown>;
  /**
   * Its keys the staleness rule left to the overlays, as it does a mounted view's (see
   * `patched`): the next view that shows the key from the cache takes this over (`refreshStale`).
   */
  readonly decided: Set<number>;
}

/** How many views a client keeps once they left the screen (a feed is one): the oldest goes first. */
const RETIRED = 50;
/** How many confirmed overlays may hold one key of a retired view: one more lets the view go. */
const RETIRED_OVERLAYS = 8;

/** Clients whose cache is urql's document cache (see `documentCache`): the only ones that keep views that left. */
const documentCaches = new WeakSet<Client>();

/**
 * The client's cache is urql's document cache (`connect` makes it so when its exchanges have
 * `cacheExchange`): a key it lets go of after a mutation is answered by what tactiql kept of a
 * view that left (`Retired`). A normalized cache keeps its own data: nothing is kept for it.
 */
export function documentCache(client: Client): void {
  documentCaches.add(client);
}

/** The mounted views and the ones that left: what a mutation decides for. */
const deciding = (store: Store): Iterable<View> => (store.retired.size ? [...store.views, ...store.retired] : store.views);

/**
 * A view leaves the screen: what it showed of each key no other view shows is kept, for the
 * key's next mount (see `Retired`). Not on a server (a client per request, no mutations), not
 * under a normalized cache, nor for a key loading or held back (what it shows is older than
 * what the view received).
 */
function retire(store: Store, view: View, shown: readonly (readonly [number, unknown])[], decided: ReadonlySet<number>): void {
  if (typeof window === 'undefined' || !documentCaches.has(store.client) || current?.deref() !== store.client) return;
  const live = new Set<number>();
  for (const other of store.views) for (const [key] of other.shown()) live.add(key);
  const kept = shown.filter(([key, data]) => data != null && !live.has(key));
  if (!kept.length || kept.length !== shown.length && view.stableUnder) return;
  for (const key of kept.map(([key]) => key)) dropRetired(store, key);
  const stable = view.stableUnder?.();
  const record: Retired = {
    data: new Map(kept),
    decided: new Set(kept.map(([key]) => key).filter((key) => decided.has(key))),
    typenames: view.typenames,
    places: view.places,
    ...(view.stableUnder ? { stableUnder: () => stable } : {}),
    shown: () => record.data.entries(),
    loading: () => false,
    changed: () => {},
    // What would ask the view again lets it go: the key's next mount asks, as without it.
    reexecute: () => {
      store.retired.delete(record);
      return true;
    },
  };
  store.retired.add(record);
  for (const oldest of store.retired) {
    if (store.retired.size <= RETIRED) break;
    store.retired.delete(oldest);
  }
}

/**
 * The client the last view mounted under. A view that mounts under another one may be the app
 * replacing its client (a Provider switch, signing out): a view that stayed mounted would have
 * moved to it, and asked there. The views the former client kept are let go, and none is kept
 * for it any more (its old screen unmounting after the switch). Two Providers on one page lose
 * them the same way: a plain miss, as without them.
 */
let current: WeakRef<Client> | undefined;
function mountsUnder(client: Client): void {
  const former = current?.deref();
  if (former === client) return;
  if (former) stores.get(former)?.retired.clear();
  current = new WeakRef(client);
}

/**
 * The cache's data of the key is replaced from elsewhere (a server's payload, restored by
 * hydration): what a view that left kept of it is older, and is let go.
 */
export function replacedFor(client: Client, key: number): void {
  const store = stores.get(client);
  if (store?.retired.size) dropRetired(store, key);
}

/** For tests: the keys the client keeps of views that left the screen, oldest first. */
export function retiredKeys(client: Client): number[] {
  return [...(stores.get(client)?.retired ?? [])].flatMap((record) => [...record.data.keys()]);
}

/** Lets go of the retired view that has the key: its next mount asks, as without one. */
function dropRetired(store: Store, key: number): void {
  for (const record of store.retired) if (record.data.has(key)) store.retired.delete(record);
}

/** The retired view that has the key, if any. */
function retiredOf(store: Store, key: number): Retired | undefined {
  for (const record of store.retired) if (record.data.has(key)) return record;
  return undefined;
}

type DocumentNode = Operation['query'];

/** A patch of types (see `Store.history`). */
interface Patched {
  readonly tick: number;
  readonly types: ReadonlySet<string>;
  /** A mutation's result with a keyed object: what the refetch rule decides by. */
  rule?: { readonly result: Result; readonly raw: unknown; readonly changed: Changed | undefined; readonly inserts: readonly Inserted[] };
}

/** How many patches `Store.history` keeps: data older than all of them is older for any of its types. */
const HISTORY = 32;
/** What `sameVariables` reads of a document's fields and argument values. */
interface FieldNode {
  readonly alias?: { readonly value: string } | undefined;
  readonly name: { readonly value: string };
  readonly arguments?: readonly { readonly name: { readonly value: string }; readonly value: ValueNode }[] | undefined;
}
interface ValueNode {
  readonly kind: string;
  readonly value?: unknown;
  readonly name?: { readonly value: string };
  readonly values?: readonly ValueNode[];
  readonly fields?: readonly { readonly name: { readonly value: string }; readonly value: ValueNode }[];
}

/** A query's variables and document, which an insert's list is compared with. */
interface Asked {
  readonly variables: Readonly<Record<string, unknown>> | undefined;
  readonly document: DocumentNode | undefined;
}

/** The object the server returned for an inserted one: its key, and the overlay of the insert. */
interface Alias {
  readonly owner: Overlay;
  readonly typename: string;
  readonly key: string;
  readonly keys: Record<string, unknown>;
}

interface Wrapped {
  readonly execute: Client['executeRequestOperation'];
  readonly reexecute: Client['reexecuteOperation'];
  readonly executing: Client['executeRequestOperation'];
  readonly reexecuting: Client['reexecuteOperation'];
}

/**
 * What a query operation carries in its context once the store tracks patches: the
 * store's tick when its request went to the network, -1 while it has not (a cache, or
 * server rendering's restored data, answered it). Set by the `fetch` it carries, which
 * calls the one it had (`fetch` is the original one).
 */
interface Sent {
  at: number;
  readonly fetch: typeof globalThis.fetch | undefined;
  /** Its response came, or the request failed or was aborted: its answer, if any, is about to be delivered. */
  settled?: boolean;
  /**
   * Its key was torn down after its response came: its answer may have reached the cache, which
   * can hand it out to a later operation of the key (see `fresh`), but no view waits for it.
   */
  left?: boolean;
}

/** What a settled mutation says about the refetches the cache asks for because of its result. */
interface Claim {
  readonly types: ReadonlySet<string>;
  readonly allow: boolean;
  /** A call's `refetch` that decides in place of the rule, and the mutation's reason: the request log lists what it leaves alone. */
  readonly option?: { readonly refetch: false | readonly string[]; readonly why: Omit<RequestTag, 'id'> | undefined } | undefined;
  /** What the rule decided for the mounted queries (see refetch-rule.ts): for the refetches the cache asked for while this result passed. */
  readonly rule?: Rule | undefined;
}

/**
 * A result's verdicts per query key, for the refetches the cache asked for as it passed
 * (`ops`), and the mutation they are for. No verdicts where the rule does not decide (a
 * mutation that inserts or removes, no view with the lists): what the cache let go of
 * earlier is then asked as the cache would have.
 */
interface Rule {
  readonly verdicts: ReadonlyMap<number, Verdict>;
  readonly ops: ReadonlySet<Operation>;
  readonly why: Omit<RequestTag, 'id'> | undefined;
  /**
   * Mounted queries of a type the mutation can return that this result's data has none of
   * (`assignee: null`): the cache asks them not, and the request log says why (`the result
   * names no Member`), as `tactiql print` says when they are asked.
   */
  readonly absent?: ReadonlyMap<number, string> | undefined;
  /** The result the verdicts are of: Graphcache's ask goes by it (see `heldStale`). */
  readonly result?: Result | undefined;
  /** The call's overlay: what it removes or inserts names a key's ask first (see `ruled`). */
  readonly overlay?: Overlay | undefined;
}

/**
 * A result's rule, a microtask after it passed (after the refetches the cache asked for went
 * through `flush`): the request log hears of each query left alone, and a query to ask that
 * the cache did not (its cached result was let go earlier: a skip, `refetch: false`, a
 * `refetch` of other types) is asked here, when the result has one of its types and the
 * rule does not leave it alone. Only for a call with the default `refetch` (`allow`).
 */
function ruled(store: Store, rule: Rule, types: ReadonlySet<string>, allow: boolean): void {
  const buffered = new Set([...rule.ops].map((operation) => operation.key));
  for (const [key, verdict] of rule.verdicts) {
    // Only what urql's document cache asked, or would have asked but for an earlier skip: Graphcache asks none of them.
    if (!verdict.ask && (buffered.has(key) || store.dropped.has(key))) {
      const asked = store.variables.get(key);
      const name = asked?.document ? nameOfDocument(asked.document) : undefined;
      if (name) skippedBy(store.client, rule.why?.after, name, asked!.variables ?? {}, verdict.rule);
    }
  }
  // Only where the cache asked by the result's types (urql's document cache): Graphcache asks by none.
  for (const [key, why] of buffered.size ? rule.absent ?? [] : []) {
    const asked = store.variables.get(key);
    const name = asked?.document ? nameOfDocument(asked.document) : undefined;
    if (name) skippedBy(store.client, rule.why?.after, name, asked!.variables ?? {}, why);
  }
  if (!allow) return;
  // A normalized cache (Graphcache) keeps the old value of what the result does not carry: a
  // query that holds an object of the result and reads such a field of it is asked, where the
  // cache did not ask it already (urql's document cache asks each, see `decide`); so is one
  // whose root field the object may stop matching.
  if (rule.result) {
    // A key the call removes an object from or inserts into is asked for that once it settles
    // (see `reexecute`): its words come first (`Ticket removed`), as print names them.
    const own = rule.overlay && (rule.overlay.removed.size || rule.overlay.scoped.length || rule.overlay.inserts.length) ? rule.overlay : undefined;
    const asking = new Set<number>();
    // What the call removes (`remove`): an empty list or a null link is not asked for it.
    const gone = new Set(rule.overlay?.removed.keys());
    // Graphcache asks a query itself when the result's object is new to it (it lets go of the
    // others of the type, `it can hold Order`): a query `afterCacheExchange()` saw the cache send
    // after the result shows what the server has now, and an open place of it is not asked again.
    // Never by a guess of what the cache will do: an object it holds for a query no longer mounted
    // is not new to it, and an app's updater on the field turns its ask off. Not seen (no
    // `afterCacheExchange()`): asked all the same, and the request log says the cache may ask too.
    const sent = (key: number) => sentAfterMutation(store.client, key);
    const unseen = 'the cache may ask it too: afterCacheExchange() lets tactiql see its ask';
    for (const view of store.views) {
      if (!hasPlaces(view.places) || !view.typenames?.some((typename) => types.has(typename))) continue;
      const shown = [...view.shown()];
      let words: string | undefined;
      let detail: string | undefined;
      const stale: number[] = [];
      for (const [key, data] of shown) {
        if (asking.has(key) || buffered.has(key) || store.dropped.has(key) || rule.verdicts.get(key)?.ask === false) continue;
        // A root field that takes the key and other arguments (`openTicket(id:, status:)`) can stop
        // matching the object: Graphcache keeps the link, the server may answer null now.
        const verdict = rule.verdicts.get(key);
        const before = (verdict?.ask && verdict.rule.endsWith(' may stop matching') ? verdict.rule : undefined) ?? heldStale(rule.result, data, view.places);
        const sentAlready = before === undefined && data != null ? sent(key) : false;
        // A null link or an empty list the cache does not follow (what a feed's loaded pages show together).
        const open = before === undefined && data != null && sentAlready !== true ? nullPlace(rule.result, view.places!, view.stableUnder ? shown.map(([, each]) => each).filter((each) => each != null) : [data], gone) : undefined;
        const found = before ?? open;
        if (open && sentAlready === undefined) detail ??= unseen;
        if (found) (words ??= (own?.held.has(key) ? overlayRule(store, own, data) : undefined) ?? found, stale.push(key));
      }
      if (!words) continue;
      // A feed's pages go together: each one it has loaded is asked, as the cache asks them.
      const keys = view.stableUnder ? shown.map(([key]) => key).filter((key) => !asking.has(key) && !buffered.has(key) && !store.dropped.has(key)) : stale;
      const why = rule.why?.cause ? { ...rule.why, cause: { ...rule.why.cause, rule: words }, ...(detail && !rule.why.detail ? { detail } : {}) } : rule.why;
      for (const key of keys) {
        asking.add(key);
        if (!(why ? because(why, () => view.reexecute(key)) : view.reexecute(key))) asking.delete(key);
      }
    }
  }
  for (const key of [...store.dropped]) {
    if (buffered.has(key) || rule.verdicts.get(key)?.ask === false) continue;
    const views = [...deciding(store)].filter((view) => [...view.shown()].some(([shown]) => shown === key));
    if (!views.length) {
      // Shown nowhere any more: its next mount asks for it.
      store.dropped.delete(key);
      continue;
    }
    if (!views.some((view) => view.typenames?.some((typename) => types.has(typename)))) continue;
    store.dropped.delete(key);
    const verdict = rule.verdicts.get(key);
    // No verdict of the rule (an insert, a remove, no lists): the cache's words, by type.
    const held = views.flatMap((view) => view.typenames?.filter((typename) => types.has(typename)) ?? []);
    const words = verdict?.rule ?? `it can hold ${[...new Set(held)].join(', ')}`;
    const why = rule.why?.cause ? { ...rule.why, cause: { ...rule.why.cause, rule: words } } : rule.why;
    for (const view of views) if (why ? because(why, () => view.reexecute(key)) : view.reexecute(key)) break;
  }
}

/** What a mounted view shows of the key, as it last received it; `undefined` when none shows it. */
function shownOf(store: Store, key: number): unknown {
  for (const view of store.views) for (const [shown, data] of view.shown()) if (shown === key && data !== undefined) return data;
  return undefined;
}

/**
 * A read of a key urql's document cache let go of as it asked it again after a mutation that
 * left it alone (`store.dropped`: the rule decided it patched, `refetch: false`, other types
 * named), while a view shows it: what the view shows, with the confirmed patches over it, for
 * `afterCacheExchange()` to answer the read with. The cache holds the key again, and asks it
 * after the next mutation by itself. A view's call site commits before urql's hook subscribes:
 * a result that lands in between leaves the hook's read with nothing in the cache, and it would
 * go to the network for what the screen shows (`mount`), as it would not had the hook subscribed first.
 */
function refill(store: Store, operation: Operation): { data: unknown; kept?: number } | undefined {
  const key = operation.key;
  if (!store.dropped.has(key)) return undefined;
  for (const view of store.views) {
    // A feed holding a page's new result back shows an older one.
    if (view.holds?.(key)) continue;
    for (const [shown, data] of view.shown()) {
      if (shown !== key || data == null) continue;
      store.dropped.delete(key);
      return { data: patchWith(store, key, data, applicable(store, key, undefined, true)) };
    }
  }
  // A view that left: what it would show now, had it stayed mounted. The mount holds it from here.
  const record = retiredOf(store, key);
  if (!record) return undefined;
  store.retired.delete(record);
  store.dropped.delete(key);
  const overlays = applicable(store, key, undefined, true);
  return { data: patchWith(store, key, record.data.get(key), overlays), kept: overlays.length };
}

/** The name of a query's operation, as the request log names it. */
function nameOfDocument(document: DocumentNode): string | undefined {
  const definition = (document as unknown as { definitions: readonly { kind: string; name?: { value: string } }[] }).definitions
    .find((node) => node.kind === 'OperationDefinition');
  return definition?.name?.value;
}

const stores = new WeakMap<Client, Store>();
let sequence = 0;

/** The paths `unshaped` has warned of, by the query's document: once each. */
const warnedUnshaped = new WeakMap<object, Set<string>>();
const warnedNowhere = new Set<string>();

/**
 * A written value the query cannot show for want of its shape: where the data has null or an
 * empty list there is nothing to build it to but the query's artifact (`nullable`), and that has
 * none. Said in development, once per query and path, so a missing shape is never a write that
 * silently does not show.
 */
function unshaped(document: DocumentNode | undefined, path: string, what: string): void {
  if (process.env.NODE_ENV === 'production') return;
  let warned = document ? warnedUnshaped.get(document) : warnedNowhere;
  if (!warned) warnedUnshaped.set(document!, (warned = new Set()));
  if (warned.has(path)) return;
  warned.add(path);
  const query = document ? nameOfDocument(document) : undefined;
  console.warn(
    `tactiql: an optimistic value is not shown at ${path} in ${query ?? 'a query'}: the query has ${what} there, and its artifact has ` +
      'no shape to build the written value to (nullable). The query shows the server\'s value once the mutation returns. ' +
      'This is a bug in tactiql: please report it with the query.',
  );
}

function storeOf(client: Client): Store {
  let store = stores.get(client);
  if (!store) {
    // Before `instrument` wraps the client's entry points: the tags go under its wrappers.
    tagRequests(client);
    store = {
      client,
      overlays: [],
      version: 0,
      views: new Set(),
      clock: 0,
      run: 0,
      keys: new Map(),
      stop: undefined,
      typenames: new Map(),
      shapes: new Map(),
      reexecuting: new Map(),
      notifying: false,
      tick: 0,
      patchedAt: new Map(),
      stableChecks: new Map(),
      fieldsPatchedAt: new Map(),
      freshAt: new Map(),
      history: [],
      historyFrom: -1,
      decided: new Map(),
      checking: false,
      movingFeeds: false,
      wire: new Map(),
      delivered: new WeakMap(),
      variables: new Map(),
      policies: new Map(),
      filtering: 0,
      claims: [],
      buffer: [],
      stamping: undefined,
      tracking: false,
      wrapped: undefined,
      aliases: new Map(),
      mutations: 0,
      idle: [],
      during: new Set(),
      reasked: new Map(),
      dropped: new Set(),
      retired: new Set(),
    };
    stores.set(client, store);
    observeOperations(store);
    const made = store;
    // Views register as their render commits, before urql's hooks subscribe: what they show
    // counts for the requests of their keys (see reasons.ts `owedAsks`, `afterCache`).
    onScreen(client, { shown: (key) => shownOf(made, key), refill: (operation) => refill(made, operation) });
    // A key torn down: urql let go of its requests still on their way (see `mark`). One whose
    // response came may have reached the cache, and is counted when the cache hands it out.
    pipe(client.operations$, subscribe((operation: Operation) => {
      if (operation.kind !== 'teardown') return;
      for (const sent of made.wire.get(operation.key) ?? []) {
        if (sent.settled) sent.left = true;
        else unwire(made, operation.key, sent);
      }
    }));
  }
  return store;
}

/**
 * What urql dispatches, for `emptyAnswer`. A mutation the app sends past tactiql
 * (`client.mutation`) runs too: Graphcache answers the queries sent meanwhile as it does
 * during one of tactiql's. Counted from when urql dispatches it until its results end (after
 * its result, or when the app lets go of it: urql tears no mutation down). tactiql's own are
 * counted by `start` (their context says so). A query torn down was not sent during one any more.
 */
function observeOperations(store: Store): void {
  const raw = (operation: Operation) => operation.kind === 'mutation' && !operation.context.tactiqlMutation;
  const running = new Map<number, number>();
  pipe(store.client.operations$, subscribe((operation: Operation) => {
    // A request urql lets go of answers nothing any more (it drops the answer): it was sent
    // while a mutation ran, the next one of the key may not be (see `emptyAnswer`). An empty
    // answer asked again stays asked: a reader that suspends lets go of the key and
    // subscribes again before the ask goes out (React's Suspense).
    if (operation.kind === 'teardown') store.during.delete(operation.key);
    if (!raw(operation)) return;
    track(store);
    store.mutations++;
    running.set(operation.key, (running.get(operation.key) ?? 0) + 1);
  }));
  listen(store.client, {
    ended: (operation) => {
      const left = raw(operation) ? (running.get(operation.key) ?? 0) - 1 : -1;
      if (left < 0) return;
      if (left) running.set(operation.key, left);
      else running.delete(operation.key);
      settled(store);
    },
  });
}

/** A mutation settled: what waited until none runs asks now, after its result passed the exchanges. */
function settled(store: Store): void {
  if (--store.mutations || !store.idle.length) return;
  const waiting = store.idle.splice(0);
  setTimeout(() => waiting.forEach((ask) => ask()), 0);
}

/**
 * Wraps the client's two entry points for operations while something needs it, and
 * restores them after: overlays (to stamp the requests sent, see `activate`), the
 * staleness rule once a patch happened (`mark`), or a mutation with a `refetch` option
 * running. While such a mutation runs, the refetches urql's document cache asks for when
 * a mutation returns wait a microtask. By then that mutation's result has passed and said
 * whether the refetches of its types are wanted (`claim`): one is dropped when every
 * mutation whose result shares a type with the query declined it.
 */
function instrument(store: Store): void {
  if (store.wrapped) return;
  const { client } = store;
  const execute = client.executeRequestOperation;
  const reexecute = client.reexecuteOperation;
  const executing = ((operation: Operation) => {
    const source = execute.call(client, mark(store, operation));
    if (operation.kind !== 'query') return source;
    // A result from the network as the client delivers it: the requests of its key whose
    // response came are answered by it or by one before it, and leave the wire, whether or not
    // a view sees the result (a render can skip one, a feed's page can hold one).
    return withPromise(pipe(source as unknown as Source<OperationResult>, onPush((result) => {
      if (store.delivered.has(result) || result.hasNext || (result.operation.context.meta as { cacheOutcome?: string } | undefined)?.cacheOutcome === 'hit') return;
      const key = result.operation.key;
      const answers = [...(store.wire.get(key) ?? [])].filter((candidate) => candidate.settled);
      store.delivered.set(result, answers);
      for (const answer of answers) unwire(store, key, answer);
    })));
  }) as Client['executeRequestOperation'];
  const reexecuting = (operation: Operation) => {
    const marked = mark(store, operation);
    if (!store.filtering || marked.kind !== 'query' || marked.context.requestPolicy !== 'network-only') {
      reexecute.call(client, marked);
      return;
    }
    store.buffer.push(marked);
    if (store.buffer.length === 1) queueMicrotask(() => flush(store));
  };
  store.wrapped = { execute, reexecute, executing, reexecuting };
  client.executeRequestOperation = executing;
  client.reexecuteOperation = reexecuting;
}

/** Restores the client's entry points once nothing needs the wrappers. */
function release(store: Store): void {
  const wrapped = store.wrapped;
  if (!wrapped || store.stamping !== undefined || store.tracking || store.filtering || store.buffer.length) return;
  if (store.client.executeRequestOperation === wrapped.executing) store.client.executeRequestOperation = wrapped.execute;
  if (store.client.reexecuteOperation === wrapped.reexecuting) store.client.reexecuteOperation = wrapped.reexecute;
  store.wrapped = undefined;
}

/**
 * A query operation as it enters the client: with the stamp of the current run of
 * overlays, and once a patch happened, with what records when it goes to the network
 * (`Sent`). Other operations pass as they are.
 */
function mark(store: Store, operation: Operation): Operation {
  if (operation.kind !== 'query' || (store.stamping === undefined && !store.tracking)) return operation;
  const context: Record<string, unknown> = {};
  if (store.stamping !== undefined) context.tactiqlStamp = { at: -1, run: store.stamping } satisfies Stamp;
  if (store.tracking) {
    // An operation made from a marked one (urql's refetches are) calls the fetch it had first.
    const before = operation.context.tactiqlSent as Sent | undefined;
    const sent: Sent = { at: -1, fetch: before ? before.fetch : operation.context.fetch };
    context.tactiqlSent = sent;
    // The request's stamp: which request of `pending` an answer delivered with it is (see `answeredBy`).
    if (context.tactiqlStamp) stampOfSent.set(sent, context.tactiqlStamp as Stamp);
    const key = operation.key;
    context.fetch = ((...args: Parameters<typeof globalThis.fetch>) => {
      sent.at = store.tick;
      if (store.mutations) store.during.add(key);
      let wire = store.wire.get(key);
      if (!wire) store.wire.set(key, (wire = new Set()));
      wire.add(sent);
      const response = sent.fetch ? sent.fetch(...args) : globalThis.fetch(...args);
      // Off the wire once its answer was delivered (see `fresh`), or, still on its way, once urql
      // let go of the key (a teardown, see `storeOf`): an exchange between the cache and the
      // network may hand the answer on later than its body was read (an auth, retry or
      // persisted-queries exchange).
      return readThrough(response, args[1]?.signal, () => {
        sent.settled = true;
      });
    }) as typeof globalThis.fetch;
  }
  return makeOperation(operation.kind, operation, context);
}

/** The stamp of the operation each request went to the network with (see `mark`). */
const stampOfSent = new WeakMap<Sent, Stamp>();

/**
 * The response, with `done` called once its body was read to the end, or the request failed
 * or was let go of. urql delivers an answer once the whole body is in: over a real network
 * that is a macrotask or more after the headers, and a request settled at the headers would
 * leave the wire before its answer is delivered (`fresh` then counts that answer for no
 * request, and the key looks older than a mutation that settled before it was sent).
 */
function readThrough(response: Promise<Response>, signal: AbortSignal | null | undefined, done: () => void): Promise<Response> {
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    done();
  };
  signal?.addEventListener('abort', finish, { once: true });
  return response.then((received) => {
    if (!received.body || typeof TransformStream !== 'function' || received.status < 200 || received.status > 599) {
      finish();
      return received;
    }
    const { readable, writable } = new TransformStream({ flush: finish });
    // A body that fails, or that its reader cancels (a teardown), settles it too.
    received.body.pipeTo(writable).catch(finish);
    return new Response(readable, { status: received.status, statusText: received.statusText, headers: received.headers });
  }, (error: unknown) => {
    finish();
    throw error;
  });
}

function flush(store: Store): void {
  const operations = store.buffer.splice(0);
  const claims = store.claims.splice(0);
  const original = store.wrapped?.reexecute ?? store.client.reexecuteOperation;
  for (const operation of operations) {
    const types: readonly string[] = operation.context.additionalTypenames ?? [];
    const relevant = claims.filter((claim) => types.some((type) => claim.types.has(type)));
    if (relevant.length && relevant.every((claim) => !claim.allow)) {
      // `refetch: false`, or other types named: the cache let go of its result all the same.
      store.dropped.add(operation.key);
      // The request log lists it under the mutation's `skipped`, in `tactiql print`'s words.
      const option = relevant.length === 1 ? relevant[0]!.option : undefined;
      const name = option ? nameOfDocument(operation.query) : undefined;
      if (option && name) skippedBy(store.client, option.why?.after, name, operation.variables ?? {}, leftAlone(option.refetch));
      continue;
    }
    // A result that patched the query in full does not ask it again (see refetch-rule.ts).
    const verdictOf = (claim: Claim) => (claim.rule?.ops.has(operation) ? claim.rule.verdicts.get(operation.key) : undefined);
    const asking = relevant.filter((claim) => claim.allow && verdictOf(claim)?.ask !== false);
    if (relevant.length && !asking.length) {
      // The cache let go of its result as it asked: it will not ask after the next mutation (see `ruled`).
      if (relevant.some((claim) => verdictOf(claim))) store.dropped.add(operation.key);
      continue;
    }
    store.dropped.delete(operation.key);
    // Asked: the cache lets go of its result, and a view that left it lets it go too.
    dropRetired(store, operation.key);
    const only = asking.length === 1 ? asking[0]! : undefined;
    const rule = only && verdictOf(only)?.rule;
    const why = only?.rule?.why;
    if (rule && why?.cause) {
      const cause = { ...why.cause, types: types.filter((type) => only.types.has(type)), rule };
      // A feed's page stays a page in the request log (`page Feed_feedPagesQuery (mutation: …)`):
      // by its tag, or, for one urql holds untagged, by the feed that shows it (only feeds have `stableUnder`).
      const page = tagOf(operation)?.page ?? ([...store.views].some((view) => view.stableUnder && [...view.shown()].some(([key]) => key === operation.key)) || undefined);
      because({ ...why, cause, page }, () => original.call(store.client, operation));
    } else original.call(store.client, operation);
  }
  release(store);
}

/** A mutation settled: whether the refetches the cache asks for because of the types in its result go out. */
function claim(store: Store, types: ReadonlySet<string>, allow: boolean, rule?: Rule, option?: Claim['option']): void {
  if (!store.filtering) return;
  store.claims.push({ types, allow, rule, option });
  if (rule) queueMicrotask(() => ruled(store, rule, types, allow));
  // Claims count for the refetches asked for while the result passed, which wait a microtask.
  queueMicrotask(() => {
    if (!store.buffer.length) store.claims.splice(0);
  });
}

/** Every `__typename` in data, as urql's document cache collects them. */
function typenamesIn(data: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(data)) for (const item of data) typenamesIn(item, out);
  else if (isObject(data)) {
    if (typeof data.__typename === 'string') out.add(data.__typename);
    for (const [name, value] of Object.entries(data)) if (name !== '__typename') typenamesIn(value, out);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Overlays from literals and results
// ---------------------------------------------------------------------------

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A response key the compiler gave a field read with arguments: the field's name and a hash of the arguments. */
const ALIAS = /^(.+)_[0-9a-f]{8}$/;

/** In what `apply` collects for memoization: a value written whole the result did not carry, at the entity and response key that follow. */
const UNCARRIED = Symbol('uncarried');

/**
 * Development, while `warnUnbrought` applies an event: each link `build` could not show for a
 * field the event does not have of the object it now points at (`assignee` moved to a user whose
 * `name` it did not bring), by the path with its members.
 */
let unbuilt: { path: string; typename: string; field: string }[] | undefined;

/** What a value gives for a response key: the field, or for a field read with arguments (`avatar_1a2b3c4d`), the value written once for all of them. */
function valueAt(value: Record<string, unknown>, name: string): unknown {
  // `in` first: a value may be query data, whose development guard throws on fields it does not select.
  if (name in value) return value[name];
  const alias = ALIAS.exec(name);
  return alias && alias[1]! in value ? value[alias[1]!] : undefined;
}

const entityKey = (typename: string, values: readonly unknown[]) => `${typename}:${JSON.stringify(values)}`;

/**
 * The objects of a literal, with the values `source` has at the same places: the
 * literal itself while the mutation runs, the mutation's result once it is in. Fields
 * left `undefined` in the literal are not written.
 */
function collect(literal: unknown, source: unknown, shape: OptimisticShape, out: Map<string, Entity>): string | undefined {
  if (!isObject(literal) || !isObject(source)) return undefined;
  const names = Object.keys(shape.keys);
  if (!names.length) {
    // A payload without key fields: only the way to the objects inside it. Where the
    // result has `null` or another object, the literal's object is not confirmed.
    for (const [name, nested] of Object.entries(shape.fields ?? {})) collect(literal[name], source[name], nested, out);
    return undefined;
  }
  const typename = typeof source.__typename === 'string' ? source.__typename : names.length === 1 ? names[0]! : undefined;
  const keyNames = typename === undefined ? undefined : shape.keys[typename];
  if (!keyNames) return undefined;
  const values = keyNames.map((name) => source[name]);
  if (values.some((value) => value === undefined || value === null)) return undefined;
  const key = entityKey(typename!, values);
  let entity = out.get(key);
  if (!entity) {
    entity = { typename: typename!, keys: Object.fromEntries(keyNames.map((name, index) => [name, values[index]])), fields: new Map() };
    out.set(key, entity);
  }
  for (const name of Object.keys(literal)) {
    if (name === '__typename' || keyNames.includes(name) || literal[name] === undefined) continue;
    const written = shape.values?.[name];
    if (written) {
      const value = collectValue(literal[name], literal === source ? undefined : source, name, written, out);
      if (value !== undefined) entity.fields.set(name, value);
      continue;
    }
    if (!(name in source)) continue;
    const nested = shape.fields?.[name];
    const value = source[name];
    const items = shape.lists?.[name];
    if (items) {
      // References: each object's key, and `null` where the list holds one (it keeps its place);
      // an object without its key fields (or not an object) and the list is not written.
      const types = Object.keys(items);
      const entities = Array.isArray(value) ? value.map((item) => {
        if (item === null) return null;
        if (!isObject(item)) return undefined;
        const typename = typeof item.__typename === 'string' ? item.__typename : types.length === 1 ? types[0]! : undefined;
        const keys = typename === undefined ? undefined : items[typename];
        const values = keys?.map((key) => item[key]);
        return values && !values.some((each) => each === undefined || each === null) ? entityKey(typename!, values) : undefined;
      }) : [undefined];
      if (!entities.includes(undefined)) entity.fields.set(name, new Refs(entities as (string | null)[], items));
      continue;
    }
    if (nested && isObject(literal[name]) && isObject(value)) {
      const child = collect(literal[name], value, nested, out);
      if (child) entity.fields.set(name, new Ref(child));
    } else if (isObject(value) && '__typename' in value && !isObject(literal[name])) {
      // Written as `null`, the field selects only `__typename`: the object the server
      // returned instead is not one the screen can show, so the query's data stays.
      continue;
    } else if (nested && value !== null && !isObject(value)) {
      // An object field written as a condition whose arm is not an object (`c && { ... }`
      // with c false): only null or an object can stand there.
      continue;
    } else {
      entity.fields.set(name, value);
    }
  }
  return key;
}

/**
 * A field written as a value (see `OptimisticValue`): `holder` is the result's object that has
 * it once the result is in (undefined while the mutation runs). A field written whole carries
 * the result's value under each response key it has; an object patched, its written fields as
 * the result has them (objects with key fields in it are entities of their own).
 */
function collectValue(written: unknown, holder: Record<string, unknown> | undefined, name: string, value: OptimisticValue, out: Map<string, Entity>): unknown {
  if (value.whole) {
    if (!holder) return new Whole(written, !!value.args);
    const carried = new Map<string, unknown>();
    for (const key of Object.keys(holder)) if (key === name || (value.args && ALIAS.exec(key)?.[1] === name)) carried.set(key, holder[key]);
    return new Whole(written, !!value.args, carried);
  }
  if (value.args) {
    if (typeof written !== 'function' && !isObject(written)) return written === null ? null : undefined;
    if (!holder) return new Parts(written, value);
    // The result's object under each response key it has: its fields (what the call wrote, as the result has them).
    const carried = new Map<string, Part>();
    for (const key of Object.keys(holder)) {
      const source = holder[key];
      if ((key !== name && ALIAS.exec(key)?.[1] !== name) || !isObject(source)) continue;
      const each = collectPart(isObject(written) ? written : source, source, true, value, out);
      if (each) carried.set(key, each);
    }
    return new Parts(written, value, carried);
  }
  if (!isObject(written)) return written === null ? null : undefined;
  const source = holder ? holder[name] : written;
  if (!isObject(source)) return source === null ? null : undefined;
  return collectPart(written, source, !!holder, value, out);
}

/** The written fields of an object patched (see `Part`), as `source` has them: the written object, or the result's. */
function collectPart(written: Record<string, unknown>, source: Record<string, unknown>, result: boolean, value: OptimisticValue, out: Map<string, Entity>): Part {
  const holder = result ? source : undefined;
  const fields = new Map<string, unknown>();
  for (const key of Object.keys(written)) {
    if (key === '__typename' || written[key] === undefined) continue;
    const below = value.values?.[key];
    if (below) {
      const each = collectValue(written[key], holder ? source : undefined, key, below, out);
      if (each !== undefined) fields.set(key, each);
      continue;
    }
    if (!(key in source)) continue;
    const nested = value.fields?.[key];
    if (nested && isObject(written[key]) && isObject(source[key])) {
      const child = collect(written[key], source[key], nested, out);
      if (child) fields.set(key, new Ref(child));
    } else if (!nested || source[key] === null) fields.set(key, source[key]);
  }
  return new Part(fields);
}

/**
 * The objects with key fields in a result (`fields` lists what the operation selects on
 * each type that patches): each with the fields the result has of those. A field holding
 * another such object points at it; one holding an object without key fields, or a list
 * of objects, is not patched (only the objects inside it are).
 */
function collectResult(data: unknown, fields: EntityFields, out: Map<string, Entity>, direct?: Set<string>): string | undefined {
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
    } else if (wholeList(value, fields)) {
      // A list of objects without keys the compiler lists as carried (every query reads no
      // more of its items than the result has): written whole, in place of the query's.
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
function unkeyedIn(data: unknown, fields: EntityFields, out = new Set<string>()): Set<string> {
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
function keyOf(object: unknown, fields: EntityFields | undefined, fallback?: string): { typename: string; key: string; keys: Record<string, unknown> } | undefined {
  if (!isObject(object)) return undefined;
  const typename = typeof object.__typename === 'string' ? object.__typename : fallback;
  const names = typename === undefined ? undefined : fields?.[typename]?.keys;
  if (!names?.length) return undefined;
  const values = names.map((name) => object[name]);
  if (values.some((value) => value === undefined || value === null)) return undefined;
  return { typename: typename!, key: entityKey(typename!, values), keys: Object.fromEntries(names.map((name, index) => [name, values[index]])) };
}

function rebuildTypenames(store: Store): void {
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

// ---------------------------------------------------------------------------
// Patching
// ---------------------------------------------------------------------------

interface Merged {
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
function merge(overlays: readonly Overlay[]): Merged {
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
function equal(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.hasOwn(b, key) && equal((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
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

const entityOf = (object: Record<string, unknown>, typenames: ReadonlyMap<string, readonly string[]>): string | undefined => {
  const typename = object.__typename;
  if (typeof typename !== 'string') return undefined;
  const keys = typenames.get(typename);
  if (!keys) return undefined;
  const values = keys.map((name) => object[name]);
  return values.some((value) => value === undefined || value === null) ? undefined : entityKey(typename, values);
};

/** A query's shape of a field of an interface or union: one shape per member, by `|` and its typename. */
function byMember(shape: Readonly<Record<string, unknown>>): boolean {
  const keys = Object.keys(shape);
  return keys.length > 0 && keys.every((key) => key.startsWith('|'));
}

/** The shape of the member `typename` where `shape` is one per member; `shape` itself otherwise. */
function memberOf(shape: Readonly<Record<string, unknown>>, typename: string): Readonly<Record<string, unknown>> | undefined {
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
function apply(
  data: unknown,
  merged: Merged,
  typenames: ReadonlyMap<string, readonly string[]>,
  shapes: Shapes | undefined,
  used: unknown[],
  key?: number,
  variables?: Asked,
): unknown {
  const at = (path: string, name: string) => (path ? `${path}.${name}` : name);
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
    if (merged.inserts.length) out = insertInto(out, own, path, trail, here);
    if (merged.scoped.length) out = removeFrom(out, own, path, trail);
    if (out !== value) originals.set(out, value);
    return out;
  };

  /** What a written field shows in place of `current`, the data at `path` (`name` its response key there). */
  const write = (field: unknown, current: unknown, own: string | undefined, name: string, path: string, trail: readonly (string | number)[] | undefined, typed: string): unknown => {
    if (field instanceof Ref) return point(field, current, path, typed);
    if (field instanceof Refs) return arrange(field, current, path, trail, typed) ?? visit(current, path, trail, typed);
    if (field instanceof Whole) return whole(field, current, own, name, path, typed) ?? visit(current, path, trail, typed);
    if (field instanceof Part) return part(field, current, own, path, trail, typed);
    if (field instanceof Parts) {
      const each = partAt(field, own, name);
      return each ? part(each, current, own, path, trail, typed) : visit(current, path, trail, typed);
    }
    used.push(own, name, field);
    return equal(field, current) ? current : field;
  };

  /** The arguments the query reads the field at a response key with, by its document and variables. */
  const argumentsOf = (key: string): Record<string, unknown> => {
    const document = variables?.document;
    const node = document ? fieldsNamed(document).get(key)?.[0] : undefined;
    return Object.fromEntries((node?.arguments ?? []).map((arg) => [arg.name.value, valueOf(arg.value, variables?.variables)]));
  };
  /** A value written for a field at a response key: a function of the arguments called with the query's. */
  const valueFor = (written: unknown, key: string): unknown =>
    typeof written === 'function' ? (written as (args: Record<string, unknown>) => unknown)(argumentsOf(key)) : written;

  /**
   * A field written whole, built to what the query selects there: the result's value where it
   * carries the response key (and has what the query reads), else the written one; undefined
   * where neither has what the query reads (it shows its own).
   */
  const whole = (field: Whole, current: unknown, own: string | undefined, key: string, path: string, typed: string): unknown => {
    const given = valueFor(field.written, key);
    if (field.carried) {
      // The result's value, and where it lacks a read (one with a variable argument), the written
      // value's at the same place: the server's word where it has one.
      const missed = { written: false };
      const built = field.carried.has(key) ? fit(field.carried.get(key), current, path, typed, given, missed) : undefined;
      if (built !== undefined) {
        if (missed.written) used.push(UNCARRIED, own, key);
        used.push(own, key, field);
        return equal(built, current) ? current : built;
      }
      used.push(UNCARRIED, own, key);
    }
    const built = fit(given, current, path, typed);
    if (built === undefined) return undefined;
    used.push(own, key, field);
    return equal(built, current) ? current : built;
  };

  /**
   * A value built to what the query selects: `current`, the data there, or the query's shape where
   * it has none. With `written` (the result's value being built), a field the result lacks comes
   * from the written value at the same place, an item of a list from the one at its index when
   * both lists are as long, and `missed` says one did.
   */
  const fit = (value: unknown, current: unknown, path: string, typed: string, written?: unknown, missed?: { written: boolean }): unknown => {
    if (value === undefined || value === null) return value;
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      const beside = Array.isArray(written) && written.length === value.length ? written : undefined;
      for (const [index, item] of value.entries()) {
        if (!isObject(item)) {
          out.push(item);
          continue;
        }
        const member = typeof item.__typename === 'string' ? item.__typename : undefined;
        const sample = Array.isArray(current) ? current.find((each) => isObject(each) && (member === undefined || each.__typename === member)) : undefined;
        const shaped = member !== undefined && isObject(shapes?.[`${typed}|${member}`]) ? `${typed}|${member}` : typed;
        const form = isObject(sample) ? sample : shapes?.[shaped];
        if (!isObject(form)) unshaped(document, typed, 'an empty list');
        const built = isObject(form) ? fitObject(item, form, path, isObject(sample) ? typed : shaped, beside?.[index], missed) : undefined;
        if (built === undefined) return undefined;
        out.push(built);
      }
      return out;
    }
    if (isObject(value)) {
      const form = isObject(current) ? current : shapes?.[typed];
      if (!isObject(form)) unshaped(document, typed, 'null');
      return isObject(form) ? fitObject(value, form, path, typed, written, missed) : undefined;
    }
    return value;
  };
  const fitObject = (
    value: Record<string, unknown>,
    form: Readonly<Record<string, unknown>>,
    path: string,
    typed: string,
    written?: unknown,
    missed?: { written: boolean },
  ): Record<string, unknown> | undefined => {
    const fallback = isObject(written) && (written.__typename === undefined || written.__typename === value.__typename) ? written : undefined;
    const member = typeof value.__typename === 'string' ? value.__typename : undefined;
    const template = member === undefined ? form : memberOf(form, member);
    if (!template) return undefined;
    if (member !== undefined && typeof template.__typename === 'string' && template.__typename !== member) {
      // An item of another member than the data's: the query's shape of that member.
      const shaped = shapes?.[`${typed}|${member}`];
      return isObject(shaped) && shaped !== form ? fitObject(value, shaped, path, `${typed}|${member}`, written, missed) : undefined;
    }
    const out: Record<string, unknown> = {};
    for (const name of Object.keys(template)) {
      if (name === '__typename') {
        const typename = member ?? template.__typename;
        if (typeof typename !== 'string') return undefined;
        out[name] = typename;
        continue;
      }
      let given = valueFor(valueAt(value, name), name);
      let beside = fallback && valueFor(valueAt(fallback, name), name);
      if (given === undefined && beside !== undefined && missed) {
        missed.written = true;
        given = beside;
        beside = undefined;
      }
      if (given === undefined) return undefined;
      if (given === null) {
        out[name] = null;
        continue;
      }
      if (isObject(given) || (Array.isArray(given) && given.some((item) => isObject(item)))) {
        const nested = template[name];
        const child = fit(given, isObject(nested) || Array.isArray(nested) ? nested : undefined, at(path, name), at(typed, name), beside, missed);
        if (child === undefined) return undefined;
        out[name] = child;
      } else out[name] = given;
    }
    return out;
  };

  /**
   * What an object read with arguments shows at a response key: the result's where it carries the
   * key, else the written object (a function's for the query's arguments), and the key is marked
   * as one the result does not carry.
   */
  const partAt = (field: Parts, own: string | undefined, key: string): Part | undefined => {
    const carried = field.carried?.get(key);
    if (carried) return carried;
    if (field.carried) used.push(UNCARRIED, own, key);
    const given = valueFor(field.written, key);
    return isObject(given) ? collectPart(given, given, false, field.value, new Map()) : undefined;
  };

  /** An object without key fields written in an object with them: its written fields, where the query shows it. */
  const part = (field: Part, current: unknown, own: string | undefined, path: string, trail: readonly (string | number)[] | undefined, typed: string): unknown => {
    if (!isObject(current)) return current;
    let out = current;
    for (const name of Object.keys(current)) {
      const found = writtenAt(field.fields, name);
      const next = found
        ? write(found.field, current[name], own, name, at(path, name), trail && [...trail, name], at(typed, name))
        : visit(current[name], at(path, name), trail && [...trail, name], at(typed, name));
      if (next === current[name]) continue;
      if (out === current) out = { ...current };
      out[name] = next;
    }
    return out;
  };

  /** Where each insert into a feed shows, looked up once per pass. */
  const targets = new Map<Inserted, FeedTarget | undefined>();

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
        else names = (read.parent === null ? !path : own !== undefined && own === read.parent) && sameVariables(read, variables) ? [read.key] : [];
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
      let name: string | undefined;
      if (inserted.feed !== undefined) {
        if (!targets.has(inserted)) targets.set(inserted, feedTargetOf(inserted, pageOf(inserted)));
        const target = targets.get(inserted);
        if (!target) continue;
        name = listIn(target, object, own, path, trail);
        if (name === undefined) continue;
      } else if (inserted.place) {
        if (key !== inserted.place.key || !trail || !sameTrail(trail, inserted.place.path)) continue;
        name = inserted.key!;
      } else if ((inserted.parent === null ? !path : own !== undefined && own === inserted.parent) && sameVariables(inserted, variables)) {
        name = inserted.key!;
      } else continue;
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
      ? isObject(edgeNode) ? edgeNode : shapes?.[nodeTyped] ?? (isObject(form.node) && (form.node.__typename === undefined || form.node.__typename === typename) ? form.node : shapes?.[node])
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

  /**
   * A list written as references, from this query's own objects of the list: undefined where it
   * does not have each of them (it shows what it has until the mutation returns).
   */
  const arrange = (field: Refs, current: unknown, path: string, trail: readonly (string | number)[] | undefined, typed = path): unknown[] | undefined => {
    if (!Array.isArray(current)) return undefined;
    const byKey = new Map<string, unknown>();
    for (const item of current) {
      const key = isObject(item) ? entityOf(item, typenames) : undefined;
      if (key !== undefined) byKey.set(key, item);
    }
    if (!field.entities.every((key) => key === null || byKey.has(key))) return undefined;
    used.push(field);
    // A `null` item is shown where the written list has it.
    const out = field.entities.map((key, index) => (key === null ? null : visit(byKey.get(key), path, trail && [...trail, index], typed)));
    return out.length === current.length && out.every((item, index) => item === current[index]) ? current : out;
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
        if (field instanceof Whole) {
          const shown = whole(field, template[name], target, name, at(path, name), at(typed, name));
          if (shown === undefined) return undefined;
          out[name] = shown;
        } else if (field instanceof Part || field instanceof Parts) {
          if (!isObject(template[name])) return undefined;
          const each = field instanceof Part ? field : partAt(field, target, name);
          if (!each) return undefined;
          out[name] = part(each, template[name], target, at(path, name), undefined, at(typed, name));
        } else if (field instanceof Refs) {
          // From the list the data shows of the object; a shape has none.
          const arranged = arrange(field, template[name], at(path, name), undefined, at(typed, name));
          if (arranged === undefined) return undefined;
          out[name] = arranged;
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

  return visit(data, '', placed ? [] : undefined);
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
export function insertPage(feed: Pick<FeedInfo, 'keys' | 'hasMore' | 'backward'>, at: 'start' | 'end'): number | undefined {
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

/** What an insert into a feed keeps of the list the feed showed when the mutation was called. */
interface FeedOrigin {
  readonly first: number;
  /** A `{ previous }` feed: its page one holds the list's end (see `insertPage`). */
  readonly backward: boolean;
  readonly within: string | undefined;
  readonly list: string | undefined;
  /** Page one handed over by the parent: the parent's object (`null`: the root), as an entity key, or its place. */
  readonly given: GivenTarget | undefined;
}

type GivenTarget =
  | { readonly parent: string | null; readonly key: string; readonly except: (key: number) => boolean }
  | { readonly place: Place; readonly key: string; readonly except: (key: number) => boolean };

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

/** Where an insert into a feed shows: a page of the feed, or the list of the object page one of a nested feed came with. */
type FeedTarget = { readonly page: number; readonly within: string | undefined; readonly list: string | undefined } | GivenTarget;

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
  return pages.map((page) => (origin.given && page === origin.first ? origin.given : { page, within: origin.within, list: origin.list }));
}

/**
 * The page an insert into a feed refetches: the one it shows in, or the first while the
 * end is not loaded (the feed starts over from there).
 */
function refetchedPageOf(inserted: Inserted): number | undefined {
  return pageOf(inserted) ?? inserted.origin?.first;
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

const fieldsByKey = new WeakMap<DocumentNode, Map<string, FieldNode[]>>();

/** The fields of a document by response key, in its operation and its fragments. */
function fieldsNamed(document: DocumentNode): Map<string, FieldNode[]> {
  let found = fieldsByKey.get(document);
  if (found) return found;
  const fields = new Map<string, FieldNode[]>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!isObject(node)) return;
    if (node.kind === 'Field') {
      const field = node as unknown as FieldNode;
      const key = field.alias?.value ?? field.name.value;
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

/** The value a field's arguments have at a path (`filter.status`), with the query's variables. */
function argumentAt(field: FieldNode, path: string, variables: Readonly<Record<string, unknown>> | undefined): unknown {
  const [name, ...rest] = path.split('.');
  const argument = field.arguments?.find((candidate) => candidate.name.value === name);
  let value: unknown = argument ? valueOf(argument.value, variables) : undefined;
  for (const step of rest) value = isObject(value) || Array.isArray(value) ? (value as Record<string, unknown>)[step] : undefined;
  return value;
}

function valueOf(node: ValueNode, variables: Readonly<Record<string, unknown>> | undefined): unknown {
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

/** Whether a key's data has the list an insert names. */
function hasList(store: Store, inserted: Inserted, key: number, data: unknown): boolean {
  let parent = inserted.parent;
  let name = inserted.key;
  if (inserted.feed !== undefined) {
    const target = feedTargetOf(inserted, refetchedPageOf(inserted));
    if (!target) return false;
    if ('page' in target) return target.page === key;
    if (target.except(key)) return false;
    if ('place' in target) return target.place.key === key;
    parent = target.parent;
    name = target.key;
  } else if (inserted.place) return inserted.place.key === key;
  else if (!sameVariables(inserted, store.variables.get(key))) return false;
  if (!isObject(data) || name === undefined) return false;
  if (parent === null) return name in data;
  const search = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(search);
    if (!isObject(value)) return false;
    if (entityOf(value, store.typenames) === parent && name! in value) return true;
    return Object.values(value).some(search);
  };
  return search(data);
}

/** Where a list outside a feed is: what `hasList` and `listsIn` go by. */
type ListAt = Pick<Inserted, 'parent' | 'place' | 'key' | 'variables' | 'argumentValues'>;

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
  if (!sameVariables(list as Inserted, store.variables.get(key))) return [];
  if (list.parent === null) {
    const items = itemsOf(data[name]);
    return items ? [items] : [];
  }
  const found: (readonly unknown[])[] = [];
  const search = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(search);
    if (!isObject(value)) return;
    if (entityOf(value, store.typenames) === list.parent && name in value) {
      const items = itemsOf(value[name]);
      if (items) found.push(items);
    }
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
    if (inserted.event) {
      console.warn(
        `tactiql: an event of ${overlay.name} inserted ${inserted.entity} at the ${inserted.at} of ${inserted.type} list ${inserted.key ?? ''}, ` +
          `and the server's list ${holding ? `has it at ${index} of ${holding.length}` : 'does not have it'}: the list shows the server's order now. ` +
          'Insert at the end the server adds to (a newest-last list: at: \'end\'), or into a list ordered as the events come.',
      );
      continue;
    }
    console.warn(
      `tactiql: ${overlay.name} inserted ${inserted.entity} at the ${inserted.at} of ${inserted.type} list ${inserted.key ?? ''} with refetch: false, ` +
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

/** Whether data has any object the entities name. */
function contains(data: unknown, entities: ReadonlyMap<string, Entity>, typenames: ReadonlyMap<string, readonly string[]>, top = true): boolean {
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
const isRoot = (entity: Entity): boolean => Object.keys(entity.keys).length === 0;

/**
 * The first field of `entities` that data shows, as `Type.field` (the root's at the top of
 * the data): where a `patch` the result does not carry shows, and so why the key is asked again.
 */
function writesShown(data: unknown, entities: ReadonlyMap<string, Entity>, typenames: ReadonlyMap<string, readonly string[]>): string | undefined {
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

const applicable = (store: Store, key: number, except?: Overlay, confirmedOnly = false): Overlay[] =>
  store.overlays.filter((overlay) => overlay !== except && (overlay.confirmed ? overlay.held.has(key) : !confirmedOnly) && sameContext(store, overlay, key));

/** What each query key was asked in (`contextOf`), by the variables the store saw it sent with. */
const contexts = new WeakMap<Asked, string>();

/**
 * Whether an overlay applies to a key's data by the values of the config's operation directives:
 * those its mutation or event was sent with, and those the key was asked with. A key the store has
 * not seen sent yet is taken to be in the same.
 */
function sameContext(store: Store, overlay: Overlay, key: number): boolean {
  const asked = store.variables.get(key);
  if (!asked) return true;
  let context = contexts.get(asked);
  if (context === undefined) contexts.set(asked, (context = contextOf(asked.document, asked.variables)));
  return context === overlay.context;
}

const patchWith = (store: Store, key: number, data: unknown, overlays: readonly Overlay[]): unknown =>
  overlays.length ? apply(data, merge(overlays), store.typenames, shapesOf(store, key), [], key, store.variables.get(key)) : data;

/**
 * The query's shapes of a key (its artifact's `nullable`): as `patch` last had them, else as a
 * mounted view's artifact has them. A view that rendered before any overlay passed none to
 * `patch` (it returns at once), and a mutation without an optimistic value renders nothing
 * before its result: what the result shows where the query has null is decided with these.
 */
function shapesOf(store: Store, key: number, view?: View): Shapes | undefined {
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
const memos = new WeakMap<object, Memo>();

/**
 * The data a query key shows: its response data with the overlays that apply to it.
 * The same object as long as equal overlay values apply (whichever overlay they come
 * from, pending or confirmed), so memoized components and effect dependencies do not
 * churn; `data` itself when none does.
 */
/** What `patch` made a copy of: response data without the overlays. */
const originals = new WeakMap<object, object>();

/** The response data a patched object (or array) was made from; the value itself when it is not a copy. */
export function unpatched<T>(value: T): T {
  let current: unknown = value;
  while (typeof current === 'object' && current !== null && originals.has(current)) current = originals.get(current);
  return current as T;
}

export function patch<T>(client: Client, key: number, data: T, shapes?: Shapes): T {
  const store = stores.get(client);
  if (!store?.overlays.length || typeof data !== 'object' || data === null) return data;
  store.shapes.set(key, shapes);
  feedsMoved(store, key);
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

/** How many overlays a client has: pending ones, and confirmed ones some query still shows. For tests. */
export function overlayCount(client: Client): number {
  return stores.get(client)?.overlays.length ?? 0;
}

// ---------------------------------------------------------------------------
// Views and requests
// ---------------------------------------------------------------------------

/**
 * The staleness rule: a query or feed page that a view starts to show with data from a
 * request sent before the latest patch of one of its types (a mutation's result, an
 * event, `refetch`) asks the network for it once, unless its request policy is
 * `cache-only`. Data counts as new by when its request went to the network (`Sent`), not
 * by when it arrived: a preload sent before a patch is older than it, and so is data a
 * cache, Graphcache or server rendering's restored state answered with. Data that agrees
 * with an overlay when it lets go (`review`) is as new as the overlay. A key is checked
 * once per mount of the view that shows it: when it is first shown and not loading; a
 * key that is shown while a patch happens is left to the overlays. It counts as checked
 * only once its request was sent (a feed that is not active yet cannot), and only an
 * answer from the network makes it new, so a request that fails leaves it to be asked
 * again on the next mount.
 */
export function watch(client: Client, view: View): () => void {
  const store = storeOf(client);
  store.views.add(view);
  store.decided.set(view, new Set());
  mountsUnder(client);
  if (store.patchedAt.size || store.fieldsPatchedAt.size || store.retired.size) checkSoon(store);
  return () => {
    const shown = [...view.shown()].filter(([key]) => !view.holds?.(key) && !view.loading(key));
    const decided = store.decided.get(view) ?? new Set();
    store.views.delete(view);
    store.decided.delete(view);
    retire(store, view, shown, decided);
    // A view that goes away and comes straight back (a remount) keeps its overlays.
    if (store.overlays.length) setTimeout(() => sweep(store), 0);
  };
}

/**
 * Whether the data a result of this key brought (recorded by `fetched`) is older than the
 * latest patch of a type its query can contain: the staleness rule, for a caller that is no view.
 */
export function outdated(client: Client, key: number, typenames: readonly string[] | undefined, data: unknown, places?: Places): boolean {
  const store = stores.get(client);
  return !!store && stale(store, key, typenames, data, places);
}

/**
 * The ledger tick of the client's latest patch (0 before any): a first load compares it
 * before and after its request (see `awaitResult` and the hooks' first load in bindings.ts),
 * and a request on its way sent after it is as new as the patch (`api.fetch`).
 */
export function patches(client: Client): number {
  return stores.get(client)?.tick ?? 0;
}

/**
 * Whether a key's data is older than the latest patch of a type its query can contain (a
 * mutation's result, `remove`, `insert`, `refetch: ['Type']`, an event), or of a field of
 * `patch` its data shows: a patch that writes `Ticket.commentCount` makes older the data that
 * shows a ticket's `commentCount`, not every query of tickets.
 *
 * With `afterCacheExchange()`, data is as new as the answer the cache holds for the key too: a
 * view that starts to show the data of a render before that answer came (urql's hook subscribes
 * again as it commits, and the answer came between) reads the cache's answer as it subscribes.
 */
function stale(store: Store, key: number, typenames: readonly string[] | undefined, data: unknown, places?: Places): boolean {
  const fresh = Math.max(store.freshAt.get(key) ?? -1, passedTick(store.client, key) ?? -1);
  if (typenames?.some((typename) => (store.patchedAt.get(typename) ?? -1) > fresh) && !ruleLeavesAlone(store, key, typenames, data, fresh, places)) return true;
  for (const written of store.fieldsPatchedAt.values()) {
    if (written.tick <= fresh) continue;
    if (written.root ? isObject(data) && written.field in data : showsField(data, written.typename, written.field)) return true;
  }
  return false;
}

/**
 * Whether every patch of the query's types since its data came is a mutation's result the
 * refetch rule leaves it alone for, with data that shows the result's values already: a
 * view that mounted after it settled (a row a render made again, one that suspended) is
 * as new as a mounted one the rule left alone. Which needs the query's places.
 */
function ruleLeavesAlone(store: Store, key: number, typenames: readonly string[], data: unknown, fresh: number, places: Places | undefined): boolean {
  if (!places || !hasPlaces(places) || fresh < store.historyFrom) return false;
  for (const patch of store.history) {
    if (patch.tick <= fresh || !typenames.some((typename) => patch.types.has(typename))) continue;
    const rule = patch.rule;
    if (!rule) return false;
    const verdict = rule.changed
      ? decideChanged(rule.result, places, typenames, data, rule.changed, (insertion) => hasList(store, rule.inserts[rule.changed!.inserts.indexOf(insertion)]!, key, data), rule.raw)
      : decide(rule.result, places, typenames, data);
    if (verdict.ask || !showsResult(rule.result, data)) return false;
  }
  return true;
}

/** Whether data shows the values the result carries wherever it shows its objects' fields (links aside: their objects are walked to). */
function showsResult(result: Result, data: unknown): boolean {
  if (Array.isArray(data)) return data.every((item) => showsResult(result, item));
  if (!isObject(data)) return true;
  const object = result.objects.get(result.keyOf(data) ?? '');
  if (object) {
    for (const [name, value] of object.fields) {
      if (name in data && (typeof value !== 'object' || value === null) && !equal(data[name], value)) return false;
    }
  }
  return Object.values(data).every((value) => showsResult(result, value));
}

/** Whether data has an object of the type with the field (its response key: a patch writes fields without arguments). */
function showsField(data: unknown, typename: string, field: string): boolean {
  if (Array.isArray(data)) return data.some((item) => showsField(item, typename, field));
  if (!isObject(data)) return false;
  if (data.__typename === typename && field in data) return true;
  return Object.values(data).some((value) => showsField(value, typename, field));
}

/** Checks the keys of every mounted view once the current task is done (see `watch`). */
function checkSoon(store: Store): void {
  if (store.checking) return;
  store.checking = true;
  setTimeout(() => {
    store.checking = false;
    for (const view of [...store.views]) refreshStale(store, view);
  }, 0);
}

function refreshStale(store: Store, view: View): void {
  const decided = store.decided.get(view);
  if (!decided) return;
  for (const [key, data] of view.shown()) {
    if (decided.has(key) || view.loading(key)) continue;
    // A view that left showed the key: the view that shows it now takes over what the rule decided for it.
    const record = store.retired.size ? retiredOf(store, key) : undefined;
    if (record) {
      dropRetired(store, key);
      if (record.decided.has(key)) {
        decided.add(key);
        continue;
      }
    }
    if (!stale(store, key, view.typenames, data, view.stableUnder ? undefined : view.places) || store.policies.get(key) === 'cache-only' || view.reexecute(key)) decided.add(key);
  }
}

/**
 * A patch of these types, and of these fields of `patch`: cached results of queries that can
 * contain the types, or that show the fields, are older now.
 */
function patched(store: Store, types: Iterable<string>, fields: Iterable<Entity> = []): void {
  // What views show now is left to the overlays, unless it was stale already.
  for (const [view, decided] of store.decided) {
    for (const [key, data] of view.shown()) if (!decided.has(key) && !stale(store, key, view.typenames, data, view.stableUnder ? undefined : view.places)) decided.add(key);
  }
  for (const record of store.retired) {
    for (const [key, data] of record.shown()) if (!record.decided.has(key) && !stale(store, key, record.typenames, data, record.stableUnder ? undefined : record.places)) record.decided.add(key);
  }
  const tick = (store.tick = stamp(store.client));
  const named = new Set(types);
  for (const type of named) store.patchedAt.set(type, tick);
  if (named.size) {
    store.history.push({ tick, types: named });
    if (store.history.length > HISTORY) store.historyFrom = store.history.shift()!.tick;
  }
  for (const entity of fields) {
    for (const field of entity.fields.keys()) {
      const name = `${entity.typename}.${field}`;
      const written = store.fieldsPatchedAt.get(name);
      if (written) written.tick = tick;
      else store.fieldsPatchedAt.set(name, { typename: entity.typename, field, root: isRoot(entity), tick });
    }
  }
  track(store);
}

/** From the first mutation or patch on, query operations carry when they went to the network (see `mark`). */
function track(store: Store): void {
  if (store.tracking) return;
  store.tracking = true;
  instrument(store);
  listen(store.client, { result: (result) => emptyAnswer(store, result) });
}

/**
 * Graphcache (9.0.3) answers a query whose request went to the network while a mutation
 * that returns an object ran, and whose response came after that mutation's, with
 * `data: null`, no error and `cacheOutcome: 'miss'`, when it had another query of the same
 * field (another page size) already: the response's data is not in its cache, and it does
 * not ask again. Such an answer is not one: the query is asked again once, from the
 * network, when no mutation runs any more (tagged `stale`, cause `empty`). Bindings that
 * see it meanwhile treat it as no answer (see `reasking`).
 */
function emptyAnswer(store: Store, result: OperationResult): void {
  const operation = result.operation;
  // A `cache-only` read of the same request (see `readCached`) answers nothing of its request.
  if (operation.kind !== 'query' || result.stale || operation.context.requestPolicy === 'cache-only') return;
  const key = operation.key;
  if (result.data != null || result.error) {
    store.during.delete(key);
    store.reasked.delete(key);
    return;
  }
  // The answer to the request asked again is empty too: that is the answer.
  if (store.reasked.get(key) === 'sent') {
    store.reasked.delete(key);
    unanswered.delete(operation);
    return;
  }
  // Each reader of the request sees the answer pass (another source of the same request).
  if (store.reasked.get(key) === 'waiting') return void unanswered.add(operation);
  if (!store.during.delete(key)) return;
  unanswered.add(operation);
  store.reasked.set(key, 'waiting');
  const ask = () => {
    // An answer with data came meanwhile (the cache asked again by itself).
    if (store.reasked.get(key) !== 'waiting') return;
    store.reasked.set(key, 'sent');
    const tag = tagOf(operation);
    because({ reason: 'stale', cause: { name: 'empty' }, after: tag?.id, page: tag?.page }, () =>
      store.client.reexecuteOperation(makeOperation('query', operation, { ...operation.context, requestPolicy: 'network-only' })));
  };
  if (store.mutations) store.idle.push(ask);
  else setTimeout(ask, 0);
}

/**
 * The operations of empty answers asked again (see `emptyAnswer`): urql's hook hands out a
 * copy of each result, with the same operation.
 */
const unanswered = new WeakSet<Operation>();

/**
 * Whether an answer without data or an error is asked again (see `emptyAnswer`): it is not
 * the query's answer, and a reader waits for the next one as for a stale result. It is known
 * before any reader sees it (the client's listeners see a result first, see reasons.ts).
 */
export function reasking(result: Received): boolean {
  return !!result.operation && result.data == null && !result.error && unanswered.has(result.operation);
}

/** The mounted views whose queries can contain one of the types: requested again from the network. */
function refetchTypes(store: Store, types: readonly string[], why = currentReason()): void {
  // A view that left and holds a type named is let go: its next mount asks.
  for (const record of [...store.retired]) if (record.typenames?.some((typename) => types.includes(typename))) store.retired.delete(record);
  if (!types.length) return;
  patched(store, types);
  for (const view of [...store.views]) {
    const named = view.typenames?.filter((typename) => types.includes(typename));
    if (!named?.length) continue;
    // The request log's `cause.rule`: what `tactiql print` says of the query.
    const tagged = why?.cause ? { ...why, cause: { ...why.cause, types: named, rule: refetchNames(types, named) } } : undefined;
    for (const [key] of view.shown()) {
      // Asked again: the cache holds its result once more.
      store.dropped.delete(key);
      if (tagged) because(tagged, () => view.reexecute(key));
      else view.reexecute(key);
    }
  }
}

const typesText = (types: readonly string[]) => `[${types.map((type) => `'${type}'`).join(', ')}]`;

/** Why a call's `refetch` asks a query (`refetch: ['Ticket'] names Ticket`), in `tactiql print`'s words. */
const refetchNames = (types: readonly string[], named: readonly string[]) => `refetch: ${typesText(types)} names ${named.join(', ')}`;

/** Why a call's `refetch` leaves alone a query the cache would have asked, in `tactiql print`'s words. */
const leftAlone = (refetch: false | readonly string[]) =>
  refetch === false ? 'refetch: false' : refetch.length ? `it holds none of the types refetch: ${typesText(refetch)} names` : 'refetch: [] names no type';

const keyState = (store: Store, key: number): KeyState => {
  let state = store.keys.get(key);
  if (!state) store.keys.set(key, (state = { pending: new Set(), unknown: false, answer: -1, cached: -1, inCache: [] }));
  return state;
};

/** The policies that send a request to the network whatever the cache has. */
const NETWORK = new Set(['network-only', 'cache-and-network']);

/**
 * Starts stamping query operations and numbering them as they reach the exchanges.
 * The client's two entry points for operations are wrapped while overlays exist (see
 * `instrument`); the exchanges see the same operations with one more context field.
 */
function activate(store: Store): void {
  if (store.stop) return;
  const { client } = store;
  const run = ++store.run;
  // What may still be on its way from before: the views know whether they are waiting.
  for (const view of store.views) {
    for (const [key] of view.shown()) if (view.loading(key)) keyState(store, key).unknown = true;
  }
  store.stamping = run;
  instrument(store);

  let talkback: ((signal: number) => void) | undefined;
  let ended = false;
  const source = client.operations$ as unknown as (sink: (signal: 0 | { tag: 0 | 1; 0: unknown }) => void) => void;
  source((signal) => {
    if (signal === 0) ended = true;
    else if (signal.tag === 0) (talkback = signal[0] as (signal: number) => void)(0);
    else if (!ended) {
      passed(store, run, signal[0] as Operation);
      talkback?.(0);
    }
  });
  // An answer `afterCacheExchange()` drops (an answer to a later request of its key passed
  // already) shows nowhere: its request is not on its way any more, and what it held is reviewed.
  const unheard = onSuperseded(client, (operation) => {
    const stamp = operation.context.tactiqlStamp as Stamp | undefined;
    const sent = operation.context.tactiqlSent as Sent | undefined;
    if (sent) unwire(store, operation.key, sent);
    if (stamp?.run !== run || !store.keys.get(operation.key)?.pending.delete(stamp.at)) return;
    queueMicrotask(() => {
      for (const view of store.views) for (const [key, data] of view.shown()) if (key === operation.key) review(store, key, data);
    });
  });
  store.stop = () => {
    store.stamping = undefined;
    unheard();
    if (!ended) {
      ended = true;
      talkback?.(1);
    }
  };
}

/** An operation reached the exchanges while the store is active (run `run`). */
function passed(store: Store, run: number, operation: Operation): void {
  // A teardown says nothing: a binding that subscribes again can still get the answer
  // of a request that was in flight.
  if (operation.kind !== 'query') return;
  const stamp = operation.context.tactiqlStamp as Stamp | undefined;
  const network = NETWORK.has(operation.context.requestPolicy);
  if (stamp?.run === run) {
    // Numbered every time it is sent: urql sends an operation again when it is subscribed to again.
    stamp.at = ++store.clock;
    if (network) keyState(store, operation.key).pending.add(stamp.at);
  } else if (network) {
    // Not stamped by this run (code that kept an operation from before, or a stamp of an
    // earlier run that was sent only now): it cannot be ordered, so it counts as from before.
    keyState(store, operation.key).unknown = true;
  }
  // A request for a key asked again went to the network: newer data is on its way, the
  // ask is spent. A normalized cache (Graphcache) runs a query again from its own data
  // after a mutation, without the network: that brings nothing newer.
  if (!network) return;
  for (const overlay of store.reexecuting.get(operation.key) ?? []) overlay.asked.add(operation.key);
  store.reexecuting.delete(operation.key);
}

function deactivate(store: Store): void {
  store.stop?.();
  store.stop = undefined;
  release(store);
  store.keys = new Map();
  store.shapes = new Map();
  store.reexecuting.clear();
}

/** What a view received for a key: a result of urql's (only `stale`, `error`, `data` and the operation matter). */
export interface Received {
  data?: unknown;
  error?: unknown;
  stale?: boolean | undefined;
  operation?: Operation | undefined;
}

/**
 * A view received a result (not every one: a render can skip some). The result's
 * stamp says which request it answers; confirmed overlays the key holds are reviewed.
 */
export function received(client: Client, key: number, result: Received): void {
  // A query's first result comes before its view registers: the store is made here.
  const store = storeOf(client);
  fresh(store, key, result);
  if (result.operation) store.policies.set(key, result.operation.context?.requestPolicy);
  if (store.patchedAt.size || store.fieldsPatchedAt.size) checkSoon(store);
  if (!store?.overlays.length || result.stale) return;
  const state = keyState(store, key);
  const stamp = result.operation?.context.tactiqlStamp as Stamp | undefined;
  let at = -1;
  const hit = (result.operation?.context.meta as { cacheOutcome?: string } | undefined)?.cacheOutcome === 'hit';
  if (hit) {
    // The cache answered, not the network: its data is as new as the latest answer from
    // the network that reached it (a binding that subscribes late, or again, gets one; a
    // normalized cache answers queries again from its own data after a mutation), and
    // the answers it got that the view did not see are seen now.
    for (const answer of state.inCache.splice(0)) {
      if (answer < 0) state.unknown = false;
      else {
        state.pending.delete(answer);
        state.cached = Math.max(state.cached, answer);
      }
    }
    at = state.cached;
  } else if (stamp?.run === store.run) {
    // A cache answers some requests while they are being sent, before they pass the
    // exchanges' listener: numbered here, as they are answered.
    if (stamp.at < 0) stamp.at = ++store.clock;
    // Graphcache hands out an answer with the latest operation it saw for the key: when that
    // one's request is still on its way, the answer is another request's, the oldest one.
    const sent = result.operation?.context.tactiqlSent as Sent | undefined;
    const delivered = answeredBy(store, state, result);
    // Else: the answer `answered` counted when it reached the cache, now shown; or another one,
    // which is not the answer of a request whose answer reached the cache already.
    const known = typeof result.data === 'object' && result.data !== null ? answeredWith.get(result.data) : undefined;
    at = delivered.length
      ? delivered[0]!
      : known !== undefined && state.pending.has(known)
      ? known
      : sent && sent.at >= 0 && !sent.settled
      ? oldestBut(state, stamp.at, state.inCache)
      : requestOf(state, stamp.at, state.inCache);
    state.pending.delete(at);
    seen(state, at);
    // The others whose response had come when the client delivered it were answered before it.
    for (const other of delivered) {
      state.pending.delete(other);
      seen(state, other);
    }
    // Older answers that reached the cache without the view (see `answered`) are not on
    // their way any more: the view shows a newer one, which replaced them in the cache.
    for (const answer of [...state.inCache]) {
      if (answer >= at) continue;
      seen(state, answer);
      if (answer < 0) state.unknown = false;
      else state.pending.delete(answer);
    }
    if (!result.error && result.data != null) state.cached = Math.max(state.cached, at);
  } else {
    // From before this run of overlays, or sent past the client's methods: from before.
    state.unknown = false;
    seen(state, -1);
  }
  // urql drops a request for a key that is in flight already: one asked for again may
  // have been swallowed by the request that answered now, and is asked for once more.
  // An answer of the cache swallowed nothing.
  if (!hit) store.reexecuting.delete(key);
  // A failed request keeps the overlays: a value the server confirmed beats an older one.
  if (result.error || result.data == null) return;
  state.answer = at;
  for (const overlay of store.overlays) {
    if (overlay.confirmed && overlay.held.has(key) && at > overlay.settled) overlay.later.set(key, (overlay.later.get(key) ?? 0) + 1);
  }
  review(store, key, result.data);
}

/**
 * The answer to a request the bindings sent themselves (a refetch, or a key asked
 * again) came in. The view may not have seen it: Preact's and React's urql hooks
 * subscribe after the render commits, and until then nothing on screen listens to the
 * key. The cache has its data, which the view gets once it subscribes: only then does
 * the request count as answered, so the overlay stays over the data on screen until
 * the view shows what the cache now has.
 */
export function answered(client: Client, key: number, result: Received): void {
  const store = storeOf(client);
  fresh(store, key, result);
  if (!store?.overlays.length || result.stale || result.error || result.data == null) return;
  if ((result.operation?.context.meta as { cacheOutcome?: string } | undefined)?.cacheOutcome === 'hit') return;
  const stamp = result.operation?.context.tactiqlStamp as Stamp | undefined;
  const state = keyState(store, key);
  const delivered = answeredBy(store, state, result);
  const at = delivered.length ? delivered[0]! : stamp?.run === store.run && stamp.at >= 0 ? requestOf(state, stamp.at, state.inCache) : -1;
  state.inCache.push(...(delivered.length ? delivered : [at]).filter((one) => one < 0 || !state.inCache.includes(one)));
  if (at >= 0 && typeof result.data === 'object' && result.data !== null) answeredWith.set(result.data, at);
}

/** The request `answered` counted an answer for, by the answer's data: the view gets that data when it shows it. */
const answeredWith = new WeakMap<object, number>();

/**
 * The requests of `pending` whose response had come when the client delivered the result
 * (see `instrument`), oldest first: the result is the answer of the oldest, and the others
 * were answered before it. One answer counts for one request: two answers a normalized
 * cache (Graphcache) hands out under the same operation, each the response of another
 * request, count for those two. Empty when the client did not deliver it (or before the
 * first patch, when requests are not followed to the network): the operation's stamp says.
 */
function answeredBy(store: Store, state: KeyState, result: Received): number[] {
  const sents = result.operation && store.delivered.get(result as OperationResult);
  if (!sents?.length) return [];
  const ats: number[] = [];
  for (const sent of sents) {
    const stamp = stampOfSent.get(sent);
    if (stamp?.run === store.run && state.pending.has(stamp.at)) ats.push(stamp.at);
  }
  return ats.sort((a, b) => a - b);
}

/**
 * A view now shows the results it held back (see `View.holds`): the overlays of their keys
 * are reviewed against them.
 */
export function displayed(client: Client, shown: Iterable<readonly [key: number, data: unknown]>): void {
  const store = stores.get(client);
  if (!store?.overlays.length) return;
  for (const [key, data] of shown) review(store, key, data);
}

/** A result fetched outside any view (a preload): as new as when its request went to the network. */
export function fetched(client: Client, key: number, result: Received): void {
  const store = storeOf(client);
  fresh(store, key, result);
}

function unwire(store: Store, key: number, sent: Sent): void {
  const wire = store.wire.get(key);
  wire?.delete(sent);
  if (wire && !wire.size) store.wire.delete(key);
}

/**
 * Data from the network is as new as the tick its request went out at (see `watch`);
 * a cache's answer, or one of a request sent before the first patch, is not counted.
 * Also remembers the variables of each key, which inserts compare their lists with.
 */
function fresh(store: Store, key: number, result: Received): void {
  const operation = result.operation;
  if (operation) store.variables.set(key, { variables: operation.variables as Record<string, unknown> | undefined, document: operation.query });
  let sent = operation?.context?.tactiqlSent as Sent | undefined;
  const hit = (operation?.context?.meta as { cacheOutcome?: string } | undefined)?.cacheOutcome === 'hit';
  // The cache's own answer is what a view that left kept of the key (see `refreshStale`); one from the network is newer.
  if (hit) return;
  if (result.data != null && !result.stale && store.retired.size) dropRetired(store, key);
  // The requests whose response had come when the client delivered the result (see `instrument`),
  // else those that have now (an answer Graphcache says is `stale`, one it asks again, included):
  // off the wire.
  const answers = store.delivered.get(result as OperationResult) ?? [...(store.wire.get(key) ?? [])].filter((candidate) => candidate.settled);
  for (const answer of answers) unwire(store, key, answer);
  if (result.stale || result.error || result.data == null) return;
  // With `afterCacheExchange()`, which sees each answer with the operation that was sent: as
  // new as the request whose answer the cache holds (a tick of the same clock as the patches').
  const passed = passedTick(store.client, key);
  if (passed !== undefined) {
    store.freshAt.set(key, Math.max(store.freshAt.get(key) ?? -1, passed));
    if (process.env.NODE_ENV !== 'production') checkStable(store, key, result.data, passed);
    return;
  }
  // Without it, a normalized cache (Graphcache) hands an answer out with the latest operation
  // it saw for the key, which may not be the one whose response it is: one that never went to
  // the network, or one still on its way (sent after a patch the answer predates). The answer
  // is then counted for the oldest request of the key whose response had come when the client
  // delivered it, and for none when none had. An operation whose own response came answers for
  // itself, on the wire or not.
  if (sent && !(sent.settled && sent.at >= 0) && !answers.includes(sent)) sent = answers.length ? answers.reduce((a, b) => (b.at < a.at ? b : a)) : sent.at < 0 ? sent : undefined;
  if (!sent || sent.at < 0) return;
  store.freshAt.set(key, Math.max(store.freshAt.get(key) ?? -1, sent.at));
  if (process.env.NODE_ENV !== 'production') checkStable(store, key, result.data, sent.at);
}

/** What a query's `stableUnder` left alone, for the development check of its next answer (see `checkStable`). */
interface StableCheck {
  /** The query, and the mutation it was left alone after. */
  readonly query: string | undefined;
  readonly mutation: string;
  /** Per item type, the fields named in `stableUnder` that the mutation changed. */
  readonly fields: ReadonlyMap<string, readonly string[]>;
  /** Per item type, its key fields, as the mutation's result has them: how its items are told apart. */
  readonly keys: ReadonlyMap<string, readonly string[]>;
  /** Per item type, the keys of its items in each list of the query's data, in order, as the list showed them. */
  readonly lists: ReadonlyMap<string, readonly string[][]>;
  /** The tick of the patch: an answer to a request sent after it says what the server's list is now. */
  readonly at: number;
}

/**
 * Development: a query left alone by its `stableUnder` after a mutation that changed a field it
 * names (`Verdict.stable`) expects its list's next answer to hold the same items in the same
 * order. A later decision that asks the key again (another mutation) drops the expectation:
 * that answer can differ for its own reason.
 */
function expectStable(store: Store, key: number, artifact: OperationArtifact, query: string | undefined, verdict: Verdict, shown: unknown): void {
  if (verdict.ask) {
    store.stableChecks.delete(key);
    return;
  }
  if (!verdict.stable?.size) return;
  const before = store.stableChecks.get(key);
  const mutation = artifact.name;
  const fields = new Map(before?.fields);
  const keys = new Map(before?.keys);
  for (const [type, names] of verdict.stable) {
    fields.set(type, [...new Set([...(fields.get(type) ?? []), ...names])].sort());
    keys.set(type, artifact.entities?.[type]?.keys ?? keys.get(type) ?? []);
  }
  const lists = new Map([...fields.keys()].map((type) => [type, listsOfType(shown, type, keys.get(type)!)] as const));
  store.stableChecks.set(key, { query, mutation: before && before.mutation !== mutation ? `${before.mutation}, ${mutation}` : mutation, fields, keys, lists, at: store.tick });
}

/**
 * Development: the first answer from the network to a request sent after the patch a query's
 * `stableUnder` left it alone for (see `expectStable`). Lists of the item type with other items,
 * or in another order, than the list showed say that a field the declaration names moves items:
 * said once, naming the fields the mutation changed.
 */
function checkStable(store: Store, key: number, data: unknown, at: number): void {
  const check = store.stableChecks.get(key);
  if (!check || at < check.at) return;
  store.stableChecks.delete(key);
  for (const [type, fields] of check.fields) {
    const before = check.lists.get(type) ?? [];
    const now = listsOfType(data, type, check.keys.get(type) ?? []);
    if (now.length === before.length && now.every((list, index) => list.join(' ') === before[index]!.join(' '))) continue;
    const show = (lists: readonly string[][]) => lists.map((list) => `[${list.join(', ')}]`).join(' ');
    console.warn(
      `tactiql: ${check.query ?? 'a query'} declares stableUnder naming ${fields.map((field) => `${type}.${field}`).join(', ')}, and was left alone after ` +
        `${check.mutation} changed ${fields.length > 1 ? 'them' : 'it'} on items its list holds. Its next answer has its list of ${type} with other items or ` +
        `in another order (${show(before)} then, ${show(now)} now): unless something else changed the list meanwhile, its filter or order depends on ` +
        `${fields.join(' or ')}. Take ${fields.length > 1 ? 'them' : 'it'} out of stableUnder.`,
    );
  }
}

/** The keys of the items of a type in each list of data that holds one, depth first, by its key fields (`t1`). */
function listsOfType(data: unknown, type: string, keys: readonly string[]): string[][] {
  const found: string[][] = [];
  const search = (value: unknown, depth: number): void => {
    if (depth > 64) return;
    if (Array.isArray(value)) {
      const items = value.filter((item) => isObject(item) && item.__typename === type);
      if (items.length) found.push(items.map((item) => keys.map((name) => String((item as Record<string, unknown>)[name])).join(' ')));
      for (const item of value) search(item, depth + 1);
      return;
    }
    if (!isObject(value)) return;
    for (const [name, child] of Object.entries(value)) if (name !== '__typename') search(child, depth + 1);
  };
  search(data, 0);
  return found;
}

/**
 * The request an answer from the network for a key answers, given the stamp of the
 * operation its result carries. A normalized cache (Graphcache) gives the answer the
 * latest operation it saw for the key, which may be one it meant to answer from its own
 * data and never sent: the answer is then counted for the oldest request on its way,
 * the one least likely to let an overlay go. One answer counts for one request: not for
 * one whose answer was counted already (`answered`, the cache has it), while another
 * request is on its way.
 */
function requestOf(state: KeyState, at: number, counted: readonly number[] = []): number {
  if (state.pending.has(at) && !counted.includes(at)) return at;
  let oldest: number | undefined;
  for (const pending of state.pending) if (pending < at && !counted.includes(pending) && (oldest === undefined || pending < oldest)) oldest = pending;
  if (oldest !== undefined) return oldest;
  if (state.pending.has(at)) return at;
  oldest = at;
  for (const pending of state.pending) if (pending < oldest) oldest = pending;
  return oldest;
}

/**
 * The oldest request on its way for the key other than `at`, or -1 (from before) when there
 * is none; one whose answer was counted already only when no other is on its way.
 */
function oldestBut(state: KeyState, at: number, counted: readonly number[] = []): number {
  let oldest = -1;
  for (const pending of state.pending) if (pending !== at && !counted.includes(pending) && (oldest < 0 || pending < oldest)) oldest = pending;
  if (oldest >= 0) return oldest;
  for (const pending of state.pending) if (pending !== at && (oldest < 0 || pending < oldest)) oldest = pending;
  return oldest;
}

/** The view received an answer itself: it no longer waits in the cache. */
function seen(state: KeyState, answer: number): void {
  const index = state.inCache.indexOf(answer);
  if (index >= 0) state.inCache.splice(index, 1);
}

/**
 * Decides, for each confirmed overlay a key holds, whether the data the key shows now
 * lets it go: data from a request sent after the mutation settled (rule 2), or data
 * that agrees with it (rule 1), as long as no request from before is still on its way
 * to overwrite it, and no earlier mutation that writes the same fields is still running.
 * Data from before that disagrees, with nothing newer on its way, asks for the key
 * again, once: that covers a fetch that swallowed the cache's refetch, and a query the
 * cache did not refetch (rule 4: it may have no subscription yet, or no cache that
 * knows the mutation's types), at the cost of one request.
 */
function review(store: Store, key: number, data: unknown): void {
  // A view still shows an older result of the key: the overlays apply to that until it shows this one.
  for (const view of store.views) if (view.holds?.(key)) return;
  const state = keyState(store, key);
  let changed = false;
  for (const overlay of [...store.overlays].reverse()) {
    if (!overlay.confirmed || !overlay.held.has(key) || covering(store, overlay)) continue;
    // A request from before that is never seen answering (its result came in the same
    // render as another) holds an overlay only until a second answer from after.
    if (before(state, overlay) && (overlay.later.get(key) ?? 0) < 2) continue;
    // A request on its way to the network (a normalized cache refetching a query of the
    // result's types sends one with its own policy) answers before anything is asked. One
    // whose answer reached the cache (see `answered`) is not on its way: a later answer
    // from before can have overwritten it there.
    const coming = [...state.pending].some((at) => at > overlay.settled && !state.inCache.includes(at)) || [...(store.wire.get(key) ?? [])].some((sent) => !sent.left);
    const blocked = overlay.contested && running(store, overlay);
    if ((state.answer > overlay.settled && newEnough(store, overlay, key)) || (!overlay.lists.has(key) && agreesFor(store, overlay, key, data))) {
      if (process.env.NODE_ENV !== 'production' && state.answer > overlay.settled) checkPromise(store, overlay, key, data);
      overlay.held.delete(key);
      overlay.later.delete(key);
      // What the key shows is as new as the overlay: a remount need not ask again.
      store.freshAt.set(key, store.tick);
      changed = true;
    } else if (
      !coming && !blocked &&
      (overlay.asks(key) || (!overlay.keeps && uncarriedShown(store, overlay, key, data) !== undefined)) &&
      !overlay.asked.has(key) && !store.reexecuting.get(key)?.includes(overlay)
    ) {
      // A contest is asked once its last mutation answered: a request before that settles nothing.
      // Ask again, and keep the overlay until that is in.
      const asking = store.reexecuting.get(key);
      if (asking) asking.push(overlay);
      else {
        store.reexecuting.set(key, [overlay]);
        setTimeout(() => reexecute(store, key), 0);
      }
    }
  }
  if (changed) update(store);
}

/**
 * Rule 1: whether data from before lets the overlay go because it agrees with it. A
 * contested overlay needs data from after it wherever the data shows a field it writes: one
 * that shows its objects and none of those fields shows nothing the order of the mutations
 * decides (a ticket query that reads no `commentCount`, beside two patches of it).
 */
const agreesFor = (store: Store, overlay: Overlay, key: number, data: unknown): boolean =>
  // An earlier call of its fields answered after it: what the cache holds now may be that answer, which data on
  // screen from before it does not show yet. Only data from after lets the overlay go.
  !overlay.reordered &&
  agrees(store, overlay, key, data) && !((contested(store, overlay, key) || overlay.strict) && writesShown(data, overlay.entities, store.typenames) !== undefined) &&
  !(overlay.uncarried?.size && writesShown(data, overlay.uncarried, store.typenames) !== undefined) &&
  uncarriedShown(store, overlay, key, data) === undefined;

/**
 * Once confirmed: where data shows a value the optimistic value wrote whole that the result does
 * not carry (a read with a variable argument, `reactors(first: $n)`, which the mutation could not
 * repeat), as `Type.field`: the overlay keeps the written value there until data from after the
 * mutation, and asks for it once unless the call said `refetch: false`.
 */
function uncarriedShown(store: Store, overlay: Overlay, key: number, data: unknown): string | undefined {
  if (!overlay.confirmed || ![...overlay.entities.values()].some((entity) => [...entity.fields.values()].some((field) => field instanceof Whole || field instanceof Part || field instanceof Parts))) return undefined;
  const used: unknown[] = [];
  apply(data, merge([overlay]), store.typenames, shapesOf(store, key), used, key, store.variables.get(key));
  const at = used.indexOf(UNCARRIED);
  if (at < 0) return undefined;
  const own = String(used[at + 1]);
  const name = String(used[at + 2]);
  return `${own.slice(0, own.indexOf(':'))}.${ALIAS.exec(name)?.[1] ?? name}`;
}

/**
 * Whether the overlay's contest still keeps data that agrees from letting it go: while a
 * mutation it was with runs, and after, where the key is asked again (a request from after
 * them all tells the order the server ran them in). Where nothing asks, the last result
 * is the last word (rule 5).
 */
const contested = (store: Store, overlay: Overlay, key: number): boolean =>
  overlay.contested && (overlay.asks(key) || running(store, overlay));

/**
 * Whether the data the cache holds for the key may be newer than the overlay, by the ledger:
 * with `afterCacheExchange()`, only when the newest answer it passed for the key answers a
 * request sent after the overlay settled. The store's own count (`state.answer`) guesses which
 * request an answer is for from the operation it is handed out with, which a normalized cache
 * sets to its latest one for the key: a mutation's re-ask on its way gets the answer of an
 * older request under its own operation (and a reader that mounts then reads it from the
 * cache). Without the exchange (an app's own client) the guess stands: see
 * overlay-older-answer.test.ts for the case it gets wrong.
 */
const newEnough = (store: Store, overlay: Overlay, key: number): boolean => passedSince(store.client, key, overlay.wrote) !== false;

/** Whether a request sent before the overlay settled may still answer for the key. */
const before = (state: KeyState, overlay: Overlay): boolean =>
  state.unknown || [...state.pending].some((at) => at <= overlay.settled);

/** Whether two overlays write a field of the same object. */
function overlaps(a: Overlay, b: Overlay): boolean {
  for (const [key, entity] of a.entities) {
    const other = b.entities.get(key);
    if (other && [...entity.fields.keys()].some((name) => other.fields.has(name))) return true;
  }
  return false;
}

/** Whether an earlier mutation still running writes what the overlay writes: letting go would show its value. */
const covering = (store: Store, overlay: Overlay): boolean =>
  store.overlays.some((other) => other.seq < overlay.seq && !other.confirmed && overlaps(other, overlay));

function reexecute(store: Store, key: number): void {
  const overlays = store.reexecuting.get(key);
  if (!overlays) return;
  // Asked again for one mutation: that is why. For several (the mutations of a contest, asked
  // once after the last answered), the latest call's. A key that shows a field of its `patch`
  // the result does not carry says which (`cause.rule`).
  const only = overlays.length ? overlays.reduce((latest, each) => (each.seq > latest.seq ? each : latest)) : undefined;
  const ask = (view: View, data: unknown) => {
    const rule = only && (only.rules?.get(key) ?? overlayRule(store, only, data));
    const why = rule && only!.why?.cause ? { ...only!.why, cause: { ...only!.why.cause, rule } } : only?.why;
    return why ? because(why, () => view.reexecute(key)) : view.reexecute(key);
  };
  for (const view of store.views) {
    for (const [shown, data] of view.shown()) {
      if (shown === key && ask(view, data)) return;
    }
  }
  // No view could ask: the next review asks again.
  store.reexecuting.delete(key);
}

/**
 * Why a key an overlay holds is asked for the server's answer, in the rule's words: what it
 * removes (`Ticket removed`), the list it inserts into (`inserts into Ticket.comments`), or the field it
 * writes that the key shows (`writes Todo.done`).
 */
function overlayRule(store: Store, overlay: Overlay, data: unknown): string | undefined {
  if (overlay.removed.size || overlay.scoped.length) {
    return `${[...new Set([...[...overlay.removed.values()].map((entity) => entity.typename), ...overlay.scoped.map((each) => each.typename)])].join(', ')} removed`;
  }
  if (overlay.inserts.length) {
    const lists = overlay.inserts.map((inserted) => listOf({ parent: inserted.feed !== undefined ? undefined : inserted.parent, parentType: inserted.parentType?.typename, key: inserted.key, type: inserted.type, at: inserted.at }));
    return `inserts into ${[...new Set(lists)].join(', ')}`;
  }
  // A field the call wrote (`optimistic`, `patch`) before one its result carries beside it: close writes Issue.state, not Issue.body.
  const written = new Map([...overlay.own, ...overlay.patched]);
  const own = new Map<string, Entity>();
  for (const [key, entity] of overlay.entities) {
    const fields = written.get(key)?.fields;
    const kept = fields && new Map([...entity.fields].filter(([name]) => fields.has(name)));
    if (kept?.size) own.set(key, { ...entity, fields: kept });
  }
  const field = writesShown(data, own, store.typenames) ?? writesShown(data, overlay.entities, store.typenames);
  return field && `writes ${field}`;
}

/**
 * Whether dropping a confirmed overlay from a key changes nothing: the key shows the
 * same without it, and would show the same if the mutations still running failed.
 */
function agrees(store: Store, overlay: Overlay, key: number, data: unknown): boolean {
  const others = applicable(store, key, overlay);
  if (!equal(patchWith(store, key, data, [...others, overlay].sort(bySeq)), patchWith(store, key, data, others))) return false;
  const confirmed = applicable(store, key, overlay, true);
  return equal(patchWith(store, key, data, [...confirmed, overlay].sort(bySeq)), patchWith(store, key, data, confirmed));
}

const bySeq = (a: Overlay, b: Overlay) => a.seq - b.seq;

/** A view shows another key than before: keys no view shows any more are released, after the current task. */
export function moved(client: Client): void {
  const store = stores.get(client);
  if (store?.overlays.length) setTimeout(() => sweep(store), 0);
}

/** Rule 3, and cleanup: keys no view shows are released; overlays that hold no key are dropped. */
function sweep(store: Store): void {
  const live = new Set<number>();
  for (const view of store.views) {
    for (const [key] of view.shown()) live.add(key);
    for (const key of view.replacing?.() ?? []) live.add(key);
  }
  // A view that left keeps the patches over its keys for their next mount, up to `RETIRED_OVERLAYS` each.
  for (const record of [...store.retired]) {
    const keys = [...record.data.keys()];
    if (keys.some((key) => live.has(key) || store.overlays.filter((overlay) => overlay.confirmed && overlay.held.has(key)).length > RETIRED_OVERLAYS)) store.retired.delete(record);
    else for (const key of keys) live.add(key);
  }
  let changed = false;
  for (const overlay of store.overlays) {
    if (!overlay.confirmed) continue;
    for (const key of overlay.held) {
      if (!live.has(key)) {
        overlay.held.delete(key);
        changed = true;
      }
    }
  }
  if (changed) update(store);
  else prune(store);
}

/** Drops confirmed overlays that no key holds any more. */
function prune(store: Store): boolean {
  const kept = store.overlays.filter((overlay) => !overlay.confirmed || overlay.held.size);
  if (kept.length === store.overlays.length) return false;
  store.overlays = kept;
  forget(store);
  rebuildTypenames(store);
  if (!kept.length) deactivate(store);
  return true;
}

/** Aliases of inserts whose overlay is gone. */
function forget(store: Store): void {
  for (const [from, alias] of store.aliases) if (!store.overlays.includes(alias.owner)) store.aliases.delete(from);
}

/** What `patch` returns may have changed: views check, after the current render or event. */
function update(store: Store): void {
  prune(store);
  store.version++;
  if (store.notifying) return;
  store.notifying = true;
  queueMicrotask(() => {
    store.notifying = false;
    for (const view of [...store.views]) view.changed();
  });
}

// ---------------------------------------------------------------------------
// The mutation's side
// ---------------------------------------------------------------------------

export interface Pending {
  /** The mutation succeeded: `data` is its result's data, `value` its root field's. */
  confirm(value: unknown, data: unknown): void;
  fail(): void;
}

/** What a mutation call was given, of what changes the screen. */
export interface Request {
  readonly optimistic?: unknown;
  /** Objects the result does not return, written with their type and key fields (`artifact.patch` says how to find them). */
  readonly patch?: unknown;
  readonly remove?: unknown;
  /** `existing: true`: the compiler found the value is query data, an object the server has already (see `Inserted.existing`). */
  readonly insert?: { readonly into?: unknown; readonly value?: unknown; readonly at?: 'start' | 'end'; readonly existing?: unknown; readonly edge?: unknown } | undefined;
  readonly refetch?: false | readonly string[] | undefined;
  /** A subscription event's insert or remove: the server's word, asked nothing (see `event`). */
  readonly event?: true | undefined;
  /** What the mutation or event was asked in (`contextOf` in directives.ts): the results it updates were asked in the same. */
  readonly context?: string | undefined;
}

/** The feed `insert.into` names, as `startPages()` handed it out: its page keys, first to last (see pages.ts). */
/** Page one of a nested feed, which is its parent's: the list's object (`null`: the root), its response key, and the feed's other pages. */
export interface GivenPage {
  readonly parent: unknown;
  readonly key: string;
  readonly owner?: { readonly typename: string; readonly keys: readonly string[] } | undefined;
  /** A parent without key fields: the query key whose data has it, and where (see `placeOf`). */
  readonly place?: Place | undefined;
  readonly except: (key: number) => boolean;
}

/** A place in a query's response data: the query key, and the response keys and list indexes to it. */
export interface Place {
  readonly key: number;
  readonly path: readonly (string | number)[];
}

/**
 * Where a mounted view shows an object of response data: the first query key whose data
 * has it, found by identity. What a list of a parent without key fields is known by.
 */
export function placeOf(client: Client, object: unknown): Place | undefined {
  const store = stores.get(client);
  if (!store || typeof object !== 'object' || object === null) return undefined;
  for (const view of store.views) {
    for (const [key, data] of view.shown()) {
      const path = pathTo(data, object, []);
      if (path) return { key, path };
    }
  }
  return undefined;
}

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
  };
}

function listPlaceOf(store: Store, list: unknown): { parent: unknown; key: string; place: Place; variables: Record<string, string> | undefined } | undefined {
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
        for (const field of asked?.document ? fieldsNamed(asked.document).get(name) ?? [] : []) for (const argument of field.arguments ?? []) collect(argument.value);
        const variables = names.size ? Object.fromEntries([...names].map((variable) => [variable, stringifyVariables(asked?.variables?.[variable])])) : undefined;
        return { parent, key: name, place: { key, path: at }, variables };
      }
    }
  }
  return undefined;
}

/** The response keys and list indexes from data to an object in it, found by identity. */
export function pathIn(data: unknown, object: unknown): (string | number)[] | undefined {
  return typeof object === 'object' && object !== null ? pathTo(data, object, []) : undefined;
}

function pathTo(value: unknown, target: object, at: (string | number)[]): (string | number)[] | undefined {
  if (value === target) return at;
  if (typeof value !== 'object' || value === null) return undefined;
  for (const [name, child] of Array.isArray(value) ? value.entries() : Object.entries(value)) {
    const found = typeof child === 'object' && child !== null ? pathTo(child, target, [...at, name]) : undefined;
    if (found) return found;
  }
  return undefined;
}
/** What `startPages()` knows of the feed behind a `Pages` object, as its call site shows it now. */
export interface FeedInfo {
  /** Its pages' keys in load order: page one first. */
  readonly keys: readonly number[];
  readonly hasMore: boolean;
  /** A `{ previous }` feed: `hasMore` is `hasPrevious`, and page one holds the list's end. */
  readonly backward?: boolean;
  /**
   * A `{ previous }` feed whose pages chain by cursors (page one's parameter is no number): an
   * item appended at its end moves no boundary of an earlier page. With offsets it does (each
   * earlier page's offset counts from the end), so those are asked again as for any insert.
   */
  readonly appends?: boolean;
  readonly within?: string;
  readonly list?: string;
  readonly given?: GivenPage;
}
let feedOf: (pages: unknown) => FeedInfo | undefined = () => undefined;
let feedsShowing: (client: Client, first: number) => FeedInfo[] = () => [];
export function setFeedLookup(lookup: typeof feedOf, showing: typeof feedsShowing): void {
  feedOf = lookup;
  feedsShowing = showing;
}

const asArray = (value: unknown): readonly unknown[] => (value === undefined ? [] : Array.isArray(value) ? value : [value]);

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

function overlayFor(store: Store, artifact: OperationArtifact, request: Request, seq = ++sequence): Overlay {
  const shape = artifact.optimistic;
  const entities = new Map<string, Entity>();
  if (shape?.typed) {
    for (const item of asArray(request.optimistic)) {
      const typename = isObject(item) && typeof item.__typename === 'string' ? item.__typename : undefined;
      const typed = typename === undefined ? undefined : shape.typed[typename];
      if (typed) collect(item, item, typed, entities);
    }
  } else if (shape && request.optimistic !== undefined) {
    collect(request.optimistic, request.optimistic, shape, entities);
  }
  const own = new Map(entities);
  // `patch`: objects the result does not return, written as a typed patch is. Where the
  // optimistic value writes the same field of the same object, its value shows.
  const patched = new Map<string, Entity>();
  const typed = artifact.patch?.typed;
  if (typed) {
    for (const item of asArray(request.patch)) {
      const typename = isObject(item) && typeof item.__typename === 'string' ? item.__typename : undefined;
      const each = typename === undefined ? undefined : typed[typename];
      if (each) collect(item, item, each, patched);
    }
  }
  for (const [key, entity] of patched) {
    const written = entities.get(key);
    if (!written) entities.set(key, { ...entity, fields: new Map(entity.fields) });
    else for (const [name, value] of entity.fields) if (!written.fields.has(name)) written.fields.set(name, value);
  }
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
      const full = bound !== undefined && request.refetch === false && shownLength(store, { parent: parent === null ? null : parent?.key, place, key: listed ? listed.key : typeof into.key === 'string' ? into.key : undefined, variables: listed ? listed.variables : variablesOf(into), argumentValues: argumentValuesOf(into) }) >= bound ? bound : undefined;
      inserts.push({
        seq,
        parent: parent === null ? null : parent?.key,
        parentType: parent ? { typename: parent.typename, keys: Object.keys(parent.keys) } : undefined,
        place,
        key: listed ? listed.key : typeof into.key === 'string' ? into.key : undefined,
        variables: listed ? listed.variables : variablesOf(into),
        argumentValues: argumentValuesOf(into),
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
        ...(insert!.existing === true ? { existing: true as const } : {}),
        promised: request.refetch === false,
        full,
        ...(request.event ? { event: true as const } : {}),
        page: shows && insertPage(shows, at),
      });
    }
  }
  // A temporary key the server has returned an object for: that object too.
  for (const [from, alias] of store.aliases) {
    if (removed.has(from) && !removed.has(alias.key)) removed.set(alias.key, { typename: alias.typename, keys: alias.keys, fields: new Map() });
    for (const each of scoped) if (each.entity === from) scoped.push({ ...each, entity: alias.key, typename: alias.typename, keys: alias.keys });
    const entity = entities.get(from);
    if (entity && !entities.has(alias.key)) entities.set(alias.key, { typename: alias.typename, keys: alias.keys, fields: entity.fields });
  }
  const refetch = request.refetch;
  const overlay: Overlay = {
    seq,
    name: artifact.name,
    context: request.context ?? '',
    shape,
    literal: request.optimistic,
    entities,
    removed,
    scoped,
    inserts,
    lists: new Set(),
    // Rule 4 asks again what the cache would refetch: by default everything, with a
    // `refetch` list the queries of its types, with `false` nothing; a list an object
    // was inserted into is asked again in any case.
    asks: (key) => {
      // A result that patched the key in full says what the server held after it ran, but where
      // an earlier call of its fields answered after it, not in which order: only a request
      // from after them all settles that.
      if ((overlay.skips?.has(key) && !overlay.reordered) || appendedTo(overlay, key)) return false;
      if (refetch === undefined || overlay.inserts.some((inserted) => !inserted.quiet)) return true;
      // A list a remove takes the row out of, whose count a page reads: asked whatever refetch says.
      if (artifact.counted?.remove && overlay.scoped.some((each) => each.list)) return true;
      if (!refetch) return false;
      for (const view of store.views) {
        if (view.typenames?.some((typename) => refetch.includes(typename)) && [...view.shown()].some(([shown]) => shown === key)) return true;
      }
      return false;
    },
    keeps: refetch === false,
    strict: !!shape?.typed,
    patched,
    patch: request.patch,
    own,
    confirmed: false,
    settled: 0,
    wrote: 0,
    held: new Set(),
    later: new Map(),
    asked: new Set(),
    contested: false,
  };
  return overlay;
}

/**
 * What a mutation's result decides for each query key a mounted view with the lists shows
 * (see refetch-rule.ts): a key some view shows without them gets no verdict, and is asked
 * as before. None at all for a result without a keyed object.
 */
function decideViews(store: Store, artifact: OperationArtifact, data: unknown, overlay?: Overlay): Rule | undefined {
  const result = resultOf(artifact, data);
  if (!result) return undefined;
  const changed = overlay && changedOf(overlay);
  const verdicts = new Map<number, Verdict>();
  const unruled = new Set<number>();
  // The queries the cache would ask again: those that can contain a type of the result.
  const types = typenamesIn(data);
  for (const view of deciding(store)) {
    if (!view.typenames?.some((typename) => types.has(typename))) continue;
    const feed: FeedOf | undefined = view.stableUnder ? { stableUnder: view.stableUnder(), pages: [...view.shown()].map(([, data]) => data) } : undefined;
    for (const [key, shown] of view.shown()) {
      if (unruled.has(key) || verdicts.get(key)?.ask) continue;
      // Asked in other values of the config's operation directives: the result is not written into it, so the cache asks it.
      if (overlay && !sameContext(store, overlay, key)) {
        verdicts.set(key, { ask: true, rule: 'asked with other directive values' });
        continue;
      }
      // A page of a `{ previous }` feed the item was appended to the end of: what it shows is the patch.
      const quiet = overlay && quietRule(overlay, key);
      if (quiet) {
        verdicts.set(key, { ask: false, rule: quiet });
        continue;
      }
      if (!hasPlaces(view.places)) {
        unruled.add(key);
        verdicts.delete(key);
        continue;
      }
      const verdict = changed
        ? decideChanged(result, view.places!, view.typenames, shown, changed, (insertion) => hasList(store, overlay!.inserts[changed.inserts.indexOf(insertion)]!, key, shown), data, feed)
        : decide(result, view.places!, view.typenames, shown, feed);
      // A field of `patch` the result does not carry: the query is asked for the server's value.
      const patched = overlay?.rules?.get(key);
      verdicts.set(key, patched && !verdict.ask ? { ask: true, rule: patched } : verdict);
      if (process.env.NODE_ENV !== 'production') expectStable(store, key, artifact, view.places!.name, verdicts.get(key)!, shown);
    }
  }
  // A view that left and would be asked mounted is let go: its next mount asks.
  for (const record of [...store.retired]) {
    if ([...record.data.keys()].some((key) => unruled.has(key) || verdicts.get(key)?.ask)) store.retired.delete(record);
  }
  const absent = new Map<number, string>();
  for (const view of store.views) {
    if (!hasPlaces(view.places) || view.typenames?.some((typename) => types.has(typename))) continue;
    const missing = artifact.typenames?.filter((typename) => artifact.entities?.[typename]?.keys.length && view.typenames?.includes(typename)) ?? [];
    if (missing.length) for (const [key] of view.shown()) absent.set(key, `the result names no ${missing.join(' or ')}`);
  }
  return { verdicts, ops: new Set(store.buffer), why: currentReason(), result, overlay, ...(absent.size ? { absent } : {}) };
}

/** Without the rule's verdicts (no view has the lists): those of the pages of `{ previous }` feeds the overlay appended to. */
function appendedVerdicts(store: Store, overlay: Overlay): Map<number, Verdict> {
  const verdicts = new Map<number, Verdict>();
  for (const view of store.views) {
    for (const [key] of view.shown()) {
      const quiet = quietRule(overlay, key);
      if (quiet) verdicts.set(key, { ask: false, rule: quiet });
    }
  }
  return verdicts;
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

/**
 * `insert` and `remove`: what they name beside the result (see `decideChanged`). What it
 * removes from one feed counts as removed: a query that holds it is asked.
 */
function changedOf(overlay: Overlay): Changed | undefined {
  if (!overlay.inserts.length && !overlay.removed.size && !overlay.scoped.length) return undefined;
  return {
    removed: new Map([...[...overlay.removed].map(([key, entity]) => [key, entity.typename] as const), ...overlay.scoped.map((each) => [each.entity, each.typename] as const)]),
    inserts: overlay.inserts.map((inserted) => ({ parent: inserted.feed !== undefined ? undefined : inserted.parent, parentType: inserted.parentType?.typename, key: inserted.key, type: inserted.type, at: inserted.at })),
  };
}

/** What the rule reads of a mutation's result (see refetch-rule.ts): none without a keyed object to go by. */
function resultOf(artifact: OperationArtifact, data: unknown): Result | undefined {
  const fields = artifact.entities;
  if (!fields || !isObject(data)) return undefined;
  const objects = new Map<string, Entity>();
  const direct = new Set<string>();
  for (const value of Object.values(data)) collectResult(value, fields, objects, direct);
  const keyNames = new Map(Object.entries(fields).filter(([, type]) => type.keys.length).map(([typename, type]) => [typename, type.keys] as const));
  const unkeyed = unkeyedIn(data, fields);
  const result: Result = {
    objects,
    direct,
    unkeyed,
    refOf: (value) => (value instanceof Ref ? value.entity : undefined),
    keyOf: (object) => entityOf(object, keyNames),
  };
  return decidable(result) ? result : undefined;
}

/**
 * What the rule decides for one query after a mutation's result: `shown` is the query's data
 * (its places and typenames from its artifact). Undefined where it does not decide (the
 * query is asked as before). For tests of the rule against the patch.
 */
export function verdictFor(mutation: OperationArtifact, data: unknown, query: Pick<OperationArtifact, 'open' | 'reads' | 'typenames' | 'pagedBy' | 'stableUnder'>, shown: unknown): Verdict | undefined {
  const result = resultOf(mutation, data);
  return result && hasPlaces(query) ? decide(result, query, query.typenames, shown) : undefined;
}

const changes = (overlay: Overlay) => overlay.entities.size > 0 || overlay.removed.size > 0 || overlay.scoped.length > 0 || overlay.inserts.length > 0;

/**
 * Starts a mutation that is about to be sent: an overlay for what its `optimistic`,
 * `remove` and `insert` options show while it runs (none when they show nothing). Its
 * result patches what is on screen once it is in, with or without one.
 */
export function start(client: Client, artifact: OperationArtifact, request: Request): Pending {
  const store = storeOf(client);
  // The requests a mutation's result causes are sent while it passes the exchanges: from now on they are tracked.
  track(store);
  const overlay = overlayFor(store, artifact, request);
  store.mutations++;
  // The rule decides what the cache asks again: for a result that can hold keyed objects, while a mounted query has the lists.
  const ruled = request.refetch === undefined && !!artifact.entities && [...deciding(store)].some((view) => hasPlaces(view.places));
  // An append to a `{ previous }` feed (see `Inserted.quiet`): the cache's refetches of its pages are left out.
  const appending = overlay.inserts.some((inserted) => inserted.quiet);
  // What the cache let go of earlier is asked by the next mutation that would have asked it: its refetches are filtered too.
  const filtering = request.refetch !== undefined || ruled || appending || store.dropped.size > 0;
  if (filtering) {
    store.filtering++;
    instrument(store);
  }
  const pending = changes(overlay);
  if (pending) {
    for (const other of store.overlays) {
      // A mutation that answered before this one started ran before it; one still running may not have.
      if (!other.confirmed && overlaps(other, overlay)) other.contested = overlay.contested = true;
    }
    activate(store);
    store.overlays.push(overlay);
    rebuildTypenames(store);
    if (process.env.NODE_ENV !== 'production') warnUnmatched(store, overlay);
    update(store);
  }
  let done = false;
  const settle = () => {
    done = true;
    settled(store);
    if (!filtering) return;
    store.filtering--;
    // The cache's refetches this result asked for wait in the buffer, until the next microtask.
    queueMicrotask(() => release(store));
  };
  return {
    confirm(value, data) {
      if (done) return;
      // An insert whose object the result has as null (`createThread { thread: null, errors }`):
      // the server inserted nothing. The value leaves its list, which is not asked.
      if (overlay.inserts.length) overlay.inserts = overlay.inserts.filter((inserted) => !insertsNothing(artifact, inserted.type, data));
      const carried = resultEntities(overlay, artifact, value, data);
      if (overlay.patched.size) uncarry(store, overlay, carried);
      // `refetch: false`: a result without an object of the list's type to take the value's place leaves the row a literal, so the list is asked.
      // An existing object (query data as the value) is the server's already: it needs no result to replace it.
      for (const inserted of overlay.inserts) if (inserted.promised && inserted.quiet && !inserted.appended && !inserted.existing && !carries(inserted, value, artifact.entities)) inserted.quiet = false;
      // Whether the refetches the cache asks for because of this result go out.
      const rule = (ruled ? decideViews(store, artifact, data, overlay) : undefined) ??
        (store.dropped.size || appending ? { verdicts: appendedVerdicts(store, overlay), ops: new Set(store.buffer), why: currentReason() } : undefined);
      // An insert's list is asked by tactiql itself once the result settled (rule 4): left alone
      // only where the cache asked it (urql's document cache), not with Graphcache.
      const asked = new Set([...(rule?.ops ?? [])].map((operation) => operation.key));
      const inserting = overlay.inserts.some((inserted) => !inserted.quiet);
      if (rule) overlay.skips = new Set([...rule.verdicts].flatMap(([key, verdict]) => (verdict.ask || (inserting && !asked.has(key)) ? [] : [key])));
      claim(store, typenamesIn(data), request.refetch === undefined, rule,
        request.refetch === undefined ? undefined : { refetch: request.refetch, why: currentReason() });
      settle();
      const from = store.tick;
      confirm(store, overlay, artifact, value, data, pending, carried);
      // What the refetch rule reads of the result: the staleness rule asks it of data that mounts later (see `stale`).
      const last = store.history.at(-1);
      const decidable = request.refetch === undefined && last && store.tick !== from && last.tick === store.tick ? resultOf(artifact, data) : undefined;
      if (decidable) last!.rule = { result: decidable, raw: data, changed: changedOf(overlay), inserts: [...overlay.inserts] };
      if (Array.isArray(request.refetch)) refetchTypes(store, request.refetch);
    },
    fail() {
      if (done) return;
      claim(store, new Set(), true);
      settle();
      if (!pending) return;
      const covered = coveredBy(store, overlay);
      store.overlays = store.overlays.filter((candidate) => candidate !== overlay);
      forget(store);
      rebuildTypenames(store);
      if (!store.overlays.length) deactivate(store);
      for (const later of covered) resettle(store, later);
      unblock(store, overlay);
      update(store);
    },
  };
}

/**
 * A subscription event: its objects with key fields patch what is on screen, like a
 * mutation's result. Nothing is refetched, unless the subscription names types to.
 */
export function event(client: Client, artifact: OperationArtifact, data: unknown, refetch?: readonly string[], lists?: EventLists, context = ''): void {
  if (artifact.entities) {
    const store = storeOf(client);
    const overlay = overlayFor(store, artifact, { refetch: refetch ?? false, context });
    confirm(store, overlay, artifact, undefined, data, false);
    if (process.env.NODE_ENV !== 'production' && artifact.kind === 'subscription' && !refetch?.length) warnUnbrought(store, overlay, artifact);
    // The root field's value: what `insert` puts in a list and `remove` takes out.
    const root = isObject(data) ? Object.values(data)[0] : undefined;
    if (lists?.insert) eventInsert(store, artifact, root, data, lists, context);
    if (lists?.remove !== undefined && lists.remove !== false) eventRemove(store, artifact, root, data, lists.remove, context);
  }
  if (refetch?.length) refetchTypes(storeOf(client), refetch);
}

/**
 * A subscription stream's `insert` and `remove`, as the render that shows it gave them
 * (compiled: `into` is the list's place, as a mutation's), and the overlay of each list its
 * events went into, which the next event of that list joins.
 */
export interface EventLists {
  insert?: { readonly into?: unknown; readonly at?: unknown } | undefined;
  remove?: unknown;
  readonly overlays: Map<string, unknown>;
  /** A bounded list that shows all of it was said once (development). */
  full?: boolean;
}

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
 * The objects of a mutation's result, with the values of those its optimistic value names
 * where the result has them (a typed patch keeps its own): what `patch` does not write.
 */
function resultEntities(overlay: Overlay, artifact: OperationArtifact, value: unknown, data: unknown): Map<string, Entity> {
  const entities = new Map<string, Entity>();
  if (artifact.entities) collectResult(data, artifact.entities, entities);
  if (overlay.shape?.typed) for (const [key, entity] of overlay.entities) entities.set(key, entity);
  else if (overlay.shape && overlay.literal !== undefined) collect(overlay.literal, value, overlay.shape, entities);
  return entities;
}

/**
 * Once the result is in: the fields of `patch` it does not carry, and for each key on screen
 * that shows one, why it is asked again (`patch writes Ticket.commentCount`).
 */
function uncarry(store: Store, overlay: Overlay, carried: ReadonlyMap<string, Entity>): void {
  const uncarried = new Map<string, Entity>();
  for (const [key, entity] of overlay.patched) {
    const returned = carried.get(key);
    const fields = new Map([...entity.fields].filter(([name]) => !returned?.fields.has(name)));
    if (fields.size) uncarried.set(key, { ...entity, fields });
  }
  overlay.uncarried = uncarried;
  const typenames = new Map(store.typenames);
  for (const entity of uncarried.values()) typenames.set(entity.typename, Object.keys(entity.keys));
  const rules = new Map<number, string>();
  if (uncarried.size) {
    for (const view of deciding(store)) {
      for (const [key, data] of view.shown()) {
        const field = rules.has(key) ? undefined : writesShown(data, uncarried, typenames);
        if (field) rules.set(key, `patch writes ${field}`);
      }
    }
  }
  overlay.rules = rules;
}

/**
 * The mutation's result came out of the exchanges (the cache has seen it; refetches it
 * causes are sent after this). The overlay takes the server's values (every object with
 * key fields in the result, and those the literal names where the result has them: one
 * the result has `null` or another object in place of is not confirmed) and holds every
 * key whose data does not agree with them yet, or that a request from before may still
 * overwrite. A typed patch, `remove` and `insert` keep what they show: the result does
 * not have it.
 */
function confirm(
  store: Store,
  overlay: Overlay,
  artifact: OperationArtifact,
  value: unknown,
  data: unknown,
  pending: boolean,
  carried = resultEntities(overlay, artifact, value, data),
): void {
  const covered = pending ? coveredBy(store, overlay) : [];
  const entities = carried;
  /** Keys of responses still coming in parts that an event's insert waits on (see `coming`). */
  let waiting: number[] = [];
  // `patch` keeps what the result does not carry: the server's values are not in it.
  for (const [key, entity] of overlay.patched) {
    const returned = entities.get(key);
    if (!returned) entities.set(key, { ...entity, fields: new Map(entity.fields) });
    else for (const [name, field] of entity.fields) if (!returned.fields.has(name)) returned.fields.set(name, field);
  }
  overlay.entities = entities;
  overlay.confirmed = true;
  overlay.why ??= currentReason();
  // Rule 5: the results that answered before this one lose the fields it writes to it.
  if (pending) outdate(store, overlay);
  if (pending && overlay.inserts.length) {
    overlay.inserts = overlay.inserts.map((inserted) => {
      const next = reconciled(inserted, value, artifact.entities);
      if (next.entity !== inserted.entity) follow(store, overlay, inserted.entity, next, artifact.entities);
      return next;
    });
  }
  // The objects the result returns are older as a whole (it may change what it does not carry,
  // as the refetch rule says of a query on screen), and so are the lists `remove` and `insert`
  // change; what `patch` (or a typed patch) writes beside the result, field by field. That
  // includes a field it writes on an object the result returns without it (`todoCount` of the
  // returned author): the refetch rule, which goes by the result, may leave a query of the
  // object alone, and a normalized cache keeps the old value of the field.
  const returned = new Map<string, Entity>();
  if (artifact.entities) collectResult(data, artifact.entities, returned);
  const types = new Set([...returned.values(), ...overlay.removed.values(), ...overlay.scoped].map((entity) => entity.typename));
  for (const inserted of overlay.inserts) types.add(inserted.type);
  const fields = [...entities].flatMap(([key, entity]) => {
    const result = returned.get(key);
    if (!result) return [entity];
    const beside = [...entity.fields].filter(([name]) => !result.fields.has(name));
    return beside.length ? [{ ...entity, fields: new Map(beside) }] : [];
  });
  if (types.size || fields.length) patched(store, types, fields);
  const written = new Set([...types, ...fields.map((entity) => entity.typename)]);
  if (!changes(overlay)) {
    if (pending) {
      store.overlays = store.overlays.filter((candidate) => candidate !== overlay);
      forget(store);
      rebuildTypenames(store);
      if (!store.overlays.length) deactivate(store);
      for (const later of covered) resettle(store, later);
      unblock(store, overlay);
      update(store);
    }
    return;
  }
  if (!pending) {
    // Only where the screen does not show the result's values yet.
    const typenames = new Map(store.typenames);
    for (const entity of entities.values()) typenames.set(entity.typename, Object.keys(entity.keys));
    // The object whose list an insert goes into (an event's: no overlay pending before it names its type).
    for (const inserted of overlay.inserts) if (inserted.parentType) typenames.set(inserted.parentType.typename, inserted.parentType.keys);
    let shows = false;
    for (const view of deciding(store)) {
      for (const [key, data] of view.shown()) {
        if (!sameContext(store, overlay, key)) continue;
        const others = applicable(store, key);
        const variables = store.variables.get(key);
        const shapes = shapesOf(store, key, view);
        if (!equal(apply(data, merge([...others, overlay].sort(bySeq)), typenames, shapes, [], key, variables), apply(data, merge(others), typenames, shapes, [], key, variables))) shows = true;
      }
    }
    // A key loading to replace what a view shows (`keepPrevious`), or a feed's later page on its
    // way, may answer with data from before: of the result's types, or of what `patch` writes.
    waiting = overlay.inserts.some((inserted) => inserted.event) ? coming(store, written) : [];
    if (!shows && !replacing(store, written).length && !waiting.length) return;
    activate(store);
    store.overlays.push(overlay);
    store.overlays.sort(bySeq);
  }
  overlay.settled = store.clock;
  overlay.wrote = now(store.client);
  rebuildTypenames(store);
  const shown = new Map<number, unknown>();
  for (const view of deciding(store)) for (const [key, data] of view.shown()) shown.set(key, data);
  for (const key of replacing(store, written)) if (!shown.has(key) && sameContext(store, overlay, key)) overlay.held.add(key);
  for (const [key, data] of shown) {
    // Asked in other values of the config's operation directives: the overlay is not theirs to hold.
    if (!sameContext(store, overlay, key)) continue;
    // As pending, the overlay applied to the key; whether it still has to, is the question.
    overlay.held.add(key);
    // The list an insert names is refetched, whatever it shows now.
    if (overlay.inserts.some((inserted) => hasList(store, inserted, key, data))) overlay.lists.add(key);
    // An event's row waits on a response still coming in parts (`<Later>`) for the part with its list.
    else if (!waiting.includes(key) && !before(keyState(store, key), overlay) && agreesFor(store, overlay, key, data)) overlay.held.delete(key);
  }
  // Held as its list is: data without the part agrees with it, and must not let it go.
  for (const key of waiting) {
    overlay.held.add(key);
    overlay.lists.add(key);
  }
  leftByRemove(store, overlay, data, shown);
  if (!pending) shadow(store, overlay);
  for (const later of covered) resettle(store, later);
  if (pending) unblock(store, overlay);
  update(store);
  recheck(store, overlay, shown);
}

/**
 * A mutation of a contest settled (answered or failed): the confirmed overlays of the contest
 * did not ask while it ran (a request before it answered settles nothing), so each that no
 * mutation of its fields keeps running any more is reviewed again, and asks what it has to.
 */
function unblock(store: Store, overlay: Overlay): void {
  for (const other of store.overlays) {
    if (other !== overlay && other.confirmed && other.contested && overlaps(other, overlay) && !running(store, other)) recheck(store, other, new Map());
  }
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

/** The keys of queries that can contain one of the types whose response is still arriving in parts (`<Later>`). */
function coming(store: Store, types: Iterable<string>): number[] {
  const named = new Set(types);
  const keys: number[] = [];
  for (const view of store.views) {
    if (!view.coming || !view.typenames?.some((typename) => named.has(typename))) continue;
    keys.push(...view.coming());
  }
  return keys;
}

/** The keys views load to show in place of what they show, of queries that can contain one of the types. */
function replacing(store: Store, types: ReadonlySet<string>): number[] {
  const keys: number[] = [];
  for (const view of store.views) {
    if (!view.replacing || !view.typenames?.some((typename) => types.has(typename))) continue;
    keys.push(...view.replacing());
  }
  return keys;
}

/** Whether the result has an object of the inserted value's type that takes its place (see `reconciled`). */
function carries(inserted: Inserted, value: unknown, fields: EntityFields | undefined): boolean {
  const typename = typeof inserted.value.__typename === 'string' ? inserted.value.__typename : inserted.type;
  const candidates = isObject(value) ? [value, ...Object.values(value).filter(isObject)] : [];
  return candidates.some((candidate) => keyOf(candidate, fields)?.typename === typename);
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
 * shows it once. Fields the result does not have keep the value's.
 */
function reconciled(inserted: Inserted, value: unknown, fields: EntityFields | undefined): Inserted {
  const typename = typeof inserted.value.__typename === 'string' ? inserted.value.__typename : inserted.type;
  const candidates = isObject(value) ? [value, ...Object.values(value).filter(isObject)] : [];
  for (const candidate of candidates) {
    const found = keyOf(candidate, fields);
    if (!found || found.typename !== typename) continue;
    return { ...inserted, value: over(inserted.value, candidate), entity: found.key };
  }
  return inserted;
}

/**
 * The server returned an object for an inserted one: what other mutations do to the
 * inserted object (a `remove` of the row the insert showed, a patch of it) is done to the
 * returned one too, while their overlays live. Mutations called later with the temporary
 * key get the same while the insert's overlay lives (`aliases`).
 */
function follow(store: Store, owner: Overlay, from: string, to: Inserted, fields: EntityFields | undefined): void {
  const found = keyOf(to.value, fields, to.type);
  if (!found) return;
  const alias: Alias = { owner, typename: found.typename, key: found.key, keys: found.keys };
  store.aliases.set(from, alias);
  for (const other of store.overlays) if (other !== owner) aliased(other, from, alias);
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

/** `base` with what `top` has, nested objects merged the same way. */
function over(base: Record<string, unknown>, top: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [name, value] of Object.entries(top)) {
    // `in` first: the value may hold query data, whose development guard throws on fields it does not select.
    const under = name in base ? base[name] : undefined;
    out[name] = isObject(under) && isObject(value) ? over(under, value) : value;
  }
  return out;
}

/**
 * A result overlay that writes every field an older confirmed one writes, of the same
 * objects, leaves nothing of it to show: the older one goes, so a subscription's events
 * do not pile up overlays while a query shows their objects.
 */
function shadow(store: Store, overlay: Overlay): void {
  const kept = store.overlays.filter((older) => {
    if (older === overlay || !older.confirmed || older.seq > overlay.seq || older.removed.size || older.scoped.length || older.inserts.length) return true;
    for (const [key, entity] of older.entities) {
      const newer = overlay.entities.get(key);
      if (!newer || [...entity.fields.keys()].some((name) => !newer.fields.has(name))) return true;
    }
    return false;
  });
  if (kept.length !== store.overlays.length) {
    store.overlays = kept;
    rebuildTypenames(store);
  }
}

/**
 * Rule 5: a mutation's result is the server's state when it answered, and of mutations
 * that ran at the same time and write the same field of an object (contested), the results
 * do not say which order the server ran them in: a late answer of the earlier call may be
 * older than the later call's or newer. While they overlap, the field shows the last edit's
 * value (the later call's, optimistic or confirmed), whatever order they answer in: the
 * overlay of the earlier call loses the field to the later one's (one left with nothing to
 * show goes), and an earlier call's late answer does not flash over it. Only a request from
 * after them all tells what the server holds: once the last of them answered, the key is
 * asked again (rule 4; where the answers came in another order than the calls, even where a
 * result patched it in full: `reordered`), and data that agrees does not let the overlay go,
 * newer data does. Where nothing asks (`refetch: false`), the last edit's
 * result stays over the cache until the query's next answer. A subscription's event is not
 * one of them: it came after the server changed, and stays over a reply that comes later.
 */
function outdate(store: Store, overlay: Overlay): void {
  if (!overlay.contested) return;
  let dropped = false;
  for (const other of store.overlays) {
    if (other === overlay || !other.confirmed || !other.contested) continue;
    const [loser, winner] = other.seq < overlay.seq ? [other, overlay] : [overlay, other];
    if (loser === overlay) winner.reordered = true;
    for (const [key, entity] of winner.entities) {
      const outdated = loser.entities.get(key);
      if (!outdated) continue;
      const fields = new Map([...outdated.fields].filter(([name]) => !entity.fields.has(name)));
      if (fields.size === outdated.fields.size) continue;
      if (fields.size) loser.entities.set(key, { ...outdated, fields });
      else loser.entities.delete(key);
    }
    if (loser !== overlay && !changes(loser)) dropped = true;
  }
  if (dropped) {
    store.overlays = store.overlays.filter((candidate) => candidate === overlay || !candidate.confirmed || changes(candidate));
    forget(store);
  }
}

/** Whether a mutation that writes a field the overlay writes is still running. */
const running = (store: Store, overlay: Overlay): boolean => store.overlays.some((other) => !other.confirmed && other !== overlay && overlaps(other, overlay));

/** The confirmed later overlays that kept covering this one's fields while it ran. */
const coveredBy = (store: Store, overlay: Overlay): Overlay[] =>
  store.overlays.filter((other) => other.seq > overlay.seq && other.confirmed && overlaps(overlay, other));

/**
 * An earlier mutation that a confirmed overlay covered settled: what the server holds
 * now depends on the order it ran both in, so the overlay needs data from after this,
 * as if its own mutation had just settled.
 */
function resettle(store: Store, overlay: Overlay): void {
  if (!store.overlays.includes(overlay)) return;
  overlay.settled = store.clock;
  overlay.wrote = now(store.client);
  overlay.later.clear();
  overlay.asked.clear();
  recheck(store, overlay, new Map());
}

/**
 * Reviews the keys an overlay holds once the refetches the cache asks for went out (in
 * a microtask): after them, a key with nothing on its way would not get newer data
 * (rule 4). Keys no view shows any more are let go (rule 3).
 */
function recheck(store: Store, overlay: Overlay, shown: ReadonlyMap<number, unknown>): void {
  setTimeout(() => {
    if (!store.overlays.includes(overlay)) return;
    const now = new Map(shown);
    for (const view of store.views) for (const [key, data] of view.shown()) now.set(key, data);
    for (const key of [...overlay.held]) if (now.has(key)) review(store, key, now.get(key));
    sweep(store);
  }, 0);
}

/** The subscriptions and paths `warnUnbrought` has warned of: once each. */
const warnedUnbrought = new Set<string>();

/**
 * Development: where an event moves a link on screen to an object it does not bring a field of
 * that the mounted query reads there (`tactiql print` lists what an event cannot bring), the screen
 * keeps the former object, and nothing asks: said once per subscription and path, with the way out.
 */
function warnUnbrought(store: Store, overlay: Overlay, artifact: OperationArtifact): void {
  const name = artifact.name;
  const found: NonNullable<typeof unbuilt> = [];
  // The event's own key fields: the store learns them once its overlays are next rebuilt.
  const typenames = new Map(store.typenames);
  for (const [typename, entity] of Object.entries(artifact.entities ?? {})) if (!typenames.has(typename) && entity.keys.length) typenames.set(typename, entity.keys);
  unbuilt = found;
  try {
    for (const view of store.views) for (const [key, data] of view.shown()) apply(data, merge([overlay]), typenames, shapesOf(store, key), [], key, store.variables.get(key));
  } finally {
    unbuilt = undefined;
  }
  for (const { path, typename, field } of found) {
    const id = `${name} ${path}`;
    if (warnedUnbrought.has(id)) continue;
    warnedUnbrought.add(id);
    console.warn(
      `tactiql: an event of ${name} moves ${path} to a ${typename} without its ${field}, which a mounted query reads there: the screen keeps ` +
        `the former value, and an event asks nothing again. Give the subscription refetch: ['${typename}'] to ask the queries that hold a ${typename} on each event.`,
    );
  }
}

function warnUnmatched(store: Store, overlay: Overlay): void {
  // A condition's arm that is nothing (`c ? { ... } : null`) and an empty list name no object on purpose.
  if (asArray(overlay.literal).some(isObject) && !overlay.own.size) {
    console.warn(
      `tactiql: the optimistic value of ${overlay.name} names no object: each object in it needs its key fields ` +
        '(and __typename when the field returns an interface or union, or the mutation returns a scalar), with values that are not null.',
    );
  }
  if (asArray(overlay.patch).some(isObject) && !overlay.patched.size) {
    console.warn(
      `tactiql: the patch of ${overlay.name} names no object: each object in it needs its __typename and key fields, with values ` +
        'that are not null.',
    );
  }
  const shown = [...store.views].flatMap((view) => [...view.shown()]);
  const describe = (entities: Iterable<Entity>) => [...entities].map((entity) => `${entity.typename} ${JSON.stringify(entity.keys)}`).join(', ');
  if (overlay.own.size && !shown.some(([, data]) => contains(data, overlay.own, store.typenames))) {
    console.warn(
      `tactiql: the optimistic value of ${overlay.name} matched nothing on screen (${describe(overlay.own.values())}). Optimistic ` +
        'values change objects that mounted queries show, found by their key fields; an object being created has no id yet: show it ' +
        'with insert: { into, value }.',
    );
  }
  if (overlay.patched.size && !shown.some(([, data]) => contains(data, overlay.patched, store.typenames))) {
    console.warn(
      `tactiql: the patch of ${overlay.name} matched nothing on screen (${describe(overlay.patched.values())}). A patch changes ` +
        'objects that mounted queries show, found by their key fields (the root by the fields it writes).',
    );
  }
  // What the other overlays show counts: an object an earlier insert shows can be removed.
  if (overlay.removed.size && !shown.some(([key, data]) => contains(patchWith(store, key, data, applicable(store, key, overlay)), overlay.removed, store.typenames))) {
    console.warn(`tactiql: remove in ${overlay.name} matched nothing on screen (${describe(overlay.removed.values())}).`);
  }
  for (const inserted of overlay.inserts) {
    for (const [key, data] of shown) apply(data, merge([overlay]), store.typenames, shapesOf(store, key), [], key, store.variables.get(key));
    // The end of a feed with more pages to load is not on screen yet: it shows when it loads.
    if (inserted.shown || (inserted.feed !== undefined && pageOf(inserted) === undefined && feedOf(inserted.feed))) continue;
    console.warn(
      inserted.missing
        ? `tactiql: the object ${overlay.name} inserts is shown in no list: the list's items select "${inserted.missing}", which ` +
            'insert.value does not have. Write every field the list\'s items read (a nested object may be query data, like the viewer).'
        : inserted.unshaped !== undefined
          ? `tactiql: the object ${overlay.name} inserts is shown in no list: the list is empty and the query has no shape of its items ` +
              `under "${inserted.unshaped}" to build the object to. This is a bug in tactiql: please report it with the query.`
          : `tactiql: insert in ${overlay.name} found its list in nothing on screen: the list is shown by no mounted query.`,
    );
  }
}
