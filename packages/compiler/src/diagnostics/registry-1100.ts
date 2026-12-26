/**
 * The codes from TACTIQL1100, and a few later ones of the same kind (inserts, removes and feeds): what each means
 * and the recipes that fix it.
 */
import type { CodeInfo } from './diagnostics.ts';

/**
 * The registry's entries for TACTIQL1100 to TACTIQL1129, and TACTIQL1271, TACTIQL1295, TACTIQL1296, TACTIQL1360 to
 * TACTIQL1364 and TACTIQL1276, which the registry keeps among them, in the registry's order (19 codes): what each code
 * means and how to fix it. `entries` in diagnostics.ts joins this file with the other registry-*.ts files.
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
        title: 'Ask the lists of the type again instead',
        before: "mutation.dismiss({ text }, { remove: { __typename: 'Banner', text } })",
        after: "mutation.dismiss({ text }, { refetch: ['Banner'] })",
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
      'objects is `[]`, a list of object literals or `xs.map((x) => ({ ... }))`, each item checked like the value. A field ' +
      'with arguments is written once, as one value for whatever arguments it is read with. The list `insert.into` names shows the value at once, so it has to have every field ' +
      'that list\'s items read (`null` or `[]` where the type allows them): a field left out is an error naming the component ' +
      'that reads it. Other lists of the same type show it where it has every field their items read. Into a connection\'s ' +
      'edges, the value is the edge\'s node: an edge field the page reads besides `node` and `cursor` is given in `insert.edge` ' +
      '(`edge: { starredAt: ... }`), and without it the insert is refused.',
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
        title: 'Ask the list of the type again instead',
        before: "mutation.dismiss({ text }, { insert: { into: query.banners, value: { text } } })",
        after: "mutation.dismiss({ text }, { refetch: ['Banner'] })",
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
} as const satisfies Record<string, CodeInfo>;
