/**
 * `startQuery(todo)`: the same object again, by its key, in a request of its own. The compiler
 * turns the call into an ordinary query of the component (its root field `node(id:)` or the
 * config's `refetch` field for the type, under `@include(if: $keyed)`) and hands what that
 * returns to `again`, which picks the object out of it:
 *
 * - the object at `path` → it is what the call returns;
 * - `null` there → the server says it is gone (deleted since the parent loaded it): an error for
 *   the nearest boundary, naming the object;
 * - a key of the object that is temporary (`temporaryId()`, an optimistic insert's row) → the server
 *   has no such object yet, so the query sent nothing (`$keyed` is false) and the component waits, as
 *   for a query in flight, until the client's optimistic overlays change: the insert's mutation
 *   settles, with the server's key or taken back. Then it renders again; the parent renders the
 *   object with the server's key, or the row is gone and the component with it.
 *
 * The wait is a read-only subscription to the overlays (`watch` in optimistic.ts: its view's
 * `changed()` runs whenever they change), opened when the component first waits and closed when
 * they change: no timer, and nothing left once the mutation settled.
 */
import type { Client } from '@urql/core';
import { callDirectives, valuesOfData } from './directives.ts';
import { unguarded } from './guard.ts';
import { unpatched, watch, type View } from './optimistic.ts';

/** What `temporaryId()` starts with: never a key the server gives. */
export const TEMPORARY_KEY = 'tactiql:temporary:';

/** Whether a key field's value is one `temporaryId()` made. */
export function isTemporaryKey(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith(TEMPORARY_KEY);
}

/** By client: the promise components with a temporary key wait on, until its overlays change next. */
const waits = new WeakMap<Client, Promise<void>>();
let open = 0;

/** How many waits are open (a subscription each), for tests: none once every mutation settled. */
export function waitingForKeys(): number {
  return open;
}

/** Settles the next time the client's overlays change (an insert's mutation confirmed or taken back). */
function overlaysChange(client: Client): Promise<void> {
  let wait = waits.get(client);
  if (wait) return wait;
  wait = new Promise<void>((resolve) => {
    open++;
    let stop: (() => void) | undefined;
    let done = false;
    const view: View = {
      shown: () => [],
      loading: () => false,
      reexecute: () => false,
      changed() {
        if (done) return;
        done = true;
        open--;
        waits.delete(client);
        stop?.();
        resolve();
      },
    };
    stop = watch(client, view);
  });
  waits.set(client, wait);
  return wait;
}

/** The view library's hooks `again` keeps the object its call site showed last with. */
export interface AgainHooks {
  useState<S>(initial: () => S): readonly [S, unknown];
  useLayoutEffect(effect: () => void): void;
}

const isKeeping = (options: unknown): boolean => typeof options === 'object' && options !== null && !!(options as { keepPrevious?: unknown }).keepPrevious;

/** The compiled form of `startQuery(object, options?)`, with this view library's client. */
export type Again = <T>(
  start: (artifact: unknown, variables: unknown, options?: unknown) => unknown,
  artifact: { readonly name: string },
  variables: unknown,
  path: readonly string[],
  keys: readonly string[],
  source: Readonly<Record<string, unknown>>,
  options?: unknown,
) => T;

/**
 * `again(startQuery, artifact, variables, path, keys, source, options?)`: runs the component's own query
 * (`start`, the bindings' `startQuery`, always: it is a hook, as is reading the client) and returns the
 * object at `path` in what it returns; `keys` are the source's key fields by name.
 */
export function createAgain(useClient: (entry: string) => Client, hooks: AgainHooks): Again {
  return <T>(
    start: (artifact: unknown, variables: unknown, options?: unknown) => unknown,
    artifact: { readonly name: string },
    variables: unknown,
    path: readonly string[],
    keys: readonly string[],
    source: Readonly<Record<string, unknown>>,
    options?: unknown,
  ): T => {
    const client = useClient('startQuery');
    // `keepPrevious` keeps the previous data of the same object only: handed another object, the
    // component waits for it (or shows what the cache has of it), as without the option. One
    // object's data never shows under another (the previous arguments' are another object's).
    const identity = JSON.stringify(keys.map((name) => source[name]));
    const committed = hooks.useState(() => ({ identity }))[0];
    hooks.useLayoutEffect(() => void (committed.identity = identity));
    let kept = isKeeping(options) && committed.identity !== identity ? { ...(options as object), keepPrevious: false } : options;
    // The object is asked again in the values of the operation directives it came in, unless the
    // call names its own: a product a US query returned is read again in the US.
    const values = callDirectives(options) ? undefined : valuesOfData(unpatched(unguarded(source)));
    if (values) kept = { ...(kept as object | undefined), directives: values };
    const root = kept === undefined ? start(artifact, variables) : start(artifact, variables, kept);
    if (keys.some((key) => isTemporaryKey(source[key]))) throw overlaysChange(client);
    let value: unknown = root;
    for (const key of path) {
      if (value === null || value === undefined) break;
      value = (value as Record<string, unknown>)[key];
    }
    if (value === null || value === undefined) {
      const typename = typeof source.__typename === 'string' ? source.__typename : 'The object';
      const key = keys.map((name) => `${name} ${JSON.stringify(source[name])}`).join(', ');
      throw new Error(`tactiql: ${typename} ${key} is not there any more: ${artifact.name} asked for it again by its key and the server answered null.`);
    }
    if (typeof value === 'object' && typeof root === 'object' && root !== null) roots.set(value, root);
    return value as T;
  };
}

/** What `again` returned, to what the bindings' `startQuery` returned for it: `refetch(more)` runs that query. */
const roots = new WeakMap<object, object>();

/**
 * The target `refetch`, `errorsOf` and `isStale` look up: for what `startQuery(todo)` returned
 * (the object, in its operation's data), the data its query returned; anything else as it is.
 */
export function againTarget<T>(target: T): T {
  return (typeof target === 'object' && target !== null ? (roots.get(target) as T | undefined) : undefined) ?? target;
}
