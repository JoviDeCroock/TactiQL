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
 */
import { cacheExchange, fetchExchange, type Client, type Exchange, type ExchangeIO, type Operation, type OperationResult } from '@urql/core';
import { filter, makeSubject, merge, onPush, pipe, share, subscribe, type Source } from 'wonka';
import { contextOf, homeContextOf } from './directives.ts';
import { isAfterCache } from './reasons.ts';

/** By client, the index of its cache in the exchanges, once seen. */
const caches = new WeakMap<Client, { index: number }>();

/** The operation's values of the config's directives (see `contextOf`); undefined for one without such a directive. */
function directedIn(operation: Operation): string | undefined {
  const definition = operation.query.definitions.find((each) => each.kind === 'OperationDefinition');
  const directed = definition?.kind === 'OperationDefinition' && definition.directives?.some((directive) => directive.arguments?.some((argument) => argument.value.kind === 'Variable'));
  return directed ? contextOf(operation.query, operation.variables) : undefined;
}

/** Whether an operation (a teardown too: it carries the variables of what it ends) is in other values than the client's home. */
function away(client: Client, operation: Operation): boolean {
  const context = directedIn(operation);
  return context !== undefined && context !== homeContextOf(client);
}

/** What a cache marks the queries it forwards (and answers) with. */
const marked = (operation: Operation) => operation.context.meta?.cacheOutcome !== undefined;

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
  return exchanges.map((exchange, index): Exchange => exchange === fetchExchange || isAfterCache(exchange) ? exchange : (input) => {
    const { client } = input;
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
            return pipe(
              answered$,
              filter((result: OperationResult) => asideKeys.has(result.operation.key)),
              onPush((result: OperationResult) => void (!result.hasNext && onItsWay.delete(result.operation.key))),
            );
          },
        });
        pipe(aside(toAside.source), subscribe((result: OperationResult) => results.next(result)));
      }
      toAside.next(operation);
    };
    const unmarked = new Set<number>();
    const forward: ExchangeIO = (forwarded$) => {
      const own$ = pipe(
        forwarded$,
        onPush((operation: Operation) => {
          if (!caches.has(client) && operation.kind === 'query' && unmarked.has(operation.key) && marked(operation)) caches.set(client, { index });
        }),
        filter((operation: Operation) => {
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
    return (operations$) =>
      merge([
        io(
          pipe(
            operations$,
            onPush((operation: Operation) => {
              if (operation.kind === 'query' && !marked(operation)) unmarked.add(operation.key);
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
          ),
        ),
        results.source,
      ]);
  });
}
