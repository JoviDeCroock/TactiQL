/**
 * What the store of mutations keeps: the overlays (what a call's optimistic value, result, `insert`
 * and `remove` write, show and hide), what it knows of each query key's requests, and the rules a
 * settled mutation's result left for them.
 */
import type { Client, Operation, OperationResult } from '@urql/core';
import type { RequestTag } from '../reasons.ts';
import type { Holder, Place, View } from '../views.ts';
import type { Changed, Result, Verdict } from '../refetch-rule.ts';
import type { StableCheck } from './answers.ts';
import type { FeedOrigin, ListAt } from './patching.ts';
import { ALIAS } from './entities.ts';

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
  /** Of a value whose arms are types that one shape cannot say (`owner` is a User on one and a Team on the other): the shape of each, by the `__typename` written. */
  readonly members?: Readonly<Record<string, OptimisticShape>>;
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
export type EntityFields = Readonly<Record<string, { readonly keys: readonly string[]; readonly fields: readonly string[]; readonly objects?: readonly string[] }>>;

/**
 * What a query selects under a nullable object field, by response key: 0 for a leaf or a list, the shape below for an object.
 * A field of an interface or union in the shape of a list's items has a shape per member, by `|` and its typename
 * (`related: { '|User': { __typename: 0, id: 0, name: 0 }, '|Team': { ... } }`).
 */
export interface NullableShape {
  readonly [key: string]: 0 | NullableShape;
}

/** A query's shapes per nullable object field, by response path (see `OperationArtifact.nullable`). */
export type Shapes = Readonly<Record<string, NullableShape>>;

/** A field whose value is another object of the overlay, by its entity key. */
export class Ref {
  readonly entity: string;
  constructor(entity: string) {
    this.entity = entity;
  }
}

/**
 * A field an optimistic value or `patch` wrote that is neither a value nor a `Ref`: a list of
 * references (`Refs`), or a field written whole or an object without key fields
 * (written-values.ts). `args`: read under an alias of its name, with arguments (see `writtenAt`).
 */
export abstract class Written {
  abstract readonly args: boolean;
}

/**
 * A list field written from the list itself: the entity keys of its objects, in order. Each
 * query shows it from its own objects of the list, where it has every one of them.
 */
export class Refs extends Written {
  readonly args = false;
  /** Each item's entity key, `null` for an item that is `null` (a list of nullable items): it keeps its place. */
  readonly entities: readonly (string | null)[];
  /** The key fields of the items' typenames. */
  readonly typenames: Readonly<Record<string, readonly string[]>>;
  constructor(entities: readonly (string | null)[], typenames: Readonly<Record<string, readonly string[]>>) {
    super();
    this.entities = entities;
    this.typenames = typenames;
  }
}

/** Whether a written field is one with arguments, which queries read under an alias of its name. */
export const byArguments = (field: unknown): boolean => field instanceof Written && field.args;

/** The field of an object's written fields a response key shows: the field itself, or one with arguments under an alias (`reactors_1a2b3c4d`). */
export function writtenAt(fields: ReadonlyMap<string, unknown> | undefined, key: string): { readonly field: unknown } | undefined {
  if (!fields) return undefined;
  if (fields.has(key)) return { field: fields.get(key) };
  const alias = ALIAS.exec(key);
  const field = alias ? fields.get(alias[1]!) : undefined;
  return byArguments(field) ? { field } : undefined;
}

/** An object the overlay names: its typename and key values, and the fields it sets. */
export interface Entity {
  typename: string;
  keys: Record<string, unknown>;
  fields: Map<string, unknown>;
}

/** An object `insert` shows in a list while its overlay applies. */
export interface Inserted {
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
   * The list as the server knows it: the field's name, and the values the read gave its arguments as one string (as
   * urql writes variables: keys sorted, an argument left out absent, null kept, the schema's `defaults` where one is
   * absent). Every mounted query that reads the field of the same object with the same values shows the list, however
   * its code wrote them (a literal, a constant, a variable, a definition's argument). Undefined where the runtime cannot
   * tell (a list a definition handed out, found in no document): then the response key and `variables` say.
   */
  readonly field?: string | undefined;
  readonly values?: string | undefined;
  /** The schema's default values of the field's arguments, by path (`limit`, `filter.status`), where it gives any. */
  readonly defaults?: Readonly<Record<string, unknown>> | undefined;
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
  /** At the end of a `{ previous }` feed paged by cursor: quiet where the result has the object (see `FeedInfo.appends`, `carries`). */
  readonly appended: boolean;
  /** The client's last tag when the call was made: requests sent after it are tagged later (see `owe` in list-overlays.ts). */
  readonly called?: number;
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
  /** The result's object lacks a field a list it shows in reads (see `keepsValue`): the row keeps the value's fields under the result's key, and its list is asked. */
  kept?: true;
}

/**
 * An object `remove: { from }` hides from one list while its overlay applies: a feed's
 * (`feed`), or a list read from query data (`list`: a connection's edges and nodes both).
 */
export interface Scoped {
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

export interface Overlay {
  /** Order of the mutation's start: later overlays win per field. */
  readonly seq: number;
  readonly name: string;
  /**
   * A subscription's event or `api.accept()`: the server's word as it came. The answer of a mutation that ran when it
   * came may be older or newer: see `answeredOver`.
   */
  readonly event?: true | undefined;
  /**
   * An event whose value of a field the answer of a mutation that ran when it came says otherwise: the client cannot
   * tell which of the two the server said last, so the event's value stays and the keys it holds are asked once.
   */
  unsure?: true;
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
   * Keys that show a list the overlay inserts into, or an object it removes: they are asked again, so data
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
export interface KeyState {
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
export interface Stamp {
  at: number;
  readonly run: number;
}

export interface Store extends Holder {
  overlays: Overlay[];
  /** Bumped whenever what `patch` returns may change. */
  version: number;
  /** Set while a check of the views' keys is queued (see `checkSoon`), or of the pages of feeds inserted into (`feedsMoved`). */
  checking: boolean;
  movingFeeds: boolean;
  /** Per query key: the requests that went to the network and have not answered yet (see `fresh`). */
  readonly wire: Map<number, Set<Sent>>;
  /** Per result from the network the client delivered: the requests of its key whose response had come then (see `fresh`). */
  readonly delivered: WeakMap<OperationResult, readonly Sent[]>;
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
  /** Later pages of a feed Graphcache asks again while an insert into the feed is on its way or after: held a microtask, until its result says whether the feed asks them (see `follows`). */
  readonly following: Operation[];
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
  /** Mutations started so far, and the count when each query key's request last passed the cache (see `emptyAnswer`). */
  begun: number;
  readonly forwardedAt: Map<number, number>;
  /**
   * Query keys whose request was on its way while a mutation started or ran, and whose network
   * answer had data or errors: the cache dropping it hands out no answer (see `emptyAnswer`).
   */
  readonly across: Set<number>;
  /** The `seq` of each of this page's mutations still running. */
  readonly calls: Set<number>;
  /**
   * Events that came while a mutation ran, whether an overlay keeps them or not (the cache may show them already, as
   * Graphcache does): its answer is checked against them all (see `answeredOver`). Let go once no mutation from before
   * them runs.
   */
  heard: Overlay[];
  /** Development: overlays started before any view mounted on the client, checked against the screen once views did. */
  unchecked?: Overlay[];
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
}

/** How many confirmed overlays may hold one key of a retired view: one more lets the view go. */
export const RETIRED_OVERLAYS = 8;

/** The mounted views and the ones that left: what a mutation decides for. */
export const deciding = (store: Store): Iterable<View> => (store.retired.size ? [...store.views, ...store.retired] : store.views);

export type DocumentNode = Operation['query'];

/** A patch of types (see `Store.history`). */
interface Patched {
  readonly tick: number;
  readonly types: ReadonlySet<string>;
  /** A mutation's result with a keyed object: what the refetch rule decides by. */
  rule?: { readonly result: Result; readonly raw: unknown; readonly changed: Changed | undefined; readonly inserts: readonly Inserted[] };
}

/** How many patches `Store.history` keeps: data older than all of them is older for any of its types. */
export const HISTORY = 32;
/** What `sameVariables` reads of a document's fields and argument values. */
export interface FieldNode {
  readonly alias?: { readonly value: string } | undefined;
  readonly name: { readonly value: string };
  readonly arguments?: readonly { readonly name: { readonly value: string }; readonly value: ValueNode }[] | undefined;
}
export interface ValueNode {
  readonly kind: string;
  readonly value?: unknown;
  readonly name?: { readonly value: string };
  readonly values?: readonly ValueNode[];
  readonly fields?: readonly { readonly name: { readonly value: string }; readonly value: ValueNode }[];
}

/** The object the server returned for an inserted one: its key, and the overlay of the insert. */
export interface Alias {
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
export interface Sent {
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
export interface Claim {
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
export interface Rule {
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
