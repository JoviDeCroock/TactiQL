import {
  createRequest,
  type AnyVariables,
  type Client,
  type CombinedError,
  type DocumentInput,
  type Operation,
  type OperationContext,
  type OperationResult,
} from '@urql/core';
import {
  notCompiled,
  toDocument,
  withTypenames,
  type MutationOptions,
  type OperationArtifact,
  type SubscriptionOptions,
} from './index.ts';
import { guardData } from './guard.ts';

/**
 * The hooks a view library's urql binding provides. `urql` (React) and `@urql/preact`
 * share this shape, so one implementation serves both.
 */
export interface UrqlHooks {
  useQuery(args: {
    query: DocumentInput;
    variables?: AnyVariables;
    context?: Partial<OperationContext>;
  }): readonly [
    { data?: unknown; error?: CombinedError | undefined; operation?: Operation | undefined },
    ...unknown[],
  ];
  useClient(): Client;
  useSubscription(
    args: {
      query: DocumentInput;
      variables?: AnyVariables;
      pause?: boolean;
      context?: Partial<OperationContext>;
    },
    handler?: (previous: any, data: any) => any,
  ): readonly [
    { data?: unknown; error?: CombinedError | undefined; operation?: Operation | undefined },
    ...unknown[],
  ];
}

/**
 * What compiled code calls in place of `mutation.field(args, options)`:
 * `mutation(artifact, "field", variables, options)`.
 */
export type MutationExecutor = (
  artifact?: OperationArtifact,
  field?: string,
  variables?: Record<string, unknown>,
  options?: MutationOptions,
) => Promise<unknown>;

type Reducer = (previous: unknown, event: unknown) => unknown;

/**
 * What compiled code calls in place of `subscription.field(args, reducer?, options?)`:
 * `subscription(artifact, "field", variables, reducer?, options?)`.
 */
export type SubscriptionExecutor = (
  artifact?: OperationArtifact,
  field?: string,
  variables?: Record<string, unknown>,
  reducerOrOptions?: Reducer | SubscriptionOptions,
  options?: SubscriptionOptions,
) => unknown;

export interface Bindings {
  /**
   * The runtime behind the generated `startQuery`. Source code calls it without
   * arguments; the compiler passes in the operation and its variables. It suspends
   * until the data is there, so the result reads like plain data.
   */
  startQuery(artifact?: OperationArtifact, variables?: Record<string, unknown>): unknown;
  /** The runtime behind the generated `startMutation`: a stable executor per client. */
  startMutation(): MutationExecutor;
  /** The runtime behind the generated `startSubscription`. */
  startSubscription(): SubscriptionExecutor;
}

const SUSPENSE = { suspense: true };
/** A request started because the hook had no result for the current variables. */
interface Awaited {
  promise: Promise<void>;
  result: OperationResult | undefined;
}

/** One context per artifact: urql restarts a query whose context object changes. */
const queryContexts = new WeakMap<OperationArtifact, Partial<OperationContext>>();

function queryContext(artifact: OperationArtifact): Partial<OperationContext> {
  let context = queryContexts.get(artifact);
  if (!context) queryContexts.set(artifact, (context = withTypenames(artifact, SUSPENSE)!));
  return context;
}
const NO_VARIABLES: Record<string, unknown> = Object.freeze({}) as Record<string, unknown>;

/** Properties tools probe functions for; they are not uncompiled field calls. */
const PROBES = new Set(['then', 'toJSON', 'asymmetricMatch', 'nodeType']);

/**
 * Executors are plain functions after compilation. Uncompiled code calls fields on
 * them instead (`mutation.addTodo(...)`), which would fail with an unhelpful
 * "not a function"; this explains what went wrong.
 */
function guardUncompiled<T extends object>(executor: T, entry: string): T {
  return new Proxy(executor, {
    get(target, property, receiver) {
      if (typeof property === 'string' && !(property in target) && !PROBES.has(property)) notCompiled(entry);
      return Reflect.get(target, property, receiver);
    },
  });
}

/** A reducer's state, tagged with the request it was folded from. */
interface Folded {
  key: number;
  value: unknown;
}

export function createBindings(hooks: UrqlHooks): Bindings {
  const mutationExecutors = new WeakMap<Client, MutationExecutor>();
  const awaited = new WeakMap<Client, Map<number, Awaited>>();

  /**
   * The data for exactly this request, when the binding's own hook is still holding on
   * to the result of earlier variables. Suspends (throws a promise) until it is there.
   */
  const current = (
    client: Client,
    query: DocumentInput,
    variables: Record<string, unknown>,
    key: number,
    context: Partial<OperationContext>,
  ): unknown => {
    // After the first fetch the cache usually has it; reading it does not hit the network.
    const cached = client.readQuery(query, variables, { ...context, requestPolicy: 'cache-only' });
    if (cached && cached.data != null && !cached.error) return cached.data;

    let requests = awaited.get(client);
    if (!requests) awaited.set(client, (requests = new Map()));
    let entry = requests.get(key);
    if (!entry) {
      const started: Awaited = { result: undefined, promise: undefined! };
      started.promise = client
        .query(query, variables, context)
        .toPromise()
        .then((result) => void (started.result = result));
      requests.set(key, (entry = started));
    }
    if (!entry.result) throw entry.promise;
    // Hand the result over once: from the next render on the hook has caught up.
    requests.delete(key);
    if (entry.result.error && entry.result.data == null) throw entry.result.error;
    return entry.result.data;
  };

  const subscribe: SubscriptionExecutor = (artifact, field, variables = NO_VARIABLES, reducerOrOptions, options) => {
    if (!artifact || field === undefined) notCompiled('startSubscription');
    const reducer = typeof reducerOrOptions === 'function' ? reducerOrOptions : undefined;
    if (!reducer) options = reducerOrOptions as SubscriptionOptions | undefined;
    const query = toDocument(artifact);
    // urql keeps the last result when the variables change; the request key tells
    // which variables a result (and a folded value) belongs to.
    const { key } = createRequest(query, variables);
    const [result] = hooks.useSubscription(
      { query, variables, pause: options?.pause, context: options?.context },
      reducer &&
        ((previous: Folded | null | undefined, data: Record<string, unknown>): Folded => ({
          key,
          value: reducer(previous?.key === key ? previous.value : undefined, guardData(data, artifact)[field]),
        })),
    );

    const folded = result.data as Folded | null | undefined;
    if (result.operation?.key !== key) {
      // An event of the previous subscription that arrived after this render was
      // folded under the new key; make sure the next event starts over.
      if (reducer && folded && folded.key === key) folded.key = NaN;
      return undefined;
    }
    if (result.error) throw result.error;
    if (result.data == null) return undefined;
    if (reducer) return folded!.key === key ? folded!.value : undefined;
    return guardData(result.data as Record<string, unknown>, artifact)[field];
  };
  const subscriptionExecutor = guardUncompiled(subscribe, 'startSubscription');

  return {
    startQuery(artifact, variables = NO_VARIABLES) {
      if (!artifact) notCompiled();
      const client = hooks.useClient();
      const query = toDocument(artifact);
      const context = queryContext(artifact);
      const { key } = createRequest(query, variables);
      const [result] = hooks.useQuery({ query, variables, context });
      // A binding can hand back the previous result while new variables load. Its shape
      // belongs to those earlier variables (an @include may have been off), so the reads
      // this render makes could be missing from it: wait for the right result instead.
      if (result.operation?.key !== key) return guardData(current(client, query, variables, key, context), artifact);
      if (result.error && !result.data) throw result.error;
      return guardData(result.data, artifact);
    },

    startMutation() {
      const client = hooks.useClient();
      let executor = mutationExecutors.get(client);
      if (!executor) {
        const mutate: MutationExecutor = (artifact, field, variables = NO_VARIABLES, options) => {
          if (!artifact || field === undefined) notCompiled('startMutation');
          return client
            .mutation(toDocument(artifact), variables, withTypenames(artifact, options?.context))
            .toPromise()
            .then((result) => {
              if (result.error) throw result.error;
              return guardData(result.data as Record<string, unknown>, artifact)[field];
            });
        };
        executor = guardUncompiled(mutate, 'startMutation');
        mutationExecutors.set(client, executor);
      }
      return executor;
    },

    startSubscription() {
      return subscriptionExecutor;
    },
  };
}
