/**
 * The store of a client, and what it sees of the client's operations: the stamp a query operation
 * carries, the refetches the cache asks for after a mutation, and when a response was read to its end.
 */
import { type Client, makeOperation, type Operation, type OperationResult } from '@urql/core';
import { onPush, pipe, type Source, subscribe } from 'wonka';
import { because, listen, sentAfterMutation, skippedBy, tagOf } from '../reasons.ts';
import { dropRetired, retiredOf, screenOf, type View } from '../views.ts';
import { withPromise } from '../ledger.ts';
import { hasPlaces, heldStale, nullPlace } from '../refetch-rule.ts';
import { FOLLOWS, listsPart, PRECEDES } from './mutations.ts';
import { overlayRule } from './review.ts';
import { unwire } from './answers.ts';
import { leftAlone, track } from './staleness.ts';
import { applicable, patchWith } from './patching.ts';
import { isObject } from './entities.ts';
import { type Claim, deciding, type DocumentNode, type Rule, type Sent, type Stamp, type Store } from './model.ts';

declare const process: { env: { NODE_ENV?: string } };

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
    if (!verdict.ask && verdict !== FOLLOWS && (buffered.has(key) || store.dropped.has(key))) {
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
        if (found) {
          words ??= (own?.held.has(key) ? overlayRule(store, own, data) : undefined) ?? found;
          stale.push(key);
        }
      }
      if (!words) continue;
      // A feed's pages go together: each one it has loaded is asked, as the cache asks them.
      const keys = view.stableUnder ? shown.map(([key]) => key).filter((key) => !asking.has(key) && !buffered.has(key) && !store.dropped.has(key) && rule.verdicts.get(key) !== FOLLOWS && rule.verdicts.get(key) !== PRECEDES) : stale;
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
    if (!views.some((view) => canHold(view, types))) continue;
    store.dropped.delete(key);
    const verdict = rule.verdicts.get(key);
    // No verdict of the rule (an insert, a remove, no lists): the cache's words, by type.
    const held = [...types].filter((type) => views.some((view) => canHold(view, new Set([type])))).sort();
    const words = verdict?.rule ?? `it can hold ${held.join(', ')}`;
    const why = rule.why?.cause ? { ...rule.why, cause: { ...rule.why.cause, rule: words } } : rule.why;
    for (const view of views) if (why ? because(why, () => view.reexecute(key)) : view.reexecute(key)) break;
  }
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
export function refill(store: Store, operation: Operation): { data: unknown; kept?: number } | undefined {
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
export function nameOfDocument(document: DocumentNode): string | undefined {
  const definition = (document as unknown as { definitions: readonly { kind: string; name?: { value: string } }[] }).definitions
    .find((node) => node.kind === 'OperationDefinition');
  return definition?.name?.value;
}

export const stores = new WeakMap<Client, Store>();

/** The paths `unshaped` has warned of, by the query's document: once each. */
const warnedUnshaped = new WeakMap<object, Set<string>>();
const warnedNowhere = new Set<string>();

/**
 * A written value the query cannot show for want of its shape: where the data has null or an
 * empty list there is nothing to build it to but the query's artifact (`nullable`), and that has
 * none. Said in development, once per query and path, so a missing shape is never a write that
 * silently does not show.
 */
export function unshaped(document: DocumentNode | undefined, path: string, what: string): void {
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

export function storeOf(client: Client): Store {
  let store = stores.get(client);
  if (!store) {
    // The views on screen, and what the store keeps of each key, from before it was loaded:
    // the registry made them (with the request tags, under the wrappers of `instrument`).
    const { views, decided, retired, variables, policies } = screenOf(client);
    store = {
      client,
      views,
      decided,
      retired,
      variables,
      policies,
      overlays: [],
      version: 0,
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
      checking: false,
      movingFeeds: false,
      wire: new Map(),
      delivered: new WeakMap(),
      filtering: 0,
      claims: [],
      buffer: [],
      following: [],
      stamping: undefined,
      tracking: false,
      wrapped: undefined,
      aliases: new Map(),
      mutations: 0,
      idle: [],
      during: new Set(),
      begun: 0,
      forwardedAt: new Map(),
      across: new Set(),
      calls: new Set(),
      heard: [],
      reasked: new Map(),
      dropped: new Set(),
    };
    stores.set(client, store);
    observeOperations(store);
    const made = store;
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
    if (operation.kind === 'teardown') {
      store.during.delete(operation.key);
      store.forwardedAt.delete(operation.key);
      store.across.delete(operation.key);
    }
    if (!raw(operation)) return;
    track(store);
    store.mutations++;
    store.begun++;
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
export function settled(store: Store): void {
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
export function instrument(store: Store): void {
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
      // A later page of a feed an insert asks page by page (see `follows`), read again by the cache
      // while the insert's result is on its way, or after (Graphcache, as the answer of the page before
      // it lands): the feed asks it with the parameter that answer gives. The feed's own requests are
      // `network-only` (urql sends one through here when another reader has the key): never held.
      if (marked.kind === 'query' && marked.context.requestPolicy !== 'network-only' && store.overlays.some((overlay) => overlay.inserts.length && listsPart().follows(overlay, marked.key))) {
        if (store.following.push(marked) === 1) queueMicrotask(() => {
          for (const operation of store.following.splice(0)) if (!store.overlays.some((overlay) => overlay.confirmed && overlay.inserts.length && listsPart().follows(overlay, operation.key))) reexecute.call(client, operation);
        });
        return;
      }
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
export function release(store: Store): void {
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
export const stampOfSent = new WeakMap<Sent, Stamp>();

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
    const types = [...typesOf(store, operation)];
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
export function claim(store: Store, types: ReadonlySet<string>, allow: boolean, rule?: Rule, option?: Claim['option']): void {
  if (!store.filtering) return;
  store.claims.push({ types, allow, rule, option });
  if (rule) queueMicrotask(() => ruled(store, rule, types, allow));
  // Claims count for the refetches asked for while the result passed, which wait a microtask.
  queueMicrotask(() => {
    if (!store.buffer.length) store.claims.splice(0);
  });
}

/**
 * The types the cache asks a request again for: those its query can hold, and those in the data on screen. The two differ
 * for an error type that is a member of a union (see `typenames` in the compiler's added-fields.ts).
 */
function typesOf(store: Store, operation: Operation): Set<string> {
  const types = new Set<string>(operation.context.additionalTypenames as string[] | undefined);
  for (const view of store.views) for (const [key, data] of view.shown()) if (key === operation.key) typenamesIn(data, types);
  return types;
}

/** Whether a view's query can hold one of the types, or shows one (see `typesOf`). */
export const canHold = (view: View, types: ReadonlySet<string>): boolean =>
  !!view.typenames?.some((typename) => types.has(typename)) ||
  [...view.shown()].some(([, data]) => [...typenamesIn(data)].some((typename) => types.has(typename)));

/** Every `__typename` in data, as urql's document cache collects them. */
export function typenamesIn(data: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(data)) for (const item of data) typenamesIn(item, out);
  else if (isObject(data)) {
    if (typeof data.__typename === 'string') out.add(data.__typename);
    for (const [name, value] of Object.entries(data)) if (name !== '__typename') typenamesIn(value, out);
  }
  return out;
}
