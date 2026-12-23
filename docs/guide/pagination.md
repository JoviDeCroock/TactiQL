# Lists and pagination

Feeds with `startPages()`: offsets, cursors, lists that belong to an object.

## Pagination

Three ways, from the least to the most machinery ([pattern 6](queries.md#patterns), the code below, and [pattern 7](queries.md#patterns)):

- **Page numbers**: the page is a query argument (`query.todos({ limit, offset: page * limit })`).
  One page is on screen at a time. With React, set the page in `startTransition` to keep
  the current page on screen while the next loads; Preact shows the fallback.
- **Pages as components**: a component per page, each with its own `startQuery()`, and a
  parent that keeps the cursors (`<TodoPage after={cursor} />`). Each page is its own
  request and cache entry, and suspends on its own.
- **`startPages()`**: one list, loaded page by page.

A list that belongs to something (an issue's comments, an author's todos) is
`startPages(author, ...)`: its first page comes with the parent's query
([below](#a-list-that-belongs-to-something)). A list that code outside a component reads
too (a route loader preloading its first page, a script reading every page) is a feed
definition, `definePages()` ([below](#a-list-defined-outside-components-definepages)).

Pages as components: each page starts its own query; the parent keeps the cursors.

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

One list with `startPages()`:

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

```graphql
query AllTodos_feedPagesQuery($after: String) {
  todoPages_2e050dfb: todoPages(after: $after, first: 10) { edges { cursor node { id ...TodoRow_todo } } pageInfo { endCursor hasNextPage } }
}
query RecentTodos_feedPagesQuery($offset: Int) { todos_182860f7: todos(limit: 11, offset: $offset) { id text } }
```

- The first function reads one page from its query; its second parameter is the page
  parameter, and its default is the first page's. It is the body of its own operation,
  `<Function>_<binding>PagesQuery` (`PagesQuery` when the result is not assigned to a
  name), run once per page. The page parameter and the values it captures become
  variables, computed for each page, so they must be known when a page is requested
  (TACTIQL1004); conditions on them become `@include`.
- The second function gets a page and its parameter and returns the next page's
  parameter, or `null` or `undefined` when there is none: a public API's `null` cursor
  (`endCursor`, `info.next`) ends the feed as it is. What it reads from the page is selected;
  keep it free of effects. Its parameter is the page's own parameter, so a fragment
  argument or a condition computed from it is a page variable too. Both functions are written inline (TACTIQL1060) and start no
  other operation (TACTIQL1061). The page parameter is a cursor, an offset or an id, never
  schema data (TACTIQL1065).
- `startPages()` returns `{ pages, hasMore, loading, error, loadMore }`. Reads of `pages`
  (`flatMap`, `map`, passing an item to a component) select fields like reads of query
  data, and so do reads of a feed a hook returns (alone, in an object or in a tuple such as
  `[feed, remove]`), of `pages` taken apart with an array pattern, and of a feed handed to a component as a
  prop typed as one (`feed: Pages<TodoConnection>`, `Pages` of the generated module, or
  `ReturnType<typeof useFeed>`): what it reads of each page is selected on every page, and
  it can `insert: { into: feed }`.
- The first page suspends like a query's first load: with errors it throws to the
  `QueryBoundary`, with partial data too unless the feed has `partial: true` ([Errors](queries.md#errors)). `loadMore()`
  does not suspend: it sets `loading`, then `error` when the page fails (the pages stay;
  call it again to retry), and resolves when the page is in or failed; it never rejects.
  Calls while a page loads share it. Any later page with partial data (a field failed) is
  a page that failed, unless the feed has `partial: true`.
- Every loaded page stays subscribed. When a page changes, the parameter of the page after
  it is computed again: when it differs, the following pages are requested again with the
  new parameters, and `pages` keeps the last consistent list until they are in. A page that
  says there is no more drops the pages after it. When page one changes its members (the
  keys of its items, in order: a cache added or removed one), the pages after it are asked
  for again; when only fields of its items changed (an edit a normalized cache patched in,
  a refetch that brought the same items), they are not. Items without key fields count as
  changed when their data did.
- After a mutation with `insert: { into: feed }`, the page the row went into is asked again first,
  and the pages after it one after the other, each with the parameter of the page before it:
  one request per page. They are asked whatever that page brings back, even the same items (the
  server put the row further down). In a nested feed the page asked first is page one, through its
  parent's query. The pages before the last one an insert `at: 'end'` went into are not asked: a row
  at the end moves none of their boundaries, and what the result changed on them shows from the
  result (a normalized cache may still read them again after a new object of their type). A
  mutation that returns a new object without an `insert` asks the loaded pages at once, and a
  page whose cursor turns out to have changed a second time; so does an insert for another
  `startPages()` over the same field with other arguments (another list, see
  [Mutations](mutations.md)). One whose page one reads the field with the same argument values
  (a tag from a prop beside the literal) is the same list: a row inserted at the start shows in
  it too, and with `refetch: false` stays there until it is next asked. Two renders of one feed
  share its pages and its requests.
- A list never has an object twice: an object (by its key fields, an edge by its node's)
  shows once, at its first place. Pages that overlap (the server's list changed between
  their requests: a row added ahead of an offset, a row that moved) are of different
  lists, so the feed asks for its loaded pages again, once, showing each object once
  meanwhile with `isStale(feed)` true; when they still overlap, that list stays. When that
  refresh fails, the list stays and `error` is set (`refetch(feed)` asks again); a
  `refetch(feed)` called while it runs shares it, and its promise rejects instead. An offset
  feed that asks for one more than it shows (`limit: 11`, next offset `offset + 10`) has that
  one in both pages by design: no overlap, both keep it. Which those are is read from the
  server's pages, so an optimistic `insert` or `remove` changes neither. The other way, a
  gap: a row removed with `refetch: false` (or by a subscription's event) from a loaded page
  of a feed paged by offsets (its next page parameter a number) moves the server's later rows
  up by one, so the next `loadMore()` asks that page and the ones after it again first, then
  the next page after them (`consistency`, rule `removed`); nothing is asked at the delete.
  A feed paged by cursors names its next page by an item, which the removal does not move.
  Page one of a nested feed is its parent's: a row removed from it moves the next offset
  until the parent's query is read again. Objects of types
  without key fields show as the server sent them. The list is the one the page function
  returns, or holds (`{ list }`, `{ items, total }`, a tuple, an object of the data that
  holds lists), or makes of its items (`list.filter(...)`); each list of a page that has
  two counts on its own. A page function that makes new objects
  (`list.map((todo) => ({ ...todo }))`) is read at the lists of key-field types its query
  selects, outside lists. A nested feed's page one has its parent's errors inside that list.
- No page is shown from a request sent before the request of a page ahead of it: such a
  page may predate an insertion or removal that moved items across its boundary, so it is
  requested again first. Pages refreshed together (by the cache, after a mutation) are
  shown together. A page loaded with `loadMore()` while the list is being refetched is
  requested again against the refetched pages before it is shown.
- When a page fails to refresh, the whole list on screen stays as it was until the page
  is in: `error` is set (during `refetch(feed)` its promise rejects instead), and
  `loadMore()` or another `refetch(feed)` asks for the page again.
- When a captured value changes (`query.todoPages({ first, after, status })` with a new
  `status`), the list starts over from the first page, which suspends. The second function
  runs with each render's values: when what it says about the loaded pages changes (a
  lower cap), the list is cut or reloaded from the first page whose parameter differs.
- `refetch(feed)` loads the pages again from the first, one after the other, up to as many
  as are loaded (fewer when the list got shorter), and shows the new list once all are in.
  Calls while one runs share it, unless this client sent or settled a mutation since it
  started: the call then starts again, and both promises resolve with that one. When it
  fails it rejects, and the list stays as it was. It resolves only on answers to requests
  sent since it started, or on their way when it started (shared, as by `refetch(query)`,
  when sent after this client's last mutation), never on what a cache had, nor on an answer
  to a request sent before that mutation that arrives first,
  whenever it is called, a layout effect right after mount included. A `loadMore()` started
  meanwhile, before or after it, appends its page behind the refreshed ones (asked for again
  when it came from before the refresh): a list on screen never mixes pages from before and
  after. A new argument, or unmounting, resolves both.
- Costs: one request per page, and with urql's document cache a mutation that returns a
  type the pages contain refetches every loaded page (see
  [Coming from urql and Graphcache](adopting.md#coming-from-urql-and-graphcache)).
- A list that belongs to something is preloaded with its parent: `startPages(author, ...)`
  puts its first page in the query `author` comes from, so `api.preload` of that query (and
  its first paint) has it. A list of its own is preloaded as a feed definition
  ([below](#a-list-defined-outside-components-definepages)).

### A list read from its end: `{ previous }`

A feed takes `insert` and `remove` as other lists do ([Lists](mutations.md#lists-remove-and-insert)),
named by the feed:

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

A chat, a log, an activity list opens at its newest entries, and the reader scrolls up for
older ones. In place of the second function, `{ previous }` gives the parameter of the page
*before* a page:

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

- `feed.pages` is in list order: the oldest page loaded comes first, and the page the feed
  opened with comes last. `hasPrevious` and `loadPrevious()` are `hasMore` and `loadMore()`
  for the other end: the same promise, the same errors, one page at a time. The feed is typed
  by its direction: `loadMore()` on a `{ previous }` feed is a type error, and so is
  `loadPrevious()` on a forward one. `{ next }` is the second function written as an object.
- Every rule above holds with the ends swapped. Page one is the page the default parameter
  asks for (the newest), and the feed grows outward from it. A refresh asks for page one again
  with its own parameter, then for each earlier page with the parameter the refreshed page
  gives, as many as were loaded, and shows them together. An object shows once, at its place
  nearest page one. A page that says there is none before it is the last one.
- An `insert` into a `{ previous }` feed names its end ([TACTIQL1296](errors.md)). `at: 'end'`
  (a message sent) shows at once, at the end of page one. With cursors, the feed asks for none
  of its pages again, whatever `stableUnder` says: an item added at the end the feed is
  anchored to moves no boundary of an earlier page, so the server's object takes the value's
  place (the mutation selects on it what the list reads; where its result has no such
  object, or the value writes a field with arguments, page one is asked again). The request log lists those pages under the mutation's `skipped`
  ([Why did it fetch?](testing.md#why-did-it-fetch)). With offsets counted from the end, an
  insert moves every boundary, so an offset feed's pages are asked for again, as for any
  insert, unless the call says `refetch: false`
  ([Lists](mutations.md#lists-remove-and-insert)): then none is, and the row stays at the end
  until the feed is next asked. `at: 'start'` shows once `hasPrevious` is false. With Graphcache, the cache itself
  asks again for the lists of a type when a mutation returns an object of it no query in the
  cache holds (a new one, or one only an event or an insert brought), unless an
  updater of the mutation's field says what changes (one that changes nothing will do: the
  insert shows the message).
- A subscription puts each new message at the end too, and asks nothing:
  `startSubscription().messageAdded({ channel }, { insert: { into: feed, at: 'end' } })`. The
  subscription selects what the feed's items read; a message this page sent shows once
  ([A subscription's events in a list](mutations.md#a-subscriptions-events-in-a-list-insert-and-remove)).
- The connection spec's trap, mirrored: `hasPreviousPage` need only be accurate when paging
  with `last`/`before`, as `hasNextPage` with `first`/`after`. Page with `last`/`before` in a
  `{ previous }` feed, and with `first`/`after` in a forward one.
- `definePages(page, { previous })` defines one outside components
  ([below](#a-list-defined-outside-components-definepages)); `api.live()` of it has
  `hasPrevious` and `loadPrevious()`. `preload` and `<Hydrate>` send page one, the newest: the
  browser renders it without a request, and `loadPrevious()` asks for the page before it.
- In tests, a `mockClient()` fixture answers a `{ previous }` feed as the server would: the
  field's function gets `last` and `before` ([Testing](testing.md#testing)). `tactiql print
  --fixture` writes a fixture whose page one says there is a page before it, and whose earlier
  page is empty and says there is none, so `loadPrevious()` ends. `tactiql print` says
  `a feed read from its end` on the feed's pages operation (`direction: 'previous'` with
  `--json`).
- One feed that loads both ways (a list opened in its middle) is not built yet: `{ next,
  previous }` together is [TACTIQL1295](errors.md). Start two feeds from the entry's cursor, one
  each way.

A feed polls with `startPages(page, next, { pollInterval })`: every loaded page is asked
again on each tick, as described in [Polling](queries.md#polling).

### A list defined outside components: `definePages()`

A feed definition is the same two functions as `startPages()`, at module level, with at
most one argument after the page parameter. Components read it with
`startPages(definition, arg)`; code outside them preloads its first page or reads every page:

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
  todos_0daaf967: todos(limit: 10, offset: $offset, status: $status) { author { id name } id text }
}
```

- The definition is one operation, `<module>_<binding>PagesQuery`, with what every reader
  reads, in any module: a component's `startPages(definition, arg)` (and what it hands to
  others), the body of a `for await` over `api.pages()`. The page function's body follows a
  definition's rules ([Queries outside components](definitions.md#queries-outside-components)): it reads
  the query root, the page parameter, the argument, module constants and `const` locals
  computed from them (TACTIQL1092). Several values are one object as the argument.
- `startPages(definition, arg, options?)` is the feed `startPages()` gives, with all of the
  above: `loadMore`, `refetch(feed)`, `pollInterval`, `keepPrevious`, `partial`, `insert:
  { into: feed }`. Two components with the same argument on one client share its pages;
  a new argument starts it over from page one.
- `api.preload(definition, arg)` preloads the first page under the rules of `api.preload`
  ([Queries outside components](definitions.md#queries-outside-components)): the first render of that
  feed with that argument on that client uses it, finished or on its way; after a failure
  it asks again.
- `api.pages(definition, arg, options?)` is an async iterable of the pages: one request per
  page, when the loop asks for it (`network-only` unless `requestPolicy` says otherwise),
  until the second function returns `null` or `undefined`. Leaving the loop (`break`,
  `return`, a throw) requests nothing more; a page with any GraphQL error rejects the loop
  with its `CombinedError`, as `api.fetch` does, and an aborted `signal` with its reason.
- `startQuery()`, `api.fetch()` and `api.watch()` run definitions of one result, and
  `startPages()` and `api.pages()` read feed definitions: given the other kind, TACTIQL1150.
- A nested feed (`startPages(author, ...)`) is not a definition: its first page is part of
  its parent's query. Use it for a list that belongs to data a query already reads, and a
  feed definition for a list that stands on its own and is read outside components too.

### A list that belongs to something

Given schema data first, `startPages()` reads the list from it. The page function is
written once and compiled twice: into the parent's selection of `author`, with the page
parameter at its default (page one, no request of its own), and into a pages operation
that reads the author again by its key for every later page.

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

```graphql
query TodoAuthorQuery($id: ID!) {
  todo_ddac779b: todo(id: $id) { author { id ...AuthorTodos_author } id }
}
fragment AuthorTodos_author on User {
  id
  todoPages_2e050dfb: todoPages(after: null, first: 10) { edges { node { id text } } pageInfo { endCursor hasNextPage } }
}
query AuthorTodos_feedPagesQuery($id: ID!, $after: String) {
  node_ddac779b: node(id: $id) {
    id
    ... on User { todoPages_2e050dfb: todoPages(after: $after, first: 10) { edges { node { id text } } pageInfo { endCursor hasNextPage } } }
  }
}
```

- **How later pages find the parent**, the first that applies: the query root itself
  (`startPages(query, ...)` with `query` from `startQuery()`: page one rides in that
  query, later pages are the standalone pages operation); the call's
  `refetchFrom: (query) => query.repository({ owner, name })`; the config's
  `refetch: { Board: 'board' }` (a Query field that returns the type and takes its key
  fields as arguments, checked against the schema, TACTIQL1171); `node(id:)` when the type
  implements `Node`; and last, **the path each parent's query took to it**, replayed with the
  values that request was sent with. A key reads the same entity whatever happened since; a
  path reads whatever is there now, so it comes after them. `tactiql print` notes both places:
  `# first page of AuthorTodos_feedPagesQuery` on the parent's field, and `# page one comes
  with TodoAuthorQuery; User through node(id:)` on the pages operation; `tactiql why` lists both.
- **The parent's path**, for a type nothing reads by its key (the example after this list).
  Each query that selects page one gets a pages operation of its own, which walks the same
  fields with the same arguments: `# page one comes with BoardScreenQuery; Board through the
  path board(name: $name)` (`--json`: `refetch.path`); the feed's own is never sent. A path can be replayed when its fields are not lists, not under `@include`/`@skip`, take
  literals or the parent's variables, and narrow by a type condition on the entity alone.
  Otherwise it is TACTIQL1165, which names the step and prints the config line and the
  `refetchFrom` to write. Two places in one query (`left: project(id: $a)`, `right:
  project(id: $b)`) each get their own. The parent's result notes its entity with the route as
  it is handed out (a hook, `api.fetch()`, a live query, a preload, a restored server render);
  an object no query handed out (plain data, a server component's props) has none, and
  `loadMore()` sets `error` saying so. Other values of the parent's variables are another
  list: the old pages are let go, late answers too. A later page whose path leads to no entity
  now, or to one with other key fields than page one's (`viewer.currentProject` moved), is not
  added: the pages stay and `error` says why until `refetch(feed)` or the parent's refetch.
  This check runs in production too. A type without key fields cannot be told apart: a new
  page-one object restarts the pages after it, as below, and nothing more.
- **What the page function may use**: its first parameter, the page parameter with a
  literal default (TACTIQL1168: the default is written into the parent's document), and the
  values a fragment argument may be: props and parameters of the function, literals,
  values every query computes for itself. They are specialized per spread like fragment
  arguments (a `first` prop: `<AuthorTodos author={author} first={5} />`). Local state is TACTIQL1167: a list
  filtered by local state is its own query, `startPages((query, after = null) => …)`.
  The source must be schema data the function received (TACTIQL1169), there when the feed
  starts (not `null` or `undefined`: TACTIQL1235), and the page function reads no other
  schema data (TACTIQL1170).
- **Page one is the parent's object**: no request at mount, and it updates with the
  parent. A new page-one object (the parent refetched, a mutation refreshed it) is page
  one refreshed now: when its members or its next parameter changed, the pages after it are
  requested again with the parameters it gives, and the old list stays until they are
  consistent with it, as in any feed. A page one with the same members as before (only
  fields of its items changed) asks for nothing, except the first one after an `insert` into the
  feed: the pages after it wait for that one, and are asked then.
- `refetch(feed)` reads every page, page one too, through the pages operation, and that
  list is shown until the parent hands over a newer page one. `refetch()` of the parent
  refreshes page one and, through it, the rest.
- When the source is another entity (a new prop), the list starts over from that entity's
  page one, which is already in the parent's data: nothing suspends. While a parent's query
  started with `keepPrevious` loads other arguments, the feed shows the previous parent's
  pages, with `isStale(feed)` true, and then the new parent's from its page one.
- A nested feed's errors are its own page requests' errors and the parent result's errors
  inside its list (not the parent's other errors). Page one with such errors throws to the
  `QueryBoundary`, like a feed's own first page, unless the feed has `partial: true`; then
  `errorsOf(feed)` lists them (the parent's query needs `partial: true` too, or it throws first).
- Optimistic values, `remove`, `remove: { from: feed }` and `insert: { into: feed }` apply as in other feeds. Page one
  is the parent's: what is inserted at its start goes into the parent's list and shows until
  the parent's query has the server's data. A parent without key fields (a `refetchFrom`
  type) is found where the parent's query had it when the mutation was called: that
  query, its variables and the path to the list (read by the parent's path: where its result noted it).
- In development, a later page whose entity is not the one page one came with (a
  `refetchFrom` that reads another entity) throws, naming `refetchFrom` or the config entry
  (read by the parent's path, it is the `error` above instead, in production too).
  The argument check compares page one with what the parent's query was started with (a
  value every query computes, read again where the parent starts) and later pages with
  their own request, so one list is never made of pages fetched with two values.
  The entity check compares key fields: a parent without them cannot be told from another one,
  and its later pages are not checked.
- **Use the standalone form** for lists driven by local state (a search box, a filter in
  `useState`), and for top-level lists whose route does not render their parent.

A `Board` has no id and no Query field that takes its key: later pages walk the path
`BoardScreen`'s query took, `board(name: $name)`, with the `name` its request was sent with.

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
    todoPages_2e050dfb: todoPages(after: $after, first: 10) { edges { node { id text } } pageInfo { endCursor hasNextPage } }
  }
}
```

Where a board is read by its name everywhere, the config says so, and later pages read it
again by its key instead of walking the path:

```ts
// tactiql.config.ts
import { defineConfig } from '@tactiql/compiler';

export default defineConfig({
  schema: 'schema.graphql',
  keys: { Board: ['name'] },
  refetch: { Board: 'board' },
});
```

## Queries outside components

A query that something outside a component needs (a route loader, a hover handler, a

---

Next: [Definitions, preloading and signals](definitions.md) · [All guides](README.md)
