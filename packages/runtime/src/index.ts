import { gql, type AnyVariables, type Client, type DocumentInput, type OperationContext } from '@urql/core';

/**
 * What the compiler passes to the runtime for every operation: the document a
 * `startQuery()` call or executor call site needs, including every fragment it spreads.
 */
export interface OperationArtifact {
  kind: 'query' | 'mutation' | 'subscription';
  name: string;
  /** SHA-256 of the document: the persisted operation id. */
  id: string;
  /** The GraphQL document. Absent when documents are stripped for persisted operations. */
  document?: string;
}

const documents = new WeakMap<OperationArtifact, DocumentInput>();

/**
 * Turns an artifact into a document urql understands. The persisted id rides along as
 * `documentId`; when the text was stripped at build time, the id is all that is sent.
 */
export function toDocument<Data = unknown, Variables extends AnyVariables = AnyVariables>(
  artifact: OperationArtifact,
): DocumentInput<Data, Variables> {
  let document = documents.get(artifact);
  if (!document) {
    document = artifact.document
      ? Object.assign(gql(artifact.document), { documentId: artifact.id })
      : ({ kind: 'Document', definitions: [], documentId: artifact.id } as unknown as DocumentInput);
    documents.set(artifact, document);
  }
  return document as DocumentInput<Data, Variables>;
}

/** Options of a compiled mutation call: the last argument of `mutation.field(...)`. */
export interface MutationOptions {
  context?: Partial<OperationContext>;
}

/** Options of a compiled subscription call: the last argument of `subscription.field(...)`. */
export interface SubscriptionOptions {
  /**
   * Do not subscribe (or stop) while true. The call returns `undefined` while paused;
   * resuming opens a new stream, which starts over like any other.
   */
  pause?: boolean;
  /** Keep this object stable between renders: a new one restarts the subscription. */
  context?: Partial<OperationContext>;
}

export function notCompiled(entry = 'startQuery'): never {
  throw new Error(
    `nogql: ${entry}() reached the runtime without being compiled. ` +
      'Make sure the nogql compiler runs on this file (for example through @nogql/vite-plugin).',
  );
}

/** Runs a compiled operation outside of a component, for preloading or scripts. */
export async function fetchQuery<Data = unknown>(
  client: Client,
  artifact: OperationArtifact,
  variables?: Record<string, unknown>,
  context?: Partial<OperationContext>,
): Promise<Data> {
  const result = await client.query(toDocument<Data>(artifact), variables ?? {}, context).toPromise();
  if (result.error) throw result.error;
  return result.data as Data;
}

/**
 * `generateHash` for `@urql/exchange-persisted`: sends the compiler's id for each
 * operation while keeping the document text available to client-side caches.
 */
export function persistedHash(_query: string, document: { documentId?: string }): Promise<string> {
  if (!document.documentId) throw new Error('nogql: this document was not produced by the nogql compiler.');
  return Promise.resolve(document.documentId);
}
