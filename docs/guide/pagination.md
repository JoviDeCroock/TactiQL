# Lists and pagination

Load a list page by page: with page numbers, a "More" button, or a chat that scrolls up to older
messages.

On this page:

- [Pagination](#pagination): choose a form, and the `startPages()` feed
- [Changing a feed's items](#changing-a-feeds-items)
- [A list read from its end](#a-list-read-from-its-end--previous-), such as a chat
- [A list defined outside components](#a-list-defined-outside-components-definepages), for a loader
  or a script
- [A list that belongs to something](#a-list-that-belongs-to-something), such as an author's todos

## Pagination

| You want | Use |
| --- | --- |
| Page numbers, one page on screen | A query argument: `query.todos({ limit, offset: page * limit })`. See [pattern 6](patterns.md#patterns) |
| One growing list with "More" or infinite scroll | [`startPages()`](#a-feed-with-startpages) |
| Each page to load, cache and fail by itself | [A component per page](#a-component-per-page) |

### A feed with `startPages()`

`startPages()` takes two functions, written in the call. The first reads one page. Its second
parameter is the cursor or offset, and the default value is the first page's. The second function
returns the next page's cursor, or `null` when there is none.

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
      {feed.error && <p>The next todos could not load. <button onClick={() => feed.retry()}>Try again</button></p>}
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

`AllTodos` uses cursors and `RecentTodos` uses offsets. With offsets, ask for one item more than you
show: a next page exists only when the extra one came back.

Each feed becomes one query, which runs once per page:

```graphql
query AllTodos_feedPagesQuery($after: String) {
  todoPages_2e050dfb: todoPages(after: $after, first: 10) {
    edges {
      cursor
      node {
        id
        ...TodoRow_todo
      }
    }
    pageInfo {
      endCursor
      hasNextPage
    }
  }
}
```

### What a feed gives you

| Member | What it does |
| --- | --- |
| `pages` | The pages loaded so far. The first one suspends, and its error goes to the [`QueryBoundary`](loading.md#loading-and-errors) |
| `hasMore` | Whether there is a next page |
| `loadMore()` | Loads the next page without suspending. The promise resolves when the page is in or failed, and never rejects |
| `loading` | `true` while `loadMore()` runs |
| `error` | Set when a page fails. The loaded pages stay. `error.during` says what the feed was doing |
| `retry()` | Does what failed again |

`startPages()` also takes [options](loading.md#query-options) as its third argument: `keepPrevious`,
`pollInterval`, `partial` and `directives`.

**Refresh** with `refetch(feed)`. It loads the pages again from the first, up to as many as were
loaded, and shows them together once all are in. When it fails, the promise rejects and the old list
stays.

**When a value changes** that the first function uses, such as a filter, the list starts over from
page one and suspends. With `keepPrevious`, the old pages stay until the new first page is in.

**Pass a feed on** as a prop typed `Pages<TodoConnection>`, with `Pages` from the generated module,
or return it from a hook. What the receiver reads is fetched on every page.

### A component per page

Here each page starts its own query, and the parent keeps the cursors:

```tsx
// src/TodoPages.tsx
import { Suspense, useState } from 'react';
import { startQuery } from './graphql';
function TodoPage({ after, onMore }: { after: string | null; onMore?: (after: string) => void }) {
  const { edges, pageInfo } = startQuery().todoPages({ first: 10, after });
  const more = onMore && pageInfo.endCursor && <button onClick={() => onMore(pageInfo.endCursor!)}>More</button>;
  return <>{edges.map((edge) => <li key={edge.cursor}>{edge.node.text}</li>)}{more}</>;
}
export function TodoPages() {
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const pages = cursors.map((after, index) => (
    <Suspense key={after} fallback={<li>Loading…</li>}>
      <TodoPage after={after} onMore={index === cursors.length - 1 ? (next) => setCursors([...cursors, next]) : undefined} />
    </Suspense>
  ));
  return <ul>{pages}</ul>;
}
```

### Details

**Requests after a mutation.** A mutation that returns a type in the list asks every loaded page
again, one request per page, with urql's default cache. An [insert or
remove](#changing-a-feeds-items) can avoid that.

**The list stays consistent.** An object shows once, also when it moved between pages. When a
refreshed page changes which items it has, the pages after it are asked again, and the old list
stays until they are in. If one fails, the whole old list stays and `error` is set. Items without
key fields are shown as the server sent them.

**The page parameter** is a cursor, an offset or an id, never schema data (TACTIQL1065). Values the
first function captures must be known when a page is requested (TACTIQL1004).

**The two functions** are written inline (TACTIQL1060) and start no other operation (TACTIQL1061).

**Partial data.** A page that arrives with errors counts as failed unless the feed has
`partial: true`.

**`hasNextPage` and `hasPreviousPage`.** The connection spec only requires `hasNextPage` to be
accurate when you page with `first` and `after`, and `hasPreviousPage` with `last` and `before`. Use
the matching pair.

## Changing a feed's items

Name the feed in a mutation's `insert` or `remove`, as for [other
lists](lists.md#remove-and-insert):

```tsx
// src/EditableTodos.tsx
import { startMutation, startPages, temporaryId } from './graphql';

export function EditableTodos() {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  const mutation = startMutation();
  // The server puts a new todo first: nothing to ask again.
  const add = (text: string) =>
    mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text }, at: 'start' }, refetch: false });
  return (
    <ul>
      {feed.pages.flatMap((page) => page.edges).map(({ node: todo }) => (
        <li key={todo.id}>
          {todo.text} <button onClick={() => mutation.deleteTodo({ id: todo.id }, { remove: { from: feed, value: todo } })}>Delete</button>
        </li>
      ))}
      <li>
        <button onClick={() => add('Another one')}>Add</button>
      </li>
    </ul>
  );
}
```

With `refetch: false`, the row appears and no page is asked again. Without it, the page that got the
row is asked again, and then the pages after it, one after the other.

**After a removal with offsets**, the server's later rows move up by one. The next `loadMore()`
therefore asks the affected pages again before it loads the next one, so no row is skipped. Cursors
don't have this problem.

## A list read from its end: `{ previous }`

A chat opens at its newest messages, and the reader scrolls up for older ones. Pass `{ previous }`
in place of the second function. It returns the cursor of the page *before* a page. This sample's schema
has a `messages` connection that takes `last` and `before`.

```tsx
// src/Chat.tsx
import { startMutation, startPages, temporaryId } from './graphql';

export function Chat({ channel }: { channel: string }) {
  const feed = startPages(
    (query, before: string | null = null) => query.messages({ channel, last: 20, before }),
    { previous: (page) => (page.pageInfo.hasPreviousPage ? page.pageInfo.startCursor : null) },
  );
  const mutation = startMutation();
  const send = (text: string) =>
    mutation.sendMessage({ channel, text }, { insert: { into: feed, value: { id: temporaryId(), text }, at: 'end' } });
  return (
    <section>
      {feed.hasPrevious && <button disabled={feed.loading} onClick={() => feed.loadPrevious()}>Earlier</button>}
      <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.cursor}>{edge.node.text}</li>)}</ul>
      <button onClick={() => send('hi')}>Send</button>
    </section>
  );
}
```

`hasPrevious` and `loadPrevious()` take the place of `hasMore` and `loadMore()`. `feed.pages` is in
list order: the oldest loaded page comes first, and the newest last.

**Adding a message.** An insert must say which end it goes to (TACTIQL1296). `at: 'end'` shows the
message at once, below the newest. With cursors, no page is asked again. With offsets counted from
the end, every page is.

**Messages from others.** Give a subscription the same option:

```tsx fragment
startSubscription().messageAdded({ channel }, { insert: { into: feed, at: 'end' } });
```

A message that this page sent shows once. See [A subscription's events in a
list](subscriptions.md#a-subscriptions-events-in-a-list).

**With Graphcache**, a mutation that returns a new object makes the cache ask for the lists of its
type again. An updater for the mutation's field, even an empty one, prevents that.

**Both directions in one feed** is not supported yet (TACTIQL1295). For a list opened in its middle,
start two feeds from the same cursor, one each way.

**In tests**, the fixture's field function gets `last` and `before`. `tactiql print --fixture`
writes a fixture with one earlier page, which is empty.

## A list defined outside components: `definePages()`

Define the feed at the top of a module when a route loader, a hover handler or a script needs it
too. It takes the same two functions, plus at most one argument after the page parameter.

```tsx
// src/feeds.ts
import { definePages, type Status } from './graphql';

export const todoFeed = definePages(
  (query, offset = 0, status: Status = 'OPEN') => query.todos({ status, limit: 10, offset }),
  (page, offset) => (page.length === 10 ? offset + 10 : null),
);

// src/OpenTodos.tsx
import { useClient } from 'urql';
import { connect, startPages } from './graphql';
import { todoFeed } from './feeds';

export function OpenTodos({ status }: { status: 'OPEN' | 'DONE' }) {
  const feed = startPages(todoFeed, status);
  const api = connect(useClient());
  // Hovering the other tab starts its first page; the click usually finds it in the cache.
  const other = status === 'OPEN' ? 'DONE' : 'OPEN';
  return (
    <section>
      <button onMouseEnter={() => void api.preload(todoFeed, other)}>{other}</button>
      <ul>{feed.pages.flat().map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>
      {feed.hasMore && <button onClick={() => feed.loadMore()}>More</button>}
    </section>
  );
}

// src/export.ts
import type { Client } from '@urql/core';
import { connect } from './graphql';
import { todoFeed } from './feeds';

export async function doneTexts(client: Client): Promise<string[]> {
  const texts: string[] = [];
  for await (const page of connect(client).pages(todoFeed, 'DONE')) texts.push(...page.map((todo) => `${todo.text} (${todo.author.name})`));
  return texts;
}
```

```graphql
query feeds_todoFeedPagesQuery($status: Status, $offset: Int) {
  todos_0daaf967: todos(limit: 10, offset: $offset, status: $status) {
    author {
      id
      name
    }
    id
    text
  }
}
```

| Where | Call | What it does |
| --- | --- | --- |
| A component | `startPages(definition, arg, options?)` | The same feed as above. Components with the same argument share its pages |
| Before a render | `api.preload(definition, arg)` | Loads the first page, which the next render uses |
| Any code | `api.pages(definition, arg, options?)` | Yields every page to a `for await` loop, one request each. Leaving the loop stops. A page with an error rejects it |
| Signals | `api.live(definition, arg)` | See [Queries as signals](signals.md) |

A few things to know:

- Every reader's fields are in the one query. In the example, the script's `author.name` is fetched
  for the component too.
- Pass several values as one object. What the functions may read is the same as for
  [`defineQuery()`](definitions.md#queries-outside-components).
- `startQuery()` and `api.fetch()` don't take a feed definition (TACTIQL1150).
- `definePages(page, { previous })` defines a list read from its end.

## A list that belongs to something

For an author's todos or an issue's comments, pass the object to `startPages()` first. Page one then
comes with the parent's query, so it needs no request of its own.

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

The parent's query holds page one. Later pages find the author again by its key:

```graphql
query TodoAuthorQuery($id: ID!) {
  todo_ddac779b: todo(id: $id) {
    author {
      id
      ...AuthorTodos_author
    }
    id
  }
}

fragment AuthorTodos_author on User {
  id
  todoPages_2e050dfb: todoPages(after: null, first: 10) {
    edges {
      node {
        id
        text
      }
    }
    pageInfo {
      endCursor
      hasNextPage
    }
  }
}

query AuthorTodos_feedPagesQuery($id: ID!, $after: String) {
  node_ddac779b: node(id: $id) {
    id
    ... on User {
      todoPages_2e050dfb: todoPages(after: $after, first: 10) {
        edges {
          node {
            id
            text
          }
        }
        pageInfo {
          endCursor
          hasNextPage
        }
      }
    }
  }
}
```

Use the plain `startPages((query, after = null) => ...)` for a list that depends on local state,
such as a search box (TACTIQL1167).

### How later pages find the parent

TactiQL uses the first of these that applies:

1. the query itself, when you pass `query` from `startQuery()`;
2. the call's own `refetchFrom: (query) => query.repository({ owner, name })`;
3. the config's `refetch`, which names a Query field that takes the type's key;
4. `node(id:)`, when the type implements `Node`;
5. the path that the parent's query took, with the same arguments.

`tactiql print` shows which one is used. When none works you get TACTIQL1165, with the config line
to add.

A `Board` here has no id, so later pages take the path of `BoardScreen`'s query:

```tsx
// src/BoardTodos.tsx
import { startPages, type Board } from './graphql';

export function BoardTodos({ board }: { board: Board }) {
  const feed = startPages(
    board,
    (board, after: string | null = null) => board.todoPages({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text}</li>)}</ul>;
}

// src/BoardScreen.tsx
import { startQuery } from './graphql';
import { BoardTodos } from './BoardTodos';

export function BoardScreen({ name }: { name: string }) {
  const board = startQuery().board({ name });
  return board && <BoardTodos board={board} />;
}
```

```graphql
query BoardScreen_BoardTodos_feedPagesQuery($after: String, $name: String!) {
  board_023fdf6d: board(name: $name) {
    todoPages_2e050dfb: todoPages(after: $after, first: 10) {
      edges {
        node {
          id
          text
        }
      }
      pageInfo {
        endCursor
        hasNextPage
      }
    }
  }
}
```

A path can lead to another object later, for example `viewer.currentProject` after the user
switched. The new page is then not added, and `error` says why until you refetch. Name a key in the
config to avoid that:

```ts
// tactiql.config.ts
import { defineConfig } from '@tactiql/compiler';

export default defineConfig({
  schema: 'schema.graphql',
  keys: { Board: ['name'] },
  refetch: { Board: 'board' },
});
```

### How a nested feed behaves

- **Page one follows the parent.** When the parent refetches and page one has other items, the pages
  after it are asked again.
- **`refetch(feed)`** asks for every page, page one included, without the parent's query.
- **Another parent**, such as a new `author` prop, starts the list over from that object's page one,
  which is already loaded. Nothing suspends.
- **Errors inside the list** throw to the `QueryBoundary`, unless both the feed and the parent's
  query have `partial: true`. Then `errorsOf(feed)` lists them.
- **The parent must be there.** Passing `null` or `undefined` is an error (TACTIQL1235). Render the
  component only when you have the object.
- **The page function** may use props, literals and [values every query can
  compute](components.md#values-every-query-can-compute). The page parameter's default must be a
  literal (TACTIQL1168), and it reads no other schema data (TACTIQL1170).

---

Next: [Definitions and preloading](definitions.md) · [All guides](README.md)
