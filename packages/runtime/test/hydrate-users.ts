/** What the `<Hydrate>` tests of two clients share: queries of one user, and a payload as the server sends it. */
import { createRequest } from '@urql/core';
import type { CompiledDefinition } from '../src/client.ts';
import type { HydrationPayload, SentResult } from '../src/hydration.ts';
import { toDocument } from '../src/index.ts';

export const definition = (name: string, field: string): CompiledDefinition => ({
  arity: 0,
  artifact: {
    kind: 'query',
    name,
    id: name,
    document: `query ${name} { ${field} { __typename id name } }`,
    typenames: ['User'],
  },
  variables: () => [{}, undefined],
  read: (data) => (data as Record<string, { name: string }>)[field]!.name,
});
export const keyOf = (def: CompiledDefinition) => String(createRequest(toDocument(def.artifact), {}).key);
export const user = (name: string) => ({ __typename: 'User', id: name, name });

export type Request = { id: string; startedAt: number };
export function payload(
  config: { url: string },
  results: Record<string, unknown>,
  request?: Request,
  session?: string,
): HydrationPayload {
  const sentAt = Date.now();
  const sentResults: Record<string, SentResult> = {};
  for (const [key, data] of Object.entries(results)) sentResults[key] = { data: JSON.stringify(data), at: sentAt };
  return { results: sentResults, sentAt, config, ...(request ? { request } : {}), ...(session ? { session } : {}) };
}
