import { startPages, type User } from '../graphql'; import { createContext, useContext } from 'react';

// Feeds kept in a context: a list screen shares its feed with a toolbar, the rows and an "add" form.

export function useFeed() {
  return startPages(
    (root, after: string | null = null) => root.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
}
export type Feed = ReturnType<typeof useFeed>;

/** A feed under a parent's object: its first page comes with the parent's query. */
export function useUserFeed(user: User) {
  return startPages(
    user,
    (user, after: string | null = null) => user.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
}
export type UserFeed = ReturnType<typeof useUserFeed>;

/** Provided by two screens, each with its own feed. */
export const FeedContext = createContext<Feed | null>(null);
/** The feed inside an object, with what the screen filters by. */
export const ListContext = createContext<{ feed: Feed; filter: string } | null>(null);
/** A nested feed. */
export const UserFeedContext = createContext<UserFeed | null>(null);
/** Nothing in the project provides it. */
export const UnprovidedContext = createContext<Feed | null>(null);

/** A hook of the project returning what a context holds. */
export function useFeedContext() {
  return useContext(FeedContext)!;
}
