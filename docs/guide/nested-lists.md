# Lists inside an object

Load more of an author's todos or an issue's comments. Page one comes with the parent's query, so it
needs no request of its own. This page builds on [Lists and pagination](pagination.md).

## Load more of an object's list

Pass the object to `startPages()` first:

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

## How later pages find the parent

TactiQL uses the first of these that applies:

1. the query itself, when you pass `query` from `startQuery()`;
2. the call's own `refetchFrom: (query) => query.repository({ owner, name })`;
3. the config's `refetch`, which names a Query field that takes the type's key;
4. `node(id:)`, when the type implements `Node`;
5. the path that the parent's query took, with the same arguments.

`tactiql print` shows which one is used. When none works you get TACTIQL1165, with the config line
to add.

A `Board` without an id has no key, so later pages take the path of `BoardScreen`'s query:

```graphql schema
# added to the Todos schema
extend type Query {
  board(name: String!): Board
}

type Board {
  name: String!
  todoPages(first: Int!, after: String): TodoConnection!
}
```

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

## Details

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
