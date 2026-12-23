# Todos

Every feature of tactiql on a schema of its own, served by graphql-js inside the page
([`src/server.ts`](src/server.ts)), so it runs with no backend: a list with comments you can
show or hide, add, toggle, delete and "Mark all done"; a subscription to new todos; a search; a
feed of every todo that polls; a todo's details with the author's other todos. Read it after the
public-API examples: this is where mutations are.

## Read these first

1. [`src/TodoList.tsx`](src/TodoList.tsx#L9-L99): the main screen. One query
   (`query.todos({ limit })`, `query.viewer` and `query.openCount`), and its mutations: an
   [insert](src/TodoList.tsx#L28-L31) shown at once with every field the list's rows read (no
   comments yet, `[]`, and the viewer as author), a [delete](src/TodoList.tsx#L54) that hides
   the row while it runs (`remove: todo`), and ["Mark all done"](src/TodoList.tsx#L67-L86):
   `markDone(ids)` returns a Boolean, so what it changes is one typed `patch`: every open todo,
   `open.map((todo) => ({ __typename: 'Todo' as const, id: todo.id, status: 'DONE' }))`, and the
   open count no todo carries, `{ __typename: 'Query', openCount: query.openCount - open.length }`,
   shown while it runs and asked again from the server once it succeeds.
   It also provides the viewer to the rows through [a context](src/TodoList.tsx#L38) and preloads
   a todo's details [on hover](src/TodoList.tsx#L50).
2. [`src/TodoItem.tsx`](src/TodoItem.tsx#L11-L31): the row, a fragment component rendered by
   three lists (the list, the feed, the subscription's latest todo). Its toggle is a
   [value between two literals](src/TodoItem.tsx#L23): each arm is checked alone, the one the
   call has shows. It reads the viewer from the context, so the viewer's `id` is in the query of
   the component that provides it.
3. [`src/feeds.ts`](src/feeds.ts#L8-L11): a feed by cursor defined at module level
   (`definePages`), read in three places as one operation. [`AllTodos`](src/AllTodos.tsx#L19-L67)
   shows it and [polls](src/AllTodos.tsx#L23) every 30 seconds, asking for each loaded page
   again, with [`feed.error`](src/AllTodos.tsx#L46-L57) and "Retry", and "Refresh all" to ask
   now. A todo added there is the feed's first row at once
   ([`insert: { into: feed }`](src/AllTodos.tsx#L31)), and one removed there leaves it at once
   ([`remove: { from: feed }`](src/AllTodos.tsx#L42)). The App
   [preloads its first page](src/App.tsx#L58) when "Show all todos" is hovered or focused, so the
   click shows it at once; and [`report.ts`](src/report.ts#L9-L13) reads every page with
   `api.pages()` on the server ([`entry-server.tsx`](src/entry-server.tsx)).

The main screen's query, from the list, the row, the avatar and both context readers:

<!-- $ tactiql print TodoListQuery -->
```graphql
# TodoListQuery (query) in src/TodoList.tsx
# id: f2ae7f8a8ff890fcde9ce817fd78dfe197a5097d054bb2ae33c3c83b0fee8667
# $limit: Int = limit
# $showComments: Boolean! = !!(showComments)
# typenames: Comment, Todo, User
# merges TodoDetails_ViewerContext from src/TodoDetails.tsx (TodoDetails, read through ViewerContext) into TodoListQuery
# includes TodoItem_Avatar_user from src/TodoItem.tsx (Avatar)
# merges TodoItem_ViewerContext from src/TodoItem.tsx (TodoItem, read through ViewerContext) into TodoListQuery
# includes TodoItem_todo from src/TodoItem.tsx (TodoItem)
# merges TodoList_onToggle_t from src/TodoList.tsx (TodoList, what TodoItem passes to onToggle) into TodoItem_todo
query TodoListQuery($limit: Int, $showComments: Boolean!) {
  openCount
  todos_10fafee0: todos(limit: $limit) {
    __typename
    comments_f42f3e5c: comments(first: 2) @include(if: $showComments) {
      __typename
      author {
        __typename
        id  # key
        name
      }
      body
      id
    }
    id
    status
    ...TodoItem_todo
  }
  viewer {
    __typename
    avatar_70424ad1: avatar(size: 24)
    id
    name
  }
}

fragment TodoItem_Avatar_user on User {
  __typename
  avatar_70424ad1: avatar(size: 24)
  id
  name
}

fragment TodoItem_todo on Todo {
  __typename
  author {
    __typename
    id
    ...TodoItem_Avatar_user
  }
  id
  status
  text
}
# why each field: pnpm exec tactiql print TodoListQuery --json --fields
```

The row's `todo.author.id === viewer?.id` reads from two places, a fragment and a context;
`tactiql why` says where each one is selected:

<!-- $ tactiql why src/TodoItem.tsx:28 -->
```text
src/TodoItem.tsx:28:13: todo.author
  selects Todo.author in fragment TodoItem_todo (src/TodoItem.tsx) at author
  in subscription LatestTodo_todoAddedSubscription via TodoItem_todo: data.todoAdded.author
  in query TodoListQuery via TodoItem_todo: data.todos_10fafee0.author
    up to $limit todos
  in query feeds_allTodosPagesQuery via AllTodos_allTodos → TodoItem_todo: data.todoPages_adc87858.edges.node.author
    up to 2 todoPages.edges

src/TodoItem.tsx:28:20: todo.author.id
  selects User.id in fragment TodoItem_todo (src/TodoItem.tsx) at author.id
  in subscription LatestTodo_todoAddedSubscription via TodoItem_todo: data.todoAdded.author.id
  in query TodoListQuery via TodoItem_todo: data.todos_10fafee0.author.id
    up to $limit todos
  in query feeds_allTodosPagesQuery via AllTodos_allTodos → TodoItem_todo: data.todoPages_adc87858.edges.node.author.id
    up to 2 todoPages.edges

src/TodoItem.tsx:28:35: viewer?.id
  selects User.id in fragment TodoItem_ViewerContext (src/TodoItem.tsx) at id
  in query TodoListQuery via TodoItem_ViewerContext: data.viewer.id
```

Asked whether a field of `Todo` can go, `tactiql usage` lists what the app's operations fetch
of it, with the reads that make each field fetched (`--unused`: the fields nothing fetches):

<!-- $ tactiql usage Todo -->
```text
Fields fetched by this app's operations (1 type; other clients of the API are not seen):

Todo
  author    8 reads in 4 modules · 9 operations
  comments  3 reads in 3 modules · 3 operations
  id        14 reads in 5 modules · 12 operations
  status    4 reads in 3 modules · 8 operations
  text      9 reads in 6 modules · 10 operations
```

Then [`LatestTodo`](src/LatestTodo.tsx) (a subscription, its latest event and a reducer over
them), [`Search`](src/Search.tsx) (a union narrowed on `__typename`, `keepPrevious`),
[`TodoDetails`](src/TodoDetails.tsx) (a definition from [`details.ts`](src/details.ts) and a
list that belongs to the author), [`TodoPage`](src/TodoPage.tsx) (a part that may come later:
the comments are a query of their own under `<Suspense>`, preloaded together with the header by
[`preloadTodoPage`](src/pageQueries.ts)), and [`entry-server.tsx`](src/entry-server.tsx) (the same app
rendered to HTML). [`tactiql.config.ts`](tactiql.config.ts) turns on persisted operations: a build
writes `persisted-operations.json`, and the in-page server answers ids.

## Run it, and its tests

```sh
pnpm install
pnpm --filter tactiql-example-todos dev      # http://localhost:5173
pnpm --filter tactiql-example-todos check    # tactiql check
pnpm --filter tactiql-example-todos build    # vite build, with persisted-operations.json
pnpm --filter tactiql-example-todos test     # the screens on the fixture client
```

- [`test/App.test.tsx`](test/App.test.tsx): `TodoList` and `AllTodos` on `mockClient()`, its
  fields functions over one list so a mutation changes what a refetch reads. "Mark all done"
  shows at once and the list is asked again after it; the toggle shows its arm; a poll tick asks
  for both loaded pages again (`refetch: poll`); a todo added to the feed is its first row and one
  removed leaves it, each while its mutation runs.
- [`test/TodoPage.test.tsx`](test/TodoPage.test.tsx): both requests of `TodoPage` go out together;
  the header shows while the comments are still on their way (`tactiql agents later-parts`).
- [`test/e2e.test.ts`](test/e2e.test.ts): the app built by the Vite plugin, rendered on the
  server and used in happy-dom, with and without persisted operations; the hover's preload
  (one first page, no fallback on the click) and the server's `api.pages()` loop.
- [`test/fixtures.test.ts`](test/fixtures.test.ts) and
  [`test/screen-fixtures.test.ts`](test/screen-fixtures.test.ts): what `tactiql print --fixture`
  prints, pasted as it is, renders every screen.
