import {
  createRequest,
  type AnyVariables,
  type Client,
  type CombinedError,
  type DocumentInput,
  type OperationContext,
} from '@urql/core';
import {
  notCompiled,
  toDocument,
  type MutationOptions,
  type OperationArtifact,
  type SubscriptionOptions,
} from './index.ts';

/**
 * The hooks a view library and its urql binding provide. React with `urql` and Preact
 * with `@urql/preact` share this shape, so one implementation serves both.
 */
export interface UrqlHooks {
  useQuery(args: {
    query: DocumentInput;
    variables?: AnyVariables;
    context?: Partial<OperationContext>;
  }): readonly [{ data?: unknown; error?: CombinedError | undefined }, ...unknown[]];
  useClient(): Client;
  useState<S>(initial: () => S): readonly [S, (update: (previous: S) => S) => void];
  useEffect(effect: () => () => void, deps: readonly unknown[]): void;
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

/**
 * One subscription stream, from when it is opened until it is closed. Events and a
 * reducer's state belong to the stream, not to its variables: going back to
 * variables used before opens a new stream that starts from nothing.
 */
interface Stream {
  client: Client;
  key: number;
  context: Partial<OperationContext> | undefined;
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

export function createBindings(hooks: UrqlHooks): Bindings {
  const mutationExecutors = new WeakMap<Client, MutationExecutor>();

  const subscribe: SubscriptionExecutor = (artifact, field, variables = NO_VARIABLES, reducerOrOptions, options) => {
    if (!artifact || field === undefined) notCompiled('startSubscription');
    const reducer = typeof reducerOrOptions === 'function' ? reducerOrOptions : undefined;
    if (!reducer) options = reducerOrOptions as SubscriptionOptions | undefined;
    const client = hooks.useClient();
    const request = createRequest(toDocument(artifact), variables);
    const pause = !!options?.pause;
    const context = options?.context;

    const [site] = hooks.useState<CallSite>(() => ({ open: undefined, field, reducer }));
    site.field = field;
    site.reducer = reducer;
    const [state, setState] = hooks.useState<Received>(() => NOTHING_RECEIVED);

    hooks.useEffect(() => {
      if (pause) return () => {};
      const stream: Stream = { client, key: request.key, context };
      site.open = stream;
      const subscription = client.executeSubscription(request, context).subscribe((result) => {
        // A stream that was closed can still deliver what was already on its way.
        if (site.open !== stream) return;
        setState((current) => {
          if (site.open !== stream) return current;
          const base = current.stream === stream ? current : { stream, received: false };
          if (result.error) return { ...base, error: result.error };
          if (result.data == null) return base;
          const event = (result.data as Record<string, unknown>)[site.field];
          const value = site.reducer ? site.reducer(base.received ? base.value : undefined, event) : event;
          return { stream, received: true, value };
        });
      });
      return () => {
        if (site.open === stream) site.open = undefined;
        subscription.unsubscribe();
      };
    }, [client, request.key, pause, context]);

    // Until the effect opens the stream for what this render asks for, what was
    // received belongs to another stream (other variables, or before a pause).
    const { stream } = state;
    if (pause || !stream || stream !== site.open) return undefined;
    if (stream.client !== client || stream.key !== request.key || stream.context !== context) return undefined;
    if (state.error) throw state.error;
    return state.received ? state.value : undefined;
  };
  const subscriptionExecutor = guardUncompiled(subscribe, 'startSubscription');

  return {
    startQuery(artifact, variables) {
      if (!artifact) notCompiled();
      const [result] = hooks.useQuery({ query: toDocument(artifact), variables, context: SUSPENSE });
      if (result.error && !result.data) throw result.error;
      return result.data;
    },

    startMutation() {
      const client = hooks.useClient();
      let executor = mutationExecutors.get(client);
      if (!executor) {
        const mutate: MutationExecutor = (artifact, field, variables = NO_VARIABLES, options) => {
          if (!artifact || field === undefined) notCompiled('startMutation');
          return client
            .mutation(toDocument(artifact), variables, options?.context)
            .toPromise()
            .then((result) => {
              if (result.error) throw result.error;
              return (result.data as Record<string, unknown>)[field];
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
