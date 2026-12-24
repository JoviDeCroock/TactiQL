/**
 * Responses in parts and what a server's render sent: the errors a part brought, the first parts a
 * server sent and whose rest is coming, and whether a query may be answered in parts.
 */
import type { Client, Operation, OperationResult } from '@urql/core';
import type { Payload } from '../payloads.ts';
import { type Tagging, tagging, tagRequests } from '../reasons.ts';

/**
 * GraphQL errors a response's parts brought: those after the errors of its first payload
 * (urql adds each part's errors to the result after the ones before). A `<Later>` shows them;
 * the page does not (see parts.ts `pageError`). Kept by the error objects: a cache that
 * hands the result out again hands them out with it.
 */
const partErrors = new WeakSet<object>();
/** How many errors the first payload of a response in parts brought, by tag. */
const firstErrors = new WeakMap<object, number>();

/** Whether a GraphQL error came with a part of a response, after its first payload. */
export function isPartError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && partErrors.has(error);
}

/** A part's error as a server sent it (see hydration.ts): the browser's copy is one too. */
export function markPartError(error: object): void {
  partErrors.add(error);
}

/**
 * The operations of first parts a server sent, as the browser restores them (see hydration.ts):
 * from the network, as the server read them, though no cache of this client had them before.
 */
const restoredParts = new WeakSet<object>();

export function markRestoredPart(operation: Operation): void {
  restoredParts.add(operation);
}

/**
 * The first parts a server sent whose rest is on its way to the client (a later script of the
 * page, a `<Hydrate>`'s rest, see hydration.ts `awaitRest`), by client and key: what a cache holds
 * of them lacks the parts, and nobody need ask the network for them (see parts.ts `partsMissing`).
 */
const restsComing = new WeakMap<object, Set<number>>();

export function markRestComing(client: object, key: number, coming: boolean): void {
  let keys = restsComing.get(client);
  if (!keys) restsComing.set(client, (keys = new Set()));
  if (coming) keys.add(key);
  else keys.delete(key);
}

export const restComing = (client: object, key: number): boolean => !!restsComing.get(client)?.has(key);

/**
 * The operations of every result a server's render sent, as the browser hands it out (see
 * hydration.ts `resultOf`): whole, a first part or its rest. Nothing of this tab went out for it.
 */
const sentByServer = new WeakSet<object>();

export function markSentByServer(operation: Operation): void {
  sentByServer.add(operation);
}

/** Whether a result is one a server's render sent (see `markSentByServer`). */
export const isSentByServer = (result: { operation?: Operation | undefined }): boolean => !!result.operation && sentByServer.has(result.operation);

/** Whether a result is a first part a server sent (see `markRestoredPart`). */
export const isRestoredPart = (result: { operation?: Operation | undefined; hasNext?: boolean }): boolean =>
  !!result.hasNext && !!result.operation && restoredParts.has(result.operation);

export function markPartErrors(state: Tagging, own: object, result: OperationResult): void {
  const errors = result.error?.graphQLErrors ?? [];
  let first = firstErrors.get(own);
  if (first === undefined && result.hasNext && !state.resulted.has(own)) firstErrors.set(own, (first = errors.length));
  if (first !== undefined) for (const error of errors.slice(first)) partErrors.add(error);
}

/** Whether a node of a document has `@defer` anywhere below it. */
function defers(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(defers);
  if (typeof node !== 'object' || node === null) return false;
  const record = node as { kind?: string; name?: { value?: string }; directives?: unknown; selectionSet?: { selections?: unknown } };
  if (record.kind === 'Directive') return record.name?.value === 'defer';
  return defers(record.directives) || defers(record.selectionSet?.selections);
}

/** Whether a document may be answered in parts: it defers a fragment, or it was stripped (persisted: nothing tells). */
const mayDefer = new WeakMap<object, boolean>();
export function inPartsMaybe(document: Operation['query']): boolean {
  let known = mayDefer.get(document);
  if (known === undefined) {
    known = !document.definitions.length || defers(document.definitions);
    mayDefer.set(document, known);
  }
  return known;
}

/** A payload of a response in parts came for an operation: from its fetch, or from a server's render (see `tellPayload`). */
export function told(state: Tagging, operation: Operation, payload: Payload): void {
  if ('data' in payload) state.partsEnded.delete(operation.key);
  if (payload.hasNext === false || payload.ended) state.partsEnded.add(operation.key);
  for (const listener of state.listeners) listener.payload?.(operation, payload);
}

/**
 * A payload of a response a server sent for the operation (`payload.sent`, see hydration.ts):
 * told as its fetch tells one from the network, right before the client hands out its result,
 * so what follows a response in parts (parts.ts, the ledger) reads one record for both.
 */
export function tellPayload(client: Client, operation: Operation, payload: Payload): void {
  tagRequests(client);
  told(tagging.get(client)!, operation, payload);
}

/** Whether a query may be answered in parts (it defers a fragment, or nothing tells: a persisted document). */
export const mayComeInParts = (operation: Operation): boolean => operation.kind === 'query' && inPartsMaybe(operation.query);
