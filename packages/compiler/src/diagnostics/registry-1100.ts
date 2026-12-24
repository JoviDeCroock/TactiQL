/**
 * The codes from TACTIQL1100, and a few later ones of the same kind: what each means and the
 * recipes that fix it.
 */
import type { CodeInfo } from './diagnostics.ts';
import { FEED, NEXT, page } from './registry-setups.ts';

/**
 * The registry's entries for TACTIQL1100 to TACTIQL1296, and TACTIQL1360 to TACTIQL1364, which the
 * registry keeps among them, in the registry's order (52 codes): what each code means and how to
 * fix it. `entries` in diagnostics.ts joins this file with the other registry-*.ts files.
 */
export const registry1100 = {
  TACTIQL1100: {
    title: '`errorsOf()` is given a query not started with `partial: true`',
    rule: 'Start the query with { partial: true }',
    explanation:
      'A query whose result has errors throws to the error boundary on its first load, also when the result carries ' +
      'partial data, and a later result with errors never replaces the data on screen. So the data of a query is never ' +
      'data with errors, and errorsOf() would always return nothing. Only a query started with { partial: true } shows ' +
      'data that came with errors (the fields that failed are null); errorsOf() returns those errors, by field names.',
    recipes: [
      {
        id: 'start-partial',
        when: 'The component means to show partial data and its errors',
        title: 'Start the query with { partial: true }',
        before: 'const query = startQuery();',
        after: 'const query = startQuery({ partial: true });',
        setup: 'export function Page() {\n  {{recipe}}\n  const viewer = query.viewer;\n  return <p>{viewer?.name}{errorsOf(query).length}</p>;\n}',
        reads: ['User.name'],
      },
      {
        id: 'handle-in-boundary',
        when: 'The component only means to show that the query failed',
        title: 'Drop errorsOf(), and handle the error in the error boundary',
        before: 'export function Page() {\n  const query = startQuery();\n  return <p>{query.viewer?.name}{errorsOf(query).length}</p>;\n}',
        after: 'export function Page() {\n  const query = startQuery();\n  return <p>{query.viewer?.name}</p>;\n}',
        reads: ['User.name'],
      },
    ],
  },
  TACTIQL1101: {
    title: 'A guard around a root field cannot be decided when the query starts (warning)',
    rule: 'Compute the condition before the query starts',
    explanation:
      'A query whose every root field is excluded by its conditions sends no request. A condition is evaluated where the ' +
      'query starts; one that cannot be (a function call, a value computed after the query starts) is left out, so the ' +
      'field is fetched regardless: the data is there whenever the read happens, but the request is sent even when the ' +
      'condition is false. This is a warning, not an error: the code works, it only sends more than it needs to.',
    recipes: [
      {
        id: 'compute-before',
        title: 'Compute the condition before the query starts',
        before: 'const query = startQuery();\nconst viewer = isTokenValid() ? query.viewer : null;',
        after: 'const signedIn = isTokenValid();\nconst query = startQuery();\nconst viewer = signedIn ? query.viewer : null;',
        setup: 'declare function isTokenValid(): boolean;\nexport function Page() {\n  {{recipe}}\n  return <p>{viewer?.name}</p>;\n}',
        reads: ['User.name'],
      },
    ],
  },
  TACTIQL1102: {
    title: '`startQuery()` is called in a function that is neither a component nor a hook (warning)',
    rule: 'Start queries in components and hooks',
    explanation:
      'startQuery() and startPages() are hooks: they run while a component renders and follow the rules of hooks. Called in ' +
      'a plain function (an event handler, a loader, a helper whose name does not start with use), they compile, and then ' +
      'fail at runtime with an invalid hook call. To load data outside of rendering, define the query with defineQuery() and ' +
      'run it with connect(client) (api.fetch, api.preload); to share a query between components, put it in a hook whose name starts with use.',
    recipes: [
      {
        id: 'name-as-hook',
        title: 'Name the function as a hook, and call it while rendering',
        before: 'function loadViewer() {\n  return startQuery().viewer;\n}\nexport function Page() {\n  return <button onClick={() => show(loadViewer()?.name)}>Show</button>;\n}',
        after: 'function useViewer() {\n  return startQuery().viewer;\n}\nexport function Page() {\n  const viewer = useViewer();\n  return <button onClick={() => show(viewer?.name)}>Show</button>;\n}',
        setup: 'declare function show(name: string | undefined): void;\n{{recipe}}',
        reads: ['User.name'],
      },
    ],
  },
  TACTIQL1110: {
    title: 'A plain object passed to a component that reads fields with arguments',
    topic: 'testing',
    rule: 'Wrap the fixture in mock()',
    explanation:
      'Data made in the code (an object literal, a const holding one) may be passed to a component that receives ' +
      'schema data, in a test say: it selects nothing. But the compiled component reads a field with arguments by its ' +
      'response key (`todo.comments({ first: 3 })` compiles to `todo.comments_253c1bf9`), which a plain object does not ' +
      'have. `mock()` from @tactiql/runtime/testing answers those reads from the field it names: `{ comments: [...] }`, or ' +
      'a function of the arguments. `tactiql print --fixture <Component>` prints the object to start from.',
    recipes: [
      {
        id: 'wrap-in-mock',
        title: 'Wrap the fixture in mock()',
        before: "export const fixture = <Item todo={{ id: '1', text: 'Write tests', comments: [] } as unknown as Todo} />;",
        after: "export const fixture = <Item todo={mock<Todo>({ id: '1', text: 'Write tests', comments: [] })} />;",
        setup: "import { mock } from '@tactiql/runtime/testing';\n" +
          'function Item({ todo }: { todo: Todo }) {\n  return <li>{todo.text}{todo.comments({ first: 2 }).length}</li>;\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Item todo={todo} />;\n}\n{{recipe}}",
        reads: ['Todo.comments'],
      },
    ],
  },
  TACTIQL1120: {
    title: 'A method of connect(client) is not called on it',
    rule: 'Call methods on what connect(client) returned',
    explanation:
      'The compiler finds the definition a call runs, and the callback of an ad-hoc query, at calls written as ' +
      'api.fetch(definition, arg), api.preload(...), api.watch(...) and api.query(...). A method taken off the object ' +
      '(const { fetch } = api, const load = api.fetch) and called later is a call the compiler does not see as one of ' +
      'these, so what is read from its result would not be fetched.',
    recipes: [
      {
        id: 'call-on-api',
        title: 'Call the method on what connect(client) returned',
        before: "const { fetch } = connect(client);\nreturn (await fetch(todo, '1'))?.text;",
        after: "const api = connect(client);\nreturn (await api.fetch(todo, '1'))?.text;",
        setup: "const todo = defineQuery((query, id: string) => query.todo({ id }));\nexport async function load(client: Client) {\n  {{recipe}}\n}",
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1125: {
    title: 'The optimistic value of a mutation that returns no object is not a typed patch',
    topic: 'mutations',
    rule: 'Name the object with __typename and its key fields',
    explanation:
      'A mutation that returns a scalar, like `deleteProject: Boolean`, has no object to show. Its optimistic value names ' +
      'the objects it changes instead: an object literal with a `__typename` (a string literal of an object type), its key ' +
      'fields and the fields to show, a list of them, or a list made with `xs.map((x) => ({ ... }))` (`flatMap`, after ' +
      '`filter` too) whose callback returns one such literal: every object of the list is patched, an empty list patches ' +
      'nothing, and an object named twice gets the fields of the last. The patch is held until the mutation settles; on ' +
      'success the queries that show those objects refetch, on failure the whole patch is taken back.',
    recipes: [
      {
        id: 'typename',
        when: 'An object of the patch has no __typename of an object type',
        title: 'Name the object with __typename and its key fields',
        before: "mutation.archiveTodo({ id: todo.id }, { optimistic: { done: true } })",
        after: "mutation.archiveTodo({ id: todo.id }, { optimistic: { __typename: 'Todo', id: todo.id, done: true } })",
      },
      {
        id: 'literal',
        when: 'The patch, or an item of it, is not a literal or a map that returns one',
        title: 'Write each object as a literal, or map a list to one',
        before: "const read = (n: Notification) => ({ __typename: 'Notification' as const, id: n.id, read: true });\nmutation.markAllRead({ optimistic: unread.map(read) })",
        after: "mutation.markAllRead({ optimistic: unread.map((n) => ({ __typename: 'Notification' as const, id: n.id, read: true })) })",
      },
      {
        id: 'both',
        when: 'A mutation that returns no object is given both optimistic and patch',
        title: 'Keep patch, with every object in it',
        before: "mutation.archiveTodo({ id: todo.id }, { optimistic: { __typename: 'Todo', id: todo.id, done: true }, patch: { __typename: 'User', id: user!.id, name: 'Ada' } })",
        after: "mutation.archiveTodo({ id: todo.id }, { patch: [{ __typename: 'Todo', id: todo.id, done: true }, { __typename: 'User', id: user!.id, name: 'Ada' }] })",
      },
    ],
  },
  TACTIQL1126: {
    title: 'remove does not name an object, or remove.from is not a list of a query or a feed',
    topic: 'mutations',
    rule: 'Remove query data, or a literal with __typename and key',
    explanation:
      '`remove` hides objects from every list on screen until the mutation settles and the lists have their new data. It ' +
      'finds them by typename and key fields, so it takes schema data read from a query (an object with a `__typename` the ' +
      'compiler knows), an object literal with a `__typename` string literal and the key fields, or an array of those. ' +
      '`remove: { from, value }` hides them from one list only: `from` is a list read from query data ' +
      '(`issue.labels({ first: 10 })`, a connection\'s `nodes` or `edges`) or what `startPages()` returned, resolved at ' +
      'compile time like `insert.into`.',
    recipes: [
      {
        id: 'feed',
        when: 'remove.from is not a list read from query data, nor a feed of startPages()',
        title: "Hide the object from every list, or name the list where it is read",
        before: "mutation.deleteTodo({ id: todo.id }, { remove: { from: todos.filter((each) => each.done), value: todo } })",
        after: "mutation.deleteTodo({ id: todo.id }, { remove: todo })",
      },
      {
        id: 'object',
        when: 'The removed value has the key of query data, but no type',
        title: "Pass the object from the query",
        before: "mutation.deleteTodo({ id: todo.id }, { remove: { id: todo.id } })",
        after: "mutation.deleteTodo({ id: todo.id }, { remove: todo })",
      },
      {
        id: 'typename-and-id',
        when: 'The removed value names no type, and no query data is at hand',
        title: "Or write its typename and id",
        before: "mutation.deleteTodo({ id }, { remove: { id } })",
        after: "mutation.deleteTodo({ id }, { remove: { __typename: 'Todo', id } })",
      },
      {
        id: 'key',
        when: 'The removed object literal has a __typename but not its key fields',
        title: "Write the key fields of the object",
        before: "mutation.deleteTodo({ id }, { remove: { __typename: 'Todo' } })",
        after: "mutation.deleteTodo({ id }, { remove: { __typename: 'Todo', id } })",
      },
      {
        id: 'keyless',
        when: 'The removed type has no key fields',
        title: "Leave remove out: the lists refresh when the mutation returns",
        before: "mutation.dismiss({ text }, { remove: { __typename: 'Banner', text } })",
        after: "mutation.dismiss({ text })",
      },
    ],
  },
  TACTIQL1127: {
    title: 'insert.into is not a list of a query',
    topic: 'mutations',
    rule: 'Insert into a list read from a query',
    explanation:
      '`insert.into` is resolved at compile time to the list it names: the parent object (by key), the field and its ' +
      'arguments, or a root field of a query, or a feed. It must be written as a field read of schema data (`list.todos`, ' +
      '`query.todos()`, `project.issues({ first: 10 })`; a connection, or its `nodes` or `edges`, nullable as the schema ' +
      'declares them: `issue.labels({ first: 10 })?.nodes`, found by the object that holds the connection, as the connection ' +
      'and edge types need no key), a feed from `startPages`, or a list a definition returns as ' +
      '`startQuery()` or `api.live()` handed it out (`timeline`, `data.messages`, `current.data.value`; the runtime finds ' +
      'where it shows), inside an object literal written in the call. An array made in code (`todos.filter(...)`, ' +
      '`feed.pages.flatMap(...)`, `list ?? []` written there) is in no query, so it cannot be found again, and a parent ' +
      'object without key fields cannot be found either.',
    recipes: [
      {
        id: 'literal',
        when: 'insert is a variable, not written in the call',
        title: "Write insert in the call",
        before: "const insert = { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } };\nmutation.addTodo({ text }, { insert })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        id: 'derived',
        when: 'insert.into is an array made in code',
        title: "Insert into the field read, not a derived array",
        before: "const open = todos.filter((each) => !each.done);\nmutation.addTodo({ text }, { insert: { into: open, value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        id: 'field',
        when: 'insert.into is not a list of objects',
        title: "Name a list of objects",
        before: "mutation.addTodo({ text }, { insert: { into: query.viewer, value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        id: 'keyless',
        when: 'The list belongs to an object without key fields',
        title: "Leave insert out: the list refreshes when the mutation returns",
        before: "mutation.addTodo({ text }, { insert: { into: query.board.todos, value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
        after: "mutation.addTodo({ text })",
      },
    ],
  },
  TACTIQL1128: {
    title: 'The arguments of insert.into do not trace to a query',
    topic: 'mutations',
    rule: 'Name the list the way the component reads it',
    explanation:
      'A list field with arguments has a list per set of arguments, and the runtime finds the list to insert into by its response key. ' +
      'Literals and constants give that key at compile time; other arguments are read like the query that shows the list reads them, ' +
      'with the same variables, so the read in insert.into has to be one the compiler traces to that query. The values the call ' +
      'passes go along, and the runtime inserts only into the lists whose queries have them (two lists with different limits ' +
      'each get their own inserts). A function call in the arguments is never moved to where a query starts, so no list on ' +
      'screen was read with its value.',
    recipes: [
      {
        id: 'call',
        title: "Pass the arguments the way the list is read: the same values, no call",
        before: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: Math.min(limit, 50) }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
    ],
  },
  TACTIQL1129: {
    title: 'insert.value is not an object of the list, or lacks a field the list reads',
    topic: 'mutations',
    rule: 'Insert a literal with every field the list reads',
    explanation:
      '`insert.value` is the object shown in the list while the mutation runs: an object literal with fields of the list\'s ' +
      'item type, its key fields (use `temporaryId()` for an object that has no id yet; a type without key fields cannot be ' +
      'inserted, as nothing tells the object shown from the one the server returns) and a `__typename` when the list ' +
      'holds an interface or union, or query data of the row\'s type (an existing label, read from a query), whose query ' +
      'has to select what the list\'s items read. A nested object is a literal or data from a query, like the current user; a list of ' +
      'objects is `[]`, a list of object literals or `xs.map((x) => ({ ... }))`, each item checked like the value. Fields ' +
      'with arguments cannot be written. The list `insert.into` names shows the value at once, so it has to have every field ' +
      'that list\'s items read (`null` or `[]` where the type allows them): a field left out is an error naming the component ' +
      'that reads it. Other lists of the same type show it where it has every field their items read. Into a connection\'s ' +
      'edges, the value is the edge\'s node: an edge field the page reads besides `node` and `cursor` has no value, and the ' +
      'insert is refused.',
    recipes: [
      {
        id: 'key',
        when: 'The new object has no key fields',
        title: "Give the new object a temporary id",
        before: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { text, done: false, author: null, labels: [] } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        id: 'fill',
        when: "The new object lacks a field the list's items read",
        title: "Write every field the list's items read: null or [] for what the new object has none of yet",
        before: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        id: 'data',
        when: 'Query data in the value does not select what the list reads',
        title: "Read what the list shows of query data where it comes from, or write it as a literal",
        before: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: viewer, labels: [] } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: { id: viewer.id, name: viewer.name }, labels: [] } } })",
      },
      {
        id: 'list',
        when: 'A list in the value is not [], literals, or a map that returns objects',
        title: "Write a list of objects as [], a list of literals, or a map that returns one",
        before: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: picked } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: picked.map((name) => ({ id: temporaryId(), name })) } } })",
      },
      {
        id: 'item',
        when: 'An item of an inserted list may be nothing',
        title: "Leave out the items that are not there, before the map",
        before: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: picked.map((name) => (name ? { id: temporaryId(), name } : null)) } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: picked.filter((name) => name).map((name) => ({ id: temporaryId(), name })) } } })",
      },
      {
        id: 'field',
        when: 'A field of the value is not on the item type',
        title: "Write fields of the list's item type",
        before: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, isDone: false, author: null, labels: [] } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        id: 'type',
        when: 'An object of an interface or union list names no type',
        title: "Say which type an object of an interface or union is",
        before: "mutation.addTodo({ text }, { insert: { into: query.search({ text }), value: { id: temporaryId(), text } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.search({ text }), value: { __typename: 'Todo', id: temporaryId(), text } } })",
      },
      {
        id: 'literal',
        when: 'The inserted value is not an object literal',
        title: "Write the value as an object literal in the call",
        before: "const value = { id: temporaryId(), text, done: false, author: null, labels: [] };\nmutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        id: 'keyless',
        when: 'The inserted object is of a type without key fields',
        title: "Leave insert out: the list refreshes when the mutation returns",
        before: "mutation.dismiss({ text }, { insert: { into: query.banners, value: { text } } })",
        after: "mutation.dismiss({ text })",
      },
      {
        id: 'spread',
        when: 'The inserted value spreads an object',
        title: "Write the fields one by one instead of spreading",
        before: "const draft = { text, done: false, author: null, labels: [] };\nmutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), ...draft } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        id: 'edge',
        when: "The page reads a field of the connection's edges of their own (starredAt), which the value does not have",
        title: "Give the edge's own fields with insert.edge (node is the value, cursor the neighbour's), or leave insert out",
        before: "mutation.addStar({ input: { starrableId: repository.id } }, { insert: { into: repository.stargazers({ first: 5 }).edges, value: viewer } })",
        after: "mutation.addStar({ input: { starrableId: repository.id } }, { insert: { into: repository.stargazers({ first: 5 }).edges, value: viewer, edge: { starredAt: new Date().toISOString() } } })",
      },
    ],
  },
  TACTIQL1271: {
    title: "A private cache's entry stale too soon to be prefetched (note)",
    topic: 'server-components',
    rule: "Give a 'use cache: private' that fetches a stale of 30 seconds or more",
    explanation:
      "A <Link prefetch> to a route with Partial Prefetching (a runtime prefetch) renders it as the visitor ahead of the " +
      "navigation, and holds what cookies and caches give. Next.js leaves a cache entry whose stale is under 30 seconds out " +
      "of every prefetch (MIN_PREFETCHABLE_STALE): a 'use cache: private' function that runs a definition (api.fetch, " +
      "api.preload) with such a cacheLife is asked when the visitor navigates, as if it were not cached. The note says the " +
      "stale where the compiler reads it: a number written in the call, a profile of Next.js or of next.config's cacheLife, " +
      "or, without a cacheLife() call, the default profile (experimental.staleTimes.static). Only a dev server says it, once " +
      "per place.",
    recipes: [
      {
        id: 'stale-30',
        title: 'Keep the entry 30 seconds or more',
        before: "async function Member() {\n  'use cache: private';\n  cacheLife({ stale: 10 });",
        after: "async function Member() {\n  'use cache: private';\n  cacheLife({ stale: 30 });",
      },
    ],
  },
  TACTIQL1295: {
    title: 'A feed is given both { next } and { previous }',
    topic: 'pagination',
    rule: 'A feed pages one way: { next } or { previous }',
    explanation:
      'startPages() and definePages() take, after the page function, the function that gives the parameter of the page after a ' +
      'page (`next`, or `{ next }`), or of the page before one (`{ previous }`, a list read from its end: a chat, a log). A feed ' +
      'that loads both ways around an entry in the middle is not built yet: start two feeds from that entry\'s cursor instead.',
    recipes: [
      {
        id: 'one-direction',
        title: 'Keep one direction; for both, start a second feed from the same cursor',
        before: 'startPages((query, after: string | null = null) => query.todoPages({ first: 10, after }), {\n' +
          '  next: (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),\n' +
          '  previous: (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),\n})',
        after: 'startPages((query, after: string | null = null) => query.todoPages({ first: 10, after }), {\n' +
          '  next: (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),\n})',
        setup: 'export function Feed() {\n  const feed = {{recipe}};\n  return <p>{feed.pages.length}</p>;\n}',
        reads: ['PageInfo.endCursor'],
      },
    ],
  },
  TACTIQL1296: {
    title: 'An insert into a feed read from its end does not say which end',
    topic: 'mutations',
    rule: "Insert into a { previous } feed with at: 'end' (a new item) or at: 'start'",
    explanation:
      'A feed started with { previous } is read from its end (a chat, a log): its start is the oldest item loaded and its ' +
      'end the newest. A message sent belongs at the end, an item found before the oldest at the start, and a default ' +
      "would put one of them in the wrong place without a word, so the insert names it. at: 'end' shows the item at once, " +
      'after the newest, and with cursors asks the feed nothing again: the pages before it keep their boundaries. ' +
      "at: 'start' shows it once hasPrevious is false.",
    recipes: [
      {
        id: 'name-end',
        title: "Name the end: at: 'end' for a new item",
        before: "mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text } } })",
        after: "mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text }, at: 'end' } })",
        setup: 'export function Chat() {\n  const mutation = startMutation();\n  const feed = startPages(\n    (query, after: string | null = null) => query.todoPages({ first: 10, after }),\n    { previous: (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null) },\n  );\n  const send = (text: string) => {\n    {{recipe}};\n  };\n  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text}</li>)}\n    <li><button onClick={() => send(\'hi\')}>Send</button></li></ul>;\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1360: {
    title: 'An insert with refetch: false whose result cannot take the row\'s place asks its list anyway (warning)',
    topic: 'mutations',
    rule: 'Insert with refetch: false where the mutation returns the new object, or leave refetch: false out',
    explanation:
      'With refetch: false, an insert asks nothing again: the object the mutation returns takes the inserted value\'s place, ' +
      'and the row stays where insert.at put it until the list is next asked. That object is what the mutation\'s field returns, ' +
      'or a field of it that is not a list (a payload\'s todo). A mutation that returns none of the list\'s type (a Boolean, a ' +
      'count, a list of them) leaves nothing to put there, and a row that would stay as the optimistic value wrote it, with its ' +
      'temporary id, is not shown as the server\'s: so its list is asked again whatever refetch says, and this warning says so. ' +
      'The same holds for a value that writes a field with arguments (avatar: url, for avatar(size)): the mutation selects on its ' +
      'object every field the value writes, but a field with arguments has no one value to select, so the row would keep the value\'s. ' +
      'A value that is query data (value: label, an object read from a query) is the server\'s object already and needs none: no warning.',
    recipes: [
      {
        id: 'return-object',
        when: 'The schema has a mutation that returns the new object',
        title: 'Call the mutation that returns the new object',
        before: "mutation.addTodos({ texts: [text] }, { insert: { into: query.todos({ limit: 60 }), value: { id: temporaryId(), text } }, refetch: false })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 60 }), value: { id: temporaryId(), text } }, refetch: false })",
        setup: 'export function Todos() {\n  const query = startQuery();\n  const mutation = startMutation();\n  const todos = query.todos({ limit: 60 });\n  const add = (text: string) => {\n    {{recipe}};\n  };\n  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}\n    <li><button onClick={() => add(\'hi\')}>Add</button></li></ul>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'leave-refetch',
        when: 'No mutation returns an object of the list\'s type (a count, a Boolean)',
        title: 'Leave refetch: false out: the list is asked once the mutation succeeds',
        before: "mutation.clearCompleted({ insert: { into: todo.comments({ first: 60 }), value: { id: temporaryId(), body } }, refetch: false })",
        after: "mutation.clearCompleted({ insert: { into: todo.comments({ first: 60 }), value: { id: temporaryId(), body } } })",
        setup: 'export function Thread() {\n  const query = startQuery();\n  const mutation = startMutation();\n  const todo = query.todo({ id: \'t1\' });\n  if (!todo) return null;\n  const comment = (body: string) => {\n    {{recipe}};\n  };\n  return <ul>{todo.comments({ first: 60 }).map((each) => <li key={each.id}>{each.body}</li>)}\n    <li><button onClick={() => comment(\'hi\')}>Comment</button></li></ul>;\n}',
        reads: ['Comment.body'],
      },
    ],
  },
  TACTIQL1361: {
    title: 'The items of the list a subscription inserts into read a field with a value of their own query',
    topic: 'mutations',
    rule: 'Read the fields of a list events go into with literals or constants',
    explanation:
      'With `insert`, each event of a subscription goes into the list as the server\'s row, and nothing is asked: so the ' +
      'subscription selects every field the list\'s items read, in every query and fragment that reads the list, and the row ' +
      'shows as the others do. A field read with arguments goes into the subscription with the same arguments. A value of the ' +
      'reader\'s own query (a prop, state, a variable) is not the subscription\'s to ask with: the event would come without the ' +
      'field, and the row would show without it. Read the field with literals or constants, the same wherever it is read, or ' +
      'leave `insert` out and have each event refetch the queries that hold the type (`refetch: [\'Todo\']`).',
    recipes: [
      {
        id: 'constant',
        when: 'Every reader of the list can read the field with the same value',
        title: 'Read the field with a literal or a constant',
        before: 'todo.note({ locale })',
        after: "todo.note({ locale: 'en' })",
        setup: "export function Notes({ locale }: { locale: string }) {\n  const query = startQuery();\n  startSubscription().todoAdded({}, { insert: { into: query.todos({ limit: 60 }), at: 'end' } });\n  return <ul>{query.todos({ limit: 60 }).map((todo) => <li key={todo.id}>{{{recipe}}}</li>)}</ul>;\n}",
        reads: ['Todo.note'],
      },
      {
        id: 'refetch',
        when: 'The value is the reader\'s own (a prop, state), different from one screen to another',
        title: 'Or leave insert out: each event refetches the queries that hold the type',
        before: "startSubscription().todoAdded({}, { insert: { into: query.todos({ limit: 60 }), at: 'end' } })",
        after: "startSubscription().todoAdded({}, { refetch: ['Todo'] })",
        setup: 'export function Notes({ locale }: { locale: string }) {\n  const query = startQuery();\n  {{recipe}};\n  return <ul>{query.todos({ limit: 60 }).map((todo) => <li key={todo.id}>{todo.note({ locale })}</li>)}</ul>;\n}',
        reads: ['Todo.note'],
      },
    ],
  },
  TACTIQL1362: {
    title: 'The events of a subscription have no object for its insert or remove',
    topic: 'mutations',
    rule: 'Insert or remove what each event is',
    explanation:
      '`insert` of a subscription puts each event\'s object into the list, and `remove: true` takes it out of every list on ' +
      'screen. That object is what the subscription\'s field returns, or a field of it that is not a list (a payload\'s ' +
      '`reply`), of the list\'s type, with key fields: the row is told from the rows the list has by its key, the config\'s ' +
      '`keys` for the type where it has one (`keys: { Reply: [\'slug\'] }`), and a type `keys` sets to `null` has none. An ' +
      'event that is a scalar has none either. `remove: \'Reply\'` takes each event as the ID of the Reply to remove, so the ' +
      'field returns a value of the type\'s one key field.',
    recipes: [
      {
        id: 'event-type',
        when: 'The events have no object of the list\'s type',
        title: 'Subscribe to the field whose events are the list\'s objects',
        before: "startSubscription().tick({ insert: { into: query.todos({ limit: 60 }), at: 'end' } })",
        after: "startSubscription().todoAdded({}, { insert: { into: query.todos({ limit: 60 }), at: 'end' } })",
        setup: 'export function Added() {\n  const query = startQuery();\n  {{recipe}};\n  return <ul>{query.todos({ limit: 60 }).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'event-remove',
        when: 'remove names no object the events are or name',
        title: 'Remove the object each event is, with remove: true',
        before: "startSubscription().tick({ remove: 'Todo' })",
        after: 'startSubscription().todoAdded({}, { remove: true })',
        setup: 'export function Removed() {\n  const query = startQuery();\n  {{recipe}};\n  return <ul>{query.todos({ limit: 60 }).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'event-key',
        when: 'The list\'s type has no key (the config\'s keys sets it to null)',
        title: 'Leave insert out: each event refetches the list',
        before: "startSubscription().todoAdded({}, { insert: { into: query.todos({ limit: 60 }), at: 'end' } })",
        after: "startSubscription().todoAdded({}, { refetch: ['Todo'] })",
        setup: 'export function Added() {\n  const query = startQuery();\n  {{recipe}};\n  return <ul>{query.todos({ limit: 60 }).map((todo, index) => <li key={index}>{todo.text}</li>)}</ul>;\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1363: {
    title: 'An insert or remove with refetch: false into a connection whose count or cursors a page reads asks its list anyway (warning)',
    topic: 'mutations',
    rule: 'Leave refetch: false out where a page reads the count or cursors of the list beside its rows',
    explanation:
      'An insert into a connection writes a row: into `nodes` the object, into `edges` an edge with it as its node. What else ' +
      'the row changes is the server\'s to say: the connection\'s `totalCount` (any field of its own but its lists and ' +
      '`pageInfo`, which is left as the server gave it) and the row\'s cursor (an inserted edge has its neighbour\'s cursor, so ' +
      'a page built from it asks what it would have asked without the row). Where a page reads one of those beside the rows, ' +
      'the list is asked again once the mutation succeeds, whatever refetch says, so the count and the cursor are the ' +
      'server\'s; with refetch: false, this warning says so. A remove from one list (`remove: { from, value }`) is the same.',
    recipes: [
      {
        id: 'leave-refetch',
        when: 'A page reads the connection\'s count or its edges\' cursors beside the rows',
        title: 'Leave refetch: false out: the list is asked once the mutation succeeds',
        before: "mutation.addLabelsToLabelable({ input: { labelableId: issue.id, labelIds: [label.id] } }, { insert: { into: issue.labels({ first: 10 }), value: label }, refetch: false })",
        after: "mutation.addLabelsToLabelable({ input: { labelableId: issue.id, labelIds: [label.id] } }, { insert: { into: issue.labels({ first: 10 }), value: label } })",
      },
    ],
  },
  TACTIQL1364: {
    title: 'A subscription inserts into or removes from a connection whose count or cursors a page reads, and asks nothing (warning)',
    topic: 'mutations',
    rule: 'Refetch the list on each event, or read the count where no list the events change shows it',
    explanation:
      'A subscription\'s event goes into a list, or out of it, as the server\'s, and asks nothing again. What else the row changes ' +
      'is the server\'s to say: the connection\'s `totalCount` (any field of its own but its lists and `pageInfo`) and the row\'s ' +
      'cursor. A mutation\'s list is asked again for them once it succeeds (TACTIQL1363); an event has no request to do it, so a page ' +
      'that reads one of them beside the rows shows the count from before the events, and the neighbour\'s cursor, until the ' +
      'list is next asked (a refetch, a poll, new variables). This warning names the field and the page.',
    recipes: [
      {
        id: 'refetch-each-event',
        when: 'The count has to follow the events',
        title: 'Refetch the list on each event: refetch with the type of its rows',
        before: "subscription.labelAdded({ labelable: issue.id }, { insert: { into: issue.labels({ first: 20 })?.nodes, at: 'end' } })",
        after: "subscription.labelAdded({ labelable: issue.id }, { insert: { into: issue.labels({ first: 20 })?.nodes, at: 'end' }, refetch: ['Label'] })",
      },
      {
        id: 'count-elsewhere',
        when: 'The count can be read where no list the events change shows it',
        title: 'Read the count on a list the events do not change',
        before: "<p>{issue.labels({ first: 20 })?.totalCount} labels</p>",
        after: "<p>{issue.labelCount} labels</p>",
      },
    ],
  },
  TACTIQL1276: {
    title: 'An insert into a feed the compiler cannot follow to its startPages() is not checked (warning)',
    topic: 'mutations',
    rule: 'Provide the context it is read from, hand a feed down as a prop, or start it in a hook',
    explanation:
      'The value of `insert: { into: feed }` has to have every field the feed\'s items read, or the list cannot show it until ' +
      'the server answers (TACTIQL1129). The compiler finds those reads at the feed\'s startPages(): in the same module, through a ' +
      'hook that returns the feed, through the props it is handed down as, to every component that renders the one inserting, ' +
      'and through a context it is provided in, to every provider of the context. A feed it cannot follow there (kept in a ' +
      'store, read from a context no component of the project provides, a prop of a component nothing in the project renders) ' +
      'is inserted into unchecked, and this warning says so.',
    recipes: [
      {
        id: 'provide',
        when: 'The feed is read from a context no component of the project provides',
        title: 'Provide the context with the feed in the component that starts it',
        before: 'const feed = useContext(FeedContext)!;\nmutation.addTodo({ text }, { insert: { into: feed, value } });',
        after: '// where the feed starts:\nconst feed = useFeed();\nreturn <FeedContext value={feed}><Add /></FeedContext>;',
      },
      {
        id: 'hand-down',
        when: 'The feed is kept in a store, or handed to a component nothing in the project renders',
        title: 'Hand the feed down as a prop from the component that starts it',
        before: 'const feed = useStore(feedStore).value;\nmutation.addTodo({ text }, { insert: { into: feed, value } });',
        after: 'function Add({ feed }: { feed: Feed }) {\n  mutation.addTodo({ text }, { insert: { into: feed, value } });\n}\n// where the feed starts:\nconst feed = useFeed();\nreturn <Add feed={feed} />;',
      },
      {
        id: 'start-in-hook',
        when: 'The component inserting can start the feed itself',
        title: 'Or start the feed in a hook the component calls',
        before: 'const feed = useStore(feedStore).value;',
        after: 'const feed = useFeed(); // returns startPages(...)',
      },
    ],
  },
  TACTIQL1135: {
    title: 'A value every query computes for itself is not exported',
    rule: 'Export it',
    explanation:
      'A module-level const, signal or context a fragment reads in a field argument or guard is computed again where each ' +
      'query that includes the fragment starts, in the module of that query, which imports it. A binding its module does ' +
      'not export cannot be imported there.',
    recipes: [
      {
        id: 'export',
        title: 'Export it, so every query that renders the child can compute it',
        before: "const currency = signal<Currency>('USD');",
        after: "export const currency = signal<Currency>('USD');",
      },
    ],
  },
  TACTIQL1136: {
    title: 'A context read is not of a module-level context',
    rule: 'Create contexts once, at the top of a module',
    explanation:
      'A context the compiler follows (a value every query computes for itself, or schema data passed through a provider) ' +
      'is read where the query starts with the same useContext() call, so it must be one object the compiler can name: a ' +
      'module-level const made with createContext(). A context made in a component, passed as a prop or picked at runtime ' +
      'cannot be read there.',
    recipes: [
      {
        id: 'module-level-context',
        title: 'Create the context once, at the top of a module',
        before: "function useSizeContext() {\n  return createContext(32);\n}\nfunction Avatar({ user }: { user: User }) {\n  const Size = useSizeContext();\n  return <img src={user.avatar({ size: useContext(Size) }) ?? ''} />;\n}",
        after: "export const Size = createContext(32);\nfunction Avatar({ user }: { user: User }) {\n  return <img src={user.avatar({ size: useContext(Size) }) ?? ''} />;\n}",
        setup: "import { createContext, useContext } from 'react';\n{{recipe}}\nexport function Page() {\n  const user = startQuery().viewer;\n  return user && <Avatar user={user} />;\n}",
        reads: ['User.avatar'],
      },
    ],
  },
  TACTIQL1137: {
    title: 'A context is provided between the query and a read of it',
    rule: 'Provide the context above the component that starts the query',
    explanation:
      'A context read in a fragment\'s field argument or guard is computed where the query starts, from the context there. ' +
      'A provider of the same context between that component and the reader gives the reader another value, so the ' +
      'response would hold the field for the wrong one. The compiler reports the providers it sees on the way (components ' +
      'between, a hook\'s caller, a function or component the element is handed to as children or another prop, one inside ' +
      'the provider of the data around its reader, however far down and in whichever module; with a `value`, without one or with its props spread); the development ' +
      'check catches the others at the read, naming the context.',
    recipes: [
      {
        id: 'provide-above',
        when: 'A provider of the context is between the component that starts the query and the reader',
        title: 'Provide the context above the component that starts the query',
        before: "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return <Locale value=\"fr\">{todo && <Note todo={todo} />}</Locale>;\n}",
        after: "function TodoPage() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Note todo={todo} />;\n}\n" +
          'export function Page() {\n  return <Locale value="fr"><TodoPage /></Locale>;\n}',
        setup: "import { createContext, useContext } from 'react';\nexport const Locale = createContext('en');\n" +
          'function Note({ todo }: { todo: Todo }) {\n  return <i>{todo.note({ locale: useContext(Locale) })}</i>;\n}\n{{recipe}}',
        reads: ['Todo.note'],
      },
      {
        id: 'pass-as-prop',
        when: 'The reader can take the value as a prop instead of reading the context',
        title: 'Or pass the value as a prop',
        before: 'function Note({ todo }: { todo: Todo }) {\n  return <i>{todo.note({ locale: useContext(Locale) })}</i>;\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return <Locale value=\"fr\">{todo && <Note todo={todo} />}</Locale>;\n}",
        after: 'function Note({ todo, locale }: { todo: Todo; locale: string }) {\n  return <i>{todo.note({ locale })}</i>;\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Note todo={todo} locale=\"fr\" />;\n}",
        setup: "import { createContext, useContext } from 'react';\nexport const Locale = createContext('en');\n{{recipe}}",
        reads: ['Todo.note'],
      },
    ],
  },
  TACTIQL1138: {
    title: 'A context is read where a query starts outside components',
    rule: 'Pass the value as the definition\'s argument',
    explanation:
      'A value read from a context in a fragment\'s field argument is computed where the query starts. A definition ' +
      '(defineQuery) runs outside components (api.preload, api.fetch, a route loader), and so do api.query(), mutations ' +
      'and subscriptions sent from a handler: no context can be read there. Module-level consts and signals are fine.',
    recipes: [
      {
        id: 'definition-argument',
        title: 'Make the value part of the definition\'s argument, and read the field in the definition',
        before: "const viewer = defineQuery((query) => query.viewer);\nfunction Avatar({ user }: { user: User }) {\n  return <img src={user.avatar({ size: useContext(Size) }) ?? ''} />;\n}\n" +
          'export function Page() {\n  const user = startQuery(viewer);\n  return user && <Avatar user={user} />;\n}',
        after: 'const avatar = defineQuery((query, size: number) => query.viewer?.avatar({ size }));\n' +
          "export function Page() {\n  const size = useContext(Size);\n  const src = startQuery(avatar, size);\n  return <img src={src ?? ''} />;\n}",
        setup: "import { createContext, useContext } from 'react';\nconst Size = createContext(32);\n{{recipe}}",
        reads: ['User.avatar'],
      },
    ],
  },
  TACTIQL1139: {
    title: 'Schema data passed through a context cannot be followed',
    rule: 'Provide query data from a module-level context',
    explanation:
      'What components read from a context holding schema data is added to the query of every provider of that context. ' +
      'That needs every provider in sight with a value the compiler can trace (query data, an object literal or useMemo ' +
      'holding it, a fragment prop), and a default that holds no data (null or undefined): a reader with no provider above ' +
      'it gets the default. A context used as a value (passed on, put in a list, given to createElement) may be provided ' +
      'where the compiler cannot see it.',
    recipes: [
      {
        id: 'provide-query-data',
        when: 'A provider\'s value is not query data the compiler can follow (state, a call, a prop that is not a fragment)',
        title: 'Provide query data, or an object literal or useMemo holding it',
        before: 'const [viewer] = useState<User | null>(null);',
        after: 'const viewer = startQuery().viewer;',
        setup: "import { createContext, useContext, useState } from 'react';\n" +
          'const Session = createContext<{ viewer: User | null } | null>(null);\n' +
          'function Name() {\n  return <b>{useContext(Session)?.viewer?.name}</b>;\n}\n' +
          'export function Page() {\n  {{recipe}}\n  return <Session value={{ viewer }}><Name /></Session>;\n}',
        reads: ['User.name'],
      },
      {
        id: 'give-context-default',
        when: 'The context\'s default value holds schema data, which a reader outside every provider would read',
        title: 'Give the context a default without data: null or undefined',
        before: 'const Session = createContext<{ viewer: User | null }>({ viewer: guest });',
        after: 'const Session = createContext<{ viewer: User | null } | null>(null);',
        setup: "import { createContext, useContext } from 'react';\ndeclare const guest: User;\n{{recipe}}\n" +
          'function Name() {\n  return <b>{useContext(Session)?.viewer?.name}</b>;\n}\n' +
          'export function Page() {\n  const viewer = startQuery().viewer;\n  return <Session value={{ viewer }}><Name /></Session>;\n}',
        reads: ['User.name'],
      },
      {
        id: 'provide-read-context',
        when: 'The context is used as a value (put in a list, passed on, given to createElement), so it may be provided out of sight',
        title: 'Provide the context in JSX and read it with useContext, by its name',
        before: 'const providers = [Session];\nexport function Page() {\n  const viewer = startQuery().viewer;\n  const [Provider] = providers;\n  return <Provider value={{ viewer }}><Name /></Provider>;\n}',
        after: 'export function Page() {\n  const viewer = startQuery().viewer;\n  return <Session value={{ viewer }}><Name /></Session>;\n}',
        setup: "import { createContext, useContext } from 'react';\n" +
          'const Session = createContext<{ viewer: User | null } | null>(null);\n' +
          'function Name() {\n  return <b>{useContext(Session)?.viewer?.name}</b>;\n}\n{{recipe}}',
        reads: ['User.name'],
      },
      {
        id: 'import-by-name',
        when: 'The context is reached through a namespace import, where its providers and readers are not looked for',
        title: 'Import the context by its name',
        before: "import * as Contexts from '../context/viewer';\nexport function Page() {\n  const viewer = startQuery().viewer;\n  return <Contexts.ViewerContext value={{ viewer, signOut() {} }}><Name /></Contexts.ViewerContext>;\n}",
        after: "import { ViewerContext } from '../context/viewer';\nexport function Page() {\n  const viewer = startQuery().viewer;\n  return <ViewerContext value={{ viewer, signOut() {} }}><Name /></ViewerContext>;\n}",
        setup: "import { useContext } from 'react';\nimport { ViewerContext as Viewer } from '../context/viewer';\n" +
          'function Name() {\n  return <b>{useContext(Viewer)?.viewer?.name}</b>;\n}\n{{recipe}}',
        reads: ['User.name'],
      },
      {
        id: 'write-consumer-function',
        when: 'The child of a <Context.Consumer> is a function the compiler cannot follow to its code',
        title: 'Write the function in place, or read the context with useContext',
        before: '<Author.Consumer>{renderers[kind]!}</Author.Consumer>',
        after: '<Author.Consumer>{(user) => user?.name}</Author.Consumer>',
        setup: "import { createContext } from 'react';\nconst Author = createContext<User | null>(null);\n" +
          'declare const renderers: Record<string, (user: User | null) => string | undefined>;\n' +
          'function Byline({ kind }: { kind: string }) {\n  return {{recipe}};\n}\n' +
          'export function Page() {\n  const viewer = startQuery().viewer;\n  return <Author value={viewer}><Byline kind="short" /></Author>;\n}',
        reads: ['User.name'],
      },
    ],
  },
  TACTIQL1145: {
    title: 'A live query is not bound to a module-level const',
    rule: 'Bind a live query to a module-level const',
    explanation:
      'What is read from a live query is added to its definition\'s operation, so the compiler finds every reader by the name ' +
      'that holds it: a module-level const, followed into every module that imports it. A live query made in a component, a ' +
      'function or a list has no such name, and what is read from it would not be fetched. With a client per request (a ' +
      'server render), the query belongs in that request: api.fetch(), api.watch(), or startQuery() in a component.',
    recipes: [
      {
        id: 'module-level-const',
        title: 'Bind it to a module-level const, with the argument as a signal',
        before: 'function Detail({ id }: { id: string }) {\n  const todo = api.live(todoQuery, id);\n}',
        after: 'export const selected = signal(\'1\');\nexport const todo = api.live(todoQuery, selected);',
      },
    ],
  },
  TACTIQL1146: {
    title: 'The argument of a live query is neither a value nor a signal',
    rule: 'Pass a value or the signal itself',
    explanation:
      'api.live() runs the definition again when a signal argument changes. Reading the signal (selected.value) when the module ' +
      'loads passes the value it has then, and the query never follows it; a function is not called for its value.',
    recipes: [
      {
        id: 'pass-signal',
        when: 'The argument reads a signal\'s value when the module loads',
        title: 'Pass the signal itself',
        before: 'export const todo = api.live(todoQuery, selected.value);',
        after: 'export const todo = api.live(todoQuery, selected);',
      },
      {
        id: 'computed-argument',
        when: 'The argument is a function, or computes a value from signals once',
        title: 'Derive the argument in computed()',
        before: 'export const todo = api.live(todoQuery, () => ({ id: selected.value }));',
        after: 'export const todo = api.live(todoQuery, computed(() => ({ id: selected.value })));',
      },
    ],
  },
  TACTIQL1147: {
    title: 'api.live() needs signals: true',
    rule: 'Turn the option on',
    explanation:
      'Live queries are signals of @preact/signals-core. Only with signals: true in tactiql.config.ts does the generated module take ' +
      'connect from @tactiql/runtime/signals, whose api has live(); without it, an app that does not use signals never loads them.',
    recipes: [
      {
        id: 'turn-option',
        title: 'Turn the option on',
        before: 'export default defineConfig({ schema: \'./schema.graphql\' });',
        after: 'export default defineConfig({ schema: \'./schema.graphql\', signals: true });',
      },
    ],
  },
  TACTIQL1148: {
    title: 'A live query is handed somewhere the compiler cannot follow',
    rule: 'Read it in a component, an effect or a computed',
    explanation:
      'Every read of a live query\'s data is added to its definition\'s operation. The compiler follows its data into components, ' +
      'hooks, effects, computed signals and functions of the project, in any module; a live query put in an object, stored in a ' +
      'variable that can change, returned, read under a computed key or passed to a function of a package is out of its sight, ' +
      'and what is read there would not be fetched.',
    recipes: [
      {
        id: 'read-where-followed',
        when: 'The live query is handed whole to code the compiler cannot follow',
        title: 'Read the data where it is used',
        before: 'register({ todo });',
        after: 'effect(() => register({ text: todo.data.value?.text }));',
      },
      {
        id: 'hand-on-needed',
        when: 'Other code needs some of its data',
        title: 'Hand on only what is needed, in a computed',
        before: 'export const current = { todo };',
        after: 'export const author = computed(() => ({ name: todo.data.value?.author?.name }));',
      },
    ],
  },
  TACTIQL1149: {
    title: 'A field argument computed from the live query that fetches it',
    rule: 'Read it with a second definition',
    explanation:
      'A live query computes its variables before it sends its request, and again when a signal they read changes. A field ' +
      'argument read from its own data (or its loading and error signals) would be needed before the data is there, and would ' +
      'change the request each time the answer changes it: a query cannot depend on its own result. Fetch the field in a second ' +
      'query that takes the value as its argument, run on the first one\'s data. (A condition on them is not an error: the field ' +
      'is fetched whatever it says.)',
    recipes: [
      {
        id: 'second-definition',
        title: 'A second definition, run on the first one\'s data',
        before: 'current.data.value?.comments({ first: current.data.value?.tags.length })',
        after:
          'export const commentsQuery = defineQuery((query, { id, first }: { id: string; first: number }) => query.todo({ id })?.comments({ first }));\n' +
          'export const comments = api.live(commentsQuery, computed(() => ({ id: selected.value, first: current.data.value?.tags.length ?? 0 })));',
      },
    ],
  },
  TACTIQL1150: {
    title: 'A feed definition is run for one result, or a definition read page by page',
    rule: 'Read a feed definition with startPages(), api.pages(), api.preload() or api.live(), and a definition of one result with the others',
    explanation:
      'definePages() defines a list read page by page: startPages(definition, arg) reads it in a component, api.pages() in a ' +
      'loop, api.preload() its first page and api.live() as signals. startQuery(), api.fetch() and api.watch() run a definition ' +
      'of defineQuery() for one result, and its callback has no next page. Each takes the kind it reads.',
    recipes: [
      {
        id: 'start-pages',
        when: 'A component runs a feed definition with startQuery()',
        title: 'Read a feed definition page by page',
        before: 'const feed = startQuery(todoFeed, filter);',
        after: 'const feed = startPages(todoFeed, filter);',
        setup: "const todoFeed = definePages((query, after: string | null = null, status: Status | null = null) => query.todoPages({ first: 10, after, status }), " + NEXT + ');\n' +
          'export function Feed({ filter }: { filter: Status | null }) {\n  {{recipe}}\n  return <p>{feed.loading ? "Loading" : "Loaded"}</p>;\n}',
      },
      {
        id: 'pages-loop',
        when: 'Code outside components runs a feed definition with api.fetch() or api.watch()',
        title: 'Read every page outside components',
        before: 'const page = await api.fetch(todoFeed, filter);',
        after: 'for await (const page of api.pages(todoFeed, filter)) {\n  for (const edge of page.edges) console.log(edge.node.text);\n}',
        setup: "const todoFeed = definePages((query, after: string | null = null, status: Status | null = null) => query.todoPages({ first: 10, after, status }), " + NEXT + ');\n' +
          'export async function load(client: Client, filter: Status | null) {\n  const api = connect(client);\n  {{recipe}}\n}',
      },
    ],
  },
  TACTIQL1185: {
    title: 'A hook in a server component',
    topic: 'server-components',
    rule: 'Await data in server components; start queries in client ones',
    explanation:
      'With serverComponents on, a module is a server component unless it, or a module on every import path to it, ' +
      "starts with 'use client' (React's rule). Server components run once per request and have no hooks or state: " +
      'startQuery(), startPages(), startMutation(), startSubscription() and useAction() cannot run there. The check is by ' +
      'function: one a route exports or re-exports, a server action (the exports of a \'use server\' module, or a function ' +
      'whose body starts with \'use server\', whoever imports it), or one a server component calls or renders through the ' +
      'project\'s functions and components. In a Next.js project the routes are the route files by their place (page, layout, route, proxy, ' +
      'instrumentation, ..., under app/ with the pageExtensions and distDir of next.config.*), whoever else imports them; ' +
      'elsewhere, the modules nothing in the project imports but tests, and the files serverComponents.entries names. ' +
      'Values on the way are followed: a constant object\'s member (tabs.a, tabs[key]), cond ? A : B, a component passed as ' +
      'a prop or an argument and rendered where it is received, what a higher-order function returns or renders, memo(A), ' +
      'forwardRef(A), createElement(A), what a library function is handed (items.map(Row)), and lazy loading (await import(), ' +
      'lazy(() => import()), next/dynamic without ssr: false). Not followed: a component ' +
      'kept where only the run decides (a let assigned later, an array or a Map filled at run time); React reports that one.',
    recipes: [
      {
        id: 'await-in-server',
        when: 'The server component only shows the data',
        title: 'Await the definition in the server component, and pass the data on as props',
        before: 'export default function Page({ id }) {\n  const todo = startQuery(todoById, id);',
        after: 'export default async function Page({ params }) {\n  const todo = await getApi().fetch(todoById, (await params).id);',
      },
      {
        id: 'use-client',
        when: 'The component needs live data, mutations or state',
        title: 'Make the module a client component',
        before: "import { startQuery } from './graphql';",
        after: "'use client';\nimport { startQuery } from './graphql';",
      },
    ],
  },
  TACTIQL1186: {
    title: 'A client made once for every request of a server',
    topic: 'server-components',
    rule: 'Make the client per request, with cache()',
    explanation:
      'A server module is loaded once per process, so a client made at its top level serves every request: its cache ' +
      'hands one user\'s data to the next, and <Hydrate> sends it to every browser. Make a client per request with ' +
      "React's cache(), which keeps one per request.",
    recipes: [
      {
        id: 'cache-per-request',
        title: "Wrap it in React's cache()",
        before: 'export const api = connect({ url: process.env.API_URL! });',
        after: "import { cache } from 'react';\nexport const getApi = cache(() => connect({ url: process.env.API_URL! }));",
      },
    ],
  },
  TACTIQL1270: {
    title: "A client flagged as the visitor's made where no visitor is known",
    topic: 'auth',
    rule: "Flag only a client made per request from the visitor's cookies or headers",
    explanation:
      "connect({ ..., clientComponentsAsVisitor: true }) says the client's options (fetchOptions, fetch, exchanges) are the " +
      "signed-in visitor's of this request: <Hydrate> lends them to the server's HTML pass, which sends client components' " +
      'queries with them. A client made at a module\'s top level serves every request, and one made in a function that ' +
      'neither reads cookies() or headers() nor takes a request rarely holds a visitor\'s credentials: often the server\'s ' +
      'own token, which must never be lent to what a browser asked for. At run time <Hydrate> refuses such a client when it ' +
      'sees it in two requests or in a prerender; this finds it before. Read the visitor where the client is made, or drop ' +
      'the flag (an api with the server\'s own token never has it).',
    recipes: [
      {
        id: 'per-request',
        when: 'The client is made once, when the module loads, for every request',
        title: 'Make it per request, from the request\'s cookies',
        before: "export const api = connect({\n  url,\n  fetchOptions: { headers: { authorization: `Bearer ${token}` } },\n  clientComponentsAsVisitor: true,\n});",
        after:
          "import { cache } from 'react';\nimport { cookies } from 'next/headers';\n\nexport const getApi = cache(async () => {\n" +
          "  const token = (await cookies()).get('session')?.value;\n  return connect({\n    url,\n" +
          "    fetchOptions: { headers: token ? { authorization: `Bearer ${token}` } : {} },\n    clientComponentsAsVisitor: true,\n  });\n});",
      },
      {
        id: 'drop-flag',
        when: 'The client is made in a function that reads no request: often one with the server\'s own token',
        title: "An api with the server's own token: no flag",
        before: "export const getServiceApi = cache(() =>\n  connect({ url, fetchOptions: { headers: { authorization: `Bearer ${process.env.SERVICE_TOKEN}` } }, clientComponentsAsVisitor: true }),\n);",
        after: "export const getServiceApi = cache(() =>\n  connect({ url, fetchOptions: { headers: { authorization: `Bearer ${process.env.SERVICE_TOKEN}` } } }),\n);",
      },
    ],
  },
  TACTIQL1160: {
    title: 'Schema data typed any',
    rule: 'Never type schema data any',
    explanation:
      'The compiler fetches the fields code reads from schema data, which it knows by its type. Typed any (an annotation on ' +
      'the const that holds it, a cast, a parameter typed any that gets it), a value is no longer schema data to the type ' +
      'checker: the fields read from it after that cannot be followed back to the query, and only its key fields are ' +
      'fetched. Keep the type the generated module gives it, or leave the annotation out and let it be inferred. The same ' +
      'holds for what a function typed any returns where it is handed schema data (directly, or as what a function it is ' +
      'given returns): an import that does not resolve, a name its module does not export, a package declared without ' +
      'types, a value annotated any. A JSX element is a call of its component: a tag typed so that is given schema data ' +
      'is the same, and so is data handed as a prop its component\'s props do not have (or a property of an object an ' +
      'argument\'s type does not have), which inside the component is not schema data to the type checker. A parameter or prop is typed any when the checker types it so: written `any`, with no type (implicit ' +
      'any), or typed by a name that does not resolve. Any inside the type counts as any: a list of any (any[], [any]), Promise<any>, a type ' +
      'argument (useState<any[]>), a narrowing to one (Array.isArray makes a readonly list of the generated module any[]). ' +
      'Data handed to code out of sight that takes any or unknown and whose result is not ' +
      'used (JSON.stringify, a library) is another matter: TACTIQL1096.',
    recipes: [
      {
        id: 'type-context-value',
        when: 'A provider gives query data to a context that types it or a member of its value as any',
        title: 'Keep the query type in the context value',
        before: 'const Session = createContext<any>(null);',
        after: 'const Session = createContext<User | null>(null);',
        setup: "import { createContext, useContext } from 'react';\n{{recipe}}\n" +
          'function Name() {\n  return <b>{useContext(Session)?.name}</b>;\n}\n' +
          'export function Page() {\n  const viewer = startQuery().viewer;\n  return <Session.Provider value={viewer}><Name /></Session.Provider>;\n}',
        reads: ['User.name'],
      },
      {
        id: 'remove-any',
        when: 'Schema data is cast to any or to a type with any in it (any[], [any], Promise<any>), or a variable that holds it is annotated so',
        title: 'Leave out the annotation or the cast',
        before: 'const todos: any = startQuery().todos({ limit: 10 });',
        after: 'const todos = startQuery().todos({ limit: 10 });',
        setup: 'export function Page() {\n  {{recipe}}\n  return <ul>{todos.map((todo: Todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'remove-never-cast',
        when: 'Schema data is cast to never on its way into a library function',
        title: 'Pass the data without the cast',
        before: 'const groups: Partial<Record<string, Todo[]>> = Object.groupBy(todos as never, (todo: Todo) => String(todo.done));',
        after: 'const groups: Partial<Record<string, Todo[]>> = Object.groupBy(todos, (todo) => String(todo.done));',
        setup: 'export function Page() {\n  const todos = startQuery().todos({ limit: 10 });\n  {{recipe}}\n  return <ul>{(groups.true ?? []).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;\n}',
        reads: ['Todo.text', 'Todo.done'],
      },
      {
        id: 'type-callee',
        when: 'A function typed any is handed schema data and what it returns is used',
        title: 'Give the function a type that says what it returns',
        before: 'const keep: any = (make: () => unknown) => make();\nconst first = keep(() => todos[0]);',
        after: 'const keep = <T,>(make: () => T): T => make();\nconst first = keep(() => todos[0]);',
        setup: 'export function Page() {\n  const todos = startQuery().todos({ limit: 10 });\n  {{recipe}}\n  return <p>{first?.text}</p>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'type-component',
        when: 'A component typed any (an import that does not resolve, a name its module does not export, a package declared without types) is given schema data',
        title: 'Render a component with a type',
        before: 'declare const Row: any;',
        after: 'function Row({ todo }: { todo: Todo }) {\n  return <li>{todo.text}</li>;\n}',
        setup: "{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Row todo={todo} />;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'declare-prop',
        when: 'Schema data is handed as a prop the component\'s props do not have, or as a property the parameter\'s type does not have',
        title: 'Declare the prop with the generated type',
        before: 'function Row({ label, todo }: { label: string }) {\n  return <li>{label}: {todo.text}</li>;\n}',
        after: 'function Row({ label, todo }: { label: string; todo: Todo }) {\n  return <li>{label}: {todo.text}</li>;\n}',
        setup: "{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Row label=\"Todo\" todo={todo} />;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'return-read-fields',
        when: 'A parameter types the result of a callback that returns query data as any',
        title: 'Read the fields before returning from the callback',
        before: 'function text(get: () => any) { return get().text; }\nexport function Page() {\n  const todo = startQuery().todo({ id: "1" });\n  return todo && <p>{text(() => todo)}</p>;\n}',
        after: 'function text(get: () => string) { return get(); }\nexport function Page() {\n  const todo = startQuery().todo({ id: "1" });\n  return todo && <p>{text(() => todo.text)}</p>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'type-parameter',
        when: 'A parameter that gets schema data is typed any',
        title: 'Type the parameter with the generated type',
        before: 'function describe(todo: any) {\n  return todo.text;\n}',
        after: 'function describe(todo: Todo) {\n  return todo.text;\n}',
        setup: "{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{describe(todo)}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'type-inferred-any',
        when: 'A generic call (a hook such as useReducer, a helper) is handed schema data beside a function whose parameter is typed any, so it infers any for the data and gives it back typed so',
        title: 'Type the parameter that made the call infer any',
        before: 'function reduce(state: any, action: \'keep\') {\n  return state;\n}',
        after: 'function reduce(state: Todo, action: \'keep\') {\n  return state;\n}',
        setup: "import { useReducer } from 'react';\n{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' })!;\n  const [state] = useReducer(reduce, todo);\n  return <p>{state.text}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'annotate-parameter',
        when: 'A parameter with no type (implicit any) gets schema data',
        title: 'Give the parameter the type of what it is handed',
        before: 'function describe(todo) {\n  return todo.text;\n}',
        after: 'function describe(todo: Todo) {\n  return todo.text;\n}',
        setup: "{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{describe(todo)}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'fix-type',
        when: 'A parameter that gets schema data is typed with a name that does not resolve (a misspelt type, an import its module does not export), which the checker types any',
        title: 'Fix the name of the type, or its import',
        before: 'function describe(todo: Todos) {\n  return todo.text;\n}',
        after: 'function describe(todo: Todo) {\n  return todo.text;\n}',
        setup: "{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{describe(todo)}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'narrowed-any',
        when: 'Schema data is narrowed to a type with any in it: Array.isArray on a list of the generated module (readonly), a predicate x is any[]',
        title: 'Read the list as it is typed, without narrowing it',
        before: 'return <ul>{Array.isArray(todos) && todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;',
        after: 'return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;',
        setup: 'export function Page() {\n  const todos = startQuery().todos({ limit: 10 });\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1215: {
    title: 'Schema data typed unknown is cast or narrowed back',
    rule: 'Type the parameter with what it reads',
    explanation:
      'A parameter or variable typed unknown (or object) says nothing about the fields it holds, so the caller passing schema ' +
      'data selects none of them for it. Casting it back (value as Todo) or narrowing it with a type predicate tells the type ' +
      'checker what it is, but fetches nothing: no query knows which fields are read after the cast, and they are not in the ' +
      'response. Type it with the generated type, or with the fields it reads, so the caller selects them.',
    recipes: [
      {
        id: 'type-with-reads',
        title: 'Type the parameter with the fields it reads',
        before: 'function describe(todo: unknown) {\n  return (todo as Todo).text;\n}',
        after: "function describe(todo: Pick<Todo, 'text'>) {\n  return todo.text;\n}",
        setup: "{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{describe(todo)}</p>;\n}",
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1161: {
    title: 'A helper is given a result of a definition that may not be an object, away from where it starts',
    rule: 'Ask about the const startQuery() returned',
    explanation:
      'errorsOf(), isStale(), isRefreshing() and refetch() find what they ask about by the value startQuery() returned. Called on the name a ' +
      'const declares with startQuery(definition, arg), they are compiled against that call, whatever the definition returns. ' +
      'Anywhere else (a prop, what a hook returned, another variable) they get only the value, and a string, a number or null ' +
      'cannot tell which query it came from: the helper would find nothing.',
    recipes: [
      {
        id: 'call-on-const',
        when: 'The helper is given a copy of the result, or a name declared with let',
        title: 'Call the helper on the const declared with startQuery()',
        before: 'export function Page() {\n  let name = startQuery(viewerName, { partial: true });\n  const shown = name;\n  return <p>{shown}{errorsOf(shown).length}</p>;\n}',
        after: 'export function Page() {\n  const name = startQuery(viewerName, { partial: true });\n  return <p>{name}{errorsOf(name).length}</p>;\n}',
        setup: 'const viewerName = defineQuery((query) => query.viewer?.name);\n{{recipe}}',
        reads: ['User.name'],
      },
      {
        id: 'return-object',
        when: 'The result is handed on before the helper is called',
        title: 'Make the definition return an object',
        before: 'const viewerName = defineQuery((query) => query.viewer?.name);\nexport function Page() {\n  let name = startQuery(viewerName, { partial: true });\n  const shown = name;\n  return <p>{shown}{errorsOf(shown).length}</p>;\n}',
        after: 'const viewerName = defineQuery((query) => ({ name: query.viewer?.name }));\nexport function Page() {\n  let result = startQuery(viewerName, { partial: true });\n  const shown = result;\n  return <p>{shown.name}{errorsOf(shown).length}</p>;\n}',
        reads: ['User.name'],
      },
    ],
  },
  TACTIQL1165: {
    title: 'A list read with its parent has no way to read its entity again',
    topic: 'pagination',
    rule: 'Give a nested list a way to read its parent again',
    explanation:
      'With startPages(issue, (issue, after = null) => issue.comments({ first: 10, after }), next), the first page is part of the ' +
      "parent's query and later pages are read through a query of their own, which reads the entity again by its key: node(id:) " +
      'when the type implements Node, the Query field the config names for the type, or the refetchFrom the call gives. Without ' +
      "any of them, later pages replay the path each parent's query took to the entity, with the values its request was sent " +
      'with: plain fields from the root, nullable ones too, with literal arguments or variables of the parent, and a type condition ' +
      'only on the entity itself. A parent that reaches it through a list, under @include or @skip, or under an earlier type ' +
      'condition has no path to replay: the error names that step.',
    recipes: [
      {
        id: 'config-refetch',
        when: 'The type has a Query field that takes its key fields as arguments',
        title: 'Name the Query field that reads the type by its key in the config',
        before: "export default defineConfig({ schema: 'schema.graphql' });",
        after: "export default defineConfig({ schema: 'schema.graphql', refetch: { Board: 'board' } });",
      },
      {
        id: 'refetch-from',
        when: 'The parent is read some other way, or the config cannot name one field for every place',
        title: 'Give the call a way to read the parent again: refetchFrom',
        before: 'const feed = startPages(board, (board, after: string | null = null) => board.todoPages({ first: 10, after }), ' + NEXT + ');',
        after: 'const feed = startPages(board, (board, after: string | null = null) => board.todoPages({ first: 10, after }), ' + NEXT + ', {\n' +
          '  refetchFrom: (query) => query.board({ name: board.name }),\n});',
        setup: 'export function Lists({ board }: { board: Board }) {\n  {{recipe}}\n  return <p>{feed.pages.length}</p>;\n}\n' +
          // Through a list: no path to replay (one by a root field with literal arguments has one).
          'export function Page() {\n  return <>{startQuery().boards.map((board) => <Lists key={board.name} board={board} />)}</>;\n}',
        reads: ['Board.todoPages', 'Board.name'],
      },
    ],
  },
  TACTIQL1166: {
    title: 'refetchFrom does not lead to the entity the list belongs to',
    topic: 'pagination',
    rule: 'refetchFrom returns the entity the list belongs to',
    explanation:
      'refetchFrom is a function written in the call, from the query root to the object the list belongs to, of the type startPages() ' +
      'is given: the query of later pages is built from it. Values it captures become variables, known when the list starts.',
    recipes: [
      {
        id: 'return-entity',
        title: 'Return the entity, read by a root field from the query it is given',
        before: 'refetchFrom: (query) => query.viewer as never,',
        after: 'refetchFrom: (query) => query.board({ name: board.name }),',
        setup: 'export function Lists({ board }: { board: Board }) {\n' +
          '  const feed = startPages(board, (board, after: string | null = null) => board.todoPages({ first: 10, after }), ' + NEXT + ', {\n    {{recipe}}\n  });\n' +
          "  return <p>{feed.pages.length}</p>;\n}\nexport function Page() {\n  const board = startQuery().board({ name: 'home' });\n  return board && <Lists board={board} />;\n}",
        reads: ['Board.todoPages'],
      },
    ],
  },
  TACTIQL1167: {
    title: 'A list read with its parent captures what the parent cannot know',
    topic: 'pagination',
    rule: 'A nested list captures only what its parent can supply',
    explanation:
      "The first page of a list read with its parent is part of the parent's query, so every value the page function captures is a " +
      'fragment argument: a prop, a literal, or a value every query computes for itself. State of the component is known only after ' +
      'the parent sent its query.',
    recipes: [
      {
        id: 'own-query',
        title: 'Make a list filtered by local state a query of its own',
        before: 'const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first: 10, after, status }), ' + NEXT + ');',
        after: 'const feed = startPages((query, after: string | null = null) => query.todoPages({ first: 10, after, status }), ' + NEXT + ');',
        setup: "import { useState } from 'react';\n" + FEED.replace('{{recipe}}', "const [status] = useState<'OPEN' | 'DONE'>('OPEN');\n  {{recipe}}"),
        reads: ['Query.todoPages'],
      },
    ],
  },
  TACTIQL1168: {
    title: 'The page parameter of a list read with its parent has no constant default',
    topic: 'pagination',
    rule: 'Give a nested list\'s page parameter a literal default',
    explanation:
      "The first page is part of the parent's query with the page parameter at its default, so the default is written into that " +
      'document: it must be a literal.',
    recipes: [
      {
        id: 'literal-default',
        title: 'Give the page parameter a literal default',
        before: 'const feed = startPages(user, (user, after: string | null = start()) => user.todoPages({ first: 10, after }), ' + NEXT + ');',
        after: 'const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first: 10, after }), ' + NEXT + ');',
        setup: 'declare function start(): string | null;\n' + FEED,
        reads: ['User.todoPages'],
      },
    ],
  },
  TACTIQL1169: {
    title: 'The first argument of startPages() is not schema data the function received',
    topic: 'pagination',
    rule: 'Read it from data the function received',
    explanation:
      "Given schema data first, startPages() reads the list's first page from where that data comes from: a parameter or prop typed " +
      'with a schema type, data from startQuery() in the same function, or the query root. Its key must be known where the call is.',
    recipes: [
      {
        id: 'pass-received',
        title: 'Pass the data the component received',
        before: 'const feed = startPages(current, (other, after: string | null = null) => other.todoPages({ first: 10, after }), ' + NEXT + ');',
        after: 'const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first: 10, after }), ' + NEXT + ');',
        setup: 'declare const current: User;\n' + FEED,
        reads: ['User.todoPages'],
      },
    ],
  },
  TACTIQL1170: {
    title: 'The page function of a list read with its parent reads other data',
    topic: 'pagination',
    rule: 'Read the page parameter, props and literals',
    explanation:
      "The page function is compiled twice: into the parent's selection of its first parameter, and into the query of later pages " +
      'under that entity. Data from anywhere else is in neither place.',
    recipes: [
      {
        id: 'pass-as-prop',
        when: 'The other data is an argument of its own (first: viewer.todos.length)',
        title: 'Read what it needs of other data outside the page function, and pass the value in as a prop',
        before: 'export function Feed({ user, viewer }: { user: User; viewer: User }) {\n  const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first: viewer.todos.length, after }), ' + NEXT + ');\n' +
          '  return <p>{feed.pages.length}</p>;\n}\nexport function Page() {\n  const user = startQuery().viewer;\n  return user && <Feed user={user} viewer={user} />;\n}',
        after: 'export function Feed({ user, first }: { user: User; first: number }) {\n  const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first, after }), ' + NEXT + ');\n' +
          '  return <p>{feed.pages.length}</p>;\n}\nexport function Page() {\n  const user = startQuery().viewer;\n  return user && <Feed user={user} first={10} />;\n}',
        reads: ['User.todoPages'],
      },
      {
        id: 'own-query',
        when: 'It is combined with the page parameter, as where the list starts (after: after ?? viewer.name)',
        title: 'Start the list as a query of its own, with the value as a prop',
        before: 'export function Feed({ user, viewer }: { user: User; viewer: User }) {\n  const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first: 10, after: after ?? viewer.name }), ' + NEXT + ');\n' +
          '  return <p>{feed.pages.length}</p>;\n}\nexport function Page() {\n  const user = startQuery().viewer;\n  return user && <Feed user={user} viewer={user} />;\n}',
        after: 'export function Feed({ start }: { start: string }) {\n  const feed = startPages((query, after: string | null = null) => query.viewer?.todoPages({ first: 10, after: after ?? start }),\n' +
          '    (page) => (page?.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));\n' +
          '  return <p>{feed.pages.length}</p>;\n}\nexport function Page() {\n  const user = startQuery().viewer;\n  return user && <Feed start={user.name} />;\n}',
        reads: ['User.todoPages', 'PageInfo.endCursor', 'User.name'],
      },
    ],
  },
  TACTIQL1171: {
    title: "The config's refetch names a field that does not fit the schema",
    rule: 'Name a Query field that takes the type\'s key fields',
    explanation:
      'Each entry of refetch names, for a type, a Query field that returns it and whose arguments are fields of the type (its key ' +
      'fields), so that an object of the type can be read again from what a query read of it.',
    recipes: [
      {
        id: 'name-key-field',
        title: 'Name a field that takes the key fields as arguments',
        before: "refetch: { Board: 'boards' }",
        after: "refetch: { Board: 'board' }",
      },
    ],
  },
  TACTIQL1175: {
    title: 'Nothing is read from a query (warning)',
    rule: 'Read something from every query you start',
    explanation:
      'The component calls startQuery() but reads no field of what it returns and hands it to nothing the compiler ' +
      'follows, so the query asks the server for nothing ({ __typename }) on every render. A read the compiler cannot ' +
      'trace is an error of its own; this warning is for a query with no reads at all.',
    recipes: [
      {
        id: 'read-fields',
        when: 'The component means to show data of the query',
        title: 'Read the fields the component shows, or hand the data to a component that reads them',
        before: 'const query = startQuery();\nreturn <Header />;',
        after: 'const viewer = startQuery().viewer;\nreturn viewer && <Header viewer={viewer} />;',
        setup: 'function Header({ viewer }: { viewer?: User }) {\n  return <h1>{viewer?.name}</h1>;\n}\nexport function Page() {\n  {{recipe}}\n}',
        reads: ['User.name'],
      },
      {
        id: 'remove-call',
        when: 'The query is not needed',
        title: 'Remove the call',
        before: 'startQuery();\nreturn <p>Hello</p>;',
        after: 'return <p>Hello</p>;',
        setup: 'export function Page() {\n  {{recipe}}\n}',
      },
    ],
  },
  TACTIQL1235: {
    title: 'The source of a nested feed may be null or undefined',
    topic: 'pagination',
    rule: 'Start a nested list where its parent is there',
    explanation:
      "Given schema data first, startPages() reads the list's first page from it and later pages by its key, so it has to be " +
      'there when the feed starts: a list of no object has no first page. A value that may be missing (data of a query whose ' +
      'field is nullable, a prop typed User | null) is narrowed first. startPages() is a hook, so it is not called after an early ' +
      'return: the feed starts in a component rendered once the value is there.',
    recipes: [
      {
        id: 'narrow-in-component',
        title: 'Start the feed in a component that gets the parent once it is there',
        before: 'export function Page() {\n  const user = startQuery().viewer;\n  const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first: 10, after }), ' + NEXT + ');\n  return <p>{feed.pages.length}</p>;\n}',
        after: FEED.replace('{{recipe}}', 'const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first: 10, after }), ' + NEXT + ');'),
        reads: ['User.todoPages'],
      },
    ],
  },
  TACTIQL1245: {
    title: 'connect() is given the value of a signal of clients, once',
    topic: 'auth',
    rule: 'Pass connect() the signal, not its value',
    explanation:
      'connect(signal) follows a signal of clients: when it holds another client (sign-in, sign-out, another account), its live ' +
      'queries and watches ask the new one, and its other calls use the client current when called. Reading the signal ' +
      '(session.value) when the module loads passes the client it holds then, and the api never follows it: after a sign-in it ' +
      'still has no client, and after a sign-out it keeps the last user\'s.',
    recipes: [
      {
        id: 'pass-signal',
        title: 'Pass the signal itself',
        before: 'export const api = connect(session.value);',
        after: 'export const api = connect(session);',
        setup: 'import { signal } from \'@preact/signals\';\nconst session = signal<Client | null>(null);\n{{recipe}}',
      },
    ],
  },
  TACTIQL1250: {
    title: 'The installed Graphcache ignores the generated possibleTypes (warning)',
    rule: 'Update Graphcache to 8.1 or later',
    explanation:
      'graphql.cache.ts gives Graphcache each interface and union with its object types (possibleTypes), so it matches ' +
      'fragments by the schema. Graphcache reads that option since 8.1.0; an older one ignores it without a word, keeps ' +
      'guessing which fragments match ("Heuristic Fragment Matching") and can answer a narrowed field as missing.',
    recipes: [
      {
        id: 'update-graphcache',
        when: 'The installed Graphcache predates possibleTypes (8.1.0)',
        title: 'Update Graphcache',
        before: '"@urql/exchange-graphcache": "^7.0.0"',
        after: '"@urql/exchange-graphcache": "^9.0.0"',
      },
      {
        id: 'stop-generating',
        when: 'Graphcache has to stay at a version before 8.1.0',
        title: 'Or stop generating the options (the config)',
        before: "schema: 'schema.graphql',",
        after: "schema: 'schema.graphql',\ngraphcache: false,",
      },
    ],
  },
  TACTIQL1251: {
    title: 'Graphcache in a project whose config does not say so (warning)',
    rule: "Say graphcache: true when the app's client runs on Graphcache",
    explanation:
      "TactiQL compiles for urql's document cache unless the config says otherwise; installing Graphcache changes nothing. The two " +
      'caches ask different queries again after a mutation, so in an app on Graphcache "tactiql print" would name the wrong ones, and ' +
      'graphql.cache.ts (its keys and possibleTypes, from the schema) is not written. What the app shows is right either way: at ' +
      'run time TactiQL goes by the cache the client has.',
    recipes: [
      {
        id: 'say-graphcache',
        when: "A module of the app imports Graphcache and the config has no graphcache setting",
        title: 'Opt in to the normalized cache (the config)',
        before: "schema: 'schema.graphql',",
        after: "schema: 'schema.graphql',\ngraphcache: true,",
      },
    ],
  },
  TACTIQL1260: {
    title: 'An import names a file in other case',
    rule: "Write the file's name as it is on disk",
    explanation:
      'On a case-insensitive volume (macOS, Windows by default) `./todorow` finds `TodoRow.tsx`, and bundlers build it. The type ' +
      'checker then knows the module by whichever spelling it saw first: the names of its fragments, and so the ids of the ' +
      'operations, depend on it (a dev server or watcher starts the checker again when the module with the import changes). ' +
      'On a case-sensitive volume (Linux, CI) the import does not resolve at all. The compiler does not ' +
      'guess which spelling is meant: write the one on disk.',
    recipes: [
      {
        id: 'file-name-case',
        when: 'An import spells the file in another case than the file on disk',
        title: "Write the file's name as it is on disk",
        before: "import { TodoRow } from '../todos/todorow';",
        after: "import { TodoRow } from '../todos/TodoRow';",
      },
    ],
  },
  TACTIQL1261: {
    title: 'Graphcache with persisted.stripDocuments',
    rule: 'Keep the documents for Graphcache; send ids with @urql/exchange-persisted',
    explanation:
      'Graphcache writes a result into its normalized cache by walking the query document of the operation. `stripDocuments` ' +
      'removes the document text from compiled operations (clients send ids only), so Graphcache has nothing to walk. ' +
      "`'production'` strips in production builds only: the app works in development and breaks once deployed. To send ids " +
      'and keep the documents, use @urql/exchange-persisted with generateHash: persistedHash: it sends the id first and the ' +
      'text when the server does not know it.',
    recipes: [
      {
        id: 'persisted-exchange',
        when: 'The client uses Graphcache and the config strips documents',
        title: 'Keep the documents and send ids with @urql/exchange-persisted',
        before: "persisted: { manifest: 'persisted-operations.json', stripDocuments: true }",
        after: "persisted: { manifest: 'persisted-operations.json' }\n// client: persistedExchange({ generateHash: persistedHash }) before fetchExchange",
      },
    ],
  },
  TACTIQL1262: {
    title: 'One file in the program under two names',
    rule: 'Link a folder into the project once',
    explanation:
      "The tsconfig's `include` walks into symlinked folders: a folder linked into the project twice puts each of its files " +
      'in the program twice, once under each name, and the compiler analyzes each copy on its own, with fragments named ' +
      'after it. A bundler takes the module by its real path and runs one copy, whose names and keys need not be the ' +
      "ones the other copy's readers were compiled with. The compiler does not pick one: keep one link, or leave the " +
      "second out of the tsconfig's `include`.",
    recipes: [
      {
        id: 'exclude-link',
        when: 'A folder is linked into the project twice (src/a and src/b both link to vendor/shared)',
        title: "Leave the second link out of the tsconfig's include, and import its modules through the first",
        before: '"include": ["src"]',
        after: '"include": ["src"],\n"exclude": ["src/b"]',
      },
    ],
  },
  TACTIQL1263: {
    title: 'An import leaves a linked folder',
    rule: 'Import it by a path that does not climb out of the linked folder',
    explanation:
      "A module in a folder linked into the project is in the program by the link's path, and the type checker resolves its " +
      'relative imports from there. A bundler takes the module by its real path (Vite, Rolldown, esbuild, webpack and ' +
      'Rspack do by default) and resolves them from the real folder. An import that climbs out of the folder (`../format`) ' +
      'can name a file on each side: the compiler would follow the reads of one and the app run the other. Import it by ' +
      "a path both resolve alike: an alias of the tsconfig's `paths`, or a module inside the linked folder.",
    recipes: [
      {
        id: 'import-by-alias',
        when: 'The file the program means is in the project, under an alias of `paths`',
        title: "Import it through the tsconfig's paths",
        before: "import { format } from '../format';",
        after: "import { format } from '~/format';",
      },
    ],
  },
  TACTIQL1265: {
    title: 'A module that must be compiled is not in the program',
    rule: "Add the module to the tsconfig's include",
    explanation:
      'A bundler handed the compiler a module that imports a name from TactiQL that runs only compiled (`startQuery`, ' +
      '`startMutation`, `startSubscription`, `startPages`, `defineQuery`, `definePages`, `connect` with `.query()` or ' +
      "`.subscription()`), or `mock()`, whose fixtures the compiler checks, and the TypeScript program of the config's " +
      'tsconfig does not hold it: the compiler cannot compile it or follow its reads. Add it to that tsconfig\'s `include`. A ' +
      "module that belongs to another tsconfig (a test's) is compiled when the config's `tsconfig` names one whose " +
      '`include` holds the app and the module. Everything else TactiQL exports (a provider, the fixture client and the ' +
      "testing entry's helpers, `isRefreshing`, the error classes) runs as written, and so does a type import.",
    recipes: [
      {
        id: 'include-module',
        when: "The module is outside the folders the tsconfig's include names",
        title: "Add the module's folder to the tsconfig's include",
        before: '"include": ["src"]',
        after: '"include": ["src", "test"]',
      },
      {
        id: 'config-tsconfig',
        when: 'The module belongs to another tsconfig, one that includes the app too',
        title: "Name that tsconfig in the config's tsconfig",
        before: "schema: 'schema.graphql',",
        after: "schema: 'schema.graphql',\ntsconfig: 'tsconfig.test.json',",
      },
    ],
  },
} as const satisfies Record<string, CodeInfo>;
