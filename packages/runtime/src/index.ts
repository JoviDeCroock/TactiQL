import { gql, type AnyVariables, type Client, type DocumentInput, type OperationContext } from '@urql/core';
import type { NullableShape, OptimisticShape } from './optimistic.ts';
import type { FeedError } from './errors.ts';
import { completeResult } from './client.ts';
import { sentWith } from './directives.ts';
import { named } from './reasons.ts';

/**
 * What the compiler passes to the runtime for every operation: the document a
 * `startQuery()` call or executor call site needs, including every fragment it spreads.
 */
export interface OperationArtifact {
  kind: 'query' | 'mutation' | 'subscription';
  name: string;
  /** SHA-256 of the document: the persisted operation id. */
  id: string;
  /**
   * The config's `operationDirectives` written on the operation: its variables that carry their
   * arguments, given the values of the client (`connect({ directives })`) when it is asked.
   */
  directives?: DirectiveVariables;
  /** The GraphQL document. Absent when documents are stripped for persisted operations. */
  document?: string;
  /**
   * Set on a query compiled without its document: its fields that take arguments, as the document
   * wrote them (`todos_35bab3b7: todos(tag: $tag)`). An insert finds the lists it goes into by them.
   */
  fields?: string;
  /**
   * Every object type the response can contain. Passed to urql as
   * `additionalTypenames`, so a mutation that returns a `Todo` refetches a query whose
   * list of todos came back empty (and so had no `Todo` in it to go by).
   */
  typenames?: readonly string[];
  /**
   * Set on a query: the keyed types it has an open place for, which a mutation's result
   * cannot say it filled (`[Ticket]`: a list of them; `Ticket`: a link from an object its
   * arguments do not name; `Ticket ticket(status:)`: a root field that takes its key and other
   * arguments, which can stop matching it). After a mutation that returns one, urql's document cache asks the
   * query again (see refetch-rule.ts).
   */
  open?: readonly string[];
  /**
   * Set on a query: per keyed type it holds by its own arguments (`ticket(id:)` and what that
   * links to), what it reads there. A mutation's result that holds such an object and carries
   * every one of them patched the query in full: it is not asked again. Marked: a field with
   * arguments (`timeline(first:)`), a list of objects (`watchers[]`), an object without key
   * fields (`address{}`), which a patch never writes.
   */
  reads?: Readonly<Record<string, readonly string[]>>;
  /**
   * Set on a feed's pages operation: the arguments of the fields down to its list (`first`,
   * `after`, a filter such as `status`), what its membership depends on as far as the compiler
   * can know. A field named here is never taken as stable (`stableUnder`): the server filters by it.
   * Set on a query with `stableUnder` too: the arguments down to its lists.
   */
  pagedBy?: readonly string[];
  /**
   * Set on a query whose definition declares it (`startQuery({ stableUnder })`,
   * `defineQuery(fn, { stableUnder })`): the fields of its list's items that do not move one
   * into, out of or within the list. After a mutation that changes only these (or what the
   * query shows with the same value) of items the list holds, the query is patched and not
   * asked again (see refetch-rule.ts).
   */
  stableUnder?: readonly string[];
  /**
   * Development builds only (the compiler's `verify` option): what the guard needs to
   * explain a read that does not match how the operation was started.
   */
  verify?: {
    /** Fragment arguments by fragment, bound to an operation variable or a value; only those every spread binds alike. */
    fragments?: Readonly<Record<string, Readonly<Record<string, { variable: string } | { value: unknown }>>>>;
    /**
     * Fragments spread with different values: each spread's response path (response
     * keys, list indexes left out) and how it binds the fragment's arguments there. A site
     * that reads under response keys of its own (passed to the component in a hidden prop)
     * maps each shared key to its own, and says where it is.
     */
    spreads?: Readonly<Record<string, readonly {
      path: readonly string[];
      args: Readonly<Record<string, { variable: string } | { value: unknown }>>;
      keys?: Readonly<Record<string, string>>;
      site?: string;
    }[]>>;
    /** Defaults of the operation's variable definitions (`$n: Int = 2`): the value of a variable left out. */
    defaults?: Readonly<Record<string, unknown>>;
    /** Response keys selected under `@include`/`@skip`, with the variables of their conditions. */
    conditions?: Readonly<Record<string, readonly string[]>>;
    /** Variables computed from a context where the query starts (ambient values of fragments), with the contexts they read. */
    contexts?: Readonly<Record<string, readonly string[]>>;
    /**
     * Response keys of fields that return a custom scalar (`JSON`): what is inside is the server's own, no fields of
     * the operation. False when the key is a field of objects at another place in it.
     */
    scalars?: Readonly<Record<string, boolean>>;
  };
  /**
   * Set on a mutation called with `optimistic`: how to find the objects its literal
   * names in query data, without looking at the schema at runtime.
   */
  optimistic?: OptimisticShape;
  /**
   * Set on a mutation called with `patch`: how to find the objects it names (by their
   * `__typename` and key fields; the query root by its type, with no key fields).
   */
  patch?: OptimisticShape;
  /**
   * Set on a mutation or subscription whose result has objects with key fields, and on
   * a mutation called with `remove` or `insert`: per typename, the key fields and the
   * fields (response keys, without arguments) a result's object patches on screen. `objects`: those of a
   * subscription's fields that hold an object without key fields with all any query reads of it, written whole.
   */
  entities?: Readonly<Record<string, { readonly keys: readonly string[]; readonly fields: readonly string[]; readonly objects?: readonly string[] }>>;
  /**
   * Set on a mutation called with `insert`: by the type of the list's items, where the result
   * holds the object the insert is confirmed by (response keys: `[['createThread', 'thread']]`).
   * `null` at each, the server inserted nothing: the call inserts nothing and asks no list.
   */
  inserted?: Readonly<Record<string, readonly (readonly string[])[]>>;
  /**
   * Set on a mutation whose `insert` list, or `remove: { from }` list, is a connection a page
   * reads the count or the edges' cursors of beside its rows: the row changes them and the
   * client cannot write them, so that list is asked again whatever `refetch` says.
   */
  counted?: { readonly insert?: true; readonly remove?: true };
  /**
   * Set where the document selects fields under response keys of their own, as the types of a union return them
   * differently: by each of those keys, the one the code reads the field by (see names.ts).
   */
  names?: Readonly<Record<string, string>>;
  /**
   * Set on a query: what it selects under each nullable object field an optimistic
   * value could fill in while it is `null`, and on the items of each list `insert` can
   * add to, by response path (lists left out).
   */
  nullable?: Readonly<Record<string, NullableShape>>;
  /**
   * Set on a query whose every root field is selected under `@include` conditions: the
   * operation is sent only when, for one of `unless`, every variable it names is true.
   * Otherwise no request is sent and the root is handed out empty (`__typename` only).
   */
  skip?: { readonly root: string; readonly unless: readonly (readonly string[])[] };
  /**
   * Set on a query with `@include` conditions: the variables they read. Data fetched with
   * other values of these has another shape, so `keepPrevious` does not show it.
   */
  guards?: readonly string[];
  /**
   * Set on the pages operation of a feed whose first page comes with its parent
   * (`startPages(issue, (issue, after = null) => issue.comments(...), next)`): the response
   * keys from the root to the entity the pages are read from, the entity's key fields (the
   * development check compares them with the source's), and how the operation reaches it.
   */
  feed?: { readonly path: readonly string[]; readonly keys: readonly string[]; readonly type: string; readonly via: string };
  /**
   * Set on the pages operation of `startPages()`: the key fields (the `keyFields` config) of
   * each object type its pages can contain. A feed shows an object once, at its first place.
   */
  keys?: Readonly<Record<string, readonly string[]>>;
  /**
   * Set on the pages operation of `startPages()`: the response keys to each list it selects
   * outside lists whose items have key fields (a connection's `edges`). Where a page's value
   * does not hold its list as the data has it (`list.map((todo) => ({ ...todo }))`), these
   * are the lists the feed shows each object of once.
   */
  lists?: readonly (readonly string[])[];
  /**
   * Set on a query that selects page one of nested feeds whose entity has no key lookup
   * (`feed.via` `path`): for each place, the response keys to the entity, the feed's own
   * pages operation (by name), the pages operation that walks the same path, and the
   * variables of that operation the path reads, by the query's variable whose value they
   * take. Each result notes the entity at the path with them (see routes.ts).
   */
  routes?: readonly FeedRoute[];
  /**
   * Set on a query whose document defers fragment spreads (`<Later>`, `@defer`): one entry per
   * spread, in document order. The response arrives in parts: the first with every field
   * outside them, then one per spread (see parts.ts).
   */
  parts?: readonly { label: string; fragment: string; path: readonly string[]; retry?: PartRetry }[];
}

/**
 * How a `<Later>`'s retry asks a part that failed alone (see parts.ts): an operation of its own
 * with the part's fragment, on the part's object asked by its key (`node(id:)`, the Query field the
 * config's `refetch` names) or on the query root. Its answer is given to the query as that part.
 * A part without it (in each item of a list, or on an object that cannot be asked by its key) is
 * retried by asking the query again.
 */
export interface PartRetry {
  name: string;
  /** SHA-256 of the document: the persisted operation id. */
  id: string;
  /** Absent when documents are stripped for persisted operations. */
  document?: string;
  /** Its fields sent under response keys of their own (see `OperationArtifact.names`). */
  names?: Readonly<Record<string, string>>;
  /** The root field it asks the object by (`node`, a Query field), or `root` for a part on the query root. */
  by: string;
  /** Its variables read off the part's object: variable name → the object's key field. */
  keys: Readonly<Record<string, string>>;
  /** The query's variables it takes as the query was asked with them. */
  variables: readonly string[];
  /** The query's directive variables (see `OperationArtifact.directives`): taken as the query was asked with them too. */
  directives?: DirectiveVariables;
}

/**
 * The variables of the config's operation directives, each the directive and argument whose
 * value it carries: `{ inContext_country: ['inContext', 'country'] }`.
 */
export type DirectiveVariables = Readonly<Record<string, readonly [directive: string, argument: string]>>;

/** A route of a nested feed whose entity has no key lookup (see `OperationArtifact.routes`). */
export interface FeedRoute {
  readonly feed: string;
  readonly path: readonly string[];
  readonly bind: Readonly<Record<string, string>>;
  readonly pages: OperationArtifact;
}

export type { NullableShape, OptimisticShape };

import { TEMPORARY_KEY } from './again.ts';
export { ownFields, setRuntimeGuard, unguarded, verifyArguments, verifyHeld } from './guard.ts';
export { compactArtifact } from './compact.ts';
export { connect, defineQuery, definePages, isDefinition, isFeedDefinition } from './client.ts';
export { afterCacheExchange } from './reasons.ts';
export type { Api, CompiledDefinition, CompiledFeedDefinition, FetchOptions, PreloadOptions, StreamOptions, WatchState, Watching } from './client.ts';
export type { Client } from '@urql/core';
export type { ConnectOptions } from './hydration.ts';
export type { AcceptOptions } from './accept.ts';
export type { RequestCause, RequestReason, RequestTag } from './reasons.ts';
export { guardSnapshot } from './snapshot.ts';
// `startQuery(todo)`: the same object again, by its key (see again.ts; `again` is each view library's, bound to its client).
export { isTemporaryKey } from './again.ts';

declare const process: { env: { NODE_ENV?: string } };

const documents = new WeakMap<OperationArtifact, DocumentInput>();
const artifacts = new WeakMap<object, OperationArtifact>();

/** The artifacts compiled without their document or with `names`, by id: a cache copies a document (adding `__typename`), keeping its `documentId`. */
const stripped = new Map<string, OperationArtifact>();

/** The artifact a document was made of by `toDocument`; for one in `stripped`, also a copy of it. */
export function artifactOf(document: unknown): OperationArtifact | undefined {
  if (typeof document !== 'object' || document === null) return undefined;
  return artifacts.get(document) ?? stripped.get((document as { documentId?: string }).documentId ?? '');
}

/**
 * Turns an artifact into a document urql understands. The persisted id rides along as
 * `documentId`; when the text was stripped at build time, the id is all that is sent.
 */
export function toDocument<Data = unknown, Variables extends AnyVariables = AnyVariables>(
  artifact: OperationArtifact,
): DocumentInput<Data, Variables> {
  let document = documents.get(artifact);
  if (!document) {
    // urql's development build checks each operation against its document, and would
    // fail on a stripped one with an error that does not say why.
    if (!artifact.document && process.env.NODE_ENV !== 'production') {
      const observed = process.env.NODE_ENV === undefined ? 'not set' : `"${process.env.NODE_ENV}"`;
      throw new Error(
        `tactiql: ${artifact.name} was compiled without its document (persisted.stripDocuments), which only works where ` +
          `NODE_ENV is "production", and NODE_ENV is ${observed} here. Run it with NODE_ENV=production, or build it without ` +
          `stripDocuments (stripDocuments: 'production' strips production builds only).`,
      );
    }
    document = artifact.document
      ? Object.assign(gql(artifact.document), { documentId: artifact.id })
      : ({ kind: 'Document', definitions: [], documentId: artifact.id } as unknown as DocumentInput);
    documents.set(artifact, document);
    artifacts.set(document as object, artifact);
    if (!artifact.document || artifact.names) stripped.set(artifact.id, artifact);
  }
  return document as DocumentInput<Data, Variables>;
}

/**
 * Options of a compiled mutation call: the last argument of `mutation.field(...)`.
 * `Optimistic` is what the field's result type takes as an optimistic value, `Typename`
 * the schema's object type names, `Patch` the objects `patch` takes, `Ref` what `remove` takes
 * (an object of a type, as query data or its typename and key fields); the generated module
 * fills them in per mutation field.
 */
export interface MutationOptions<Optimistic = never, Typename extends string = string, Patch = never, Ref extends EntityRef<Typename> = EntityRef<Typename>> {
  context?: Partial<OperationContext>;
  /**
   * Values to show while the mutation runs, as an object literal written in the call,
   * shaped like the result: the key fields of each object (`id`), and the fields to
   * change (a payload without keys leads to the objects inside it). A mutation that
   * returns a scalar takes objects that say their type: `{ __typename: 'Todo', id, done }`.
   * Every mounted query showing those objects shows these values until the mutation
   * returns; then the server's, until the queries have caught up.
   */
  optimistic?: Optimistic;
  /**
   * Objects the result does not return, to change while the mutation runs: written as an
   * object literal in the call with its type and key fields, `{ __typename: 'Issue', id,
   * commentCount: n }`, or a list of them; `{ __typename: 'Query', openCount: n }` writes
   * fields of the root. Taken back on failure. On success it stays, and the queries that
   * show a field it wrote that the result does not carry are asked again (with
   * `refetch: false` nothing is asked: it stays until those queries have data from after
   * the mutation).
   */
  patch?: Patch;
  /**
   * What refetches once the mutation succeeds: `false` for nothing (its result patches
   * what is on screen), or the object types whose queries refetch. By default, the
   * queries of the types in its result (none for a scalar result).
   */
  refetch?: false | readonly Typename[];
  /**
   * Objects to hide from every list on screen while the mutation runs, until those
   * queries have data from after it: query data, or `{ __typename, id }`. Taken back on
   * failure. `{ from: feed, value }` hides them from that feed only (what `startPages()` returned).
   */
  remove?: Ref | readonly Ref[] | RemoveFrom<Typename, Ref>;
  /** An object to show in one list while the mutation runs, until that list is refetched. */
  insert?: Insert;
}

let temporaryIds = 0;

/**
 * A key for an object that is being created, to show it with `insert` before the server has
 * given it one: unique in this page, and never one the server gives (it starts with `tactiql:`).
 */
export function temporaryId(): string {
  return `${TEMPORARY_KEY}${++temporaryIds}`;
}

/**
 * An object of the schema, as `remove` takes it: query data, or its typename and key fields.
 * The generated module adds each type's key fields (`{ __typename: 'Todo', id }`), so a
 * literal that names a field the type's key does not have is an error.
 */
export interface EntityRef<Typename extends string = string> {
  readonly __typename: Typename;
}

/**
 * A list as query data has it, where `insert.into` and `remove.from` name it: a list field
 * (`query.todos`), a connection (`issue.labels({ first: 10 })`), or the connection's `nodes` or
 * `edges`, each nullable as the schema declares it. The compiler finds the list by the object
 * that holds it and the field's arguments; `null` there shows nothing.
 */
export type ListRead =
  | readonly (object | null)[]
  | { readonly edges?: readonly (object | null)[] | null; readonly nodes?: readonly (object | null)[] | null }
  | null
  | undefined;

/** A feed's pages: as `startPages()` returns them, or a signal of them (`api.live()` of a feed definition). */
export type FeedPages = readonly unknown[] | { readonly value: readonly unknown[] };

/** What `startPages()` or `api.live()` of a feed definition returned: the list it showed when the mutation was called. */
export type FeedRead = { readonly pages: FeedPages; loadMore(): Promise<void> } | { readonly pages: FeedPages; loadPrevious(): Promise<void> };

/** `remove: { from, value }`: objects hidden from one list only (a list read from query data, or a feed), by their key fields. */
export interface RemoveFrom<Typename extends string = string, Ref extends EntityRef<Typename> = EntityRef<Typename>> {
  /** The list as the page reads it (`issue.labels({ first: 10 })?.nodes`), or what `startPages()` returned. */
  from: ListRead | FeedRead;
  value: Ref | readonly Ref[];
}

/** What `insert` takes: the list, as it is read from query data, the object to show and where. */
export interface Insert {
  /**
   * The list: a field read from query data (`issue.comments({ first: 20 })`, `query.todos`),
   * a connection or its `nodes` or `edges` (`issue.labels({ first: 10 })?.nodes`: whichever of
   * `nodes` and `edges` the page reads gets the row, an edge with the object as its node), or
   * what `startPages()` returned.
   */
  into: ListRead | FeedRead;
  /**
   * The object, with every field the list's queries select on its items: a literal with
   * `temporaryId()` for its key, or query data of the row's type (an existing label).
   */
  value: object;
  /**
   * Into a connection whose edges have fields of their own (GitHub's `StargazerEdge.starredAt`):
   * those fields, `{ starredAt: new Date().toISOString() }`, every one a page reads on the
   * list's edges. The edge's `node` is `value`, its `cursor` its neighbour's.
   */
  edge?: Record<string, unknown>;
  /**
   * `start` (the default) or `end` of the list. A feed shows it only where its end is loaded:
   * `end` on a feed with more pages to load shows nothing until they are; on a `{ previous }`
   * feed `end` shows at once (the end of the page it opened with) and `start` once nothing
   * earlier is left (`hasPrevious` false).
   */
  at?: 'start' | 'end';
}

/** Options of a compiled subscription call: the last argument of `subscription.field(...)`. */
export interface SubscriptionOptions<Typename extends string = string> {
  /**
   * Do not subscribe (or stop) while true. The call returns `undefined` while paused;
   * resuming opens a new stream, which starts over like any other.
   */
  pause?: boolean;
  /** Keep this object stable between renders: a new one restarts the subscription. */
  context?: Partial<OperationContext>;
  /** The object types whose queries refetch on each event; by default, events only patch what is on screen. */
  refetch?: readonly Typename[];
  /**
   * Each event's object goes into this list, at its `at`, as the server's: nothing is asked,
   * and the row stays until the list is next asked. A row the list has already (the one this
   * page's own mutation inserted) shows once. The object is what the field returns, or the
   * one of the list's type in a payload; the compiler makes the subscription select what the
   * list's rows read.
   */
  insert?: Omit<Insert, 'value' | 'edge'>;
  /**
   * Each event takes an object out of every list on screen (`true`: the event's object, or
   * the keyed one of its payload), the object of this type the event's ID names (`'Reply'`),
   * or out of one feed only (`{ from: feed }`). Nothing is asked.
   */
  remove?: true | Typename | { from: RemoveFrom<Typename>['from'] };
}

/** The options of `startQuery()`. */
export interface QueryOptions {
  /**
   * How the query uses urql's cache: `cache-first` (the default), `cache-and-network`
   * (show what is cached, then refresh it) or `network-only`.
   */
  requestPolicy?: 'cache-first' | 'cache-and-network' | 'network-only';
  /**
   * Show data that came with errors (a field's resolver failed; that field is `null`)
   * instead of throwing to the error boundary. `errorsOf(query)` returns the errors.
   */
  partial?: boolean;
  /** Refetch every this many milliseconds while mounted and the page is visible. */
  pollInterval?: number;
  /**
   * When an argument changes, keep showing the data of the previous arguments until the
   * new data is in, instead of suspending (`isStale(query)` is true meanwhile). Only
   * when the response has the same shape: a change of a condition (`@include`) suspends.
   */
  keepPrevious?: boolean;
  /**
   * There is no `pause`: guard the root reads instead (`signedIn ? query.viewer : null`;
   * a query whose every root field is excluded sends nothing), or do not render the
   * component that starts the query.
   */
  pause?: never;
}

/** The options of `startPages()`, after its two functions. */
export interface PagesOptions {
  /** Show pages whose data came with errors instead of failing them; see `QueryOptions.partial`. */
  partial?: boolean;
  /** Keep the pages of the previous arguments on screen until the new first page is in; see `QueryOptions.keepPrevious`. */
  keepPrevious?: boolean;
  /** Refresh every loaded page every so many milliseconds while the feed is shown; see `QueryOptions.pollInterval`. */
  pollInterval?: number;
  /**
   * Fields of the feed's items whose change does not move an item into, out of or within the
   * feed (its filter and order do not depend on them): `['done', 'text']`. After a mutation
   * whose result changes only these (or what the feed shows with the same value) of items the
   * feed holds, its pages are patched in place and not asked again. Without it, every page
   * is asked again after a mutation that returns an item: one request per page too many,
   * never a stale list. A field the feed's field takes as an argument is never stable.
   */
  stableUnder?: readonly string[];
}

/** One GraphQL error of a result: where it happened, by field names (not response keys). */
export interface QueryErrorEntry {
  readonly message: string;
  readonly path: readonly (string | number)[] | undefined;
  readonly extensions: Readonly<Record<string, unknown>> | undefined;
}

/** The options of `refetch()`. */
export interface RefetchOptions {
  /** `network-only` (the default), or `cache-and-network`. */
  requestPolicy?: 'network-only' | 'cache-and-network';
}

/** What `startPages()` returns: the pages loaded so far, and how to load the next one. */
export interface Pages<T> {
  /** One entry per loaded page: what the first callback returned for it. */
  readonly pages: readonly T[];
  /** Whether the second callback gave a parameter for a page after the last one. */
  readonly hasMore: boolean;
  /** Whether a later page is being loaded. */
  readonly loading: boolean;
  /**
   * What failed last: the request's error, and `during`, what the feed was doing (`page` for
   * `loadMore()`, `refetch`, `poll`, or the reason a page was asked again, as the request log
   * names it). Cleared when what failed is asked again.
   */
  readonly error: FeedError | undefined;
  /** Loads the next page. Never rejects; does nothing while loading or when there is no next page. */
  loadMore(): Promise<void>;
  /** Does again what failed (`error.during`); nothing when nothing failed. Never rejects: a failure shows in `error` again. */
  retry(): Promise<void>;
}

/**
 * What `startPages(source, page, { previous })` returns: a feed read toward the start of its
 * list (a chat opened at its newest message). `pages` are in list order: the page it opened
 * with (page one) last, the earliest page loaded first. The members mirror `Pages`:
 * `hasPrevious` for `hasMore`, `loadPrevious()` for `loadMore()`.
 */
export interface PreviousPages<T> {
  /** One entry per loaded page, in list order: what the first callback returned for it. */
  readonly pages: readonly T[];
  /** Whether `previous` gave a parameter for a page before the first one in `pages`. */
  readonly hasPrevious: boolean;
  /** Whether an earlier page is being loaded. */
  readonly loading: boolean;
  /** What failed last, and during what (`page` for `loadPrevious()`); see `Pages.error`. */
  readonly error: FeedError | undefined;
  /** Loads the page before the first one. Never rejects; does nothing while loading or when there is none. */
  loadPrevious(): Promise<void>;
  /** Does again what failed (`error.during`); nothing when nothing failed. Never rejects. */
  retry(): Promise<void>;
}

/**
 * A query, feed, mutation or subscription started in a component with no urql Provider
 * above it: what to render it in, in the app and in a test.
 */
export function noClient(entry: string, framework: 'react' | 'preact'): Error {
  return new Error(
    `tactiql: ${entry}() needs a urql client, and no Provider above this component gives one. ` +
      `Render it inside <Provider value={client}> (Provider from @tactiql/runtime/${framework}). ` +
      'In a test: <Provider value={mockClient({ query: { ... } })}>, mockClient from the generated graphql.testing.ts; ' +
      '"npx --no -- tactiql print --fixture <Component>" prints the fixture for a component and everything it renders.',
  );
}

export function notCompiled(entry = 'startQuery'): never {
  throw new Error(
    `tactiql: ${entry}() reached the runtime without being compiled. ` +
      'Make sure the tactiql compiler runs on this file (for example through @tactiql/vite-plugin).',
  );
}

/** The artifact's typenames merged into a request context, as urql's `additionalTypenames`. */
export function withTypenames(
  artifact: OperationArtifact,
  context: Partial<OperationContext> | undefined,
): Partial<OperationContext> | undefined {
  if (!artifact.typenames?.length) return context;
  const additionalTypenames = context?.additionalTypenames
    ? [...new Set([...artifact.typenames, ...context.additionalTypenames])]
    : [...artifact.typenames];
  return { ...context, additionalTypenames };
}

/**
 * Runs a compiled operation outside of a component. Prefer `connect(client)`: it runs
 * definitions by name, with the variables their argument gives.
 */
export async function fetchQuery<Data = unknown>(
  client: Client,
  artifact: OperationArtifact,
  variables?: Record<string, unknown>,
  context?: Partial<OperationContext>,
): Promise<Data> {
  // The query's answer, not what a cache has of it in part (see `cachePartial`).
  const result = await completeResult(client.query(toDocument<Data>(artifact), sentWith(client, artifact, variables ?? {}), withTypenames(artifact, context)));
  if (result) named(toDocument(artifact), result);
  if (result?.error) throw result.error;
  return result?.data as Data;
}

/**
 * `generateHash` for `@urql/exchange-persisted`: sends the compiler's id for each
 * operation while keeping the document text available to client-side caches.
 */
export function persistedHash(_query: string, document: object): Promise<string> {
  // Typed as any object: urql's `generateHash` passes a document node, which declares no `documentId`.
  const { documentId } = document as { documentId?: string };
  if (!documentId) throw new Error('tactiql: this document was not produced by the tactiql compiler.');
  return Promise.resolve(documentId);
}
