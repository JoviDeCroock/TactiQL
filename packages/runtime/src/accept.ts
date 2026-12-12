/**
 * `api.accept(result)`: a mutation that ran somewhere else (a server action) hands its
 * result to this client, which patches what is on screen as if it had sent it.
 */
import type { Client } from '@urql/core';
import type { OperationArtifact } from './index.ts';
import * as optimism from './optimistic.ts';
import { unguarded } from './guard.ts';
import { changedHere } from './hydration.ts';

/** The options of `api.accept()`. */
export interface AcceptOptions<Typename extends string = string> {
  /** The object types whose queries refetch, as a mutation's `refetch` option names them. By default nothing refetches. */
  refetch?: readonly Typename[];
  /** The fields that identify an object: the `keyFields` of the config, `['id']` by default. */
  keyFields?: readonly string[];
  /** A type's own key fields, or `null` for a type without: the `keys` of the config, `{ Repository: ['nameWithOwner'] }`. */
  keys?: Readonly<Record<string, readonly string[] | null>>;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The objects with key fields in a result, by typename: what a compiled mutation lists
 * as its `entities`, found from the data itself (it went through a server action, the
 * operation stayed on the server). Each patches the fields it has.
 */
function entitiesOf(value: unknown, keyFields: readonly string[], byType: AcceptOptions['keys'] = {}): NonNullable<OperationArtifact['entities']> {
  const entities: Record<string, { keys: readonly string[]; fields: Set<string> }> = {};
  const visit = (data: unknown) => {
    if (Array.isArray(data)) return data.forEach(visit);
    if (!isObject(data)) return;
    const typename = data.__typename;
    const keys = typeof typename === 'string' && Object.hasOwn(byType, typename) ? byType[typename] : keyFields;
    if (typeof typename === 'string' && keys && keys.every((key) => data[key] !== undefined && data[key] !== null)) {
      const entity = (entities[typename] ??= { keys, fields: new Set() });
      for (const name of Object.keys(data)) if (name !== '__typename' && !keys.includes(name)) entity.fields.add(name);
    }
    Object.values(data).forEach(visit);
  };
  visit(value);
  return Object.fromEntries(Object.entries(entities).map(([typename, entity]) => [typename, { keys: entity.keys, fields: [...entity.fields] }]));
}

/**
 * Applies a mutation result this client did not send: its objects with key fields patch
 * every mounted query and feed that shows them, and the queries of `refetch` types
 * refetch. The result is what the mutation call resolved to (a server action returns it).
 */
export function accept(client: Client, value: unknown, options: AcceptOptions = {}): void {
  const data = unguarded(value);
  const entities = entitiesOf(data, options.keyFields ?? ['id'], options.keys);
  const artifact: OperationArtifact = { kind: 'mutation', name: 'accept', id: 'accept', entities };
  // What a server sent before this is older: a <Hydrate> rendered later does not put it back.
  changedHere(client);
  optimism.event(client, artifact, { accepted: data }, options.refetch);
}
