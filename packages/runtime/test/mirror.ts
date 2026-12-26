/**
 * Forward feed tests run again as `{ previous }` feeds, case for case. The server's mirrored
 * list is the forward list reversed, read from its end (a chat's `last`/`before`, or an offset
 * from the end): a `{ previous }` feed over it shows, in list order, what the forward feed shows
 * reversed. The operations keep the forward ones' response keys and variable names (an alias on
 * the mirrored field, `pageInfo { hasNextPage: hasPreviousPage endCursor: startCursor }`), so a
 * test's page function, next function and request expectations read the same names either way,
 * and `forwardView` hands the test the pages as the forward feed has them.
 */
import type { OperationArtifact, Pages, PreviousPages } from '../src/index.ts';

/** A replacement in an operation's document: the forward field's call, and the mirrored one, given the pattern's groups. */
export type MirrorRule = readonly [pattern: RegExp, replace: (...groups: (string | undefined)[]) => string];

/** `pageInfo` as the forward feed reads it, from the mirrored list's. */
const PAGE_INFO: MirrorRule = [/hasNextPage endCursor/g, () => 'hasNextPage: hasPreviousPage endCursor: startCursor'];

/** Artifacts for the mirrored list, by the forward ones (the same object for the same artifact, as compiled code has). */
export function mirrorWith(rules: readonly MirrorRule[]): (artifact: OperationArtifact) => OperationArtifact {
  const known = new Map<string, OperationArtifact>();
  const mirror = (artifact: OperationArtifact): OperationArtifact => {
    const key = JSON.stringify(artifact);
    let found = known.get(key);
    if (found) return found;
    let document = artifact.document;
    for (const [pattern, replace] of [...rules, PAGE_INFO]) {
      document = document?.replace(pattern, (...args: unknown[]) =>
        replace(...(args.slice(1, -2) as (string | undefined)[])),
      );
    }
    found = { ...artifact, ...(document === undefined ? {} : { document }) };
    // A query that carries routes to a feed's pages (see routes.ts): those operations too.
    if (artifact.routes)
      found = { ...found, routes: artifact.routes.map((route) => ({ ...route, pages: mirror(route.pages) })) };
    known.set(key, found);
    return found;
  };
  return mirror;
}

const forwardViews = new WeakMap<object, object>();
const mirroredFeeds = new WeakMap<object, object>();
const flipped = new WeakMap<object, unknown>();

/** A page's data with its lists of objects (items, edges) in the other order; a tuple keeps its order. The same object where nothing changed. */
export function flip(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  const known = flipped.get(value);
  if (known !== undefined) return known;
  let out: unknown = value;
  if (Array.isArray(value)) {
    const items = value.map(flip);
    const list =
      items.length > 0 && items.every((item) => typeof item === 'object' && item !== null && !Array.isArray(item));
    out = list ? items.reverse() : items.some((item, index) => item !== value[index]) ? items : value;
  } else {
    const entries = Object.entries(value).map(([name, field]) => [name, flip(field)] as const);
    if (entries.some(([name, field]) => field !== (value as Record<string, unknown>)[name]))
      out = Object.fromEntries(entries);
  }
  flipped.set(value, out);
  return out;
}

/**
 * A `{ previous }` feed as a forward feed's test reads it: its pages in load order (page one
 * first), each with its lists read the other way; `hasPrevious` and `loadPrevious()` as
 * `hasMore` and `loadMore()`. The same object for the same feed object, as the runtime hands out.
 */
export function forwardView<T>(feed: PreviousPages<T>): Pages<T> {
  const known = forwardViews.get(feed) as Pages<T> | undefined;
  if (known) return known;
  const view: Pages<T> = {
    pages: [...feed.pages].reverse().map((page) => flip(page) as T),
    hasMore: feed.hasPrevious,
    loading: feed.loading,
    error: feed.error,
    loadMore: feed.loadPrevious,
    retry: feed.retry,
  };
  forwardViews.set(feed, view);
  mirroredFeeds.set(view, feed);
  return view;
}

/** What a test hands `refetch`, `errorsOf`, `isStale`, `insert.into` and `remove.from`: the feed itself for a mirrored view. */
export const unmirrored = (target: unknown): unknown =>
  typeof target === 'object' && target !== null ? (mirroredFeeds.get(target) ?? target) : target;

/** What the mirrored bindings take of the framework's. */
interface MirroredBindings {
  startQuery: unknown;
  startPages: unknown;
  startMutation: unknown;
  refetch: (target: unknown, options?: never) => Promise<void>;
  errorsOf: unknown;
  isStale: unknown;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/**
 * The framework's bindings with every feed a `{ previous }` feed over the mirrored list: the
 * operations mirrored (`mirror`), `startPages` given `{ previous }` and handing out its
 * `forwardView`; a mutation's `insert` at the other end of a feed's list (`start` is the
 * forward list's start, so the mirrored list's end), and the feed itself where a test names
 * its view (`into`, `from`, `refetch`, `errorsOf`, `isStale`).
 */
export function mirroredBindings<B extends MirroredBindings>(
  bindings: B,
  mirror: (artifact: OperationArtifact) => OperationArtifact,
): B {
  const definitions = new WeakMap<object, object>();
  /** An artifact mirrored, or a definition (`{ artifact, ... }`) with its artifact mirrored. */
  const mirrored = (value: unknown): unknown => {
    if (!isObject(value)) return value;
    if (typeof value.kind === 'string' && (typeof value.document === 'string' || typeof value.name === 'string'))
      return mirror(value as unknown as OperationArtifact);
    if (!isObject(value.artifact)) return value;
    let found = definitions.get(value);
    if (!found)
      definitions.set(value, (found = { ...value, artifact: mirror(value.artifact as unknown as OperationArtifact) }));
    return found;
  };
  const feedOf = (target: unknown): unknown =>
    isObject(target) && 'feed' in target ? { ...target, feed: unmirrored(target.feed) } : unmirrored(target);
  const isFeed = (target: unknown) =>
    isObject(target) &&
    (unmirrored(target) !== target || ('feed' in target && unmirrored(target.feed) !== target.feed));
  const options = (given: unknown): unknown => {
    if (!isObject(given)) return given;
    const out: Record<string, unknown> = { ...given };
    const insert = given.insert;
    if (isObject(insert)) {
      const feed = isFeed(insert.into);
      out.insert = {
        ...insert,
        into: feedOf(insert.into),
        ...(feed ? { at: insert.at === 'end' ? 'start' : 'end' } : {}),
      };
    }
    const remove = given.remove;
    if (isObject(remove) && 'from' in remove) out.remove = { ...remove, from: feedOf(remove.from) };
    return out;
  };
  const call = <F>(fn: unknown) => fn as F;
  return {
    ...bindings,
    startQuery: (artifact: unknown, ...rest: unknown[]) =>
      call<(...args: unknown[]) => unknown>(bindings.startQuery)(mirrored(artifact), ...rest),
    startPages: (artifact: unknown, variables: unknown, ...rest: unknown[]) => {
      const nested = isObject(artifact) && 'feed' in artifact && !!artifact.feed;
      const [source, page, next, given] = nested ? rest : [undefined, ...rest];
      const feed = call<(...args: unknown[]) => unknown>(bindings.startPages)(
        mirrored(artifact),
        variables,
        ...(nested ? [source] : []),
        page,
        { previous: next },
        given,
      );
      return forwardView(feed as PreviousPages<unknown>);
    },
    startMutation: (...args: unknown[]) => {
      const run = call<(...args: unknown[]) => (...args: unknown[]) => unknown>(bindings.startMutation)(...args);
      return (artifact: unknown, field: unknown, variables: unknown, given?: unknown) =>
        run(artifact, field, variables, options(given));
    },
    refetch: (target: unknown, given?: never) => bindings.refetch(unmirrored(target), given),
    errorsOf: (target: unknown) => call<(target: unknown) => unknown>(bindings.errorsOf)(unmirrored(target)),
    isStale: (target: unknown) => call<(target: unknown) => unknown>(bindings.isStale)(unmirrored(target)),
  };
}
