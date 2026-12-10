/**
 * `<Later>`: one response delivered in parts (`@defer`).
 *
 * An operation with parts (`artifact.parts`, one per deferred fragment spread) is answered
 * by a first payload with `hasNext: true` and the fields outside the parts, then a payload
 * per part, until `hasNext: false`. urql merges each part into new objects along its path.
 *
 * A call site that hands out a result of such an operation places the objects each part
 * arrives on (`place`): the objects reached by the part's path in the data handed out. A
 * `<Later>` element is compiled with the objects its children are passed (`$parts`: `of`,
 * `path`) and the fields only the part brings (`has`); `laterStatus` tells it whether those
 * are in, still on their way (the request of that data is), or not coming (the response
 * ended without them, or with errors under that object).
 */
import { CombinedError, type Client, type Operation, type OperationResult } from '@urql/core';
import { Kind, type DocumentNode, type GraphQLError, type SelectionSetNode } from 'graphql';
import { pipe, subscribe } from 'wonka';
import { queryError } from './errors.ts';
import { notePartKeys, unguarded } from './guard.ts';
import { toDocument, type OperationArtifact } from './index.ts';
import { isPartError, listen } from './reasons.ts';

/** One part of an operation, as the compiler describes it (`artifact.parts`). */
export interface OperationPart {
  /** The `@defer(label:)` of the spread. */
  label: string;
  /** The fragment deferred. */
  fragment: string;
  /** Response keys from the root to the object the fragment is spread on; `"*"` for every item of a list. */
  path: readonly string[];
}

/** One entry of the `$parts` prop the compiler gives a `<Later>` element. */
export interface LaterPart {
  label: string;
  /** The value the site's objects are reached from, in the parent's render. */
  of: unknown;
  /** From `of` to the objects: response keys, `"*"` for every item of a list. */
  path?: readonly string[];
  /**
   * What the part brings on each object: paths of response keys from the object to each leaf
   * the part selects (`"*"` for every item of a list). All there means it arrived there. `[]`:
   * nothing tells, it is in once the response is complete.
   */
  has: readonly (readonly string[])[];
}

/** Where an object a part arrives on is: its request, and its path in the response. */
interface Place {
  client: Client;
  key: number;
  artifact: OperationArtifact;
  label: string;
  path: readonly (string | number)[];
  /** Asks the request again (`network-only`), as `refetch` does: a `<Later>` retrying. */
  retry: () => void;
  /** The call site shows partial data (`partial: true`): a nullable field of a part that failed is null there, not a failure. */
  partial: boolean;
}

const places_ = new WeakMap<object, Place[]>();

/**
 * Each request with parts, by client and key: its latest result (its errors say which parts
 * failed), and whether its response may still bring parts: urql holds it open (someone
 * reads it) and that result has `hasNext`, or it was asked again and no result came yet.
 */
interface Response {
  result: OperationResult | undefined;
  open: boolean;
}
const responses = new WeakMap<Client, Map<number, Response>>();

function follow(client: Client): Map<number, Response> {
  let byKey = responses.get(client);
  if (!byKey) {
    responses.set(client, (byKey = new Map()));
    const known = byKey;
    listen(client, {
      result: (result) => {
        const response = result.operation.kind === 'query' && !result.stale ? known.get(result.operation.key) : undefined;
        if (!response) return;
        response.result = result;
        response.open = true;
      },
    });
    // urql lets go of a request when its last reader leaves: no part of it comes after that.
    pipe(client.operations$, subscribe((operation: Operation) => {
      const response = operation.kind === 'teardown' ? known.get(operation.key) : undefined;
      if (response) response.open = false;
    }));
  }
  return byKey;
}

/** Whether a part of this request may still come. */
const coming = (response: Response | undefined) => !!response?.open && (!response.result || !!response.result.hasNext);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** Each object reached by `path` from `value` (every item of a list at `"*"`, nulls skipped), with its path. */
function walk(value: unknown, path: readonly string[], at: readonly (string | number)[], visit: (object: Record<string, unknown>, at: readonly (string | number)[]) => void): void {
  const own = unguarded(value);
  if (!isObject(own)) return;
  if (!path.length) {
    if (!Array.isArray(own)) visit(own, at);
    return;
  }
  const [step, ...rest] = path;
  if (step === '*') {
    if (Array.isArray(own)) own.forEach((item, index) => walk(item, rest, [...at, index], visit));
    return;
  }
  if (Array.isArray(own)) return;
  walk(own[step!], rest, [...at, step!], visit);
}

/**
 * Whether `path` is there from `value`: a missing key is not; `null` or an empty list on the way
 * is (nothing below it to wait for); `"*"` is every item. Read with `in`, never by reading a
 * missing key (the development guard's proxies throw on that).
 */
function there(value: unknown, path: readonly string[]): boolean {
  const own = unguarded(value);
  if (!path.length || !isObject(own)) return true;
  const [step, ...rest] = path;
  if (step === '*') return !Array.isArray(own) || own.every((item) => there(item, rest));
  if (Array.isArray(own)) return own.every((item) => there(item, path));
  return step! in own && there(own[step!], rest);
}

/** Whether every path of `has` is there on the object. */
const arrived = (object: Record<string, unknown>, has: readonly (readonly string[])[]) => has.every((path) => there(object, path));

/** The response keys of the object the paths of `has` start with. */
const firstKeys = (has: readonly (readonly string[])[]) => [...new Set(has.map((path) => path[0]!))];

/**
 * A call site hands out `data` of an operation with parts: the objects each part arrives on
 * are placed, with the request (by client and key) and how to ask it again. `result` is the
 * result the data came from, when it is complete: what its errors say about the parts.
 */
export function place(client: Client, key: number, artifact: OperationArtifact, data: unknown, retry: () => void, partial: boolean, result?: OperationResult): void {
  const parts = artifact.parts;
  if (!parts?.length) return;
  const known = follow(client);
  // From then on the client's results keep it current (see `follow`).
  if (!known.has(key)) known.set(key, { result: result && !result.stale ? result : undefined, open: !!result?.hasNext });
  for (const part of parts) {
    walk(data, part.path, [], (object, at) => {
      const list = places_.get(object) ?? [];
      const known = list.find((place) => place.client === client && place.key === key && place.label === part.label);
      if (known) {
        known.path = at;
        known.retry = retry;
        known.partial = partial;
        return;
      }
      list.push({ client, key, artifact, label: part.label, path: at, retry, partial });
      places_.set(object, list);
    });
  }
}

/** Whether `path` runs through the object at `at`, and then into one of `keys` (any key when there are none). */
const under = (path: readonly (string | number)[] | undefined, at: readonly (string | number)[], keys: readonly string[]) =>
  !!path && path.length > at.length && at.every((step, index) => path[index] === step) && (!keys.length || keys.includes(String(path[at.length])));

/** The error a `<Later>` shows for a part that failed: the errors that came under its object. */
const partFailed = (place: Place, errors: readonly unknown[]): Error =>
  queryError(place.artifact, toDocument(place.artifact), new CombinedError({ graphQLErrors: errors as GraphQLError[] }));

/** What urql gives a call site with partial data: the errors the response's parts brought, which a `<Later>` shows. */
const pageErrors = new WeakMap<CombinedError, CombinedError | null>();

/**
 * The error of a result of an operation with parts that is the page's, not a part's: without
 * the errors its parts brought (a `<Later>` shows those). `undefined` when only parts failed.
 */
export function pageError(error: CombinedError | undefined): CombinedError | undefined {
  if (!error || !error.graphQLErrors.some(isPartError)) return error;
  let own = pageErrors.get(error);
  if (own === undefined) {
    const graphQLErrors = error.graphQLErrors.filter((each) => !isPartError(each));
    own = graphQLErrors.length || error.networkError ? new CombinedError({ graphQLErrors, networkError: error.networkError, response: error.response }) : null;
    pageErrors.set(error, own);
  }
  return own ?? undefined;
}

export type LaterStatus = { status: 'in' } | { status: 'pending' } | { status: 'failed'; error: Error };

/**
 * What a `<Later>` shows for its parts: its children when every object has the part's fields,
 * `pending` while the request of an object without them is still on its way, and its
 * fallback when that response ended without them (with the errors that came under the
 * object, or "the part ... did not arrive").
 */
export function laterStatus(parts: readonly LaterPart[] | undefined): LaterStatus {
  if (!parts?.length) return { status: 'in' };
  let pending = false;
  for (const part of parts) {
    let failed: Error | undefined;
    walk(part.of, part.path ?? [], [], (object) => {
      if (failed) return;
      const present = arrived(object, part.has);
      const places = places_.get(object);
      // Within one operation a label names one part; objects reached from more than one operation's data have a place each.
      const place = places?.find((candidate) => candidate.label === part.label) ?? places?.[0];
      // Data no query with parts handed out (a fixture, a copy): it has what it has.
      if (!place) {
        if (!present) failed = new Error(`nogql: the part ${part.label} did not arrive: the object <Later> was given has no ${part.has.filter((path) => !there(object, path)).map((path) => `"${path.join('.')}"`).join(', ')}, and no request of it is on its way.`);
        return;
      }
      const response = responses.get(place.client)?.get(place.key);
      // What came under this object, in the part's fields (any field when the part names none it can tell by).
      const errors = (response?.result?.error?.graphQLErrors ?? []).filter((error) => isPartError(error) && under(error.path, place.path, firstKeys(part.has)));
      if (present && part.has.length) {
        // In: a nullable field that failed is null, and fails the part unless the call site shows partial data.
        if (errors.length && !place.partial) failed = partFailed(place, errors);
        return;
      }
      if (coming(response)) {
        pending = true;
        return;
      }
      // An entry that can tell nothing by its fields (`has: []`) is in once the response is complete, unless it failed.
      if (!part.has.length) {
        if (errors.length && !place.partial) failed = partFailed(place, errors);
        return;
      }
      failed = errors.length ? partFailed(place, errors) : new Error(`the part ${part.label} did not arrive`);
    });
    if (failed) return { status: 'failed', error: failed };
  }
  return pending ? { status: 'pending' } : { status: 'in' };
}

/** A `<Later>` retrying: the requests of its objects without their parts are asked again. */
export function retryParts(parts: readonly LaterPart[] | undefined): void {
  const asked = new Set<() => void>();
  for (const part of parts ?? []) {
    walk(part.of, part.path ?? [], [], (object) => {
      if (part.has.length && arrived(object, part.has)) return;
      for (const place of places_.get(object) ?? []) {
        asked.add(place.retry);
        // Asked again: pending until its first answer.
        const response = responses.get(place.client)?.get(place.key);
        if (response) Object.assign(response, { result: undefined, open: true });
      }
    });
  }
  for (const retry of asked) retry();
}

/** The response keys each part brings on its object, by artifact and label: from the document's deferred fragment. */
const partKeys = new WeakMap<OperationArtifact, Map<string, Set<string>>>();

function keysOf(artifact: OperationArtifact, part: OperationPart): Set<string> {
  let byLabel = partKeys.get(artifact);
  if (!byLabel) partKeys.set(artifact, (byLabel = new Map()));
  let keys = byLabel.get(part.label);
  if (!keys) {
    keys = new Set();
    const document = artifact.document ? (toDocument(artifact) as DocumentNode) : undefined;
    const fragments = new Map<string, SelectionSetNode>();
    for (const definition of document?.definitions ?? []) {
      if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition.selectionSet);
    }
    const seen = new Set<string>();
    const collect = (selections: SelectionSetNode | undefined) => {
      for (const selection of selections?.selections ?? []) {
        if (selection.kind === Kind.FIELD) keys!.add(selection.alias?.value ?? selection.name.value);
        else if (selection.kind === Kind.INLINE_FRAGMENT) collect(selection.selectionSet);
        else if (!seen.has(selection.name.value)) {
          // A fragment the deferred one spreads on the same object comes with it.
          seen.add(selection.name.value);
          collect(fragments.get(selection.name.value));
        }
      }
    };
    seen.add(part.fragment);
    collect(fragments.get(part.fragment));
    byLabel.set(part.label, keys);
  }
  return keys;
}

/** Whether the response path (list positions as numbers) is the part's (`"*"` for every item). */
const onPath = (path: readonly string[], partPath: readonly string[]) =>
  path.length === partPath.length && partPath.every((step, index) => (step === '*' ? /^\d+$/.test(String(path[index])) : step === path[index]));

// The development guard reads a key missing from an object a part arrives on as a part not come
// yet (or that did not come), not as a field the operation does not select.
notePartKeys((object, path, artifact, key) => {
  for (const part of artifact.parts ?? []) {
    if (!onPath(path, part.path) || !keysOf(artifact, part).has(key)) continue;
    const place = places_.get(object)?.find((candidate) => candidate.label === part.label);
    const response = place ? responses.get(place.client)?.get(place.key) : undefined;
    const where = path.length ? ` at ${path.join('.')}` : '';
    if (!place || coming(response)) {
      return (
        `nogql: "${key}" was read from the data of ${artifact.name}${where} before it came: it arrives with the part ${part.label}, ` +
        'which has not come yet. Read it in a component rendered inside <Later>, which renders it once the part is in.'
      );
    }
    return (
      `nogql: "${key}" was read from the data of ${artifact.name}${where}, but the part ${part.label} that brings it did not come ` +
      '(it failed, or the response ended without it). Read it in a component rendered inside <Later>, which shows its fallback then.'
    );
  }
  return undefined;
});
