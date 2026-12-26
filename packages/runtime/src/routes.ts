/**
 * Routes of nested feeds whose entity has no key lookup: later pages read it again by the
 * path the parent's query took to it (`startPages(project, ...)` under
 * `viewer { project(id: $id) }`), with the values that request was sent with. The parent's
 * compiled operation lists them (`OperationArtifact.routes`); each of its results, whoever
 * it is handed to (a hook, `api.fetch`, a live query, a preload, a restored result), notes
 * the entity at each path with its route here, as it passes the client (see `observed` in
 * reasons.ts). `startPages()` reads the note of the object it is given: no search, and no
 * value computed again later.
 */
import type { Operation, OperationResult } from '@urql/core';
import { artifactOf, type FeedRoute } from './index.ts';

/** What a result noted on an entity: the route, the variables of its pages operation the path reads, and the parent's request. */
export interface RouteNote {
  readonly route: FeedRoute;
  readonly variables: Readonly<Record<string, unknown>>;
  /** The parent's operation and query key (the path to the entity in its data is `route.path`). */
  readonly parent: string;
  readonly key: number;
}

/** Each entity's notes, by the feed's pages operation. */
const notes = new WeakMap<object, Map<string, RouteNote>>();

/**
 * Notes the entities of a query result at the paths of its operation's routes: the operation
 * as it was started (a cache exchange hands results out with a document of its own).
 */
export function noteRoutes(operation: Operation, result: OperationResult): void {
  const { data } = result;
  if (data == null || operation.kind !== 'query') return;
  const artifact = artifactOf(operation.query);
  if (!artifact?.routes) return;
  const sent = operation.variables as Record<string, unknown> | undefined;
  for (const route of artifact.routes) {
    let entity: unknown = data;
    for (const key of route.path) entity = typeof entity === 'object' && entity !== null ? (entity as Record<string, unknown>)[key] : undefined;
    if (typeof entity !== 'object' || entity === null) continue;
    const variables: Record<string, unknown> = {};
    for (const [own, theirs] of Object.entries(route.bind)) if (sent && Object.hasOwn(sent, theirs)) variables[own] = sent[theirs];
    let byFeed = notes.get(entity);
    if (!byFeed) notes.set(entity, (byFeed = new Map()));
    byFeed.set(route.feed, { route, variables, parent: artifact.name, key: operation.key });
  }
}

/** The note of a feed's route on the object its page one is (the original, not a copy the overlays made). */
export function noteOf(entity: unknown, feed: string): RouteNote | undefined {
  return typeof entity === 'object' && entity !== null ? notes.get(entity)?.get(feed) : undefined;
}
