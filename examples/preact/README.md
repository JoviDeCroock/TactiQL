# Preact

The todos app in Preact (`runtime: '@tactiql/runtime/preact'` in
[`tactiql.config.ts`](tactiql.config.ts)), on a smaller schema whose `toggleTodo` returns a payload
wrapper, served by graphql-js inside the page ([`src/server.ts`](src/server.ts)). What differs
from [todos](../todos/README.md) is what to read here; for signals, read
[rick-and-morty](../rick-and-morty/README.md).

## Read these first

1. [`src/TodoList.tsx`](src/TodoList.tsx#L4-L23): props that change what the row's fragment
   fetches. `showAuthor` guards a read, so `author` is fetched only when `detailed` is on
   (`@include`); `comments` is an argument, so `first` is a variable of the list's query.
2. [`src/TodoItem.tsx`](src/TodoItem.tsx#L3-L24): the row. `toggleTodo` returns
   `ToggleTodoPayload { todo }`, which has no id, so the
   [optimistic value](src/TodoItem.tsx#L14) is the path to the todo inside it:
   `{ todo: { id, status } }`.
3. [`src/Viewer.tsx`](src/Viewer.tsx#L8-L28): one definition run by two components and by
   a plain function (`titleFor`, `api.fetch` with `cache-first`); what each reads is merged
   into the one query.

The list's query; the fragment carries the props as variables:

<!-- $ tactiql print src/TodoList.tsx -->
```graphql
# TodoListQuery (query) in src/TodoList.tsx
# id: 28a9af017b3cc3bfe4dd72c713ca3ce711380dec1c82519b1b4ff3c1b500d680
# $limit: Int = limit
# $comments: Int = detailed ? 1 : 0
# $detailed: Boolean! = !!(detailed)
# typenames: Comment, Todo, User
# includes TodoItem_todo from src/TodoItem.tsx (TodoItem)
query TodoListQuery($limit: Int, $comments: Int = 2, $detailed: Boolean!) {
  todos_10fafee0: todos(limit: $limit) {
    __typename
    id
    ...TodoItem_todo_cbe8fda7
  }
  viewer {
    __typename
    id  # key
    name
  }
}

fragment TodoItem_todo_cbe8fda7 on Todo {
  __typename
  author @include(if: $detailed) {
    __typename
    id  # key
    name
  }
  comments_6f3bf6b4: comments(first: $comments) {
    __typename
    body
    id
  }
  id
  status
  text
}
# why each field: pnpm exec tactiql print TodoListQuery --json --fields
```

`todo.author.name` is read under a prop; `tactiql why` says what guards it and where that comes from:

<!-- $ tactiql why src/TodoItem.tsx:18 -->
```text
src/TodoItem.tsx:18:36: todo.author
  selects Todo.author in fragment TodoItem_todo (src/TodoItem.tsx) at author
  in query TodoListQuery via TodoItem_todo: data.todos_10fafee0.author
    up to $limit todos
    fetched only when $detailed
      $detailed = !!(detailed), from "showAuthor" (src/TodoItem.tsx:18:8)

src/TodoItem.tsx:18:43: todo.author.name
  selects User.name in fragment TodoItem_todo (src/TodoItem.tsx) at author.name
  in query TodoListQuery via TodoItem_todo: data.todos_10fafee0.author.name
    up to $limit todos
    fetched only when $detailed
      $detailed = !!(detailed), from "showAuthor" (src/TodoItem.tsx:18:8)
```

Then [`AllTodos`](src/AllTodos.tsx) (a feed by offset, whose button says Retry after a page
failed), [`AddTodo`](src/AddTodo.tsx) and [`LatestTodo`](src/LatestTodo.tsx) (a mutation, and
a subscription with a reducer).

## Run it, and its test

```sh
pnpm install
pnpm --filter tactiql-example-preact dev      # http://localhost:5173
pnpm --filter tactiql-example-preact check    # tactiql check
pnpm --filter tactiql-example-preact build    # vite build
pnpm exec vitest run examples/preact        # from the repository root
```

[`test/e2e.test.ts`](test/e2e.test.ts) builds the app with the Vite plugin and uses it in
happy-dom ([`test/interact.tsx`](test/interact.tsx)): the viewer fetched once for the components
and `titleFor`, and a toggle shown checked while the server's answer is held back.
