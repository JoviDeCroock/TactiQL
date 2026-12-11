# nogql agents pagination: lists loaded page by page

Three ways, from the least machinery to the most:

- **Page numbers**: the page is a query argument, `query.todos({ limit, offset: page * limit })`. One page on
  screen at a time (set it in `startTransition` to keep the current page while the next loads).
- **Pages as components**: a component per page, each with its own `startQuery()`, and a parent that keeps the
  cursors. Each page suspends and is cached on its own.
- **`startPages()`**: one list, loaded page by page, kept consistent. Never fetch a second page by hand and
  concatenate it: the first page's data and the second's would come from two queries the cache updates apart.

## `startPages()`

```tsx
// src/AllTodos.tsx
import { refetch, startPages } from './graphql';
import { TodoRow } from './TodoRow';

export function AllTodos() {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return (
    <section>
      <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <TodoRow key={edge.cursor} todo={edge.node} />)}</ul>
      {feed.error && <p>{feed.error.message}</p>}
      {feed.hasMore && <button disabled={feed.loading} onClick={() => feed.loadMore()}>More</button>}
      <button onClick={() => refetch(feed)}>Refresh</button>
    </section>
  );
}

// src/TodoRow.tsx
import type { Todo } from './graphql';
export function TodoRow({ todo }: { todo: Todo }) {
  return <li>{todo.text}</li>;
}

// src/RecentTodos.tsx
import { startPages } from './graphql';
export function RecentTodos() {
  const feed = startPages(
    // One more than shown: a next page exists only when the 11th came back.
    (query, offset = 0) => query.todos({ limit: 11, offset }),
    (page, offset) => (page.length > 10 ? offset + 10 : undefined),
  );
  return feed.pages.flatMap((page) => page.slice(0, 10)).map((todo) => <p key={todo.id}>{todo.text}</p>);
}
```

```graphql
query AllTodos_feedPagesQuery($after: String) {
  todoPages_2e050dfb: todoPages(after: $after, first: 10) { edges { cursor node { id ...TodoRow_todo } } pageInfo { endCursor hasNextPage } }
}
query RecentTodos_feedPagesQuery($offset: Int) { todos_182860f7: todos(limit: 11, offset: $offset) { id text } }
```

- **Two inline functions** (NOGQL1060): the page function reads one page; its second parameter is the page
  parameter, with the first page's as its default (a cursor, an offset or an id, never schema data: NOGQL1065).
  The next function returns the next page's parameter, or `null`/`undefined` when there is none. Neither
  starts another operation (NOGQL1061). Values the page function captures are variables, known when a page is
  requested (NOGQL1004).
- It returns `{ pages, hasMore, loading, error, loadMore }`. The first page suspends like a first load;
  `loadMore()` does not: it sets `loading`, then `error` when the page fails (the pages stay; call it again to
  retry). Calls while a page loads share it.
- A feed can be returned by a hook or handed to a component as a prop typed `Pages<TodoConnection>` (from the
  generated module) or `ReturnType<typeof useFeed>`: what the receiver reads of each page is selected.
- The list is kept one list: an object shows once; when page one changes its members, or a page's next
  parameter changes, the pages after it are asked again (`requestLog` reason `consistency`), and the last
  consistent list stays on screen meanwhile (`isStale(feed)` true).
- A new captured value (`status` from a filter) starts over from the first page, which suspends.
- `refetch(feed)` loads every loaded page again, then shows them together.
- Costs: one request per page; with urql's document cache a mutation returning a type the pages contain
  refetches every loaded page (`nogql print <mutation>` says which queries it asks again).
- Adding or removing an item: `insert: { into: feed, value }`, `remove: { from: feed, value }` or `remove: todo`
  (`nogql agents mutations`).
- A list read from its end (a chat): `startPages(page, { previous: (page) => page.pageInfo.hasPreviousPage ? page.pageInfo.startCursor : null })`
  with `last`/`before`; `feed.hasPrevious`, `feed.loadPrevious()`; `feed.pages` oldest first. An insert names its end
  (`at: 'end'` for a message sent, NOGQL1296); `{ next, previous }` together is NOGQL1295 (start two feeds).

## A list that belongs to something

Given schema data first, `startPages(author, ...)` reads the list from it: page one comes with the parent's
query (no request of its own, and in its preload and its server render), later pages read the parent again by
its key (`node(id:)`, the call's `refetchFrom`, or the config's `refetch: { Board: 'board' }`; none: NOGQL1165).

```tsx
// src/AuthorTodos.tsx
import { startPages, type User } from './graphql';

export function AuthorTodos({ author }: { author: User }) {
  const feed = startPages(
    author,
    (author, after: string | null = null) => author.todoPages({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return (
    <>
      <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text}</li>)}</ul>
      {feed.hasMore && <button disabled={feed.loading} onClick={() => feed.loadMore()}>More</button>}
    </>
  );
}

// src/TodoAuthor.tsx
import { startQuery } from './graphql';
import { AuthorTodos } from './AuthorTodos';

export function TodoAuthor({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return todo && <AuthorTodos author={todo.author} />;
}
```

- The page function uses its first parameter, the page parameter with a literal default (NOGQL1168), and what a
  fragment argument may be (props, literals). Local state (a search box) is NOGQL1167: such a list is its own
  `startPages((query, after = null) => ...)`. The source is schema data the function received (NOGQL1169),
  never `null` there (NOGQL1235), and the page function reads no other schema data (NOGQL1170).
- In server components: a standalone feed is a client component's, under `<Hydrate>` (the HTML pass sends its
  first page); a nested one rides in the definition's query (`nogql agents server-components`).
