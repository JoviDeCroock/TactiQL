/**
 * `startQuery(todo)`: the same object again, by its key, in a request of its own. The compiler
 * turns the call into an ordinary query of the component (`startQuery(artifact, { id: todo.id })`,
 * its root field `node(id:)` or the config's `refetch` field for the type) and hands what that
 * returns to `again`, which picks the object out of it:
 *
 * - the object at `path` → it is what the call returns;
 * - `null` there → the server says it is gone (deleted since the parent loaded it): an error for
 *   the nearest error boundary, naming the object;
 * - a key of the object that is temporary (`temporaryId()`, an optimistic insert's row) → the server
 *   has no such object yet, so the query sent nothing (its root field is under `@include` of a
 *   variable that says the key is real) and the component waits, as for a query in flight, until
 *   the parent renders the object with the key the server gave it.
 */

/** What `temporaryId()` starts with: never a key the server gives. */
export const TEMPORARY_KEY = 'nogql:temporary:';

/** Whether a key field's value is one `temporaryId()` made. */
export function isTemporaryKey(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith(TEMPORARY_KEY);
}

/** How long a component waiting for a real key waits before rendering again to look. */
const RECHECK = 100;

/** Thrown while the key is temporary: the renderer shows the boundary's pending and renders again after it. */
function waitForKey(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, RECHECK));
}

/**
 * `startQuery(source, options)` as compiled: `again(startQuery, artifact, variables, path, keys, operation, source, options)`.
 * Runs the component's own query (`start`, the bindings' `startQuery`, always: it is a hook) and returns the
 * object at `path` in what it returns; `keys` are the source's key fields by name.
 */
export function again<T>(
  start: (artifact: unknown, variables: unknown, options?: unknown) => unknown,
  artifact: { readonly name: string },
  variables: unknown,
  path: readonly string[],
  keys: readonly string[],
  source: Readonly<Record<string, unknown>>,
  options?: unknown,
): T {
  const root = options === undefined ? start(artifact, variables) : start(artifact, variables, options);
  if (keys.some((key) => isTemporaryKey(source[key]))) throw waitForKey();
  let value: unknown = root;
  for (const key of path) {
    if (value === null || value === undefined) break;
    value = (value as Record<string, unknown>)[key];
  }
  if (value === null || value === undefined) {
    const typename = typeof source.__typename === 'string' ? source.__typename : 'The object';
    const key = keys.map((name) => `${name} ${JSON.stringify(source[name])}`).join(', ');
    throw new Error(`nogql: ${typename} ${key} is not there any more: ${artifact.name} asked for it again by its key and the server answered null.`);
  }
  return value as T;
}
