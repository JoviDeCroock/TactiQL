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
import { cacheExchange, makeOperation, type Client, type Exchange, type ExchangeIO, type Operation, type OperationResult } from '@urql/core';
import { filter, makeSubject, merge, onPush, pipe, share, subscribe, type Source } from 'wonka';
import { contextOf, homeContextOf } from './directives.ts';
import { teardownWent } from './ledger.ts';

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

/**
 * `normalizedCache()` in a client TactiQL makes (`connect(options)`, `mockClient()`): the
 * normalized cache, with what keeps the config's directive values apart (see the module comment)
 * around it.
 */
export function isolate(cache: Exchange): Exchange {
  return (input) => {
    const { client } = input;
    // Teardowns held until their answer is in.
    const released = makeSubject<Operation>();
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
    const forward: ExchangeIO = (forwarded$) => {
      answers$ = pipe(input.forward(merge([forwarded$, asideForwarded.source])), share);
      return pipe(answers$, filter((result: OperationResult) => !asideKeys.has(result.operation.key)));
    };
    const io = cache({ ...input, forward });
    // What comes in, with the teardowns that waited for an answer.
    const taken = (operations$: Source<Operation>) => pipe(
      merge([operations$, released.source]),
      onPush((operation: Operation) => {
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
        if (!away(client, operation)) return true;
        goPast(operation);
        // A teardown reaches the normalized cache too: what it holds of the key ends there (an operation in other values never got in).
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
          // What the normalized cache answers is in the home values: its readers, and its writes for the other side.
          onPush((result: OperationResult) => {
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
  };
}
