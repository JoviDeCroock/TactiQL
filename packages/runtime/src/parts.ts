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
import { CombinedError, type Client, type OperationResult } from '@urql/core';
import type { GraphQLError } from 'graphql';
import { queryError } from './errors.ts';
import { unguarded } from './guard.ts';
import { toDocument, type OperationArtifact } from './index.ts';
import { listen, sendingNow } from './reasons.ts';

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
  /** The response keys the part brings on each object: all present means it arrived there. */
  has: readonly string[];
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
}

const places = new WeakMap<object, Place[]>();

/** The last complete result of each request with parts, by client and key: its errors say which parts failed. */
const completed = new WeakMap<Client, Map<number, OperationResult | undefined>>();

function follow(client: Client): Map<number, OperationResult | undefined> {
  let byKey = completed.get(client);
  if (!byKey) {
    completed.set(client, (byKey = new Map()));
    const results = byKey;
    listen(client, {
      result: (result) => {
        if (result.operation.kind !== 'query' || result.stale || result.hasNext) return;
        if (!results.has(result.operation.key)) return;
        results.set(result.operation.key, result);
      },
    });
  }
  return byKey;
}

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
 * A call site hands out `data` of an operation with parts: the objects each part arrives on
 * are placed, with the request (by client and key) and how to ask it again. `result` is the
 * result the data came from, when it is complete: what its errors say about the parts.
 */
export function place(client: Client, key: number, artifact: OperationArtifact, data: unknown, retry: () => void, result?: OperationResult): void {
  const parts = artifact.parts;
  if (!parts?.length) return;
  const results = follow(client);
  if (result && !result.hasNext && !result.stale) results.set(key, result);
  else if (!results.has(key)) results.set(key, undefined);
  for (const part of parts) {
    walk(data, part.path, [], (object, at) => {
      const list = places.get(object) ?? [];
      const known = list.find((place) => place.client === client && place.key === key && place.label === part.label);
      if (known) {
        known.path = at;
        known.retry = retry;
        return;
      }
      list.push({ client, key, artifact, label: part.label, path: at, retry });
      places.set(object, list);
    });
  }
}

/** Whether `path` runs through the object at `at`, and then into one of `keys` (any key when there are none). */
const under = (path: readonly (string | number)[] | undefined, at: readonly (string | number)[], keys: readonly string[]) =>
  !!path && path.length > at.length && at.every((step, index) => path[index] === step) && (!keys.length || keys.includes(String(path[at.length])));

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
      if (failed || (part.has.length && part.has.every((key) => key in object))) return;
      const place = places.get(object)?.find((candidate) => candidate.label === part.label) ?? places.get(object)?.[0];
      // Data no query with parts handed out (a fixture, a copy): it has what it has.
      if (!place) {
        if (part.has.length) failed = new Error(`nogql: the part ${part.label} did not arrive: the object <Later> was given has no ${part.has.map((key) => `"${key}"`).join(', ')}, and no request of it is on its way.`);
        return;
      }
      if (sendingNow(place.client, place.key)) {
        pending = true;
        return;
      }
      // An entry that can tell nothing by its fields (`has: []`) is in once the response is complete.
      if (!part.has.length) return;
      const result = completed.get(place.client)?.get(place.key);
      const errors = (result?.error?.graphQLErrors ?? []).filter((error) => under(error.path, place.path, part.has));
      failed = errors.length
        ? queryError(place.artifact, toDocument(place.artifact), new CombinedError({ graphQLErrors: errors as GraphQLError[] }))
        : new Error(`the part ${part.label} did not arrive`);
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
      if (part.has.length && part.has.every((key) => key in object)) return;
      for (const place of places.get(object) ?? []) asked.add(place.retry);
    });
  }
  for (const retry of asked) retry();
}
