/**
 * Data a server component passed to a client component crossed React's Flight protocol as
 * plain JSON: the development guard's proxy was serialized as the fields it wraps. In
 * development builds the compiler wraps such props again where the client component
 * receives them, so a read of a field its fragment does not select throws the guard's
 * error there too, instead of being `undefined`.
 */
import { guardData } from './guard.ts';
import type { OperationArtifact } from './index.ts';

declare const process: { env: { NODE_ENV?: string } };

const fragments = new Map<string, OperationArtifact>();

/** The guarded promise of each promise prop, by fragment: React's `use()` tracks a promise by its identity. */
const promises = new WeakMap<object, Map<string, PromiseLike<unknown>>>();

/** React's marks on a promise it has seen settle (`use()` reads them instead of suspending again). */
interface Tracked extends PromiseLike<unknown> {
  status?: 'pending' | 'fulfilled' | 'rejected';
  value?: unknown;
  reason?: unknown;
}

/**
 * A promise a server component started and did not await (read with `use()`): the value it
 * resolves to is wrapped. Flight hands the client a thenable whose `then` returns nothing,
 * so the guarded one is a promise of its own; if React already saw the thenable resolve,
 * the guarded one carries the same marks, so `use()` reads it without suspending.
 */
function guardPromise(value: Tracked, fragment: string): PromiseLike<unknown> {
  let byFragment = promises.get(value);
  if (!byFragment) promises.set(value, (byFragment = new Map()));
  let guarded = byFragment.get(fragment) as Tracked | undefined;
  if (guarded) return guarded;
  guarded = new Promise((resolve, reject) => value.then(resolve, reject)).then((data) => guardSnapshot(data, fragment)) as Tracked;
  if (value.status === 'fulfilled') Object.assign(guarded, { status: 'fulfilled', value: guardSnapshot(value.value, fragment) });
  else if (value.status === 'rejected') Object.assign(guarded, { status: 'rejected', reason: value.reason });
  byFragment.set(fragment, guarded);
  return guarded;
}

/** Wraps a snapshot prop in the guard, as data of the fragment `fragment`; anything else is returned as it is. */
export function guardSnapshot<T>(value: T, fragment: string): T {
  if (process.env.NODE_ENV === 'production' || typeof value !== 'object' || value === null) return value;
  if (typeof (value as Partial<Tracked>).then === 'function') return guardPromise(value as unknown as Tracked, fragment) as T;
  let artifact = fragments.get(fragment);
  if (!artifact) fragments.set(fragment, (artifact = { kind: 'query', name: `${fragment} (props from a server component)`, id: fragment }));
  return guardData(value, artifact);
}
