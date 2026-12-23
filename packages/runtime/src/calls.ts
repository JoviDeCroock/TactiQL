/**
 * The calls of mutations and subscriptions in a view: `startMutation()` and
 * `connect(client).mutation`, and `startSubscription()`. They load with the store of
 * mutations (`installMutations()` of `@tactiql/runtime/mutations` fills `features.calls`), which
 * compiled code calls in each module with a mutation or a subscription: an app with only queries
 * ships none of them. An api made before the store loaded (connect() in a module run first, a
 * mutation in a lazy route) finds them at the call.
 */
import { createRequest, CombinedError, type Client, type OperationContext, type OperationResult } from '@urql/core';
import { guardData, sentVariables } from './guard.ts';
import { notCompiled, toDocument, type MutationOptions, type OperationArtifact, type SubscriptionOptions } from './index.ts';
import { callDirectives, contextOf, directivesSeen, onDirectivesChange, sentWith } from './directives.ts';
import * as optimism from './views.ts';
import { features } from './features.ts';
import { because, tagOf, tagRequests } from './reasons.ts';
import { completes, eventOf, guardUncompiled, NO_VARIABLES, type Mutate } from './client.ts';
import type { Reducer, SubscriptionExecutor, UrqlHooks } from './bindings.ts';

declare const process: { env: { NODE_ENV?: string } };

/**
 * One subscription stream, from when it is opened until it is closed. Events and a
 * reducer's state belong to the stream, not to its variables: going back to
 * variables used before opens a new stream that starts from nothing.
 */
interface Stream {
  client: Client;
  key: number;
  context: Partial<OperationContext> | undefined;
  /**
   * The object types whose queries refetch on each of its events: the option of the render
   * that opened it, then of each commit that shows it. Never a later render's for other
   * variables: an event of this stream arriving before its cleanup is not theirs.
   */
  refetch: readonly string[] | undefined;
  /** Its `insert` and `remove`, given as `refetch` is, and the overlay of each list its events went into (see `event`). */
  lists: optimism.EventLists;
}

/** What a call site has received: from which stream, and whether anything yet. */
interface Received {
  stream: Stream | undefined;
  /** Whether an event has arrived; `value` is the latest one, or what the reducer made of them. */
  received: boolean;
  value?: unknown;
  error?: CombinedError | undefined;
}

/** State a call site keeps across renders that is not rendered itself. */
interface CallSite {
  /** The stream open right now, if any. */
  open: Stream | undefined;
  /** The field and reducer of the latest render, used to fold the next event. */
  field: string;
  reducer: Reducer | undefined;
}

const NOTHING_RECEIVED: Received = Object.freeze({ stream: undefined, received: false });

const mutators = new WeakMap<Client, Mutate>();
const warnedScalars = new Set<string>();

/**
 * A mutation that returns no object (no types in its result) changes nothing on screen
 * and refetches nothing, unless its options say what it changes: said once per call site.
 */
function warnScalar(artifact: OperationArtifact, field: string, options: MutationOptions<unknown, string, unknown> | undefined): void {
  if (artifact.typenames?.length || warnedScalars.has(artifact.name)) return;
  if (options?.optimistic !== undefined || options?.patch !== undefined || options?.remove !== undefined || options?.insert !== undefined || options?.refetch !== undefined) return;
  warnedScalars.add(artifact.name);
  console.warn(
    `tactiql: ${field}() returns no object (${artifact.name}): nothing on screen changes and nothing refetches when it succeeds. ` +
      `Add { refetch: ['Todo'] } with the types it changes, { remove: todo } for what it deletes, or { refetch: false } when it ` +
      'changes nothing on screen.',
  );
}

/**
 * The mutation executor of a client: compiled `mutation.field(args, options)` calls it as
 * `mutation(artifact, "field", variables, options)`. One per client, shared by
 * `startMutation()` and `connect(client).mutation`, so optimistic values reach every
 * component mounted on the client.
 */
function mutationExecutor(client: Client): Mutate {
  let executor = mutators.get(client);
  if (executor) return executor;
  tagRequests(client);
  const mutate: Mutate = (artifact, field, variables = NO_VARIABLES, options) => {
    if (!artifact || field === undefined) notCompiled('startMutation');
    // The client's values of the config's operation directives, as they are when it is sent.
    variables = sentWith(client, artifact, variables, callDirectives(options));
    const literal = options?.optimistic;
    if (process.env.NODE_ENV !== 'production') {
      if (literal !== undefined && !artifact.optimistic) {
        throw new Error(
          `tactiql: ${artifact.name} was called with an optimistic value the compiler did not see. Write it as an object ` +
            'literal in the call itself, e.g. mutation.toggleTodo({ id }, { optimistic: { id, done: true } }), so the ' +
            'compiler can select its fields and tell the runtime how to find its objects.',
        );
      }
      if (options?.patch !== undefined && !artifact.patch) {
        throw new Error(
          `tactiql: ${artifact.name} was called with a patch the compiler did not see. Write it as an object literal in the ` +
            "call itself, e.g. mutation.addComment({ issueId, body }, { patch: { __typename: 'Issue', id: issueId, commentCount: n } }), " +
            'so the compiler can check its objects and fields and tell the runtime how to find them.',
        );
      }
      warnScalar(artifact, field, options);
    }
    // Without the artifact's typenames: urql's document cache refetches the queries of
    // every type in `additionalTypenames` on any result, a failed one included. The
    // types in the result's data are enough, and a failure changed nothing.
    // In an app with inserts: a temporary key in the variables is sent as the server's, or said to be of no insert,
    // from the client's first mutation on (see `holdKeys`).
    features.lists?.holdKeys(client);
    const source = because({ reason: 'call', cause: { name: field } }, () => client.mutation(toDocument(artifact), variables, { ...options?.context, tactiqlMutation: true }));
    // The guard compares later reads with what is sent now, not with what the variables hold then.
    const sent = sentVariables(variables);
    /**
     * Its failure: urql's error, or for a response with neither data nor errors (`{ "data":
     * null }`) one that says so. `{ "data": { "field": null } }` is a success.
     */
    const failureOf = (result: OperationResult): CombinedError | undefined =>
      result.error ?? (typeof result.data === 'object' && result.data !== null
        ? undefined
        : new CombinedError({ networkError: new Error(`${artifact.name}: the response has neither data nor errors.`), response: undefined }));
    const pending = optimism.start(client, artifact, {
      optimistic: artifact.optimistic ? literal : undefined,
      patch: artifact.patch ? options?.patch : undefined,
      remove: options?.remove,
      insert: options?.insert as optimism.Request['insert'],
      refetch: options?.refetch,
      // Its result updates only the results asked in the values it is sent with.
      context: contextOf(toDocument(artifact), variables),
    });
    return new Promise((resolve, reject) => {
      // Settled where the result leaves the exchanges, before any refetch it causes is sent.
      source.subscribe((result) => {
        if (result.hasNext) return;
        const failure = failureOf(result);
        if (failure) {
          // Taken back before the call rejects: what shows when it does is the server's.
          pending.fail();
          reject(failure);
          return;
        }
        // What it asks for again (its `refetch` option, the lists it changed) is for this mutation.
        because({ reason: 'mutation', cause: { name: field }, after: tagOf(result.operation)?.id }, () =>
          pending.confirm((result.data as Record<string, unknown>)[field] ?? null, result.data));
        try {
          resolve(guardData(result.data as Record<string, unknown>, artifact, sent)[field]);
        } catch (error) {
          reject(error);
        }
      });
    });
  };
  executor = guardUncompiled(mutate, 'startMutation');
  mutators.set(client, executor);
  return executor;
}

/** The hook of `startSubscription()` for a view library's hooks (bindings.ts). */
function subscriptionHook(hooks: UrqlHooks): SubscriptionExecutor {
  const useLayoutEffect = hooks.useLayoutEffect ?? hooks.useEffect;
  const subscribe: SubscriptionExecutor = (artifact, field, variables = NO_VARIABLES, reducerOrOptions, options) => {
    if (!artifact || field === undefined) notCompiled('startSubscription');
    const reducer = typeof reducerOrOptions === 'function' ? reducerOrOptions : undefined;
    if (!reducer && reducerOrOptions !== undefined) options = reducerOrOptions as SubscriptionOptions | undefined;
    const client = hooks.useClient('startSubscription');
    // The client's values of the config's operation directives (or the call's own): sent, and in the request's key.
    variables = sentWith(client, artifact, variables, callDirectives(options));
    // api.setDirectives(): rendered again, the subscription is started over in the new values.
    const [, setDirectivesHeard] = hooks.useState(() => 0);
    const seen = directivesSeen(client);
    hooks.useEffect(() => onDirectivesChange(client, () => setDirectivesHeard((heard) => heard + 1), seen), [client]);
    const request = createRequest(toDocument(artifact), variables);
    const pause = !!options?.pause;
    const context = options?.context;

    const [site] = hooks.useState<CallSite>(() => ({ open: undefined, field, reducer }));
    site.field = field;
    site.reducer = reducer;
    const refetch = options?.refetch;
    const insert = options?.insert;
    const remove = options?.remove;
    const [state, setState] = hooks.useState<Received>(() => NOTHING_RECEIVED);

    hooks.useEffect(() => {
      if (pause) return () => {};
      const stream: Stream = { client, key: request.key, context, refetch, lists: { insert, remove, overlays: new Map() } };
      site.open = stream;
      let previous: OperationResult | undefined;
      // Logged `mount` (reasons.ts): the component subscribes because it rendered; one the code
      // starts itself (`api.subscription`) is a `call`.
      const subscription = client.executeSubscription(request, context).subscribe((result) => {
        // A stream that was closed can still deliver what was already on its way.
        if (site.open !== stream) return;
        // The stream ended: urql hands out the last event again, which the reducer must not fold twice.
        if (completes(result, previous)) return;
        const answer = eventOf(result, previous);
        previous = result;
        // Its objects patch what is on screen, as a mutation's result does.
        if (!answer.error) {
          because({ reason: 'subscription', cause: { name: artifact.name }, after: tagOf(result.operation)?.id }, () => optimism.event(client, artifact, answer.data, stream.refetch, stream.lists, contextOf(result.operation?.query, result.operation?.variables)));
        }
        setState((current) => {
          if (site.open !== stream) return current;
          const base = current.stream === stream ? current : { stream, received: false };
          if (answer.error) return { ...base, error: answer.error };
          const event = guardData(answer.data as Record<string, unknown>, artifact, variables)[site.field];
          const value = site.reducer ? site.reducer(base.received ? base.value : undefined, event) : event;
          return { stream, received: true, value };
        });
      });
      return () => {
        if (site.open === stream) site.open = undefined;
        subscription.unsubscribe();
      };
    }, [client, request.key, pause, context]);
    // A commit that shows the open stream (the same variables) gives it this render's option.
    useLayoutEffect(() => {
      const open = site.open;
      if (open && open.client === client && open.key === request.key && open.context === context) {
        open.refetch = refetch;
        open.lists.insert = insert;
        open.lists.remove = remove;
      }
      return () => {};
    }, [site, client, request.key, context, refetch, insert, remove]);

    // Until the effect opens the stream for what this render asks for, what was
    // received belongs to another stream (other variables, or before a pause).
    const { stream } = state;
    if (pause || !stream || stream !== site.open) return undefined;
    if (stream.client !== client || stream.key !== request.key || stream.context !== context) return undefined;
    if (state.error) throw state.error;
    return state.received ? state.value : undefined;
  };
  return subscribe;
}

export interface Calls {
  mutationExecutor(client: Client): Mutate;
  subscriptionHook(hooks: UrqlHooks): SubscriptionExecutor;
}

export const calls: Calls = { mutationExecutor, subscriptionHook };
