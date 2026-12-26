/**
 * `<Later>`: one response delivered in parts (`@defer`). The rules, one per line with the test
 * that holds each, are in `packages/runtime/later-rules.md`: change them together.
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
import { CombinedError, makeOperation, type Client, type Operation, type OperationResult } from '@urql/core';
// Types only: the runtime never loads the graphql package (an app need not have it installed).
import type { DocumentNode, GraphQLError, SelectionSetNode } from 'graphql';
import { pipe, subscribe } from 'wonka';

declare const process: { env: { NODE_ENV?: string } };
import { queryError } from './errors.ts';
import { notePartKeys, unguarded } from './guard.ts';
import { carried } from './client.ts';
import { answerWith, canAnswer } from './hydration-reads.ts';
import { toDocument, type OperationArtifact, type PartRetry } from './index.ts';
import { heldWhen, letGo } from './ledger.ts';
import { because, isPartError, isRestoredPart, listen, markPartError, restComing } from './reasons.ts';

/** One part of an operation, as the compiler describes it (`artifact.parts`). */
export interface OperationPart {
  /** The `@defer(label:)` of the spread. */
  label: string;
  /** The fragment deferred. */
  fragment: string;
  /** Response keys from the root to the object the fragment is spread on; `"*"` for every item of a list. */
  path: readonly string[];
  /** How a `<Later>`'s retry asks it alone (see `askPart`); without it, a retry asks the query again. */
  retry?: PartRetry;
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
  /**
   * The result the data handed out came from, when the call site says (see `place`): a later
   * result of the request that is not on screen (a refetch or a poll that failed, the data before
   * it kept) says nothing of the parts of this data.
   */
  from?: Shown | undefined;
}

/** The data a call site handed out, and the error of the result it came from. */
export interface Shown {
  data: unknown;
  error?: CombinedError | undefined;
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
  /**
   * Whether its response from the network still streams, as its payloads say (see payloads.ts):
   * false once one said `hasNext: false`, or the stream ended after one that said more (cut).
   * A normalized cache (Graphcache) says `hasNext` of a result for as long as its cache lacks a
   * deferred field, also once nothing more comes: this says whether something may.
   */
  streaming?: boolean;
  /** The payloads its stream brought, and the results urql made of them (one each; payloads are told ahead of urql). */
  payloads?: number;
  results?: number;
  /** Its stream ended and urql made a result of each payload: whatever a result says of `hasNext`, nothing more comes. */
  settled?: boolean;
  /**
   * Payloads a server sent (`payload.sent`, see hydration.ts) whose result is still to pass: the
   * client hands each out from below its cache right after, as `hit` (the first) or `miss`.
   */
  owed?: number;
  /**
   * Its response is one a server sent (the page's stream, or a `<Hydrate>`'s rest): what is left
   * of it comes whether or not anyone reads it, so a teardown leaves it open.
   */
  sent?: boolean;
  /** What the cache said of its latest result (`cacheOutcome`): Graphcache reads one lacking a part's fields as `partial`. */
  read?: string | undefined;
  /**
   * The first part's data as call sites handed it out, where nothing renders it again when
   * the rest comes (see `place`): its objects get the fields each later result brings.
   */
  roots?: Set<object>;
  /**
   * Parts a `<Later>`'s retry asks alone, by label and response path of their object (see
   * `askPart`): pending while asked (`ASKING`), and once given until the `<Later>` is handed an
   * object of the new data (the value: the data it replaced, whose objects still lack the part).
   */
  retrying?: Map<string, unknown>;
}
const responses = new WeakMap<Client, Map<number, Response>>();

/** What a `<Later>` showing `pending` listens to: told when a response in parts changed (see `onPartsChange`). */
const partsListeners = new Set<() => void>();

/**
 * Listens to the responses in parts: a payload, a result, a request let go of. A `<Later>`
 * showing `pending` reads its status again then: its parent renders again when the data it
 * reads changes, but a part that failed or a stream that was cut may change nothing of it (a
 * live query's signals hand out the same object). Returns the stop.
 */
export function onPartsChange(listener: () => void): () => void {
  partsListeners.add(listener);
  return () => void partsListeners.delete(listener);
}

const partsChanged = () => {
  for (const listener of [...partsListeners]) listener();
};

/** Follows the client's responses in parts from now on: before a request with parts is sent, so its first payload is seen. */
export function followParts(client: Client): void {
  follow(client);
}

function follow(client: Client): Map<number, Response> {
  let byKey = responses.get(client);
  if (!byKey) {
    responses.set(client, (byKey = new Map()));
    const known = byKey;
    listen(client, {
      result: (result) => {
        const response = result.operation.kind === 'query' && !result.stale ? known.get(result.operation.key) : undefined;
        if (!response) return;
        // A normalized cache (Graphcache) reads the data again without the errors its parts came
        // with: those stay until the network answers again (urql's document cache keeps them).
        const read = result.operation.context.meta?.cacheOutcome;
        const lost = (read === 'hit' || read === 'partial') && !result.error && response.result?.error;
        response.result = lost ? { ...result, error: response.result!.error } : result;
        if (response.roots && result.data != null) {
          for (const root of response.roots) {
            fill(root, unguarded(result.data));
            filled.add(root);
          }
          if (!result.hasNext) response.roots = undefined;
        }
        response.open = true;
        response.read = read;
        // Each reader of the request hears the same result: counted once. A result a server sent
        // is counted whatever the cache says of it: it came from below the cache, as the network's.
        if ((response.owed || (read !== 'hit' && read !== 'partial')) && response.payloads !== undefined && !counted.has(result)) {
          counted.add(result);
          if (response.owed) response.owed--;
          response.results = (response.results ?? 0) + 1;
        }
        settle(response);
        partsChanged();
      },
      payload: (operation, payload) => {
        if (operation.kind !== 'query') return;
        let response = known.get(operation.key);
        if (!response) known.set(operation.key, (response = { result: undefined, open: true }));
        // A first payload (it has `data`) starts a response; the last one, or the end of a cut stream, ends it.
        if ('data' in payload) Object.assign(response, { streaming: !!payload.hasNext && !payload.ended, settled: false, payloads: 1, results: 0, owed: 0, sent: !!payload.sent });
        else if (payload.ended) response.streaming = false;
        else {
          response.payloads = (response.payloads ?? 0) + 1;
          if (payload.hasNext === false) response.streaming = false;
        }
        settle(response);
        // A server's payload is told as the client hands out its result (in a render, maybe): what
        // reads the parts again hears of it with the result.
        if (payload.sent) response.owed = (response.owed ?? 0) + 1;
        else partsChanged();
      },
    });
    // urql lets go of a request when its last reader leaves: no part of it comes after that. A
    // response that ended before stays ended (a reader that subscribes again between renders
    // lets go of it too); one left midway is no answer to what it lacks (see `partsMissing`).
    pipe(client.operations$, subscribe((operation: Operation) => {
      const response = operation.kind === 'teardown' ? known.get(operation.key) : undefined;
      // The rest of a response a server sent comes with the page, read or not (see hydration.ts).
      if (!response || (response.sent && !response.settled)) return;
      Object.assign(response, response.settled ? { open: false } : { open: false, streaming: undefined });
      partsChanged();
    }));
  }
  return byKey;
}

// Graphcache reads a request whose part failed or was cut as still coming (`hasNext`), and urql
// holds its key then: it would drop every later ask of it, Graphcache's own after a write to its
// cache included, and the page would stop following the cache (see `heldWhen` in ledger.ts).
heldWhen((client, key) => {
  const response = responses.get(client)?.get(key);
  return !!response?.open && !!response.settled && !!response.result?.hasNext;
});

/**
 * Adds to `target` what `source` has and it lacks, object by object along the same paths (a
 * list item by its position): the fields of the parts that came, on the objects of the first
 * part. Nothing it has is replaced.
 */
function fill(target: unknown, source: unknown): void {
  if (!isObject(target) || !isObject(source) || target === source || !Object.isExtensible(target)) return;
  if (Array.isArray(target)) {
    if (Array.isArray(source)) source.forEach((item, index) => index < target.length && fill(target[index], item));
    return;
  }
  if (Array.isArray(source)) return;
  for (const key of Object.keys(source)) {
    if (key in target) fill(target[key], source[key]);
    else target[key] = source[key];
  }
}

/** First parts' data that later results filled in (see `Response.roots`): the latest result speaks of it. */
const filled = new WeakSet<object>();

/** Results counted for `Response.results`. */
const counted = new WeakSet<OperationResult>();

const settle = (response: Response) => {
  response.settled = response.streaming === false && (response.results ?? 0) >= (response.payloads ?? 0);
};

/**
 * Whether the request's response in parts ended here: nothing more of it comes, whatever its
 * results say of `hasNext` (Graphcache reads one lacking a part as still coming, or as `partial`).
 */
export function partsEnded(client: Client, key: number): boolean {
  return !!responses.get(client)?.get(key)?.settled;
}

/** Whether a part of this request may still come. */
const coming = (response: Response | undefined) => !!response?.open && !response.settled && (!response.result || !!response.result.hasNext);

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
 * request's latest result, when it is complete: what its errors say about the parts. `from` is
 * the result (or the call site's copy of it) the data came from, which may be an earlier one
 * than `result`: a refetch whose part failed keeps the data on screen.
 */
export function place(client: Client, key: number, artifact: OperationArtifact, data: unknown, retry: () => void, partial: boolean, result?: OperationResult, from?: Shown): void {
  const parts = artifact.parts;
  if (!parts?.length) return;
  const known = follow(client);
  // From then on the client's results keep it current (see `follow`).
  if (!known.has(key)) known.set(key, { result: result && !result.stale ? result : undefined, open: !!result?.hasNext });
  // A first part nothing renders again when the rest comes: a server's render (it renders each
  // component once; `stream: true`), and the browser's hydration of a first part a server sent,
  // whose `<Later>` hydrates the HTML of the part with these objects. They get the rest's fields.
  const response = known.get(key)!;
  if (typeof window === 'undefined' ? !result || !!result.hasNext : !!result && isRestoredPart(result)) {
    if (isObject(unguarded(data)) && (response.result?.hasNext ?? true)) (response.roots ??= new Set()).add(unguarded(data) as object);
  }
  for (const part of parts) {
    walk(data, part.path, [], (object, at) => {
      const list = places_.get(object) ?? [];
      const known = list.find((place) => place.client === client && place.key === key && place.label === part.label);
      if (known) {
        known.path = at;
        known.retry = retry;
        known.partial = partial;
        known.from = from;
        return;
      }
      list.push({ client, key, artifact, label: part.label, path: at, retry, partial, from });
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

/**
 * The errors that came under the place's object, in the part's fields (any field when the part
 * names none): of the request's latest result when the object is its data, else of the result
 * the object came from. A refetch or a poll whose part failed, its data not shown, fails nothing
 * on screen: the comments there came complete (README: an answer never replaces data on screen with less).
 */
function partErrors(place: Place, part: LaterPart): GraphQLError[] {
  const latest = responses.get(place.client)?.get(place.key)?.result;
  // Graphcache's read of its cache is the latest result, without the errors the network's came with (kept, see `follow`).
  const error = !place.from || latest?.data === place.from.data || filled.has(unguarded(place.from.data) as object) ? latest?.error : place.from.error;
  return (error?.graphQLErrors ?? []).filter((each) => isPartError(each) && under(each.path, place.path, firstKeys(part.has)));
}

export type LaterStatus = { status: 'in' } | { status: 'pending' } | { status: 'failed'; error: Error };

/**
 * What a `<Later>` shows for its parts: its children when every object has the part's fields,
 * `pending` while the request of an object without them is still on its way, and its
 * fallback when that response ended without them (with the errors that came under the
 * object, or "the part ... did not arrive").
 */
export function laterStatus(parts: readonly LaterPart[] | undefined, left?: (client: Client) => boolean): LaterStatus {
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
        if (!present) failed = new Error(`tactiql: the part ${part.label} did not arrive: the object <Later> was given has no ${part.has.filter((path) => !there(object, path)).map((path) => `"${path.join('.')}"`).join(', ')}, and no request of it is on its way.`);
        return;
      }
      const response = responses.get(place.client)?.get(place.key);
      // What came under this object, in the part's fields (any field when the part names none it can tell by).
      const errors = partErrors(place, part);
      // The data of a client that was above the <Later> and is no longer (the Provider's changed,
      // `left`): its parent renders it once more before it reads this client's, and a failure of
      // the other client's is not this one's.
      const fail = (error: Error) => {
        if (left?.(place.client)) pending = true;
        else failed = error;
      };
      // Asked alone by a retry: pending until its answer is given, also a part whose fields came (a
      // nullable one null, with its error), and given until its parent renders the data it came in.
      const at = retryKey(place.label, place.path);
      if (response?.retrying?.has(at)) {
        const replaced = response.retrying.get(at);
        if (replaced === ASKING || (place.from && place.from.data === replaced)) {
          pending = true;
          return;
        }
        response.retrying.delete(at);
      }
      if (present && part.has.length) {
        // In: a nullable field that failed is null, and fails the part unless the call site shows partial data.
        if (errors.length && !place.partial) fail(partFailed(place, errors));
        return;
      }
      if (coming(response)) {
        pending = true;
        return;
      }
      // An entry that can tell nothing by its fields (`has: []`) is in once the response is complete, unless it failed.
      if (!part.has.length) {
        if (errors.length && !place.partial) fail(partFailed(place, errors));
        return;
      }
      fail(errors.length ? partFailed(place, errors) : new Error(`the part ${part.label} did not arrive`));
    });
    if (failed) return { status: 'failed', error: failed };
  }
  return pending ? { status: 'pending' } : { status: 'in' };
}

/** What a `<Later>` pending on a server waits on, by its parts (see `partsSettled`). */
const settling = new WeakMap<readonly LaterPart[], Promise<void>>();

/**
 * On a server that streams (`connect({ stream: true })`): resolves once the `<Later>` of these
 * parts is pending no more (its part came, failed, or its response ended without it), so its
 * renderer streams the part's HTML then. What holds it is the request's response: it ends with
 * its last part, a failure, or a cut stream.
 */
export function partsSettled(parts: readonly LaterPart[], left?: (client: Client) => boolean): Promise<void> {
  let settled = settling.get(parts);
  if (!settled) {
    settled = new Promise<void>((resolve) => {
      const stop = onPartsChange(() => {
        if (laterStatus(parts, left).status === 'pending') return;
        stop();
        resolve();
      });
    });
    settling.set(parts, settled);
  }
  return settled;
}

/**
 * A `<Later>` retrying: the parts of its objects that did not come. A part the compiler gave a
 * retry operation (`retry`: its object can be asked by its key, and it is in no list) is asked
 * alone (see `askPart`); the requests of the others are asked again.
 */
/** What a response asked again is until its first answer: pending (see `coming`). */
const ASKED_AGAIN = { result: undefined, open: true, streaming: undefined, settled: false, payloads: undefined, results: undefined, owed: undefined, sent: undefined } as const;

/**
 * A reader came back to a response left midway, and the request is asked again (`stale`,
 * `parts`) while it shows the first part its cache kept: its `<Later>` is pending until the new
 * response's first answer, not failed for the response that ended with its last reader. Called
 * in a render: what it changes is read by that render, nothing else is told.
 */
export function askedAgain(client: Client, key: number): void {
  const response = responses.get(client)?.get(key);
  if (response) Object.assign(response, ASKED_AGAIN);
}

export function retryParts(parts: readonly LaterPart[] | undefined): void {
  const asked = new Set<() => void>();
  const held = new Set<Response>();
  const alone: { place: Place; retry: PartRetry; object: Record<string, unknown>; has: LaterPart['has'] }[] = [];
  for (const part of parts ?? []) {
    walk(part.of, part.path ?? [], [], (object) => {
      const all = places_.get(object) ?? [];
      // The object's places of this part (another part on the same object is its own `<Later>`'s to retry).
      const own = all.filter((place) => place.label === part.label);
      const places = own.length ? own : all;
      // In, and without errors under it: nothing to ask again for this object.
      if (part.has.length && arrived(object, part.has) && !places.some((place) => partErrors(place, part).length)) return;
      for (const place of places) {
        const retry = place.artifact.parts?.find((each) => each.label === place.label)?.retry;
        if (retry && canAnswer(place.client) && cacheKeeps(responses.get(place.client)?.get(place.key)?.result)) {
          alone.push({ place, retry, object, has: part.has });
          continue;
        }
        const response = responses.get(place.client)?.get(place.key);
        // Its latest result says more comes and nothing of it streams: a read of Graphcache's cache
        // lacking the part. urql holds the key then and would drop the retry (see `letGo`).
        if (response?.result?.hasNext && response.streaming !== true && !held.has(response)) {
          held.add(response);
          letGo(place.client, response.result.operation);
        }
        asked.add(place.retry);
        // Asked again: pending until its first answer.
        if (response) Object.assign(response, ASKED_AGAIN);
      }
    });
  }
  for (const retry of asked) retry();
  for (const each of alone) askPart(each.place, each.retry, each.object, each.has);
}

/**
 * Whether a cache keeps the query's result (its readers read it there again): a part asked alone
 * is given to the query through it. A client without a cache lets go of a query once it is
 * answered, and nothing would hear the part: its retry asks the query again.
 */
const cacheKeeps = (result: OperationResult | undefined) => !!result?.operation.context.meta?.cacheOutcome;

/** A part asked alone whose answer is not in yet (see `Response.retrying`). */
const ASKING = Symbol('asking');

/** A part's place in a response, as `Response.retrying` holds it. */
const retryKey = (label: string, path: readonly (string | number)[]) => `${label}@${JSON.stringify(path)}`;

/** The operation of a part's retry, as `toDocument` takes it (one per retry, for its cached document). */
const retryArtifacts = new WeakMap<PartRetry, OperationArtifact>();
const retryArtifact = (retry: PartRetry): OperationArtifact => {
  let artifact = retryArtifacts.get(retry);
  if (!artifact) retryArtifacts.set(retry, (artifact = { kind: 'query', name: retry.name, id: retry.id, ...(retry.document ? { document: retry.document } : {}), ...(retry.names ? { names: retry.names } : {}) }));
  return artifact;
};

/**
 * What a part's retry tells the mock client (see mock-client.ts): the query it is a part of, and
 * where, so that a test's fixture of that query answers it.
 */
export interface PartAsked {
  readonly query: Operation;
  readonly path: readonly (string | number)[];
  readonly by: string;
}

/**
 * Asks one part that failed alone: its retry operation, with the query's variables it takes and
 * its object's key, sent at once (`part` in the request log). Its `<Later>` is pending meanwhile.
 * The answer is given to the query (`answerWith`) once the query's own response ended: its latest
 * result, with the retry's object at the part's place and the part's errors replaced by the retry's
 * (none when it came), as the network's answer, which the cache keeps. A reader that left meanwhile
 * finds it in the cache when it comes back.
 */
function askPart(place: Place, retry: PartRetry, object: Record<string, unknown>, has: LaterPart['has']): void {
  const known = follow(place.client);
  const response = known.get(place.key);
  const query = response?.result?.operation;
  if (!response || !query) return;
  const at = retryKey(place.label, place.path);
  if (response.retrying?.has(at)) return;
  (response.retrying ??= new Map()).set(at, ASKING);
  partsChanged();
  const own = unguarded(object) as Record<string, unknown>;
  const given = (query.variables ?? {}) as Record<string, unknown>;
  const variables: Record<string, unknown> = {};
  for (const name of retry.variables) if (given[name] !== undefined) variables[name] = given[name];
  // The values of the config's operation directives the query was sent with, not the client's now.
  for (const name of Object.keys(retry.directives ?? {})) if (given[name] !== undefined) variables[name] = given[name];
  for (const [name, field] of Object.entries(retry.keys)) variables[name] = own[field];
  const asked: PartAsked = { query, path: place.path, by: retry.by };
  const done = (answer: OperationResult | undefined, failure?: unknown) => {
    const give = () => {
      response.retrying?.delete(at);
      const latest = response.result;
      if (latest) {
        const given = withPart(latest, place, retry, has, answer, failure);
        // The query's latest result, also where no reader hears it (one that left): what a later read of the cache is told by.
        response.result = given;
        // A part that came: the cache keeps the query's result with it, and its readers render it
        // after this (pending until then: the objects of the data it replaces lack the part). One
        // that failed again changes no data: its `<Later>` shows the new error at once.
        if (given.data !== latest.data) {
          response.retrying?.set(at, latest.data);
          answerWith(place.client, given);
        }
        // As the network's answer reaches the runtime: the key's errors are the given result's, and a
        // call site that holds its result itself (a client without a cache) hears of it.
        carried(place.client, given);
      }
      partsChanged();
    };
    // The query's own response is still coming (another part, a refetch): given once it ended, to its last result.
    if (!coming(response)) return give();
    const stop = onPartsChange(() => {
      if (coming(response)) return;
      stop();
      give();
    });
  };
  because({ reason: 'part', cause: { name: place.label } }, () =>
    place.client.query(toDocument(retryArtifact(retry)), variables, { requestPolicy: 'network-only', tactiqlPart: asked } as never).toPromise())
    .then((answer) => done(answer), (failure: unknown) => done(undefined, failure));
}

/**
 * The query's result with a part's retry in it: the retry's object merged at the part's place (what
 * the first part has stays, the part's fields are the retry's), the errors the part had there
 * replaced by those of the retry, at the part's place. A retry that brought no object fails the
 * part again with its error.
 */
function withPart(latest: OperationResult, place: Place, retry: PartRetry, has: LaterPart['has'], answer: OperationResult | undefined, failure: unknown): OperationResult {
  const data = answer?.data as Record<string, unknown> | null | undefined;
  const brought = data == null ? undefined : retry.by === 'root' ? data : data[retry.by];
  const keys = firstKeys(has);
  const kept = (latest.error?.graphQLErrors ?? []).filter((each) => !(isPartError(each) && under(each.path, place.path, keys)));
  const again = (answer?.error?.graphQLErrors ?? []).map((each) => {
    const rest = (each.path ?? []).slice(retry.by === 'root' ? 0 : 1);
    // As the server's errors come (a GraphQLError, its extensions kept when it has some).
    return { message: each.message, path: [...place.path, ...rest], ...(each.extensions && Object.keys(each.extensions).length ? { extensions: each.extensions } : {}) };
  });
  // The part came when its fields did: a retry that failed again brings its object's keys only (the part's `@defer` keeps the failure to the part).
  const came = isObject(brought) && (has.length ? arrived(brought, has) : !answer?.error);
  if (!came) {
    const message = answer?.error?.networkError?.message ?? (failure instanceof Error ? failure.message : undefined) ?? answer?.error?.message;
    if (!again.length) again.push({ message: message ?? `the part ${place.label} did not arrive`, path: [...place.path, keys[0] ?? '__typename'] });
  }
  const error = kept.length || again.length || latest.error?.networkError
    ? new CombinedError({ graphQLErrors: [...kept, ...again] as never, networkError: latest.error?.networkError, response: latest.error?.response })
    : undefined;
  // The retry's errors are the part's, as the ones it replaces were.
  if (error) error.graphQLErrors.slice(kept.length).forEach((each) => markPartError(each));
  const merged = came ? at(latest.data, place.path, (old) => mergeInto(old, brought)) : latest.data;
  const operation = makeOperation(latest.operation.kind, latest.operation, { ...latest.operation.context, requestPolicy: 'network-only', tactiqlGiven: true, meta: { ...latest.operation.context.meta, cacheOutcome: 'miss' } } as never);
  return { ...latest, operation, data: merged, error, hasNext: false, stale: false };
}

/**
 * Whether a result is the query's as a part's retry gave it (`askPart`): what the query had, with
 * the part in or failed again; the errors of another part that failed are still in it.
 */
export function partGiven(result: { operation?: Operation | undefined }): boolean {
  return !!(result.operation?.context as { tactiqlGiven?: boolean } | undefined)?.tactiqlGiven;
}

/** `value` with the object at `path` replaced by what `change` makes of it, copied along the way. */
function at(value: unknown, path: readonly (string | number)[], change: (old: unknown) => unknown): unknown {
  if (!path.length) return change(value);
  const [step, ...rest] = path;
  if (Array.isArray(value)) return value.map((item, index) => (index === step ? at(item, rest, change) : item));
  if (!isObject(value)) return value;
  return { ...value, [step!]: at(value[step as string], rest, change) };
}

/** `source`'s fields over `target`'s, object by object (a list item by its position): what `target` has and `source` lacks stays. */
function mergeInto(target: unknown, source: unknown): unknown {
  if (Array.isArray(source)) return Array.isArray(target) && target.length === source.length ? source.map((item, index) => mergeInto(target[index], item)) : source;
  if (!isObject(source) || !isObject(target) || Array.isArray(target)) return source;
  const out: Record<string, unknown> = { ...target };
  for (const [key, value] of Object.entries(source)) out[key] = key in target ? mergeInto(target[key], value) : value;
  return out;
}

/**
 * The response keys each part brings on its object, by artifact and label: from the document's
 * deferred fragment (`all`), and those no `@include` or `@skip` makes optional (`certain`).
 */
const partKeys = new WeakMap<OperationArtifact, Map<string, { all: Set<string>; certain: Set<string> }>>();

const conditional = (selection: { directives?: readonly { name: { value: string } }[] | undefined }) =>
  !!selection.directives?.some((directive) => directive.name.value === 'include' || directive.name.value === 'skip');

function keysOf(artifact: OperationArtifact, part: OperationPart): Set<string> {
  return partKeysOf(artifact, part).all;
}

function partKeysOf(artifact: OperationArtifact, part: OperationPart): { all: Set<string>; certain: Set<string> } {
  let byLabel = partKeys.get(artifact);
  if (!byLabel) partKeys.set(artifact, (byLabel = new Map()));
  let keys = byLabel.get(part.label);
  if (!keys) {
    const found = (keys = { all: new Set<string>(), certain: new Set<string>() });
    const document = artifact.document ? (toDocument(artifact) as DocumentNode) : undefined;
    const fragments = new Map<string, SelectionSetNode>();
    for (const definition of document?.definitions ?? []) {
      if (definition.kind === 'FragmentDefinition') fragments.set(definition.name.value, definition.selectionSet);
    }
    const seen = new Set<string>();
    const collect = (selections: SelectionSetNode | undefined, optional: boolean) => {
      for (const selection of selections?.selections ?? []) {
        const maybe = optional || conditional(selection);
        if (selection.kind === 'Field') {
          const sent = selection.alias?.value ?? selection.name.value;
          const key = artifact.names?.[sent] ?? sent;
          found.all.add(key);
          if (!maybe) found.certain.add(key);
        } else if (selection.kind === 'InlineFragment') collect(selection.selectionSet, maybe);
        else if (!seen.has(selection.name.value)) {
          // A fragment the deferred one spreads on the same object comes with it.
          seen.add(selection.name.value);
          collect(fragments.get(selection.name.value), maybe);
        }
      }
    };
    seen.add(part.fragment);
    collect(fragments.get(part.fragment), false);
    byLabel.set(part.label, keys);
  }
  return keys;
}

/**
 * Whether a reader mounting a request with parts asks the network for it (`stale`, `parts`):
 * what the cache hands out lacks a part, and no response of the request ended here without it
 * (that one's `<Later>` shows its fallback, whose retry asks). urql's document cache keeps the
 * first payloads of a response torn down midway, as still coming (`hasNext`); Graphcache reads
 * what its cache has, lacking the part's fields (a response left midway, or data other queries
 * wrote), and its own ask of the network is dropped by urql (see `letGo` in ledger.ts).
 */
export function partsMissing(client: Client, key: number, artifact: OperationArtifact, cached: OperationResult | null | undefined): boolean {
  if (!cached || cached.data == null) return false;
  // A first part a server sent: its rest is on its way to this client, the network is not asked.
  if (restComing(client, key)) return false;
  if (cached.hasNext) return true;
  if (responses.get(client)?.get(key)?.settled) return false;
  return (artifact.parts ?? []).some((part) => {
    const { certain } = partKeysOf(artifact, part);
    let missing = false;
    walk(cached.data, part.path, [], (object) => {
      for (const key of certain) if (!(key in object)) missing = true;
    });
    return missing;
  });
}

/** Whether the response path (list positions as numbers) is the part's (`"*"` for every item). */
const onPath = (path: readonly string[], partPath: readonly string[]) =>
  path.length === partPath.length && partPath.every((step, index) => (step === '*' ? /^\d+$/.test(String(path[index])) : step === path[index]));

// The development guard reads a key missing from an object a part arrives on as a part not come
// yet (or that did not come), not as a field the operation does not select. Production has no guard.
if (process.env.NODE_ENV !== 'production') notePartKeys((object, path, artifact, key) => {
  for (const part of artifact.parts ?? []) {
    if (!onPath(path, part.path) || !keysOf(artifact, part).has(key)) continue;
    const place = places_.get(object)?.find((candidate) => candidate.label === part.label);
    const response = place ? responses.get(place.client)?.get(place.key) : undefined;
    const where = path.length ? ` at ${path.join('.')}` : '';
    if (!place || coming(response)) {
      return (
        `tactiql: "${key}" was read from the data of ${artifact.name}${where} before it came: it arrives with the part ${part.label}, ` +
        'which has not come yet. Read it in a component rendered inside <Later>, which renders it once the part is in.'
      );
    }
    return (
      `tactiql: "${key}" was read from the data of ${artifact.name}${where}, but the part ${part.label} that brings it did not come ` +
      '(it failed, or the response ended without it). Read it in a component rendered inside <Later>, which shows its fallback then.'
    );
  }
  return undefined;
});

/** What the core calls of parts (parts-slot.ts), filled by `installLater()`. */
export const parts = { followParts, partsEnded, place, askedAgain, partGiven, partsMissing };
export type Parts = typeof parts;
