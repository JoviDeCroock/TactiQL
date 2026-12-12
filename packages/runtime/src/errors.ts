/**
 * Errors of query results as tactiql hands them out: by field names, the way the code
 * reads them, rather than by the response keys (aliases) the compiler generated.
 */
import { CombinedError, type DocumentInput } from '@urql/core';
import type { OperationArtifact, QueryErrorEntry } from './index.ts';
import type { RequestReason } from './reasons.ts';

interface SelectionNode {
  kind: string;
  name?: { value: string };
  alias?: { value: string };
  selectionSet?: { selections: readonly SelectionNode[] };
}

interface DocumentNode {
  definitions: readonly { kind: string; name?: { value: string }; selectionSet?: { selections: readonly SelectionNode[] } }[];
}

/**
 * The field a response key stands for, among the selections of one level (inline
 * fragments and fragment spreads included), and the selections below it.
 */
function fieldOf(
  document: DocumentNode,
  selections: readonly SelectionNode[],
  key: string,
  seen: Set<string> = new Set(),
): SelectionNode | undefined {
  for (const selection of selections) {
    if (selection.kind === 'Field') {
      if ((selection.alias?.value ?? selection.name?.value) === key) return selection;
    } else if (selection.kind === 'InlineFragment') {
      const found = fieldOf(document, selection.selectionSet?.selections ?? [], key, seen);
      if (found) return found;
    } else if (selection.kind === 'FragmentSpread' && selection.name && !seen.has(selection.name.value)) {
      seen.add(selection.name.value);
      const fragment = document.definitions.find((definition) => definition.kind === 'FragmentDefinition' && definition.name?.value === selection.name!.value);
      const found = fragment && fieldOf(document, fragment.selectionSet?.selections ?? [], key, seen);
      if (found) return found;
    }
  }
  return undefined;
}

/** A response path as field names; list indexes stay. Without a document, the compiler's `_hash` suffix is dropped. */
export function fieldPath(document: DocumentInput | undefined, path: readonly (string | number)[]): (string | number)[] {
  const ast = document as unknown as DocumentNode | undefined;
  let selections = ast?.definitions?.find((definition) => definition.kind === 'OperationDefinition')?.selectionSet?.selections;
  return path.map((step) => {
    if (typeof step === 'number') return step;
    const field = selections && ast ? fieldOf(ast, selections, step) : undefined;
    selections = field?.selectionSet?.selections;
    return field?.name?.value ?? step.replace(/_[0-9a-f]{8}$/, '');
  });
}

/** The GraphQL errors of a result, by field names. */
export function errorEntries(document: DocumentInput | undefined, error: CombinedError | undefined): readonly QueryErrorEntry[] {
  if (!error?.graphQLErrors.length) return NO_ERRORS;
  return Object.freeze(
    error.graphQLErrors.map((entry) =>
      Object.freeze({
        message: entry.message,
        path: entry.path ? Object.freeze(fieldPath(document, entry.path)) : undefined,
        extensions: entry.extensions && Object.keys(entry.extensions).length ? entry.extensions : undefined,
      }),
    ),
  );
}

export const NO_ERRORS: readonly QueryErrorEntry[] = Object.freeze([]);

/**
 * What a query that failed throws (a first load, to the error boundary) and what
 * `refetch` rejects with: urql's `CombinedError`, with a message that names the
 * operation and the field that failed, and the errors by field names in `errors`.
 */
export class QueryError extends CombinedError {
  /** The operation that failed, e.g. `IssuePageQuery`. */
  readonly operation: string;
  readonly errors: readonly QueryErrorEntry[];

  constructor(artifact: OperationArtifact, document: DocumentInput | undefined, error: CombinedError) {
    super({ graphQLErrors: [...error.graphQLErrors], networkError: error.networkError, response: error.response });
    this.name = 'QueryError';
    this.operation = artifact.name;
    this.errors = errorEntries(document, error);
    const first = this.errors[0];
    if (first) {
      const at = first.path?.length ? ` at ${first.path.join('.')}` : '';
      const more = this.errors.length > 1 ? ` (and ${this.errors.length - 1} more error${this.errors.length > 2 ? 's' : ''})` : '';
      this.message = `${artifact.name} failed${at}: ${first.message}${more}`;
    } else {
      this.message = `${artifact.name} failed: ${error.networkError?.message ?? error.message}`;
    }
  }
}

const wrapped = new WeakMap<CombinedError, QueryError>();

/** The `QueryError` for a result's error: the same one each time, so a boundary sees one error. */
export function queryError(artifact: OperationArtifact, document: DocumentInput | undefined, error: CombinedError): QueryError {
  if (error instanceof QueryError) return error;
  let known = wrapped.get(error);
  if (!known) wrapped.set(error, (known = new QueryError(artifact, document, error)));
  return known;
}

/**
 * What a feed was doing when a request of its failed: the reason the request was sent with,
 * as the request log names it (`page` for `loadMore()`, `refetch` for `refetch(feed)`,
 * `consistency`, `mutation`, `cache` or `stale` for a page the feed or the cache asked
 * again), and `poll` for `pollInterval`'s refresh (its reason is `refetch`, its cause `poll`).
 */
export type FeedFailure = RequestReason | 'poll';

/**
 * `feed.error`: the `QueryError` of the request that failed, and what the feed was doing
 * (`during`), which `feed.retry()` does again.
 */
export class FeedError extends QueryError {
  readonly during: FeedFailure;

  constructor(artifact: OperationArtifact, document: DocumentInput | undefined, error: CombinedError, during: FeedFailure) {
    super(artifact, document, error);
    this.name = 'FeedError';
    this.during = during;
  }
}

const feedErrors = new WeakMap<CombinedError, Map<FeedFailure, FeedError>>();

/** The `FeedError` for a failure during something: the same one each time, so a render sees one error. */
export function feedError(artifact: OperationArtifact, document: DocumentInput | undefined, error: CombinedError, during: FeedFailure): FeedError {
  if (error instanceof FeedError && error.during === during) return error;
  let known = feedErrors.get(error);
  if (!known) feedErrors.set(error, (known = new Map()));
  let made = known.get(during);
  if (!made) known.set(during, (made = new FeedError(artifact, document, error, during)));
  return made;
}
