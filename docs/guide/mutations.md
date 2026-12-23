# Mutations, subscriptions and the cache

Calling mutations, pending and optimistic state, the cache, and state that is not on the server.

## Mutations and subscriptions

```tsx
// src/AddTodo.tsx
import { startMutation } from './graphql';

export function AddTodo() {
  const mutation = startMutation(); // while rendering; returns a stable executor

  async function onSubmit(text: string) {
    const todo = await mutation.addTodo({ text: text.trim() });
    console.log(todo.id, todo.text); // reads after the await select fields
  }
  // ...
}

// src/Feed.tsx
import { startSubscription } from './graphql';

export function Feed({ listId }: { listId: string }) {
  const subscription = startSubscription();
  // The latest event, `undefined` until the first one arrives.
  const latest = subscription.todoAdded({ listId });
  // Or fold events into a value; reads inside the reducer select fields too.
  const texts = subscription.todoAdded({ listId }, (all: string[] = [], todo) => [...all, todo.text]);
  // Options always come last.
  const paused = subscription.todoAdded({ listId }, { pause: !listId });
  // ...
}
```

compiles the first call to

```graphql
mutation AddTodo_onSubmit_addTodoMutation($text: String!) {
  addTodo(text: $text) {
    __typename
    id
    text
  }
}
```

(What the code reads, and the key. Queries on screen that show the todo are updated from the
result, and asked again where it lacks a field they show, see [the cache](#the-cache).)

- The generated module has `startMutation()` / `startSubscription()` when the schema
  has those root types. They return `$Mutation` / `$Subscription` executors, and any
  call of a field on a value of that type compiles, so an executor can be passed
  around as a prop. Call fields directly: `const add = mutation.addTodo` is an error.
- Argument values are evaluated where they are written, once, when the call runs,
  so anything goes (`text.trim()`); literals are inlined as usual. An arguments
  object the compiler cannot see into (`mutation.addTodo(input)`) is sent as the
  variables as it is.
- Fields with arguments read from the result (`todo.comments({ first })`) are part of
  the same request, so their values must be known when the call is made: values
  declared before it, and the language's conversions of them (`Math.max(size, 1)`),
  without other calls. A value that comes from the result
  itself needs a follow-up query.
- Passing the result, an event or a reducer's value into a component spreads its
  fragment, like query data. `@include` is not used: these operations start when they
  are called.
- A hook can return the result, an event, a reducer's value or a function that calls
  the mutation (`return (text: string) => mutation.addTodo({ text })`); what its callers
  read from them is selected by the hook's operation (see [Data flows](costs.md#data-flows-the-compiler-follows)).
- Subscriptions follow the rules of hooks, return `undefined` until an event for the
  current variables arrives (never one from earlier variables), and throw errors
  while rendering, for an error boundary.

### What a mutation call takes and returns

`mutation.addTodo(args, options?)`:

| | |
| --- | --- |
| `args` | The field's arguments; evaluated once, when the call runs |
| `options.optimistic` | The values to show while it runs ([Optimistic updates](#optimistic-updates)) |
| `options.remove` | Objects to hide from every list while it runs ([Lists](#lists-remove-and-insert)) |
| `options.insert` | `{ into, value, at }`: an object to show in a list while it runs ([Lists](#lists-remove-and-insert)) |
| `options.refetch` | `false`, or the types whose queries refetch when it succeeds, instead of those in its result ([the cache](#the-cache)); `false` beside an `insert` leaves its list alone too ([Lists](#lists-remove-and-insert)) |
| `options.context` | urql's operation context for this request (`fetchOptions`, `url`, `additionalTypenames`, ...) |
| resolves to | The root field's value (`addTodo`'s `Todo`): what the code reads from it is selected |
| rejects with | urql's `CombinedError`: a network error, GraphQL errors (also with partial data), or a response with neither data nor errors (`{ "data": null }`; `{ "data": { "field": null } }` is an answer); an `Error`, with nothing sent, when it names a new row whose insert failed ([Lists](#lists-remove-and-insert)); an `optimistic` value is taken back first |

A field without arguments takes only the options: `mutation.markAllRead({ optimistic })`,
not `markAllRead({}, { optimistic })`, which the runtime would read as empty options.
`tactiql check` reports a call that does not have its values where they go (TACTIQL1032, with
the call written as it should be): more values than the arguments and one options object,
options written into the arguments (`toggleTodo({ id, optimistic })`), an option the runtime
does not have (`refetchQueries`, a misspelled `optimistc`, or arguments given to a field
that has none), or spread arguments. The generated types catch most of these first; the
check catches them where types are loose, and in plain JavaScript.

Calling it starts the request; nothing suspends and nothing re-renders for it. Show that
it runs with React's `useTransition` or `useActionState`, which keep `pending` true until
the async function settles:

```tsx
// src/AddButton.tsx
import { useState, useTransition } from 'react';
import { startMutation } from './graphql';

export function AddButton({ text }: { text: string }) {
  const mutation = startMutation();
  const [pending, startTransition] = useTransition();
  const [failure, setFailure] = useState<string>();
  const add = () =>
    startTransition(async () => {
      try {
        await mutation.addTodo({ text });
        setFailure(undefined);
      } catch (error) {
        setFailure((error as Error).message);
      }
    });
  return <button disabled={pending} onClick={add} title={failure}>{pending ? 'Adding…' : failure ? 'Retry' : 'Add'}</button>;
}

// src/AddForm.tsx
import { useActionState } from 'react';
import { startMutation } from './graphql';

export function AddForm() {
  const mutation = startMutation();
  const [error, submit, pending] = useActionState(async (_: string | null, form: FormData) => {
    try {
      await mutation.addTodo({ text: String(form.get('text')) });
      return null;
    } catch (failure) {
      return (failure as Error).message;
    }
  }, null);
  return <form action={submit}><input name="text" /><button disabled={pending}>Add</button>{error && <p>{error}</p>}</form>;
}
```

Preact has neither: use `useAction` (below), which gives the pending state and the error
in React and Preact alike.

### Pending state: `useAction`

```tsx
// src/SaveTodo.tsx
import { startMutation, useAction } from './graphql';

export function SaveTodo({ text }: { text: string }) {
  const mutation = startMutation();
  const [save, saving, error] = useAction(async (value: string) => (await mutation.addTodo({ text: value })).id);
  return (
    <p>
      <button disabled={saving} onClick={() => save(text)}>{saving ? 'Saving…' : 'Save'}</button>
      {error && <span role="alert">Could not save. Try again.</span>}
    </p>
  );
}
```

`useAction(fn)` returns `[run, pending, error]`: `run` calls `fn` and never rejects. It
resolves to what `fn` returns, or to `undefined` when it throws, and then `error` holds what
it threw (cleared by the next call): an `Error`, or one made of anything else thrown, with the
value as its `cause`. `pending` is `true` while a call runs. `run` is the
same function on every render, and calls the `fn` of the last render. The compiler follows
it: what `fn` reads of a mutation's result, and what the caller reads of `await run(...)`,
is selected, as when the mutation is called directly; so is a member of the result `fn` returns
(`async (text) => (await mutation.addTodo({ text })).author`, or `.then((todo) => todo.author)`):
read off the call itself, `mutation.addTodo(...).author` is the promise's, undefined (TACTIQL1350,
also through a `const` holding the call, a function returning it, `?:`, `Promise.all([...])`,
`Promise.resolve(...)`, an array it was put in, or a ref or state typed as the promise; `.then`,
`.catch`, `.finally`, `toString` and `['then']` are the promise's own). `fn` may take schema data
(`useAction((todo: Todo) => ...)`): what it reads of it is selected where `run` is called
with it, `toggle(todo)`, or where a child calls `run` handed to it as a callback prop.
`run` is followed destructured in place (`const [run] = useAction(fn)`), from the tuple kept
whole (`action[0](todo)`, `const [run] = action`), and from a hook of the project that
returns it alone, in an object (`return { run, pending }`), in a tuple, or returns the
`useAction(fn)` call itself, also one of several (`return byText ? rename : remove`, an
early `return` of another, `own ?? fallback` with what its caller passes for `own`), and
from a context whose providers put it in their value (`<Remove value={remove}>`, an object of
several, `useMemo(() => ({ remove, rename }), deps)`, in any module), read with
`useContext`: what each may run reads is selected. A hook that returns one of two values of schema data is
read the same way: callers select on both, and fields of its own query under a condition
it can compute get `@include`. One that returns one of two of its parameters
(`usePick(a, b, flag)` returning `flag ? a : b`) has what its caller reads selected on both
`a` and `b` without `@include`: both are fetched, whichever it returns. Called with schema data through anything else (a ref,
`useMemo`), it is a compile error that says to destructure `run` where `useAction` is
called, or to pass the id.

### Optimistic updates

`optimistic` is what to show while the mutation runs. Its shape follows what the
mutation returns: the object itself, a payload wrapper around it, or a scalar.

What a value may be, in one place (`optimistic`, `insert.value` and everything inside them):

| Written as | Where | Checked |
| --- | --- | --- |
| an object literal, `{ id: todo.id, done: true }` | everywhere | each field against the type; key fields (`id`) present |
| a condition between those, `c ? { ... } : { ... }`, `c ? { ... } : null`, `c && { ... }`, `a ?? b` | everywhere | each arm alone; the fields of all arms are selected |
| `null` | a nested object; an arm | clears the object, or shows nothing for the whole value |
| a list: `[]`, `[{ ... }, { ... }]`, `xs.map((x) => ({ ... }))` (`flatMap`, after `filter`) | a scalar result's typed patch; a list field of an inserted value | each item like an object literal; an empty list is nothing |
| a list of objects written from the list itself, `todo.labels.filter((label) => label.id !== id)`, `.slice(...)`, `.toSorted(...)`, `.toReversed()`, `[...todo.labels].sort(...)` | a list field of a patched object | references to objects already in the list: each query shows it from its own objects, found by their key fields (one that lacks one of them shows its list until the mutation returns); a `null` item keeps its place; items without key fields cannot be found, so such a list is an error (TACTIQL1074) |
| a list of objects without key fields, `[...todo.reactions.map((r) => ({ ... })), ...(c ? [] : [{ ... }])]` | a list field of an object with key fields | written whole: each object has every field the project's queries read in it, and replaces the list each of them shows ([below](#lists-without-key-fields-and-fields-with-arguments)) |
| query data, `author: query.viewer` | a nested object of an inserted value | its own query selects what the list's items read of it, not under a condition (`show && viewer.name` selects it only when `show` is); data a component receives is checked against the component's own reads of it, which every query that renders it selects |

Not taken: a variable, a spread, a function that builds the object (`xs.map(toPatch)`), a list
field of a patched object written any other way (TACTIQL1074: a new object in it is an insert), a field with arguments in a patch (TACTIQL1073; an inserted
value writes it once). An insert shows at once when its `value` has the key fields and every
field the items of the list `into` names read, in any query or feed of the project (`null` or
`[]` for what it has none of yet); one that lacks a field is TACTIQL1129 naming the component
that reads it. Other lists of the same type show it where it has every field their items read.

```tsx
// src/TodoRow.tsx
import { startMutation, type Todo } from './graphql';

export function TodoRow({ todo }: { todo: Todo }) {
  const mutation = startMutation();
  const done = todo.status === 'DONE';
  // toggleTodo returns the Todo: the value is the object, with its id.
  const toggle = () =>
    mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, status: done ? 'OPEN' : 'DONE' } });
  // renameTodo returns { todo, userErrors }: the value is the path to the todo inside it.
  const rename = (text: string) => mutation.renameTodo({ id: todo.id, text }, { optimistic: { todo: { id: todo.id, text } } });
  // archiveTodo returns a Boolean: the value names the object it changes, with its type.
  const archive = () => mutation.archiveTodo({ id: todo.id }, { optimistic: { __typename: 'Todo', id: todo.id, status: 'DONE' } });
  return (
    <span>
      <input type="checkbox" checked={done} onChange={toggle} /> {todo.text}{' '}
      <button onClick={() => rename(todo.text.toUpperCase())}>Shout</button> <button onClick={archive}>Archive</button>
    </span>
  );
}
```

```graphql
mutation TodoRow_toggle_toggleTodoMutation($id: ID!) {
  toggleTodo(id: $id) {
    __typename
    id
    status
  }
}
```

- **The object it returns**: the value has its key fields (`id`, the `keyFields`
  config) and the fields that change. Every query and page that has that object shows
  it at once; only components whose data changes re-render. Nested objects work the
  same way, each with its own `id`; one written where a query has `null` (assigning an
  author) shows there when it has every field that query selects on it, and the query
  keeps its `null` until the mutation returns otherwise.
- **A payload wrapper** (an object without key fields, `RenamePayload { todo, userErrors }`)
  is the path to the objects inside it: `{ todo: { id, text } }`. The server's answer
  confirms the object by its key: when its `todo` is `null` (validation failed) or a
  different object, the patch is taken back, and the caller reads `userErrors` from
  what the call resolves to. Overlapping edits of other mutations stay.
- **A scalar** (`archiveTodo: Boolean!`) cannot carry a patch: the value names the objects
  it changes, each with `__typename` and its key fields (`[{ ... }, { ... }]` for more
  than one), as [`patch`](#objects-the-result-does-not-return-patch) does beside any mutation. Many at once: map a list to one literal,
  `unread.map((n) => ({ __typename: 'Notification' as const, id: n.id, read: true }))`
  (after `filter(...)` too, or `flatMap`); the callback's literal is checked as the shape of
  every object, however many the list has at run time. An empty list changes nothing; an
  object named twice shows each field's last value. A callback the compiler cannot see the
  literal of (`unread.map(markRead)`) is TACTIQL1125. When the mutation succeeds, the queries the patch matched refetch, and the
  patch stays until each has data from after the mutation; when it fails it is taken
  back. Without `optimistic`, `remove` or `refetch`, a mutation that returns a scalar
  changes nothing on screen and refetches nothing; in development it says so once per
  call site.
- Every field written in it is selected, so the server's answer replaces each one. When
  the mutation fails, the value is taken back and the call rejects; nothing is
  refetched unless the failure came with partial data ([the cache](#the-cache)), so call
  `refetch(query)` if the failure may have changed something on the server. When it
  succeeds, the server's values stay on screen until each query has data from after the
  mutation, or data that agrees with it and no older request still on its way: a
  refetch that answers with data from before the mutation does not flash the old value
  back, and a query that has nothing newer coming is asked for once more. A first load
  whose request went out before the mutation returned keeps to this too, in components
  (`startQuery()`, a definition, a feed's first page), `api.live()`, `api.watch()` and
  `api.fetch()`: the data they show or resolve with is never older than the mutation's
  result (a component's first load and `api.fetch()` ask once more when it would be,
  reason `stale`, cause `patch`; `api.fetch()` takes instead the answer of a request of the
  same data sent after the patch that is on its way, such as the mutation's refetch).
- Data kept on screen while something else loads (`keepPrevious`, a live query's data
  while new variables load, the data a failed refresh kept) is the server's data with the
  values pending now, in components, `api.live()` and `api.watch()` alike: a value taken back leaves it
  at once, and a confirmed value or a subscription event's shows in it.
- Mutations that overlap stack: the later one wins a field, and each is taken back or
  confirmed on its own. A later one that succeeded keeps covering an earlier one still
  running. While edits of one field overlap, the field shows the last edit's value, first
  the written one, then its result, whichever order the answers come in: an earlier call's
  late answer does not show over it (close, then reopen, shows open throughout). A result
  says what the server held when it answered, not which order it ran the calls in: where
  the answers came in another order than the calls, once the last of them answered the
  queries that show the field are asked again, once, even where a result carried every
  field they read, and that answer is the server's word. Answered in the order of the
  calls, the last answer is the last edit's, as if they had not overlapped. No value of
  theirs stays over the server's word. With `refetch: false` nothing asks: the last edit's
  result stays over what the cache holds while the query is on screen, until its next
  answer.
- In a `startPages()` feed it changes what the pages show, not which pages are loaded:
  the second callback reads the server's data. A feed that holds a page's new data back
  (the pages before it are still on their way) keeps the values on the list it shows
  until it shows the new data. With `keepPrevious`, the previous arguments' data keeps
  them while the new arguments load, and so does the new arguments' data when its
  request went out before the mutation returned, until it is asked for again. A list kept
  on screen (`keepPrevious`, a refresh, pages that overlap) is always the server's pages
  with the changes pending now: a `remove` or `insert` that fails leaves it there too, and
  a confirmed `insert` shows the server's object in place of the temporary one.
- Write it as an object literal in the call, with the fields one by one: the compiler
  has to see them. A value that depends on a condition is written as one, between
  literals: `done ? { id, done: false } : { id, done: true }`, `c ? { ... } : null`,
  `c && { ... }` or `a ?? b`, for the whole value, a nested object
  (`assignee: member ? { id: member.id, name: member.name } : null`), an item of a typed
  patch's list, an inserted value or a part of one. Each arm is checked alone, as if it
  were the only one, and the mutation selects the fields of all of them; while it runs,
  the arm the call has shows. An arm that is nothing (`null`, or the falsy left of `&&`)
  shows nothing for the whole value, clears a nested object, and is an error for an item
  of an inserted list (filter the list first). The options around it are read the same way: options in a variable,
  spread or under a computed name are an error when their type allows `optimistic`,
  `patch`, `remove` or `insert`, one TACTIQL1070 naming each (spreading `{ context }` is fine; a
  computed name typed as exactly one name, `const key = 'remove'`, is that name). The
  generated module types it
  per mutation (key fields required, the rest optional), so most mistakes are type
  errors first; TACTIQL1070 to TACTIQL1075, TACTIQL1125 to TACTIQL1129 and TACTIQL1370 explain the rest. An
  interface or union result needs its `__typename`: a string literal, `'Todo'`, or the
  `__typename` of query data, `subject.__typename`, in a component that serves several types
  (the compiler checks the value for each type it can be; one typed `string` is TACTIQL1072).
- A list of scalars (`tags: ['urgent']`) is a value like any other and is replaced whole;
  lists of objects with key fields change with `remove` and `insert`, below; lists of
  objects without them and fields with arguments are written whole, next.
- Nothing to install: no exchange, any urql cache (Graphcache's own `optimistic` config
  keeps working). Without a running optimistic mutation, queries hand out urql's data
  as it is. In development, a value that matched nothing on screen logs a warning,
  usually a wrong `id` or a typo in a field.

#### Lists without key fields, and fields with arguments

A list of objects without key fields under an object with them (a todo's `reactions`) cannot
be changed item by item: nothing tells its items apart. It is a value of the object that holds
it, written whole:

```tsx
// src/Reactions.tsx
import { startMutation, type Todo } from './graphql';

export function Reactions({ todo }: { todo: Todo }) {
  const mutation = startMutation();
  const toggle = (emoji: string) => {
    const mine = todo.reactions.some((r) => r.emoji === emoji && r.viewerHasReacted);
    return mutation.react({ todoId: todo.id, emoji }, {
      optimistic: {
        id: todo.id,
        reactions: [
          ...todo.reactions.map((r) => r.emoji === emoji
            ? { emoji: r.emoji, count: r.count + (mine ? -1 : 1), viewerHasReacted: !mine }
            : { emoji: r.emoji, count: r.count, viewerHasReacted: r.viewerHasReacted }),
          // The first reaction of its kind adds an item.
          ...(todo.reactions.some((r) => r.emoji === emoji) ? [] : [{ emoji, count: 1, viewerHasReacted: true }]),
        ],
      },
    });
  };
  return (
    <span>
      {todo.reactions.map((r) => (
        <button key={r.emoji} onClick={() => toggle(r.emoji)}>{r.emoji} {r.count}{r.viewerHasReacted ? ' (you)' : ''}</button>
      ))}
    </span>
  );
}
```

- Write the list as a list literal (spread lists into it; `...(c ? [] : [{ ... }])` adds an
  item only when `c` holds) or `xs.map((x) => ({ ... }))`, also after `filter`, `slice` or
  `toSorted`. Each object has every field any query of the project reads in the list, on
  each type the holding object can be (a type no query reads the list on needs nothing);
  TACTIQL1370 names a missing one and the component that reads it. Query data written as the
  list (`reactions: other.reactions.toReversed()`) needs no reads of its own: as with a
  parameter typed structurally, its query selects every field the value's type names there;
  cast to `any`, it selects none, and TACTIQL1370 names what it lacks. The list replaces the one
  every query shows under that object, built to what each reads.
- The mutation selects the list as the project's queries read it, so its result carries
  what each of them shows, and the server's list replaces the written one when it returns.
- An object without key fields (not a list) under one with them is patched instead: the
  fields written change, the rest stay.
- A field with arguments that returns a scalar or a list of objects without key fields
  (`avatar(size: 32)`) is written the same way. One value, `avatar: url`, shows under every
  set of arguments, which is right while the project reads the field with one set. Once it
  reads it with more (`avatar({ size: 32 })` in one component, `avatar({ size: 64 })` in
  another), the call needs a function of the arguments, `avatar: (args) => urlFor(args.size)`,
  which the runtime calls for each set a query reads (`() => url` for the same value under
  each). Adding a read with other arguments anywhere in the project makes TACTIQL1370 ask for
  the function at the call, naming the new read. A field with arguments that returns objects
  with key fields cannot be written, nor can any in a `patch` (TACTIQL1073).
- One that returns an object without key fields, like a connection, is patched under each set
  of arguments the project reads it with: `issue.labels({ first: 10 })` and a value
  `labels: { totalCount: count + 1 }` change the count every query shows and keep the
  connection's nodes as they are. The nodes have key fields: they are not written there
  (TACTIQL1074), they change with `insert` and `remove`. The rules for one value or a function
  of the arguments, and for a read with a variable argument, are the same.
- A list whose readers read an object with key fields under it cannot be written whole: those
  objects are found by their key fields, and the list would replace them. TACTIQL1074 names the
  reader; where every query reads only values in its items, it is written whole.
- A read with a variable argument (`avatar({ size })`) cannot be repeated in the mutation:
  its result does not carry what that query shows. The query shows the written value, never
  the one from before, and is asked again once after the mutation succeeds, whatever
  `refetch` says. With `refetch: false` nothing asks it: it keeps the written value until
  its next answer, and the compiler warns (TACTIQL1371).

#### Objects the result does not return: `patch`

A count on the viewer, a total on the root: the mutation changes them, its result does not
return them. `patch` writes them, beside any mutation and beside `optimistic`, `insert` and
`remove`.

```tsx
// src/DoneButton.tsx
import { startMutation, startQuery, type Todo } from './graphql';

export function DoneButton({ todo }: { todo: Todo }) {
  const query = startQuery();
  const mutation = startMutation();
  const done = () =>
    mutation.toggleTodo(
      { id: todo.id },
      {
        optimistic: { id: todo.id, status: 'DONE' },
        // toggleTodo returns the todo: the viewer's count and the root's are not in it.
        patch: [
          { __typename: 'User', id: query.viewer.id, todoCount: query.viewer.todoCount - 1 },
          { __typename: 'Query', openCount: query.openCount - 1 },
        ],
      },
    );
  return (
    <button disabled={todo.status === 'DONE'} onClick={done}>
      Done ({query.openCount} open, {query.viewer.todoCount} yours)
    </button>
  );
}
```

```text
$ tactiql print DoneButton_done_toggleTodoMutation
...
# after toggleTodo, with urql's document cache (mounted queries):
#   TodoActionsQuery: asked again: list of Todo
#   TodoLinesQuery: asked again: list of Todo
#   todoLists_pageQuery: asked again: list of Todo
#   todoLists_recentQuery: asked again: list of Todo
#   (3 other queries hold none of its types: never asked again)
# patch of toggleTodo: shown while it runs, taken back if it fails; on success the queries that show a field it writes are asked again
#   User.todoCount: read by DoneButtonQuery
#   Query.openCount: read by DoneButtonQuery
```

- Each object has `__typename` and its key fields; `{ __typename: 'Query', openCount }`
  writes a field of the root, which has none (fields without arguments that hold a
  scalar; an object a root field returns is patched by its own type and key, TACTIQL1075).
  One object or a list of them, written like an optimistic value (the table above): the
  compiler checks each field against its type, and the generated module types it, so a
  wrong field or value is a type error.
- It shows while the mutation runs, in every mounted query and page that has the object,
  and is taken back when the mutation fails. When it succeeds, each query that shows a
  field it wrote is asked again, unless the result carries that field (selected for
  another query: it says what the server holds), and the written value stays until that
  query has data from after the mutation. The request log names why:
  `cause.rule: 'patch writes Query.openCount'`. `tactiql print <mutation>` lists the queries
  each field reaches; a field no query reads is "read by no query" there, and in
  development the call warns that the patch matched nothing on screen.
- With `refetch: false` nothing is asked: the patch is what the server holds, as far as the
  screen knows, until a request sent after the mutation answers for that query (a
  `refetch(query)`, a poll, new variables, the next mutation's refetch). Graphcache (9.0.3)
  asks one kind of query itself all the same, without an updater for the mutation: every query
  that reads an object of the result's type, a list or not, when the result is an object it has
  not seen (an added comment asks the comments again, and each comment shown). With
  Graphcache, a query whose request from before the mutation is still on its way (a response
  whose `<Later>` parts are still coming too) is asked again once all the same: Graphcache would
  write that older answer over the result as it lands. Its parts come with the new request. Use
  it when the value written is the server's for sure; otherwise the refetch is one request per
  query.
- Mutations that overlap stack as optimistic values do: a later patch of the same field wins
  while both run, and each is taken back or kept on its own.
- On a mutation that returns a scalar, `optimistic` is already this value; both together is
  TACTIQL1125, which says to keep `patch`. With Graphcache, its `updates` config keeps working
  beside a patch: an updater writes what it writes when the result arrives, the patch the
  rest.

#### Lists: `remove` and `insert`

```tsx
// src/TodoLines.tsx
import { startMutation, startQuery, temporaryId } from './graphql';

export function TodoLines({ limit }: { limit: number }) {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ limit });
  const add = (text: string) =>
    mutation.addTodo(
      { text },
      // The server puts a new todo first, as at: 'start' does: nothing to ask again.
      { insert: { into: query.todos({ limit }), value: { id: temporaryId(), text, status: 'OPEN', author: query.viewer }, at: 'start' }, refetch: false },
    );
  return (
    <ul>
      {todos.map((todo) => (
        <li key={todo.id}>
          {todo.text} <button onClick={() => mutation.deleteTodo({ id: todo.id }, { remove: todo })}>Delete</button>
        </li>
      ))}
      <li>
        <button onClick={() => add('Another one')}>Add</button>
      </li>
    </ul>
  );
}
```

Where no query data is at hand (an id from the route), name the object by its typename and key
fields. The generated types take each type's key fields here, so a field that is not one is a
type error:

```tsx
// src/DeleteTodo.tsx
import { startMutation } from './graphql';

export function DeleteTodo({ id }: { id: string }) {
  const mutation = startMutation();
  return <button onClick={() => mutation.deleteTodo({ id }, { remove: { __typename: 'Todo', id } })}>Delete</button>;
}
```

- `remove: todo` (an object read from query data, `{ __typename: 'Todo', id }`, or an
  array of them) hides that object from every list of every mounted query and feed
  while the mutation runs, and until those lists have data from after it; it is taken
  back when the mutation fails (a removal the server reported meanwhile, by a
  subscription's event, stays). With `refetch: false` a delete is one request. A feed
  keeps the pages it has loaded; one paged by offsets asks the page that lost the row again
  at its next `loadMore()`, before the next page, since the server's rows after it moved up
  (a feed paged by cursors needs nothing more). Mutations apply in the order they were called: removing
  an object an earlier `insert` still shows hides it too, and so does an optimistic value
  of it change it. Once the insert's mutation returns, what they do to the inserted object
  they do to the object the server returned in its place, for as long as they apply: the
  row stays hidden, or patched, under its new id. A removal that answers while the insert
  before it still waits keeps the row hidden until the insert has answered too, and its
  lists are read once then, not before: only a read from after both says what the server
  holds.
- `remove: { from, value }` (`value` an object or an array of them, as above) hides them
  from one list only: a list read from query data, named as `insert.into` names one
  (`issue.labels({ first: 10 })?.nodes`, below), or a feed, what `startPages()` returned,
  root or nested (page one in its parent's object, where the parent's query shows it). A
  list read from query data is found as an insert's is: in every reader of the field with
  the same argument values; a root feed, also in the pages of another feed whose page one
  is the same list. Another list that shows them (other arguments, another feed,
  the same field of another object) keeps them. Pending and taken back like `remove`; the feed is the list it showed when the
  mutation was called, as for `insert: { into: feed }`. A `from` the compiler cannot find,
  or a list of an object with no key fields, is TACTIQL1126.
- `insert: { into, value, at }` shows `value` in the list `into` names, at its start
  (`at: 'start'`, the default) or end. `into` is the list where the code reads it: a
  field of the query root (`query.todos({ limit })`), of an object with key fields
  (`todo.comments({ first: 20 })`), or what `startPages()` returned (`into: feed`). The
  compiler resolves it when it compiles the call, to the parent object and the field's
  response key: arguments are literals, constants, or read like the query that shows
  the list reads them (`{ limit }` above, without function calls: TACTIQL1128). The list is
  the field with those argument values, as the server knows it: every mounted query,
  `api.watch` and `api.live` that reads the field of the same object with the same values
  shows the new item, however its code writes them (a literal, a constant, a prop, a
  definition's argument, an argument left out where the schema gives it a default, an input
  object's fields in another order). An argument left out (without a default) and one given
  as `null` are two lists, as GraphQL tells them apart. Two mounted `TodoLines` with
  different limits each show only their own inserts, also when a fragment reads the list
  (`todo.comments({ first })` in a component given `todo`). The list is decided
  when the mutation is called: `into: feed` is the list the feed shows then (its arguments,
  and the object a [list that belongs to something](pagination.md#a-list-that-belongs-to-something)
  belongs to), and the item stays there while the call site shows another list (another
  issue's comments): other readers of that list keep showing it, at the end too, and the
  call site shows it again when it comes back. A list a definition returns is named as
  `startQuery()` or `api.live()` handed it out: `into: timeline` where
  `timeline = startQuery(timelineQuery, id)` (the definition may read it with `?.` and fall
  back with `?? []`), a member of what it returns (`into: data.todos`), or
  `into: current.data.value!`. The runtime finds where it shows, so the new item shows there
  (and, when the list's object has key fields, in the other lists of that object's field read
  with the same arguments). A `const` that holds the read is the read: `into: labels` where
  `const labels = issue.labels({ first: 10 })?.nodes ?? []`, or `nodes` of
  `const { nodes } = issue.labels({ first: 10 }) ?? { nodes: [] }`, when the object it is
  read on is a name and its arguments are literals or constants. A `let`, a parameter, or a
  read on anything else is refused, naming its declaration (TACTIQL1127): write the read at
  `into`. A list made in the code (`feed.pages.flatMap(...)`, a filtered copy, a `?? []`
  written at the call) is in no query: TACTIQL1127.
  A feed is followed to its `startPages()` wherever it comes from: the same module, a
  hook that returns it, a prop it is handed down as (through every component that renders
  the one inserting), a context it is provided through (to every provider); where it cannot
  be (kept in a store, a context no component of the project provides, a prop of a component
  nothing in the project renders), the insert is not checked and TACTIQL1276 says so.

```tsx
// src/todoLists.ts
import { signal } from '@preact/signals-core';
import { Client, cacheExchange, fetchExchange } from 'urql';
import { connect, defineQuery, temporaryId } from './graphql';

export const client = new Client({ url: '/graphql', exchanges: [cacheExchange, fetchExchange] });
/** An object of lists: the todos are one member. */
export const page = defineQuery((query, limit: number) => ({ todos: query.todos({ limit }), viewer: query.viewer }));
/** One list, as signals. */
export const recent = defineQuery((query, limit: number) => query.todos({ limit }));
const api = connect(client);
export const limit = signal(10);
export const current = api.live(recent, limit);
export const texts = () => current.data.value?.map((todo) => todo.text) ?? [];
export const addRecent = (text: string) =>
  api.mutation.addTodo({ text }, { insert: { into: current.data.value!, value: { id: temporaryId(), text, status: 'OPEN' } } });

// src/TodoPanel.tsx
import { startMutation, startQuery, temporaryId } from './graphql';
import { page } from './todoLists';

export function TodoPanel() {
  const data = startQuery(page, 10);
  const mutation = startMutation();
  const add = (text: string) => mutation.addTodo({ text }, { insert: { into: data.todos, value: { id: temporaryId(), text, status: 'OPEN' } } });
  return (
    <div>
      <p>{data.viewer.name}</p>
      <ul>{data.todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>
      <button onClick={() => add('Another one')}>Add</button>
    </div>
  );
}
```

- `value` has the key fields (`temporaryId()`, from the generated module, makes an id
  that cannot collide) and every field the items of the list `into` names read, in any
  query or feed of the project that shows that list: a field left out is TACTIQL1129 naming
  the component that reads it, so the list always shows the new object at once. Write
  `null` or `[]` for what it has none of yet. A list of objects is `[]`, a list of
  literals, or `files.map((file) => ({ id: temporaryId(), name: file.name }))` (`flatMap`
  too), each item checked like the value; a nested object is a literal (the compiler writes
  its `__typename`) or query data, like the viewer, whose own query has to select what the
  list reads of it (the error names the read to add). The value itself can be query data of
  the row's type: an object the server has, added to one more list (`value: label`, a label
  of the repository put on an issue, below), checked the same way. A field with arguments
  (`avatar(size)`, `comments(first)`) is written once: the new object's value whatever the
  arguments. The same list in another query on screen shows it too, where it has every field
  read there; in development, one it is missing a field for says which. Another list of the
  type (other arguments, another field) shows the new object once the server's answer is in.
  An insert `into` a feed goes to that feed, wherever it shows (a component rendered twice
  shares its pages), and at its start to page one of every other `startPages()` whose page
  one reads the field with the same argument values: the same list. A feed with other
  arguments (another page size, another filter) is another list: it shows the new object
  once its pages are asked again, all of them at once, as after any mutation that returns a
  new object.
- When the mutation succeeds, the object it returned (the root field's, or the one of the
  list's type in a payload wrapper) takes the value's place in the list, shown once even
  where a refetch brought it in meanwhile. The mutation selects on that object every field
  the list reads of its items, and what the value writes, however the value gives an object
  (a literal, a variable, a helper's return, `null`), so the server's values replace the
  value's even where nothing else reads the result. Of query data (`author: viewer`) it
  selects the key: its own query already fetches what the list reads, and those are the
  server's values. Where the server names another object there, the row shows that one's
  fields from data on screen. A result that still lacks a field the list reads (a server that
  leaves it out, another author no query on screen holds) does not take the row off the
  screen: the row keeps the value's fields, the list is asked again, and in development a
  warning names the field. Then the list is asked again (the server may
  order it elsewhere, or leave it out), what `refetch` says or not, except with
  `refetch: false`; what it shows stays until that data is in. It is taken back when the
  mutation fails, and when its result has `null` where that object would be (a create the
  server refused: `{ thread: null, errors }`): nothing was inserted, and the list is not
  asked again (`tactiql print` says `when createThread.thread is not null`). What is asked
  once it succeeds, by what the call says:

  | The call | The list it inserts into | The other queries its result touches |
  | --- | --- | --- |
  | no `refetch` | asked, to confirm the row | asked, as [the cache](#the-cache)'s rule says |
  | `refetch: []` | asked, to confirm the row | not asked |
  | `refetch: false` | not asked: the row stays at `at` until the list is next asked | not asked |

  (`refetch: ['User']` asks the list and the queries that can hold a `User`.) With
  Graphcache, the cache itself also asks again the queries that hold other objects of a type
  when the mutation's field returns an object of it that no query in the cache holds, whatever
  `refetch` says, unless an updater of the mutation's field says what changes. That is a new
  object, and also one only a subscription's event or an `insert` brought: a row
  tactiql shows in a list is not in the cache's list (the event of your own insert, come
  before its answer, does not spare the request). A query's answer that came while the
  mutation ran counts only once the mutation has answered: a list asked again then, that
  brought the object already, is asked once more. A query that holds none
  (a null link, an empty list), or shows none where the object belongs while it holds others,
  the cache does not ask: tactiql does, as [the cache](#the-cache)'s rule says.
- A mutation called with the new row's key while the insert still runs (Delete on the row,
  `renameTodo({ id: todo.id, text })`, a key in an input object or a list of keys) is never sent
  with the temporary key. What it shows (its `optimistic` value, `remove`, `insert`) shows at once;
  its request waits until the insert is answered, then goes with the server's key in its place: one
  request, and what it asks again after it is what it would ask had it been called after the answer.
  Several waiting on one insert go in the order they were called; one that names two new rows
  waits for both; a row inserted into a new row's list waits for that one first. A key kept from
  before the answer (in a closure, in state) is sent as the server's key at once, for the
  client's latest 256 inserts: the key of an older one is sent as it is. When the insert
  fails, or its answer has no object to take the key from (`{ todo: null, errors }`, a `Boolean`),
  the waiting mutation is not sent: what it showed is taken back and its call rejects with an
  `Error` that says which insert, so `useAction` holds it like any failure. The wait belongs to
  the insert, not to the component: one that unmounts meanwhile still sends its mutation. A key
  from `temporaryId()` that no insert has is sent as it is; in development a warning says the
  server has no object with that key.
- `refetch: false` beside an insert says the server puts the object where `at` put it: the
  list is not asked again, and the row stays there until the list is next asked
  (`refetch(query)`, a poll, new variables, a page loaded). A message sent, a comment
  added: one request. A row inserted so and later removed so (both answered) leaves nothing
  behind: a screen that never asks its list again (a chat) does not grow with the rows it
  took away. In development, that next answer is checked, and a console warning
  says where the server's list has the object when it is elsewhere (a filter, another
  order): leave `refetch: false` out there. The list is asked anyway where nothing can take
  the row's place, a mutation that returns no object of the list's type (a `Boolean`, a
  count: TACTIQL1360, a warning) or two (`{ before, after }`: TACTIQL1360 too, as which
  one is the new row cannot be told; an object read from a query as the value, like a label the
  repository has, is the server's already and needs none), where the value writes a field
  with arguments or the list reads one, which no result carries (`comments(first: 2)`, or its
  author's `avatar(size)` below it: TACTIQL1360 too; one read without them, `comments()`,
  the result carries as the list reads it),
  and where an insert `at: 'end'` goes into a list its
  `first` bounds that shows all of it (its next answer would not have the row). An insert
  at the end of a `{ previous }` feed asks nothing again without it, where its result has the
  object with what the value writes
  ([pagination](pagination.md#a-list-read-from-its-end--previous-)). `tactiql print` says which
  (here with `refetch: false` beside the insert of `add` above):

```text
$ tactiql print TodoLines_add_addTodoMutation
...
# after addTodo: refetch: false, so no query is asked again:
#   Query.todos: not asked again: you said refetch: false; the row is at the start until the list is next asked
```

The other rows of the table, and `refetch: false` on a mutation whose result is all that
changes:

```tsx
// src/TodoActions.tsx
import { startMutation, startQuery, temporaryId } from './graphql';

export function TodoActions({ limit }: { limit: number }) {
  const query = startQuery();
  const mutation = startMutation();
  // The result is the toggled todo: its patch is all that changes.
  const toggle = (id: string) => mutation.toggleTodo({ id }, { refetch: false });
  // The list is asked again to confirm the row; no other query is.
  const add = (text: string) =>
    mutation.addTodo({ text }, { insert: { into: query.todos({ limit }), value: { id: temporaryId(), text, status: 'OPEN', author: query.viewer } }, refetch: [] });
  // The list, and the queries that can hold a User.
  const addMine = (text: string) =>
    mutation.addTodo({ text }, { insert: { into: query.todos({ limit }), value: { id: temporaryId(), text, status: 'OPEN', author: query.viewer } }, refetch: ['User'] });
  // A Boolean says nothing of what changed: the queries that can hold a Todo ask again.
  const drop = (id: string) => mutation.deleteTodo({ id }, { refetch: ['Todo'] });
  return (
    <ul>
      {query.todos({ limit }).map((todo) => (
        <li key={todo.id}>
          <button onClick={() => toggle(todo.id)}>{todo.status}</button> {todo.text} <button onClick={() => drop(todo.id)}>Delete</button>
        </li>
      ))}
      <li>
        <button onClick={() => add('Another one')}>Add</button> <button onClick={() => addMine('Mine')}>Add mine</button>
      </li>
    </ul>
  );
}
```

- A connection is named as the page reads it: the connection itself, its `nodes` or its
  `edges`, nullable as the schema declares them (GitHub's field, its lists and their items
  all are). The list is found by the object that holds the connection, by its key, and the
  field's arguments: the connection and edge types need no key (an object that holds one
  without key fields is TACTIQL1127, which names it). The row goes into whichever of `nodes`
  and `edges` the page's queries read: the object into `nodes`, an edge with it as its
  `node` into `edges`.

```tsx
// src/IssueLabels.tsx
import { startMutation, startQuery } from './graphql';

export function IssueLabels({ number }: { number: number }) {
  const query = startQuery();
  const mutation = startMutation();
  const repository = query.repository({ owner: 'octo', name: 'hello' });
  const issue = repository?.issue({ number });
  const all = repository?.labels({ first: 50 })?.nodes ?? [];
  if (!issue) return null;
  const labels = issue.labels({ first: 10 });
  return (
    <div>
      <p>{labels?.totalCount ?? 0} labels</p>
      <ul>
        {(labels?.nodes ?? []).map((label) => label && (
          <li key={label.id}>
            {label.name}{' '}
            <button onClick={() => mutation.removeLabelsFromLabelable(
              { input: { labelableId: issue.id, labelIds: [label.id] } },
              { remove: { from: issue.labels({ first: 10 })?.nodes, value: label } },
            )}>Remove</button>
          </li>
        ))}
      </ul>
      {all.map((label) => label && (
        <button key={label.id} style={{ color: `#${label.color}` }} onClick={() => mutation.addLabelsToLabelable(
          { input: { labelableId: issue.id, labelIds: [label.id] } },
          { insert: { into: issue.labels({ first: 10 })?.nodes, value: label } },
        )}>{label.name}</button>
      ))}
    </div>
  );
}
```

- A label of the repository shows on the issue at once, and a remove takes it off the
  issue's list alone: the repository's list keeps it. What the row changes that the client
  cannot write stays the server's until it answers: the count (`totalCount`, any field of
  the connection's own) shows the number without the row, so the page above shows one
  label more than it counts while the mutation runs; `pageInfo` stays as the server gave
  it. An edge inserted gets the cursor of its neighbour (the edge that was last for
  `at: 'end'`, first for `'start'`), so a page asked from it asks what it asked without the
  row; with no edge beside it, `pageInfo.endCursor` (`startCursor`) where the query selects
  it and it is set, else the empty string. Where a page reads the count or the cursors
  beside the rows, the list is asked again once the mutation succeeds, whatever `refetch`
  says (with `refetch: false`, TACTIQL1363 says so). An edge field other than `node` and
  `cursor` (GitHub's `StargazerEdge.starredAt`) is given with the insert:
  `insert: { into: repository.stargazers({ first: 5 }).edges, value: viewer, edge: { starredAt: new Date().toISOString() } }`.
  `edge` is an object literal with every field of the edge's own that a page reads on the
  list's edges (one it lacks is TACTIQL1129, naming it and where it is read); `node` is the
  value and `cursor` the neighbour's, so neither goes in it. Without `edge`, such a field is
  refused (TACTIQL1129): give it, or leave `insert` out and the list is asked again. No
  result carries an edge's own field, so where a page reads one the list is asked again
  once the mutation succeeds, as for the cursor (with `refetch: false`, TACTIQL1363).

```tsx
// src/Stargazers.tsx
import { startMutation, startQuery } from './graphql';

export function Stargazers() {
  const query = startQuery();
  const mutation = startMutation();
  const repository = query.repository({ owner: 'octo', name: 'hello' });
  if (!repository) return null;
  const viewer = query.viewer;
  const star = () =>
    mutation.addStar(
      { input: { starrableId: repository.id } },
      { insert: { into: repository.stargazers({ first: 5 }).edges, value: viewer, edge: { starredAt: new Date().toISOString() } } },
    );
  return (
    <ul>
      {(repository.stargazers({ first: 5 }).edges ?? []).map((edge) => edge && (
        <li key={edge.node.id}>{edge.node.name} since {edge.starredAt}</li>
      ))}
      <li>
        <button onClick={star}>Star as {viewer.name}</button>
      </li>
    </ul>
  );
}
```

- A feed inserts at the start of its first page, and at the end of its last page only once
  every page of the list is loaded: while `hasMore` is true, `at: 'end'` shows nothing, and
  the item appears when its page loads. That is judged on the feed the mutation named, or
  once it shows another list, on a mounted feed that still shows that one.
- Reordering is not a list operation: order the list by a field and patch that field.
  For drag-to-reorder, give each item a `position` and write the new one:

```tsx
// src/SortedTodos.tsx
import { startMutation, startQuery, type Todo } from './graphql';

export function SortedTodos() {
  const todos = startQuery().todos({ limit: 50 });
  const mutation = startMutation();
  // Between two items, or above the first one.
  const move = (todo: Todo, before: Todo | undefined, after: Todo) => {
    const position = before ? (before.position + after.position) / 2 : after.position - 1;
    mutation.moveTodo({ id: todo.id, position }, { optimistic: { id: todo.id, position } });
  };
  // The list sorts what it shows.
  const sorted = todos.toSorted((a, b) => a.position - b.position);
  return (
    <ul>
      {sorted.map((todo, index) => (
        <li key={todo.id}>
          {todo.text}
          <button disabled={index === 0} onClick={() => move(todo, sorted[index - 2], sorted[index - 1]!)}>Up</button>
        </li>
      ))}
    </ul>
  );
}
```

#### A subscription's events in a list: `insert` and `remove`

A subscription takes `insert` and `remove` too: each event's object goes into a list, or out
of the lists on screen, as the server's, and nothing is asked.

```tsx
// src/LiveComments.tsx
import { startSubscription, type Todo } from './graphql';

export function LiveComments({ todo }: { todo: Todo }) {
  const subscription = startSubscription();
  subscription.commentAdded({ todo: todo.id }, { insert: { into: todo.comments({ first: 50 }), at: 'end' } });
  // Each event is the ID of a comment deleted.
  subscription.commentDeleted({ todo: todo.id }, { remove: 'Comment' });
  return (
    <ul>
      {todo.comments({ first: 50 }).map((comment) => (
        <li key={comment.id}>{comment.body} ({comment.author.name})</li>
      ))}
    </ul>
  );
}
```

- `insert: { into, at }` names the list as a mutation's insert does, without `value`: the
  event's object is the value, what the field returns, or the field of its payload that is of
  the list's type and not a list (`comment` of `{ comment, todo }`). Events that have none are
  TACTIQL1362. The row is told from the list's rows by its key: the config's `keys` for the type
  where it sets one (`keys: { Comment: ['slug'] }`, and `remove: 'Comment'` then takes each
  event as a `slug`); a type it sets to `null` has none, and inserting it is TACTIQL1362 too.
- The subscription selects what the list's items read, in every query and fragment of the
  project that shows the list (`author { name }` above), so the row shows as the others do. A
  field they read with arguments is selected with the same arguments; one read with a value
  of the reader's own query (a prop, state: `avatar({ size })`) is not the subscription's to
  ask with, which is TACTIQL1361: read it with literals or constants, or leave `insert` out and
  refetch the list on each event (`refetch: ['Comment']`).
- Each event shows at `at` (the start where it is left out) at once, and stays until the list
  is next asked (a refetch, a poll, new variables, a page loaded), as with `refetch: false`.
  However many events come, one subscription's events into one list are one entry of the
  optimistic store, not one each. A row the list already shows is not added again: the event
  of a comment this page posted itself shows once once the mutation's result is in (an event
  that comes before that result shows beside the posted row until then), and an event of a
  row on screen patches it where it is. An event that comes while a mutation of this page runs
  may be older than the mutation's answer or newer: the page cannot tell which the server
  said last. Where the answer says the same as the event of a field, nothing more happens;
  where it says otherwise, the event's value stays on screen and the queries that show the
  object are asked once, also with `refetch: false`. A remove that succeeds takes the event's
  row with it. When the mutation fails, only what it showed is taken back: what the event said
  stays.
- An event writes the row and nothing else of the list: into a connection's `nodes` the object,
  into its `edges` an edge with it as its node (and the cursor of its neighbour). The
  connection's `totalCount` (any field of its own but its lists), its `pageInfo` and the edge's
  own fields stay as the server last gave them, and an event asks nothing, so a page that shows
  the count beside the rows shows the count from before the events until the list is next
  asked. That is TACTIQL1364, a warning that names the field: refetch the list on each event
  (`refetch: ['Label']`, the type of its rows), or read the count where no list the events
  change shows it.
- An event at the end of a list its `first` bounds that shows all of it is not shown (the
  server's list would not have it either), and development says so once: a list that grows
  as events come is a [`{ previous }` feed](pagination.md#a-list-read-from-its-end--previous-),
  `insert: { into: feed, at: 'end' }`. Into a list a `<Later>` part still has to bring, the
  row waits for the part and shows with it.
- A subscription of [`connect(client)`](definitions.md) takes `insert` and `remove` the same
  way: `for await (const comment of api.subscription.commentAdded({ todo: todo.id }, { insert:
  { into: todo.comments({ first: 50 }), at: 'end' } }))`. The loop's events go into the list
  as one entry of the optimistic store; leaving the loop ends the stream, and the rows already
  in stay until the list is next asked.
- `remove: true` takes each event's object out of every list on screen, as a mutation's
  `remove: comment` does; `remove: 'Comment'` takes each event as the ID of the Comment to
  remove (the field returns the type's key, an `ID`); `remove: { from: feed }` takes the
  event's object out of that feed only. Nothing is asked.

```tsx
// src/LiveLabels.tsx
import { startSubscription, type Issue, type Todo } from './graphql';

export function LiveLabels({ issue }: { issue: Issue }) {
  const subscription = startSubscription();
  // The page reads totalCount, which only the server counts: each event asks the list again.
  subscription.labelAdded({ labelable: issue.id }, { insert: { into: issue.labels({ first: 10 })?.nodes }, refetch: ['Label'] });
  // Each event is a label taken off: out of every list on screen.
  subscription.labelRemoved({ labelable: issue.id }, { remove: true });
  const labels = issue.labels({ first: 10 });
  return <p>{labels?.totalCount ?? 0} labels: {(labels?.nodes ?? []).map((label) => label?.name).join(', ')}</p>;
}

export function CommentCount({ todo }: { todo: Todo }) {
  const subscription = startSubscription();
  // Without insert: each event asks again the queries that hold a Comment.
  subscription.commentAdded({ todo: todo.id }, { refetch: ['Comment'] });
  // Each todo added asks again the queries that hold a Todo.
  subscription.todoAdded({}, { refetch: ['Todo'] });
  return <span>{todo.comments({ first: 50 }).length} comments</span>;
}
```

- `tactiql print` says what each event does:

```text
$ tactiql print LiveComments_commentAddedSubscription
...
# each commentAdded event inserts into Todo.comments at its end: asked again: nothing (an event's row: it is at the end until the list is next asked)
```

### The cache

TactiQL uses urql's document cache: `connect({ url })` sets it up, and there is nothing to
configure. It keeps each query's result whole. TactiQL adds what an app misses in it: a
mutation's result patches the objects on screen, and only the queries the patch cannot fill are
asked again. A normalized cache, which keeps one record per object for every query to read, is
[opt-in](#opting-in-to-the-normalized-cache).

Every operation selects `id` (the `keyFields` config) on each object that has one: that is how a
mutation's result finds the objects to update, with either cache.

- **Under an interface or a union**, each type it can be gets its key, whichever types the
  code narrows to: an `author` that is an `Actor` (no `id` of its own) selects `... on Node
  { id }`, so an author that is a `Bot` comes back with its key, not only a `User`. The types
  that share an interface declaring the key get one fragment on it; the others one each.
- **A type keyed by something else** goes in the config's `keys`: `keys: { Repository:
  ['nameWithOwner'] }` (scalar fields of the type), or `null` for a type without a key,
  which Graphcache keeps inside the object that holds it and `startQuery(object)` cannot read
  again (TACTIQL1348). Key fields tell an object apart from every other object of its type
  anywhere in the data, not only from those beside it: GitHub's `ReactionGroup` is one per
  subject and `content`, so `['content']` would make the `HEART` groups of an issue and of its
  comments one object, in Graphcache and in tactiql's matching of results and optimistic values
  (a heart the viewer gives the issue would show as theirs on each comment with hearts); it is `null`.
  `tactiql check` notes an entry whose every key field is an enum or a Boolean, with how many
  objects such a key can tell apart (`ReactionGroup` by `content`: at most 8).
  Selections, `graphql.cache.ts`, optimistic values, printed fixtures and
  `startQuery(object)` all read it, so the cache's keys and the documents agree. In a project
  with Graphcache, `tactiql check` notes once the types the queries select that have no key
  and no entry in `keys` (a type only a mutation's result or a subscription's event selects,
  such as an error result, is not read again by a key). Give a type its key where a field
  tells its objects apart; where they are embedded on purpose, `embedKeyless: true` ends the
  note for every such type without a field of type `ID`. A type with one, like a search result's
  `productVariantId`, is still named: give it that key, or `null`.

- **Results patch what is on screen.** A keyed object in a mutation's result or a
  subscription's event is applied at once to the same object in every mounted query and
  feed, with any urql cache.
- **A mutation selects what its call reads.** Its document holds the fields read from the
  result, those its optimistic value writes, and the keys of the objects in its payload,
  read or not (`# selected for the cache`). A read added on another screen does not change it or its
  persisted id. The one exception is asked for by name: a list that declares
  [`stableUnder`](#a-querys-list-that-a-mutation-leaves-alone) for every field a mutation changes
  has the mutation carry what it shows, so that it is not asked again. A mounted query that holds the object and shows a field the result lacks is
  asked again, and `tactiql print` names it
  (`PageQuery: asked again when it holds the todo: reads Todo.text`).
  - To spare that request, read what the page shows from the result
    (`const { text } = await mutation.retitleTodo(...)`), or name the fields in `optimistic`.
    The query is left alone when the result has every field it reads of the object.
  - With `refetch: false`, or a list of types, the call decides what is asked. A query it
    leaves alone keeps what the result does not have. `tactiql print` lists those fields under
    `not in the result`: carry the ones the mutation changes.
- **`mutationResults: 'shared'` in the config carries them for you.** Each keyed object a mutation
  returns then also selects what other queries read of it (`# for other queries` in
  `tactiql print`; nested objects get their keys), in exchange for documents and persisted ids
  that change with those screens; [`tactiql diff`](costs.md#what-a-change-costs) names the read
  behind each such change. What is carried:
  - With urql's document cache: the fields without arguments a query reads of an object it
    holds by its key (`todo(id:)`, and what that links to), and what a feed whose
    `stableUnder` can keep it shows of its items. A query asked again all the same (a list
    of the type, a link to it from an object not reached by key, a field of the object with
    arguments) adds nothing.
  - With Graphcache (`graphcache: true` in the config), and for a call with its own `refetch`: what any query in the project
    reads of the type.
  - At an interface or union (`pin(id:): Node`, `Todo | ValidationError`): only of the types
    the mutation's code narrows to, and of the others their keys. A query that holds the
    object the result names, of a type the code did not narrow to, is asked again, with
    either cache; `tactiql print` says which narrowing would update it instead.
  - A field two of those types return differently (`author: User` and `author: User!`)
    cannot share a name in GraphQL, so it is left out where it would be added for other
    queries.
- **With Graphcache** the old value of a field the result does not carry stays in the cache, so a
  mounted query that holds an object of the result and shows such a field is asked again too.
- **A subscription's event carries what screens show.** An event asks nothing again, so what it
  has is all a screen gets. On each keyed object it holds, and on the object it moves a link
  to (a todo's `author`), it selects the fields without arguments that any query of the project
  reads of that object's type, at every level (the author's `name`, and its `status` where a
  team page reads it), and a list of objects without key fields whole. What it cannot carry,
  `tactiql print` lists (`a todoAdded event cannot bring what queries read of: User.avatar`): a
  field with arguments it does not select itself, a list of objects with key fields, what
  queries read on the members of an interface it does not narrow to. A screen that shows one
  keeps the former value; in development, an event that moves a link to an object without such
  a field says so, naming `refetch: ['User']` for the subscription. `subscriptionResults: 'own'`
  selects only what the caller reads: right when no screen shows what the events change. In
  the Vite dev server a save is answered before the modules of such subscriptions (and of
  mutations under `mutationResults: 'shared'`): what every query reads is found again after
  it, between requests, and a module whose event selects other fields comes then, as a hot
  update of its own.

```tsx
// src/Retitle.tsx
import { useState } from 'react';
import { startMutation } from './graphql';

export function Retitle({ id }: { id: string }) {
  const mutation = startMutation();
  const [status, setStatus] = useState('');
  async function retitle(text: string) {
    const result = await mutation.retitleTodo({ id, text });
    // Narrowed to Todo: the result carries what a page holding the todo reads of it, and
    // the page is updated from it. `pin` returns a Node the code does not narrow: its id
    // only, and that page is asked again.
    setStatus(result.__typename === 'Todo' ? `Renamed to “${result.text}”` : result.message);
  }
  return (
    <p>
      <button onClick={() => void retitle('Renamed')}>Rename</button>{' '}
      <button onClick={() => void mutation.pin({ id })}>Pin</button> <output>{status}</output>
    </p>
  );
}
```

- **What refetches.** Each compiled operation lists every object type its response can
  contain; for a query the runtime passes them to urql as `additionalTypenames`. With
  urql's default document cache, a mounted reader (a component's query, a feed's pages,
  `api.live`, `api.watch`) is asked again after a mutation's result only where the patch
  cannot be the whole answer. The request log says why (`cause.rule`), and the mutation's
  entry lists the readers left alone (`skipped`, with the rule's words: `patched`, `holds
  none of its objects`). A component's query or feed stops being a reader at the commit that
  removes the component, and a query whose variables change stops reading the former ones at
  the commit that changes them: a mutation that settles as the other screen shows asks nothing
  for them, also before React runs the effects' cleanups. A screen React hides and keeps (a Suspense boundary
  that suspends again, `<Activity mode="hidden">`) keeps what it shows, and is asked again when
  it is shown, not while hidden:

  | The reader | is asked again | `cause.rule` |
  | --- | --- | --- |
  | has a list of a type in the result, or a link to it from an object not reached by key | always, even a list that came back empty (a list whose query declares `stableUnder`: below) | `list of Todo`, `link to User from Todo` |
  | has a root field that takes the key and another argument | always: it can stop matching | `todo(status:) may stop matching` |
  | holds an object of the result | when it reads a field the result does not carry, or one with arguments | `reads Todo.comments(first:)` |
  | follows a link the result moves (or sets to null) | unless the result carries every field it reads there, at every level, of the same type (until the answer the screen keeps the former object) | `Todo.author changed` |
  | is a feed (`startPages`) | unless its `stableUnder` names every field the result changes of items it holds, none of which it is paged by | `list of Todo (Todo.text is not in stableUnder)` |
  | has a list, and declares `stableUnder` where it is written (`startQuery({ stableUnder })`, `defineQuery(fn, { stableUnder })`) | unless its `stableUnder` names every field the result changes of items its list holds, none of which its list's field takes as an argument | `list of Todo (Todo.text is not in stableUnder)`, `list of Todo (Todo t6 is not in the list)`, `list of Todo (the list is filtered by status)` |
  | holds what `remove` hides | always: the server says what it shows now | `Todo removed` |
  | holds the list an `insert` names, or its object the result does not carry | unless the result carries that list whole, as the patch shows it | `inserts into Todo.comments` |
  | holds an object the result returns with only its key (itself, in a list or an unkeyed payload) | when it reads any other field of it: the mutation can have changed it | `reads Todo.status` |
  | is asked only for an object the result reaches through a nested link with only its key (`author { id }`: it names the author and can move the link) | a list of its type as above; a link to it only when the reader does not hold that object already (one it holds: no link moved, in `skipped` as `holds the User the result names`); the words count what a rule where such links do not count would save | `link to User from Todo (User only named by the result)` |
  | can hold a type the mutation can return, and this answer names none of it (`author: null`) | never: urql's document cache asks by the types it finds | in `skipped`: `the result names no User` |

  With Graphcache the cache writes the result into every query that holds its objects, and
  follows the links it moves; tactiql asks again only what the cache cannot write:

  | The reader | is asked again | `cause.rule` |
  | --- | --- | --- |
  | holds an object of the result and shows a field of it the cache cannot write from the result: any field the result does not carry, a link to an object with keys or a list of them too (the mutation may have moved the link or added to the list, and the cache writes only what the result carries), a list of objects with keys even when the result carries it (the cache writes its objects, not the list), a field with arguments, an object without keys, a list without keys the result does not carry whole, a field of a type an interface or union in the result was not narrowed to, any field but the key when the result carries only the key (`addReaction { subject { id } }`) | once | `reads Issue.comments[]`, `reads Issue.author`, `reads Issue.labels(…)`, `reads Issue.reactionGroups[]` |
  | has a root field that takes the key and another argument | once: it can stop matching | `openTicket(status:) may stop matching` |
  | is a feed (`startPages`) one of whose pages holds such an object | each loaded page, as above | as above |
  | holds what `remove` hides, or the list an `insert` names | as with the document cache | `Todo removed`, `inserts into Todo.comments` |
  | holds an object of a type the mutation's field returns, and the field returns one no query in the cache holds (a new order, or one only an event or an `insert` brought) | Graphcache asks it itself: it lets go of the other objects of the type | `it can hold Order` |
  | shows no object of a type in the result at a link to one (null: a guest's `activeOrder`, a customer's `activeOrder` beside its `lastOrder`) or in a list of them (empty), and tactiql did not see the cache send it itself after the result (above) | once (without `afterCacheExchange()` tactiql cannot see the cache's own ask: it asks all the same, and the request log's detail says `the cache may ask it too`), unless the result carries the object the link or the list hangs from, with it: the cache reads a query again only for what the result writes of objects it holds | `link to Order from Query`, `link to Order from Customer`, `list of Order` |
  | anything else | never: the cache wrote the result into it | |

  On either cache, after a mutation settles no mounted query shows a value of an object the
  mutation returned that is older than the mutation, unless the call said `refetch: false`
  (or `refetch` with other types): what it left out is then the call's to write.

  The compiler writes, per query, where it can hold each type (`open`, `reads`, and a
  feed's `pagedBy` in its artifact); when it cannot tell, the query is asked as before, and
  so is a query not mounted. `tactiql print <mutation>` says the same per query, in the same
  words (a type the result holds only through a link it may not have is `when the result
  names a User`; a link to an object the result names by key only is `when the result names
  another User than it holds`; with Graphcache, a null link or an empty list is `when it shows
  no Order at` the link or `in` the list, as in `LastQuery: asked again when it shows no Order
  at Customer.activeOrder or Customer.lastOrder: link to Order from Customer`); in the todos
  example (`AllTodos` declares `stableUnder: ['status']`, so a toggle there asks none of its
  pages):

  ```text
  # after toggleTodo, with urql's document cache (mounted queries):
  #   AllTodosQuery: asked again when the result names another User than it holds: link to User from Query
  #   AllTodos_feedPagesQuery: asked again: list of Todo; when the result names another User than it holds: link to User from Todo (a feed whose stableUnder does not name author, text: asked when the result has an item the feed has not loaded, or its author or text is not what the feed shows)
  #   useViewerQuery: asked again when the result names another User than it holds: link to User from Query
  #   SearchQuery: asked again: list of Todo, list of User
  #   TeamQuery: asked again: list of Todo; when the result names another User than it holds: link to User from Todo
  #   details_todoDetailsQuery: asked again: list of Todo
  #   TodoDetails_AuthorTodos_feedPagesQuery: asked again: list of Todo (a feed without stableUnder: one naming author, status, text would leave it alone)
  #   TodoListQuery: asked again: list of Todo; when the result names another User than it holds: link to User from Comment, Query, Todo
  #   pageQueries_todoCommentsQuery: asked again when it holds the todo: reads Todo.comments(first:)
  #   report_allTexts_pageQuery: asked again: list of Todo
  #   FeedContext_useTodoFeedPagesQuery: asked again: list of Todo; when the result names another User than it holds: link to User from Todo (a feed without stableUnder: one naming author, status, text would leave it alone)
  # note, about a possible future rule where links in a result do not count as returned:
  #   AllTodosQuery: User only named by the result
  #   useViewerQuery: User only named by the result
  ```

  `stableUnder` is the feed author's word that its filter and order do not depend on those
  fields: left out, every loaded page is asked (one request per page too many, never a
  stale list); a field its paged field takes as an argument (`todoPages(status:)`) is never
  stable. A poll, `refetch(feed)` and new arguments ask as before. The `refetch` option of
  a mutation call changes all of this: `refetch: false` refetches nothing
  (the result's patch is enough, a toggle say; with Graphcache, but for a request from before
  the call still on its way, see [`patch`](#objects-the-result-does-not-return-patch)), `refetch: ['User']` refetches the queries
  of exactly those types. Either is for that call only: what it left out, the screen
  shows from the result's patch, which is then the author's to make enough; the next
  mutation, `refetch()`, a poll or a remount asks it as if the call had not been made.
  A subscription's events refetch nothing: each patches what is on screen with what it
  carries (above). An event put into a list, or taken out,
  with [`insert` and `remove`](#a-subscriptions-events-in-a-list-insert-and-remove), asks
  nothing either, unless its options say `refetch: ['Todo']`, which refetches on each event: the option given with
  the variables that opened the stream (an event of the previous variables' stream,
  arriving before Preact cleans it up, does not use the new variables' option).
  A query with a list declares the same where it is written: [a query's list that a mutation
  leaves alone](#a-querys-list-that-a-mutation-leaves-alone).

- **Data cached before a patch is asked for again.** A query or feed that mounts with a
  cached result from before a patch of one of its types (a mutation with
  `refetch: false`, an event) sends one request for it, unless its request policy (the
  call's or the client's) is `cache-only`, or a component showed that result when the patch
  came and has left the screen since (next item). A type counts for the objects a result returns,
  what `remove` and `insert` change and the types `refetch` names; what `patch` writes
  beside the result counts per field: a patch of `Ticket.commentCount` makes older a cached
  query that reads a ticket's `commentCount`, not a ticket page that does not, and one of
  `Query.openCount` every query that reads `openCount`. `tactiql print <mutation>` says which. Data is as new as the moment its request went
  to the network: a preload sent before the patch, Graphcache's answers and data server
  rendering restored count as older. When that request fails, the next mount asks again.
  A query that is on screen while the patch happens shows the patch instead. A mutation's
  result (with the default `refetch`) makes older only what the refetch rule would ask again
  on screen: a query that holds none of its objects, or whose data shows the values it
  returns, mounts without a request, as it stays when it is on screen.
- **A screen that left keeps what it showed (urql's document cache).** The document cache
  lets go of a query's result after a mutation of its types, mounted or not, so a screen
  shown again after a mutation would ask the server for what a screen that stayed shows
  from the patch. What a component showed when it left the screen (its query's last answer,
  a feed's loaded pages) is kept instead, and each mutation, event and patch after that is
  decided for it as for a component on screen. Where the refetch rule would ask a component
  on screen again, or the call names one of its types (`refetch: ['User']`), it is let go and
  the next mount asks. Otherwise the next mount shows it with the patches over it and sends
  nothing, as the screen would show it had it stayed: the request log lists that mount as the
  cache's answer, `(mount) [cache: kept]`, or `(mount) [cache: kept, 2 patches]` with the
  patches over it.
  It is let go too when the network or a server's payload brings the query again, when the
  app gives its Provider another client, and when more than eight patches lie over it. A
  client keeps 50 of them (a feed counts once): the oldest goes first. A query let go asks
  when it mounts, as without any of this. Nothing is kept on a server, where a client serves
  one request and no mutation comes after a component left, nor with Graphcache, which keeps
  the data itself. There is no option to turn it off, and none is needed: it never shows what
  a screen that stayed would not show, and what it holds is bounded by those 50.
- **A failure.** A mutation that fails, with no data, refetches nothing (urql would
  otherwise refetch every query of its types, every loaded page of a feed included). One
  that rejects with partial data (a field's resolver threw) still refetches the queries
  of the types in that data: urql's document cache invalidates by the typenames it finds
  in the response before the runtime rejects it. Graphcache writes the partial data
  instead and refetches nothing.
- **What a cache has of a query in part is not its answer.** Graphcache given the schema
  hands out what it has of a query, with `null` where it lacks a nullable field, marked
  `partial`. A query, a feed's page, `api.fetch`, `api.preload`, `api.watch` and `api.live`
  wait for the whole result instead (Suspense, `loading`), or for the error of its request,
  which a first load throws to the `QueryBoundary`; such a result never replaces a whole
  one. With `partial: true` the part shows while the rest loads. Under `cache-only` it is
  what is not in the cache.
- **With the document cache, `refetch: false` is not always free.** urql's
  `cacheExchange` drops its cached results of the types in a mutation's result whatever
  the option says; a query that subscribes again (Preact's bindings do after a re-render)
  then requests once. Graphcache keeps its data and requests nothing, but for a query with a
  list of the result's type when the result is an object new to it, which it asks itself.

### Opting in to the normalized cache

Graphcache pays off when many screens show the same objects and should open from what is
loaded already, without a request, or when the app keeps its data offline. It adds its own weight
to the bundle, and keys and `updates` to maintain; start without it. To opt in, install
`@urql/exchange-graphcache` and set `graphcache: true` in the config. (Installing the package
alone changes nothing; a client that uses it without the setting is a warning, TACTIQL1251.)
`tactiql codegen` then writes `graphql.cache.ts` next to the generated module, Graphcache's
options from the schema, and keeps it current wherever the generated module is (the Vite plugin,
`@tactiql/unplugin`, `withTactiql()`, `tactiql check`; `tactiql codegen --check` in CI fails when
it is not). Give them to the client's cache:

```ts fragment
import { normalizedCache } from '@tactiql/runtime/graphcache';
import { graphcache } from './graphql.cache';

normalizedCache({ ...graphcache, updates }); // graphcache = { possibleTypes, keys }
```

`normalizedCache()` is Graphcache's `cacheExchange()` with the same options, as TactiQL uses it
([what it adds](costs.md#what-the-runtime-weighs)). A whole client with it: [Coming from urql and
Graphcache](adopting.md#coming-from-urql-and-graphcache).

- `possibleTypes`: each interface and union with its object types. Graphcache (8.1 and
  newer: older ones ignore it, TACTIQL1250) matches fragments by it instead of guessing, and
  no longer warns "Heuristic Fragment Matching". It turns no partial results on.
- `keys`: what tactiql identifies objects by, from `keyFields` and `keys`. `() => null` for each object
  type with none of them (a connection, an edge, a payload: Graphcache keeps it inside its
  parent rather than warning "Invalid key"; for a type with no `id` or `_id` either, that warning
  is all it stops, so production builds leave those out), and a function for a type keyed by anything
  else than Graphcache finds by itself (`id`, `_id`): a key of one field is its value (as
  JSON when it is empty or starts with a quote: Graphcache takes an empty key for none), of
  several (`keyFields: ['id', 'slug']` on a type with both) their values as a JSON array, so
  Graphcache and tactiql's own matching of results, optimistic values and feed items take the
  same objects for the same one. With `keyFields: false` there are no `keys`: Graphcache's
  defaults, except for the types the config's `keys` names. Your own `keys` entries go after
  the spread and win.
- `graphcache: 'schema'` also adds `schema`, urql's minified introspection of the whole
  schema (`/*#__PURE__*/ JSON.parse('…')`): Graphcache then answers a query from what it has
  of it, partial results (shown with `partial: true`; a first load still waits for the
  network), and stops saying "Invalid undefined" for the fields of a narrowed type an object
  is not, which it says without the schema whether `possibleTypes` is there or not.
- Not generated: `updates`, `optimistic` and `resolvers` are the app's, since what a
  mutation changes besides the objects it returns is not in the schema, and tactiql's own
  `optimistic`, `insert` and `remove` are written per call. Never a `relayPagination()`
  resolver on a field `startPages()` reads: it answers each page with every page merged (in
  development, a page that comes back with all of the first page in it is a warning). It is
  a file of its own so a project on the document cache never loads it.

## A query's list that a mutation leaves alone

A feed's `stableUnder` (see "What refetches" [above](#mutations-and-subscriptions)) has the same
for the list a query holds, declared where the query is written: `stableUnder` in the options of
the call that starts it, or as the second argument of its definition. The compiler reads the
array of field names there and carries it to every reader of the query; a variable, a spread
or a name its list's items do not have is TACTIQL1373.

```tsx
// src/AllTexts.tsx
import { startQuery } from './graphql';

export function AllTexts() {
  // A rename moves no todo into, out of or within this list.
  const query = startQuery({ stableUnder: ['text'] });
  return <ul>{query.todos({ limit: 20 }).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
```

```tsx
// src/todosFrom.tsx
import { defineQuery, startQuery } from './graphql';

export const todosFrom = defineQuery((query, offset: number) => query.todos({ limit: 10, offset }), { stableUnder: ['text'] });

export function TodosFrom({ offset }: { offset: number }) {
  const todos = startQuery(todosFrom, offset);
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
```

A mutation that changes only those fields of todos the list holds patches the query and asks
nothing. `tactiql print <mutation>` says when such a query is asked, in the words it uses for a
feed, and the request log's `cause.rule` names the field when it is (`list of Todo (Todo.status
is not in stableUnder)` after a mutation that returns a todo's status); a field the list's field
takes as an argument (`todos(status:)`) is never stable (`the list is filtered by status`). In development,
the list's next answer after a mutation its `stableUnder` left it alone for checks the
declaration: a list with other items, or in another order, says which field it named that the
mutation changed, so a wrong declaration is found where it was made.

What lets the list be left alone is a result that carries every field it shows of its items:
a mutation whose own fields of a todo are all named in the list's `stableUnder` carries the rest
of what the list shows too. With `stableUnder: ['status']` on a list that shows `text`, a toggle
is `toggleTodo(id: $id) { id status text }`, as it is for a feed that declares it. A mutation that
changes any other field asks the list again and carries nothing for it.

## Client state

Nothing of the app's own state goes into the cache: no client-only fields, no local
resolvers, no store to write to. State lives where React (or a signal) keeps it, keyed by
the ids the data has, and meets the data where a component reads both. Four shapes cover
most of it.

**Selection per item**: the ids, in state, a context or a signal; the data says which item
is which.

```tsx
// src/SelectTodos.tsx
import { useState } from 'react';
import { startMutation, startQuery } from './graphql';

export function SelectTodos() {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ limit: 20 });
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const flip = (id: string) =>
    setSelected((ids) => (ids.has(id) ? new Set([...ids].filter((each) => each !== id)) : new Set([...ids, id])));
  const markDone = () =>
    mutation.markDone(
      { ids: [...selected] },
      { optimistic: [...selected].map((id) => ({ __typename: 'Todo' as const, id, status: 'DONE' as const })) },
    );
  return (
    <ul>
      {todos.map((todo) => (
        <li key={todo.id}>
          <input type="checkbox" checked={selected.has(todo.id)} onChange={() => flip(todo.id)} /> {todo.text}
        </li>
      ))}
      <li>
        <button disabled={!selected.size} onClick={markDone}>
          Mark {selected.size} done
        </button>
      </li>
    </ul>
  );
}
```

An id that left the list stays in the set and selects nothing; drop it where that matters
(`todos.filter((todo) => selected.has(todo.id))` is the selection on screen). Shared by
several components, the same set goes in a context or a signal.

**Drafts**: edits not saved yet, by id, beside the server's value. The reader asks for the
draft first and falls back to the data, so the data stays the server's.

```ts
// src/drafts.ts
import { useSyncExternalStore } from 'react';
import type { Todo } from './graphql';

const drafts = new Map<string, string>();
const listeners = new Set<() => void>();
let version = 0;

export function setDraft(id: string, text: string | undefined): void {
  if (text === undefined) drafts.delete(id);
  else drafts.set(id, text);
  version++;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The draft while there is one, else the server's text. Its parameter's reads are its fragment. */
export function useDraftText(todo: Pick<Todo, 'id' | 'text'>): string {
  useSyncExternalStore(subscribe, () => version);
  return drafts.get(todo.id) ?? todo.text;
}
```

```tsx
// src/TodoEditor.tsx
import { startMutation, type Todo } from './graphql';
import { setDraft, useDraftText } from './drafts';

export function TodoEditor({ todo }: { todo: Todo }) {
  const mutation = startMutation();
  const text = useDraftText(todo);
  const save = async () => {
    await mutation.renameTodo({ id: todo.id, text }, { optimistic: { todo: { id: todo.id, text } } });
    setDraft(todo.id, undefined);
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <input value={text} onChange={(event) => setDraft(todo.id, event.target.value)} />
      <button>Save</button>
    </form>
  );
}
```

A refetch that brings new text while a draft is open does not overwrite what the user types;
the draft is dropped when it is saved.

**Computed values**: a function of the data. Typed by what it reads (`Pick<Todo, 'status'>`,
or `Todo`), its parameter's reads are a fragment: every query whose data reaches it selects
them, as for a component. Memoize it with `useMemo`, or `computed()` over a signal.

```ts
// src/stats.ts
import type { Todo } from './graphql';

/** The share of todos done, 0 to 1. */
export function progress(todos: readonly Pick<Todo, 'status'>[]): number {
  return todos.length ? todos.filter((todo) => todo.status === 'DONE').length / todos.length : 1;
}
```

```tsx
// src/Progress.tsx
import { useMemo } from 'react';
import { startQuery } from './graphql';
import { progress } from './stats';

export function Progress() {
  const query = startQuery();
  const todos = query.todos({ limit: 50 });
  const done = useMemo(() => progress(todos), [todos]);
  return <progress value={done} />;
}
```

With signals, `computed(() => progress(live.data.value.todos))` on an
[`api.live()`](definitions.md#queries-as-signals) query is the same function.

**Local-only objects**: plain objects in state, shaped like the data. A component typed
`Pick<Todo, …>` takes either; one that will be saved goes in with `insert`, which shows it in
the server's list until the server's object takes its place.

```tsx
// src/Checklist.tsx
import { useState } from 'react';
import { startMutation, startQuery, temporaryId, type Todo } from './graphql';

type Line = Pick<Todo, 'id' | 'text'>;

function LineText({ line }: { line: Line }) {
  return <span>{line.text}</span>;
}

export function Checklist() {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ limit: 10 });
  // Typed but not sent: the app's own objects, with ids of their own.
  const [unsent, setUnsent] = useState<readonly Line[]>([]);
  const add = (text: string) => setUnsent((lines) => [...lines, { id: temporaryId(), text }]);
  const send = (line: Line) => {
    setUnsent((lines) => lines.filter((each) => each.id !== line.id));
    return mutation.addTodo({ text: line.text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text: line.text } } });
  };
  return (
    <ul>
      {todos.map((todo) => (
        <li key={todo.id}>
          <LineText line={todo} />
        </li>
      ))}
      {unsent.map((line) => (
        <li key={line.id}>
          <LineText line={line} /> <button onClick={() => send(line)}>Send</button>
        </li>
      ))}
      <li>
        <button onClick={() => add('Another one')}>Add a line</button>
      </li>
    </ul>
  );
}
```

`LineText` reads `text`, so the query selects it for the todos; the unsent lines have it
because their type says so.

---

Next: [Lists and pagination](pagination.md) · [All guides](README.md)
