import { errorsOf, isStale, startPages, startQuery, type Query } from './graphql';

declare function isTokenValid(): boolean;

// Every root field is guarded by `signedIn`: nothing is sent when it is false.
export function Signed({ signedIn }: { signedIn: boolean }) {
  const query = startQuery();
  const viewer = signedIn ? query.viewer : null;
  return viewer?.name;
}

// Two root fields under different guards: sent when either holds.
export function Either({ a, b }: { a: boolean; b: boolean }) {
  const query = startQuery();
  return [a && query.viewer?.name, b && query.todos({ limit: 1 }).length];
}

// A root field read regardless: always sent.
export function Always({ a }: { a: boolean }) {
  const query = startQuery();
  return [a && query.viewer?.name, query.todos({ limit: 1 }).length];
}

// A child component taking the root spreads its fragment under the guard.
function ViewerName({ query }: { query: Query }) {
  return query.viewer?.name;
}
export function Spread({ show }: { show: boolean }) {
  const query = startQuery();
  return show ? <ViewerName query={query} /> : null;
}

// The guard cannot be decided where the query starts: fetched regardless, with a warning.
export function Undecided() {
  const query = startQuery();
  return isTokenValid() ? query.viewer?.name : null;
}

// A feed whose first page is excluded sends nothing.
export function Feed({ enabled }: { enabled: boolean }) {
  const feed = startPages(
    (query, after: string | null = null) => (enabled ? query.todoPages({ first: 2, after }) : null),
    (page) => (page?.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
    { partial: true, keepPrevious: true },
  );
  return [feed.pages.length, errorsOf(feed).length, isStale(feed)];
}

export function Partial() {
  const query = startQuery({ partial: true, keepPrevious: true, pollInterval: 1000 });
  return [query.viewer?.name, errorsOf(query).length, isStale(query)];
}

export function NotPartial() {
  const query = startQuery();
  return [query.viewer?.name, errorsOf(query).length];
}

export function OfData() {
  const query = startQuery({ partial: true });
  const viewer = query.viewer;
  return [viewer?.name, isStale(viewer as never)];
}

// Not a component and not a hook: a warning.
export function loadViewer() {
  return startQuery().viewer?.name;
}
export function Loader() {
  return <button onClick={() => loadViewer()}>Load</button>;
}

// Called while rendering only: fine, whatever its name.
function viewerName() {
  return startQuery().viewer?.name;
}
export function Named() {
  return viewerName();
}
