import { startPages, startQuery } from '../graphql'; import { useMemo } from 'react';
import { FeedContext, ListContext, UserFeedContext, useFeed, useUserFeed } from './feedContextFeeds';
import { Add, Authors, Filtered, Footer, Rows, Toolbar, UserRows } from './feedContextReaders';

// The providers, in another module than the contexts and their readers.

export function Screen() {
  const feed = useFeed();
  const list = useMemo(() => ({ feed, filter: 'done' }), [feed]);
  return (
    <FeedContext.Provider value={feed}>
      <ListContext.Provider value={list}>
        <Toolbar />
        <Rows />
        <Authors />
        <Filtered />
        <Add />
      </ListContext.Provider>
    </FeedContext.Provider>
  );
}

/** Another provider of the same context, with a feed of a user's todos. */
export function UserScreen() {
  const viewer = startQuery().viewer!;
  const feed = useUserFeed(viewer);
  return (
    <UserFeedContext.Provider value={feed}>
      <p>{viewer.name}</p>
      <UserRows />
    </UserFeedContext.Provider>
  );
}

/** A second provider of FeedContext, with a feed of its own, written as React 19 does (<Context value>). */
export function OpenScreen() {
  const feed = startPages(
    (root, after: string | null = null) => root.todoPages({ first: 3, after, status: 'OPEN' }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return <FeedContext value={feed}><Rows /><Authors /><Footer /></FeedContext>;
}

/** No provider: the default. */
export function Bare() {
  return <Footer />;
}
