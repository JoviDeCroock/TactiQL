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

/** Wraps a snapshot prop in the guard, as data of the fragment `fragment`; anything else is returned as it is. */
export function guardSnapshot<T>(value: T, fragment: string): T {
  if (process.env.NODE_ENV === 'production' || typeof value !== 'object' || value === null) return value;
  let artifact = fragments.get(fragment);
  if (!artifact) fragments.set(fragment, (artifact = { kind: 'query', name: `${fragment} (props from a server component)`, id: fragment }));
  return guardData(value, artifact);
}
