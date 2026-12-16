/**
 * The config's operation directives under a normalized cache (Graphcache). Such a cache keeps
 * one record per object (`Product:p1`) and reads a field by its arguments: it cannot tell a
 * result asked in Canada from one asked in the US, and would answer the US reader with the
 * Canadian price. urql's document cache keeps a result per request, whose key holds the
 * directive variables: it needs nothing of this.
 *
 * So the normalized cache holds the results of one set of values only, the client's at
 * `connect` (its home). An operation in other values (a call's own `directives`, or every
 * operation after `api.setDirectives()`) goes past it, through a document cache of its own
 * for the client, to what comes after the normalized cache (the network): it never reads from
 * the normalized cache nor writes into it.
 *
 * Each side hears of the other's writes as urql's document cache hears of them all: a mutation's
 * answer (not its optimistic value, not an error) asks again the mounted readers of the other
 * side whose last result holds one of its types, once each, as the document cache would. A
 * mutation in the home values is handed to the document cache of the other values (which asks its
 * readers again); one in other values asks again the home readers the normalized cache answers.
 * A side's own readers are left to its own cache: the normalized cache updates the home ones from
 * the result, the document cache asks its own again. A subscription's event asks nothing again on
 * either side, as in urql's document cache.
 *
 * A home reader on screen is torn down between two subscriptions too (urql's hook lets go of its
 * request after the render that read it and subscribes again as it commits): it is asked again all
 * the same, and urql drops that ask, which reasons.ts keeps owed to the key's next reader (`owing`).
 * A hook that subscribes again also tears down the ask on its way: that teardown is held until its
 * answer is in (`withholds`), and the request that subscribes again takes the answer.
 */
import { cacheExchange, createRequest, fetchExchange, makeOperation, type Client, type GraphQLRequest, type Exchange, type ExchangeIO, type Operation, type OperationResult } from '@urql/core';
import { filter, makeSubject, merge, onPush, pipe, share, subscribe, type Source } from 'wonka';
import { contextOf, homeContextOf } from './directives.ts';
import { teardownWent, withheldWhen } from './ledger.ts';
import { isAfterCache } from './reasons.ts';

/** By client, the index of its cache in the exchanges, once seen. */
const caches = new WeakMap<Client, { index: number }>();

/** By client, the keys whose ask again is on its way: a teardown of one waits for its answer. */
const askingBy = new WeakMap<Client, Set<number>>();

/**
 * Whether a home query's ask again, after a mutation in other values, is on its way for the key with
 * its teardown held (see the module comment): what subscribes to the key next gets that answer, and
 * nothing is owed to it.
 */
export function withholds(client: Client, key: number): boolean {
  // Asked as the teardown goes out, before this exchange takes it in (the ledger hears it first).
  return !!askingBy.get(client)?.has(key);
}
withheldWhen(withholds);

/** The operation's values of the config's directives (see `contextOf`); undefined for one without such a directive. */
function directedIn(operation: Pick<Operation, 'query' | 'variables'>): string | undefined {
  const definition = operation.query.definitions.find((each) => each.kind === 'OperationDefinition');
  const directed = definition?.kind === 'OperationDefinition' && definition.directives?.some((directive) => directive.arguments?.some((argument) => argument.value.kind === 'Variable'));
  return directed ? contextOf(operation.query, operation.variables) : undefined;
}

/** Whether an operation (a teardown too: it carries the variables of what it ends) is in other values than the client's home. */
function away(client: Client, operation: Pick<Operation, 'query' | 'variables'>): boolean {
  const context = directedIn(operation);
  return context !== undefined && context !== homeContextOf(client);
}

/** The typenames of a result's data, with the ones its operation names (`additionalTypenames`): what urql's document cache invalidates by. */
function typesOf(result: OperationResult): Set<string> {
  const types = new Set<string>(result.operation.context.additionalTypenames ?? []);
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) for (const each of value) visit(each);
    else if (typeof value === 'object' && value !== null) {
      for (const [name, field] of Object.entries(value)) {
        if (name === '__typename' && typeof field === 'string') types.add(field);
        else visit(field);
      }
    }
  };
  visit(result.data);
  return types;
}

/** A mutation's answer that changed something: data, no error (an error asks nothing again). */
const wrote = (result: OperationResult) => result.operation.kind === 'mutation' && !result.error && result.data != null;

/** What a cache marks the queries it forwards (and answers) with. */
const marked = (operation: Operation) => operation.context.meta?.cacheOutcome !== undefined;

/** Clients whose exchanges hold no cache: the probe passed every one of them unmarked. */
const cacheless = new WeakSet<Client>();

/** Whether the client's cache is known: seen, or known to be none. */
const known = (client: Client) => caches.has(client) || cacheless.has(client);

/**
 * What finds the cache when an operation in other values comes before it was seen: a query of the
 * root's `__typename` that a cache answers itself or forwards marked, and that no exchange sends on
 * (see `withDirectiveIsolation`). Its own document: no request of the app has its key.
 */
let probeRequest: GraphQLRequest | undefined;
const probe = () => (probeRequest ??= createRequest('query TactiqlCacheProbe { __typename }', {}));
const isProbe = (operation: Operation) => operation.key === probe().key;

/** By client: the operations in other values that wait until the cache is known, and how they go on. */
const waiting = new WeakMap<Client, { held: Operation[]; probing: boolean; release(operation: Operation): void }>();

/**
 * Whether a request in other values than the client's home would wait for the client's cache to
 * be known (see `holds`): a `cache-only` read of it answers nothing yet, whether there is a cache
 * or not.
 */
export function waitsForCache(client: Client, request: GraphQLRequest): boolean {
  return waiting.has(client) && !known(client) && away(client, request);
}

/** The cache is known (at `index`, or none): what waited for it goes on, and the probe is ended. */
function found(client: Client, index: number | undefined): void {
  if (known(client)) return;
  if (index === undefined) cacheless.add(client);
  else caches.set(client, { index });
  const state = waiting.get(client);
  if (!state) return;
  const held = state.held.splice(0);
  if (state.probing) {
    state.probing = false;
    state.release(makeOperation('teardown', probe(), held[0]?.context ?? ({} as Operation['context'])));
  }
  for (const operation of held) state.release(operation);
}

/**
 * `connect(options)`: each exchange, watched for being the cache (it takes a query in unmarked
 * and forwards it marked, as urql's cache and Graphcache do with a miss). Once the cache is seen
 * and is not urql's document cache, operations in other values than the client's home go past it.
 * One the cache took in before it was seen, and forwards, goes the same way from there.
 */
export function withDirectiveIsolation(exchanges: readonly Exchange[]): Exchange[] {
  // urql's document cache: a result per request already.
  if (exchanges.includes(cacheExchange)) return [...exchanges];
  // Exchanges that are no cache keep what they are (`withAfterCache` knows them by it).
  const watched = (exchange: Exchange) => exchange !== fetchExchange && !isAfterCache(exchange);
  const indices = exchanges.flatMap((exchange, index) => (watched(exchange) ? [index] : []));
  const first = indices[0];
  const last = indices.at(-1);
  return exchanges.map((exchange, index): Exchange => !watched(exchange) ? exchange : (input) => {
    const { client } = input;
    // The first watched exchange holds what comes in other values before the cache is known (a store
    // filled before any request, Graphcache's offline storage, holds the home values' records), and
    // sends the probe that finds it.
    const released = makeSubject<Operation>();
    if (index === first) {
      waiting.set(client, { held: [], probing: false, release: released.next });
    }
    const holds = (operation: Operation): boolean => {
      if (index !== first || known(client) || isProbe(operation)) return false;
      const state = waiting.get(client)!;
      if (operation.kind === 'teardown') {
        const at = state.held.findIndex((each) => each.key === operation.key);
        if (at < 0) return false;
        state.held.splice(at, 1);
        return true;
      }
      if (!away(client, operation)) return false;
      state.held.push(operation);
      if (!state.probing) {
        state.probing = true;
        const context = { ...operation.context, requestPolicy: 'cache-first' as const, meta: undefined };
        queueMicrotask(() => state.probing && !known(client) && released.next(makeOperation('query', probe(), context)));
      }
      return true;
    };
    const passing = () => {
      const cache = caches.get(client);
      return cache?.index === index;
    };
    // What goes past the normalized cache: into a document cache of its own, whose requests join
    // what the normalized cache forwards (urql lets an exchange forward once), and whose answers
    // come back to it by their keys.
    const toAside = makeSubject<Operation>();
    const asideForwarded = makeSubject<Operation>();
    const asideKeys = new Set<number>();
    const onItsWay = new Set<number>();
    const results = makeSubject<OperationResult>();
    // The home values' mutations, handed to the document cache of the other values: it asks its readers of their types again.
    const homeWrites = makeSubject<OperationResult>();
    // Their keys, while handed: what that cache passes on of them went to the readers already, through the normalized cache.
    const handed = new Set<number>();
    // The home queries the normalized cache answered, by key, with the types of their last result:
    // what a mutation in other values asks again. A torn down one stays (`active` false) until the
    // next such mutation: a reader on screen is torn down between two subscriptions too, and the
    // ask is owed to it then (reasons.ts); an unmounted one owes nothing, its next reader is a mount.
    const homeReaders = new Map<number, { operation: Operation; types: Set<string>; active: boolean }>();
    // The keys asked again after a mutation in other values, until the network answers: once such an
    // ask is on its way (`asking`), its teardown waits for the answer (`withheld`).
    const reasked = new Set<number>();
    const withheld = new Set<number>();
    // One per client, whichever watched exchange turns out to be the cache.
    const asking = askingBy.get(client) ?? new Set<number>();
    askingBy.set(client, asking);
    let answers$: Source<OperationResult> | undefined;
    let started = false;
    const goPast = (operation: Operation) => {
      if (!started && answers$) {
        started = true;
        const answered$ = answers$;
        const aside = cacheExchange({
          ...input,
          forward: (operations$) => {
            pipe(operations$, subscribe((each: Operation) => {
              asideKeys.add(each.key);
              // A query on its way already is not asked twice (Graphcache does the same): its answer reaches every reader of the key.
              if (each.kind === 'teardown') onItsWay.delete(each.key);
              else if (each.kind === 'query' && each.context.requestPolicy !== 'network-only') {
                if (onItsWay.has(each.key)) return;
                onItsWay.add(each.key);
              }
              asideForwarded.next(each);
            }));
            return merge([
              pipe(
                answered$,
                filter((result: OperationResult) => asideKeys.has(result.operation.key)),
                onPush((result: OperationResult) => void (!result.hasNext && onItsWay.delete(result.operation.key))),
              ),
              homeWrites.source,
            ]);
          },
        });
        pipe(aside(toAside.source), subscribe((result: OperationResult) => {
          // A home mutation it heard of went to its readers already, through the normalized cache.
          if (result.operation.kind === 'mutation' && handed.delete(result.operation.key)) return;
          // A mutation in other values: the home readers of its types ask again, once each.
          if (wrote(result)) {
            const types = typesOf(result);
            for (const [key, reader] of [...homeReaders]) {
              const matches = [...reader.types].some((type) => types.has(type));
              if (!reader.active) homeReaders.delete(key);
              if (!matches) continue;
              // Torn down too: urql drops the ask, and it is owed to the key's next reader (reasons.ts).
              reasked.add(key);
              client.reexecuteOperation(makeOperation('query', reader.operation, { requestPolicy: 'network-only' }));
            }
          }
          results.next(result);
        }));
      }
      toAside.next(operation);
    };
    const unmarked = new Set<number>();
    const forward: ExchangeIO = (forwarded$) => {
      const own$ = pipe(
        forwarded$,
        onPush((operation: Operation) => {
          if (!known(client) && operation.kind === 'query' && unmarked.has(operation.key) && marked(operation)) found(client, index);
        }),
        filter((operation: Operation) => {
          // The probe goes no further than the cache, or the last exchange watched: never to the network.
          if (isProbe(operation)) {
            if (operation.kind === 'query' && !known(client)) {
              if (marked(operation)) found(client, index);
              else if (index === last) found(client, undefined);
            }
            return !(passing() || index === last || (known(client) && !caches.has(client)));
          }
          // Taken in before the cache was seen, and forwarded by it: from here on, past it.
          if (operation.kind === 'teardown' || !passing() || !away(client, operation)) return true;
          goPast(operation);
          return false;
        }),
      );
      answers$ = pipe(input.forward(merge([own$, asideForwarded.source])), share);
      return pipe(answers$, filter((result: OperationResult) => !asideKeys.has(result.operation.key)));
    };
    const io = exchange({ ...input, forward });
    // What comes in: past what is held, and with what was released.
    const taken = (operations$: Source<Operation>) => pipe(
      merge([pipe(operations$, filter((operation: Operation) => !holds(operation))), released.source]),
      onPush((operation: Operation) => {
        if (operation.kind === 'query' && !marked(operation)) unmarked.add(operation.key);
        const reader = operation.kind === 'teardown' ? homeReaders.get(operation.key) : undefined;
        if (reader) reader.active = false;
        if (operation.kind !== 'query') return;
        // The ask again on its way; a request that subscribes again takes it (its teardown is let go of).
        if (operation.context.requestPolicy === 'network-only' && reasked.delete(operation.key)) asking.add(operation.key);
        withheld.delete(operation.key);
      }),
      // The teardown of an ask again on its way waits for its answer (see the module comment).
      filter((operation: Operation) => {
        if (operation.kind !== 'teardown' || !asking.has(operation.key)) return true;
        withheld.add(operation.key);
        return false;
      }),
      filter((operation: Operation) => {
        if (!passing() || !away(client, operation)) return true;
        goPast(operation);
        // A teardown reaches the normalized cache too: an operation it took in before it was seen ends there.
        return operation.kind === 'teardown';
      }),
      // Once per operation, however often the cache subscribes to what it takes in (Graphcache does
      // more than once): an operation that goes past is sent once, a mutation too.
      share,
    );
    return (operations$) =>
      merge([
        pipe(
          io(taken(operations$)),
          // The probe's answer: the cache answered it itself (marked), and no reader asked for it.
          filter((result: OperationResult) => {
            if (!isProbe(result.operation)) return true;
            if (marked(result.operation)) found(client, index);
            return false;
          }),
          // What the normalized cache answers is in the home values: its readers, and its writes for the other side.
          onPush((result: OperationResult) => {
            if (!passing()) return;
            const { key } = result.operation;
            // The network's answer to an ask again: a teardown that waited for it goes on.
            if (result.operation.kind === 'query' && asking.has(key) && !result.stale && result.operation.context.requestPolicy === 'network-only') {
              asking.delete(key);
              if (withheld.delete(key)) {
                released.next(makeOperation('teardown', result.operation, result.operation.context));
                teardownWent(client, key);
              }
            }
            if (result.operation.kind === 'query' && result.data != null) homeReaders.set(key, { operation: result.operation, types: typesOf(result), active: true });
            else if (wrote(result) && started) {
              handed.add(result.operation.key);
              homeWrites.next(result);
            }
          }),
        ),
        results.source,
      ]);
  });
}
