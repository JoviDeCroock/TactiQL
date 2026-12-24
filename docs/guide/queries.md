# Reading data

Start a query where you decide which todos to load. Pass each todo to the component
that displays it. The generated `Todo` type tells your editor which fields are
available. Reading a field tells TactiQL to fetch it.

## Queries

Suppose you want the list from [Setup](setup.md#render-your-first-query) to show
comments on demand. Pass the list a limit and a flag, for example
`<TodoList limit={5} showComments={false} />`. Call `startQuery()` at the top level,
like a hook. It suspends while the first result loads. Put the condition around the
read of `comments`.

```tsx
// src/TodoList.tsx
import { startQuery } from './graphql';
import { TodoItem } from './TodoItem';

export function TodoList({ limit, showComments }: { limit: number; showComments: boolean }) {
  const query = startQuery();
  const todos = query.todos({ limit });
  return <ul>{todos.map((todo) => (
    <li key={todo.id}>
      <TodoItem todo={todo} />
      {showComments && todo.comments({ first: 2 }).map((c) => c.body)}
    </li>
  ))}</ul>;
}
```

```tsx
// src/TodoItem.tsx
import type { Todo } from './graphql';

export function TodoItem({ todo }: { todo: Todo }) {
  return <span>{todo.text}</span>;
}
```

Run `npx --no -- tactiql print TodoListQuery` in the app directory. The list and the row
share one request. The fragment at the bottom comes from `TodoItem`.

```graphql
query TodoListQuery($limit: Int, $showComments: Boolean!) {
  todos_10fafee0: todos(limit: $limit) {
    __typename
    comments_f42f3e5c: comments(first: 2) @include(if: $showComments) {
      __typename
      body
      id
    }
    id
    ...TodoItem_todo
  }
}

fragment TodoItem_todo on Todo {
  __typename
  id
  text
}
```

The names before the colons are GraphQL aliases. TactiQL uses them to tell calls with
different arguments apart. You keep writing `todo.comments({ first: 2 })`.

### Which fields get fetched?

- `todo.text` puts `text` in the row’s fragment. Add `todo.status` in the row and
  every query that passes it a todo gets `status`. Remove the last read in a query
  and `status` drops out of that query.
- `showComments` is a prop, so its value is known when the query starts.
  GraphQL’s `@include` skips `comments` when the prop is false. When it’s true,
  the server returns up to two comments **per todo**.
- If the condition depends on the response, such as `todo.status === 'OPEN'`,
  TactiQL has to request comments for every todo. To load comments for just the
  row someone opens, [pass its ID to a panel with its own query](costs.md#what-a-change-costs).
- TactiQL adds `__typename` and configured cache keys, by default `id` on types that
  have one. That’s why each comment includes `id` even though you only read `body`.
- React calls a `memo` comparison function when the props change. A field read only
  there, even in an imported function, doesn’t go into the row’s fragment. Compare
  `before.todo === after.todo`, or pass the field as a separate prop such as
  `authorId={todo.author?.id}` and compare `before.authorId === after.authorId`
  alongside the other props that affect rendering.

To trace a field back to the component that selected it, run
`npx --no -- tactiql print TodoListQuery --json --fields`. If TactiQL can’t trace a
schema read to its source, the build reports the location and a suggested fix.
For a route loader, hover handler or script, see
[Queries outside components](definitions.md#queries-outside-components).

## The rules

`tactiql codegen` (run by `init`, the Vite plugin and the CLI) turns your schema into a
TypeScript module: object types become interfaces, abstract types become unions of
their concrete types, fields with arguments become methods (a non-null field whose
arguments are all optional is also a plain property: `query.todos` or
`query.todos({ limit: 5 })`), and `startQuery()` returns the `Query` type. The compiler
then follows every read:

1. **Read schema data from `startQuery()`, a mutation or subscription result, or a
   parameter of the function you are in.** However far a value travels (variables,
   destructuring, array methods, callbacks), each property you read adds a field.
2. **A function parameter typed with a schema type is a fragment**, named
   `Module_function_parameter`. `Module` is the file's name; where other modules have the
   same file name, it starts with the directories that tell them apart
   (`src/users/List.tsx` and `src/orders/List.tsx` are `users_List` and `orders_List`; one
   nearer the root than the others keeps `List`, and a test elsewhere never renames a module).
   A module that gets a directory (or gives it back) changes the names and persisted ids of
   its operations and of its `<Later>` parts' retry operations, and the persisted ids of the
   queries that spread its fragments: `tactiql diff` says `renamed:` for each and names the file
   that came. `tactiql codegen --check`, `tactiql check` and a build with a bundler plugin say it
   once when the committed operations snapshot still has the old names; without a committed
   snapshot there is nothing to compare, and nothing is said. Passing data to that function, as a call or JSX,
   spreads the fragment where the data came from (one that selects nothing, like a helper
   that hands its parameters back in an object, is left out). Queries are linked across modules.
   `Todo | undefined` is a fragment too. A parameter typed structurally
   (`{ name: string }`) takes schema data or plain objects and selects exactly the
   fields its type names, where the data is passed, also where the call may run it among others
   (an implementation of an interface method, a registry's cell, a callback; a type parameter by its constraint).
3. **Fields with arguments are methods with an object literal**: `todo.comments({ first: 2 })`,
   or a value whose type has only the field's arguments as properties (`query.repository(repo)`
   with `repo: { owner: string; name: string }`, the required ones not optional), read member by member;
   also spread into a literal (`{ ...paging, offset: 1 }`, a later member wins) and one of
   several (`big ? LARGE : SMALL`, `paging ?? DEFAULT`, sending what either holds). A `let`
   assigned only before `startQuery()`, in the same function and not in a loop around it, is final there.
   Literals, and arithmetic or concatenation over them and constants (`PAGE + 1`,
   `` `%${PREFIX}%` ``), are inlined; anything else becomes a variable named after what
   it holds (`$continent` for `props.continent`, `$shown` for `shown.value`, else the
   input fields it is written at: `$filter_name_eq`), whose expression moves into
   the `startQuery()` call, so it must be computable when the query starts (see
   [what an argument may be](#what-a-query-argument-may-be)). An argument written under
   a guard (`p.opts ? q.todos({ limit: p.opts.limit }) : []`, or after an early
   `return`) is computed under the same guard there.
4. **Conditional reads** behind `if`, `&&`, `||` or `?:` get `@include` when the guard
   can be decided as the query starts, and are fetched regardless when it cannot.
5. **Narrowing by `__typename`** becomes `... on Type`; the checker says which types
   are still possible at each read. `'text' in result` narrows too: it asks whether the
   object is of a type that has the field, and fetches no more than `__typename`.
6. **Data is the plain JSON response.** `startQuery()` receives its operation
   (document and SHA-256 id) and `x.todos({ limit })` becomes a read of the aliased
   response key. Keep local state next to the data (`{ ...todo, editing: true }`).

See [Errors and how to fix them](errors.md#what-is-an-error-and-how-to-fix-it) for
the full list of diagnostics.

In development, the runtime also wraps the data it hands out: reading a field that
is not in the response throws (naming the operation, the field and the path) instead
of returning `undefined`. That catches what static analysis cannot see, such as a
cast through `any` or code outside the TypeScript project. It is off when
`NODE_ENV` is `production`, so bundlers remove it; `setRuntimeGuard(false)` from
`@tactiql/runtime` turns it off. The structured clone algorithm cannot copy the wrapped
data, so the guard also wraps `structuredClone`, `postMessage`, `history.pushState` /
`replaceState` and IndexedDB's `put` / `add` / `update`: when one of them throws
`DataCloneError` for a value that holds query data, it is called again with the plain
data. Two places it cannot reach still throw `DataCloneError: #<Object> could not be
cloned` in development only: `postMessage` to another window (`parent`, an iframe), and
a reference to one of those functions taken before the first query returned. Pass
`unguarded(todo)` from `@tactiql/runtime` there, which is the data itself.

Arguments get the same net. The compiler moves argument values to where the query
starts and rejects the writes it sees change them before the read; in development and
tests (the Vite plugin in `serve`, which includes Vitest, or `verify: true`, see
[Assumptions](costs.md#assumptions)) the compiled read also computes them where you wrote them and
throws when they differ from what the query was started with, naming the operation, the
argument and both values. It
compares with the values as they were sent, so an input object changed in place
afterwards counts as a change; a read off a copy of the data (`{ ...todo }`) is not
checked. Inside a component that receives data it compares with the value the parent
passed, or the default of its parameter when the parent left it out; a component one
query renders twice with different values is compared with the values passed where the
data it reads came from. A field
behind a condition that changed after the start (`show && q.todos(...)` with `show`
turned on later) is missing from the response, and the guard says so. Build output is
unchanged (same documents and ids, plain reads), and `setRuntimeGuard(false)` turns the
check off too.

### Passing data through a callback

If a child needs a todo, pass it a prop typed `Todo`. If its API takes a callback,
read the field in the callback and return the value the child displays. Here the
query includes `author { name }` even though the child decides when to call `label`.

```tsx
// src/Byline.tsx
import { startQuery } from './graphql';

function Byline({ label }: { label: () => string }) {
  return <small>By {label()}</small>;
}

export function LatestAuthor() {
  const todo = startQuery().todos({ limit: 1 })[0];
  return todo ? <Byline label={() => todo.author.name} /> : null;
}
```

Returning the whole todo through a callback typed `() => any` hides the fields
the child reads. TACTIQL1160 points out where the data loses its type.

With `memo(Row, same)`, compare a todo by identity in `same`
(`previous.todo === next.todo`). If the comparison needs a field such as the
author's name, read it in the parent and pass it as a separate string prop.
Reading into the todo in the comparison can give TACTIQL1001.

### What a query argument may be

Allowed: literals, props and parameters (of a component or a hook), state, module
constants, and expressions over them: `onlyOpen ? 'OPEN' : null`, `page * size`,
`filter.status`. `null` or `undefined` for an optional argument is fine. So are the
language's conversions of strings, numbers and booleans: `Number(limit)`, `parseInt(page, 10)`,
`Math.max(size, 1)`, `search.trim().toLowerCase()`, `price.toFixed(2)`. They run no code of
your program, so the query computes them where it starts, as it would one line earlier.

```tsx
// src/TodoPage.tsx
import { startQuery } from './graphql';

const PAGE_SIZE = 20;

export function TodoPage({ onlyOpen, page }: { onlyOpen: boolean; page: number }) {
  const todos = startQuery().todos({ status: onlyOpen ? 'OPEN' : null, limit: page * PAGE_SIZE });
  return todos.map((todo) => <p key={todo.id}>{todo.text}</p>);
}
```

```graphql
query TodoPageQuery($status: Status, $limit: Int) {
  todos_69f11702: todos(limit: $limit, status: $status) { id text }
}
```

Not allowed: other calls (`formatSlug(x)`, `params.get('q')`, `Math.random()`, `Number(box)` of an
object, whose `valueOf()` would run: compute the value before `startQuery()`, as
`const slug = formatSlug(x)`, and pass `slug`; a hook's parameter may be any value,
`useInbox(useDeferredValue(x))`), query data (`todo.id` from
the same query: start a second query in a child that takes the id), and bindings
reassigned later. A mutation's arguments must be known when it is sent.
Inside a component that receives data (a fragment), field arguments must be literals, the
component's own props (with literal defaults) and operators or conversions that cannot throw
over them (`size * 2`, `Number(size)`, `label.trim().length`), or [values every query can compute for
itself](#values-every-query-can-compute): a module-level const, a module-level signal's
`.value`, `useContext()` of a module-level context.

**An argument is computed when the query starts. Do not change what it reads before the
read** (components must be pure anyway). The compiler rejects the cases it can see: a write
after `startQuery()` to the value an argument reads, or to a property on the way to it,
through the binding itself or another name it follows for certain (`const a = p`,
`const { o } = p`, a copy or literal that holds it, `items.forEach((item) => ...)`, a
function of the project that writes its parameter). The error is at the write
(`` `p.n++` at line 12 changes "p.n" after that ``): compute the final value first, or
change a copy. Writing a property of the same name on another object compiles (a canvas, a
ref, an event, a draft, `{ ...p }`, a class instance made in the render), and so does a
write after the read or on a way out before it. In development and tests tactiql checks every
argument at the read and throws if it changed, naming the operation, the argument and both
values: that catches what the compiler cannot see, so keep it on in your tests (see
[Assumptions](costs.md#assumptions)).

```tsx error TACTIQL1004
// src/Bumped.tsx
import { startQuery } from './graphql';

export function Bumped({ filter }: { filter: { limit: number } }) {
  const q = startQuery();
  filter.limit++; // TACTIQL1004: changes what the argument reads after the query starts
  return q.todos({ limit: filter.limit }).length;
}
```

```tsx
// src/Sized.tsx
import { startQuery } from './graphql';

export function Sized({ limit }: { limit: number }) {
  const q = startQuery();
  const style = { limit: 0 };
  style.limit = limit * 2; // another object: fine
  return <p style={{ width: style.limit }}>{q.todos({ limit }).length}</p>;
}
```

```tsx
// src/Limited.tsx
import { startQuery } from './graphql';

export function Limited({ limit }: { limit: string }) {
  return startQuery().todos({ limit: Number(limit) }).length; // a conversion: computed where the query starts
}
```

```tsx error TACTIQL1004
// src/Paged.tsx
import { startQuery } from './graphql';

const pageSize = (limit: string) => Math.max(Number(limit), 10);

export function Paged({ limit }: { limit: string }) {
  return startQuery().todos({ limit: pageSize(limit) }).length; // TACTIQL1004: compute it first
}
```

```tsx
// src/Counted.tsx
import { startQuery } from './graphql';

const pageSize = (limit: string) => Math.max(Number(limit), 10);

export function Counted({ limit }: { limit: string }) {
  const count = pageSize(limit);
  return startQuery().todos({ limit: count }).length;
}
```

A conversion that may throw (`price.toFixed(digits)` with `digits` out of range,
`encodeURIComponent(text)` of a broken string, `BigInt(text)`) is computed there only when
no code between `startQuery()` and the read may throw first; otherwise it is TACTIQL1015 and
the value is computed before `startQuery()` as above. A conversion of what may be an object,
by its declared type, is not one: its `valueOf()`, `toString()` or method is code of its own.

Arguments and the conditions around a read are computed again where the query starts:
they are assumed stable and free of effects until the read (see [Assumptions](costs.md#assumptions)).

When an argument changes, the query starts again: the component suspends (the nearest
`<Suspense>` shows its fallback) and a `startPages()` list starts over from its first page.
To keep what is on screen until the new data is in, start it with `keepPrevious: true`
([Query options](#query-options)), in React and Preact alike; with React,
`useDeferredValue(value)` (pattern 7) or `startTransition` (pattern 6) work too.

An argument that changes again while the component is suspended (a search box typed into
before the first results came) asks for its new value at once; the request for the old one is
not stopped, and its result is cached for a later reader. In Preact that takes a
`QueryBoundary` above the component: Preact's own `<Suspense>` renders a suspended component
with its new props only once the request it waits for has answered.

`tactiql why <file>:<line>:<column>` on an argument says which variable of which operation it
becomes and the expression computed where the query starts, or the literal it was folded into.

### Preact signals

Signals of `@preact/signals` (and `-core`, `-react`) are state: `.value` and `.peek()` of a
signal from `useSignal()`, `useComputed()`, a module's `signal()` or `computed()`, or a
prop are known when the query starts, as arguments and as guards. Setting `.value` in an
event handler or an effect re-renders the component, which starts the query again with
the new value; setting it while rendering, before the read, is the stale write of the rule
above (TACTIQL1004).

```tsx
// src/TodoSearch.tsx
import { useSignal } from '@preact/signals';
import { startQuery } from './graphql';

export function TodoSearch() {
  const limit = useSignal(10);
  const details = useSignal(false);
  const todos = startQuery().todos({ limit: limit.value });           // $limit
  return (
    <div>
      <button onClick={() => (limit.value += 10)}>More</button>
      <button onClick={() => (details.value = !details.value)}>Details</button>
      {todos.map((todo) => <p key={todo.id}>{todo.text} {details.value && todo.status}</p>)}  {/* @include(if: $details) */}
    </div>
  );
}
```

```graphql
query TodoSearchQuery($limit: Int, $details: Boolean!) {
  todos_10fafee0: todos(limit: $limit) { id status @include(if: $details) text }
}
```

### Values every query can compute

A currency or a locale is global: threading it as a prop through every component down to
the one that reads `price({ currency })` is busywork. Inside a component that receives data
(and a hook it calls), a field argument or a condition may also be a value every query can
compute for itself:

- a module-level `const`, exported or in the same module (`AVATAR.size`), also read through a
  namespace import (`settings.AVATAR.size`); a `static` property of a module-level class
  (`Config.size`); a member of an object a module exports as its default (`defaults.size`);
- a module-level signal's `.value` or `.peek()` (`currency.value`);
- `useContext(Ctx)` or `use(Ctx)` of a context that is a module-level `const`, and its members;
- operators over these and literals, without other calls.

```tsx
// src/settings.ts
import { createContext } from 'react';
export const AVATAR = { size: 32 };
export const Density = createContext<'compact' | 'comfortable'>('comfortable');

// src/CommentAuthor.tsx
import { useContext } from 'react';
import type { User } from './graphql';
import { AVATAR, Density } from './settings';
export function CommentAuthor({ user }: { user: User }) {
  const density = useContext(Density);
  return <img src={user.avatar({ size: density === 'compact' ? 16 : AVATAR.size })} alt={user.name} />;
}

// src/CommentList.tsx
import { CommentAuthor } from './CommentAuthor';
import { startQuery } from './graphql';
export function CommentList({ id }: { id: string }) {
  const comments = startQuery().todo({ id })?.comments({ first: 5 }) ?? [];
  return comments.map((comment) => <p key={comment.id}><CommentAuthor user={comment.author} /> {comment.body}</p>);
}
```

Such a value becomes a variable of every operation that includes the fragment, and the
query computes the same expression where it starts, importing what it reads (an import the
transform adds; a binding of another module must be exported, TACTIQL1135). A condition on one
(`CFG.detailed && user.email`, `if (!detailed) return null;` before the read) becomes
`@include(if: $detailed)` wherever the read is: in a component that receives data, a hook's
caller, a context's reader, a definition's reader. The rule for every condition: one the query
can compute where it starts is an `@include`, anything else (a reader's own prop or state, a
call) selects the field regardless. A fragment's `.peek()` is computed as `.value` where the
query starts: the component that starts it subscribes, so a change starts it again, with the
value the reader then peeks. In the component that starts the query, its own `.peek()`, in a
condition (`showDescription.peek() && project.description`, an `@include`) or an argument, is
computed as written when it renders: `.peek()` does not subscribe the component, so setting
the signal starts nothing until something else re-renders it (read `.value` for that). In the
component that starts the query, a `useContext(Ctx)` it
reads after `startQuery()` (`const settings = useContext(Settings)`) is such a value too. `tactiql print`
prints what the query computes and where it is read (`# $size: Int! = ... (ambient, read in
src/CommentAuthor.tsx)`, and `read as` the reader's own text when it differs), and
`tactiql why` on the argument names it. Nothing passes it on the way down: a render callback
need not forward it. A field argument is a prop as the parent passes it, or such a value,
also passed on as a child's prop by a component that receives data (`<Avatar
user={todo.author} size={AVATAR.size} />`: computed where the query starts, checked on the
way like the child's own read, with the child's literal default where it is `undefined`, at
every level: `{ size = 32 }`, `{ options: { size = 32 } = {} }` given `options={{ size:
AVATAR.size }}` or `options={AVATAR}`, `show = true`). Operators combine props and literals (see [Fragment
arguments](#fragment-arguments)), or such values and literals, not both: `n + CFG.size`
mixes a prop with a module-level value, and is TACTIQL1005, which names both; such a value passed
beside a prop into one computation of the child (`<Sum a={extra} b={CFG.size} />`) is TACTIQL1012
with the same advice: pass `CFG.size` in as a prop too, from the component that starts the
query as `n` is, or compute the value there and pass the result.

Signals and module constants are the same object everywhere, so this is always sound;
setting the signal re-renders the component that starts the query (it reads the signal now),
which starts it again with the new value, once (`keepPrevious: true` keeps the page on
screen meanwhile). The value is computed before the reader renders, so the compiler checks
the way from where the query starts to the read: the function that starts it after
`startQuery()` (a hook until it returns the data, a provider's component until the
provider), the components between, a component the reader is the children of
(`<Layout>{element}</Layout>`) or another prop of (`<Layout header={element} />`), a
project function the element is handed to (`wrap(element)`), and the reader before the read
(a hook's caller after the call, a context's reader, and, for one that gets its data through
a context, what the provider of the data holds around it, followed down through the
components it renders, in any module, and what they put around their `children` and other
element props). A write to the value there while rendering is an error at the write
(TACTIQL1004, the read related): `CFG.size = 64`, `currency.value = 'USD'`, through an alias,
`++`, `Object.assign`, `delete`, a project function that does one. A write in an event
handler or an effect runs after rendering and is fine; set a signal there. A context is
read again where the query starts, which gives the reader the same value unless a provider
of that context sits on that way: where the compiler sees one, that is an error
(TACTIQL1137), whatever its props (`<Ctx {...rest}>` provides too). Otherwise the development
check throws at the read, naming the context: the argument check, or, for a condition, the
read of the field it left out. A context made in a component, or read through anything but a
module-level `const`, is TACTIQL1136. `defineQuery()` runs outside components, where no context
can be read: a fragment reading a context cannot be spread from a definition's data
(TACTIQL1138; pass the value as the definition's argument and as a prop), while signals and
constants are evaluated when the definition runs. A prop is still the default: reach for
these only for what is truly global.

### Data through context

A context whose value holds schema data (directly, `createContext<User | null>(null)`, or as
members of an object, `{ viewer, signOut }`) is followed: what every `useContext(Ctx)`,
`use(Ctx)` (React's or Preact's, under any name: `React.useContext`, `import { useContext as
uc }`) and `<Ctx.Consumer>` in the project reads from its schema parts is merged into the
selection of every provider of it, the way what a hook's callers read is merged into the
hook's query (`tactiql print` shows `# merges … (Greeting, read through Viewer)`, `tactiql why`
names the provider's operation). Unlike state and refs, a provider gives its value again on
every render, so it is never data of an older query.

Keep the generated type on each part of the context that carries query data.
For example, use `createContext<User | null>(null)` for a viewer.
With `createContext<any>(null)` or a member such as `{ viewer: any }`, the reader can
ask for `viewer.name` without the compiler seeing which query needs `name`.
TACTIQL1160 points to the provider that hands over the data.

```tsx
// src/ViewerProvider.tsx
import { createContext, useMemo, type ReactNode } from 'react';
import { startQuery, type User } from './graphql';
export const Viewer = createContext<{ viewer: User; signOut: () => void } | null>(null);
export function ViewerProvider({ children, onSignOut }: { children: ReactNode; onSignOut: () => void }) {
  const viewer = startQuery().viewer;
  const value = useMemo(() => ({ viewer, signOut: onSignOut }), [viewer, onSignOut]);
  return <Viewer value={value}>{children}</Viewer>;
}

// src/Greeting.tsx
import { use } from 'react';
import { Viewer } from './ViewerProvider';
export function Greeting() {
  const session = use(Viewer);
  return session && <button onClick={session.signOut}>Sign out {session.viewer.name}</button>;
}
```

```graphql
query ViewerProviderQuery { viewer { id name } }
```

- **The context** is a module-level `const` made with `createContext()` (React or Preact).
  Its default must hold no schema data (`null` or `undefined` there, or `[]`, `new Map()`,
  judged by what is written, not by the type): a reader outside every provider reads the
  default, and nothing is selected for it (TACTIQL1139). Its value holds schema data as the
  query returns it, directly or in members of objects up to three levels down; the object
  type may be written as an intersection (`Session & { depth: number }`), a union of object
  types (the members they share), an alias, `Partial<>`, `Readonly<>` or `Pick<>`, or one of
  those or a primitive (`{ viewer } | string`: readers narrow it with `typeof` before they read
  a member; a type guard is not followed into, TACTIQL1007; a provider of a string gives them
  nothing to read). A member a
  provider's object literal leaves out, or an empty `[]`, gives its readers nothing to read.
  In a `Map`, a `Set` or a record keyed by strings it is not followed, and a read of it is
  TACTIQL1001 saying so: provide the list and look the item up in the reader. Any other type
  that holds schema data (members further down) is TACTIQL1001
  naming the context and the type: change the type.
- **Providers** are `<Ctx.Provider value={x}>` and `<Ctx value={x}>`, where `x` is query data,
  an object literal or `useMemo(() => ({ ... }), deps)` holding it, or a prop that is a
  fragment (compound components: `<Tabs product={product}>` providing it to its panels).
  An object is taken apart by member however it is made (in place, in `useMemo`, in a
  `const`, `{ ...base, todos }`, `a ? { ... } : { ... }`): a reader's `session.todos` selects
  on the `todos` member only.
  A value narrowed to one type of a union or interface (`result.__typename === 'User' &&
  <Person value={result}>`) gets the readers' fields under `... on User`. A reader may provide
  the context again (`<Ctx value={{ ...ctx, extra }}>`): the same data on the way down. A value
  the compiler cannot follow, or the context used as a value anywhere else (where it could be
  provided out of sight), is TACTIQL1139.
- **Readers add their fields to every provider's query**, whichever provider is above them at
  runtime; a reader with no provider in the project compiles and selects nothing. Their field
  arguments must be constants or values every query can compute (TACTIQL1005): there is no way
  to compute a reader's own value where a provider's query starts. `<Ctx.Consumer>` takes a
  function written in place or named (a declaration, a `const`, `useCallback`, `useMemo`, an
  import, `a ? f : g`); a function the compiler cannot find the code of (a prop, what a call
  returns) is TACTIQL1139: write it in place, or read with `useContext(Ctx)`.
- **A feed** (what `startPages()` returns) is followed the same way, as the value
  (`createContext<Feed | null>(null)`, `<FeedContext value={feed}>`) or a member of it
  (`{ feed, filter }`, also in `useMemo`), read with `useContext(FeedContext)!` or through a
  hook of the project that returns that: what a reader reads of the items of `feed.pages`
  joins the pages operation of each provider's feed (and the parent's query, for a feed
  under an object), `hasMore`, `loading`, `error`, `loadMore()` and `refetch(feed)` select
  nothing, and `insert: { into: feed }` ([a feed edited](pagination.md#pagination)) in a reader is checked against what the readers of
  every provider's feed read.
- Editing a reader recompiles the modules of the providers' queries (hot reload included).

```tsx error TACTIQL1139
// src/Remembered.tsx
import { createContext, useState, type ReactNode } from 'react';
import type { User } from './graphql';
export const Picked = createContext<User | null>(null);
export function Remembered({ children }: { children: ReactNode }) {
  const [user] = useState<User | null>(null);
  return <Picked value={user}>{children}</Picked>; // TACTIQL1139: state is not followed
}
```

## Patterns

The examples use the schema of `examples/todos`. Each pattern compiles as shown (a test
checks it, and the same patterns are in the agent guide). Documents are what
`tactiql print` prints, on fewer lines and without the `__typename` tactiql adds to every
selection.

**1. A hook that owns a query, read by a list and a child component.**

```tsx
// src/useOpenTodos.ts
import { startQuery } from './graphql';
export function useOpenTodos(limit: number) {
  return startQuery().todos({ limit, status: 'OPEN' });
}

// src/OpenTodos.tsx
import { TodoRow } from './TodoRow';
import { useOpenTodos } from './useOpenTodos';
export function OpenTodos() {
  const todos = useOpenTodos(10);
  return <ul>{todos.map((todo) => <TodoRow key={todo.id} todo={todo} />)}</ul>;
}

// src/TodoRow.tsx
import type { Todo } from './graphql';
export function TodoRow({ todo }: { todo: Todo }) {
  return <li>{todo.text}</li>;
}
```

```graphql
query useOpenTodosQuery($limit: Int) {
  todos_27b4e5cb: todos(limit: $limit, status: OPEN) { id ...TodoRow_todo }
}
fragment TodoRow_todo on Todo { id text }
```

**2. A presentational component typed structurally**: it takes any object with a name.

```tsx
// src/AuthorBadge.tsx
export function AuthorBadge({ author }: { author: { name: string } }) {
  return <b>{author.name}</b>;
}

// src/CommentItem.tsx
import { AuthorBadge } from './AuthorBadge';
import type { Comment } from './graphql';
export function CommentItem({ comment }: { comment: Comment }) {
  return <p>{comment.body} <AuthorBadge author={comment.author} /></p>;
}
```

```graphql
fragment CommentItem_comment on Comment { author { id name } body id }
```

**3. Keep a selection as an id in state**, and look it up in the current data, so it shows the
current object after a refetch. (State this component sets from its own data is followed too, but
keeps the object it was given, see [State, stores and class components](#state-stores-and-class-components),
and so are a reducer's state and a ref it sets; stores are not followed; context is, pattern 9.)

```tsx
// src/TodoPicker.tsx
import { useState } from 'react';
import { startQuery } from './graphql';
export function TodoPicker() {
  const [selectedId, setSelectedId] = useState<string>();
  const todos = startQuery().todos({ limit: 20 });
  const selected = todos.find((todo) => todo.id === selectedId);
  const pick = todos.map((todo) => <button key={todo.id} onClick={() => setSelectedId(todo.id)}>{todo.text}</button>);
  return <div>{pick}<p>{selected ? selected.status : 'Pick a todo'}</p></div>;
}
```

```graphql
query TodoPickerQuery { todos_eae30699: todos(limit: 20) { id status text } }
```

A worked example: the team in [examples/pokedex](../../examples/pokedex/README.md#read-these-first) is
a list of ids in state; the grid finds membership in its own data, and the team's own query
finds the members whatever the grid shows.

**4. A mutation that shows its result at once, and makes lists refresh.**

```tsx
// src/ToggleButton.tsx
import { startMutation, type Todo } from './graphql';
export function ToggleButton({ todo }: { todo: Todo }) {
  const mutation = startMutation();
  const next = todo.status === 'OPEN' ? 'DONE' : 'OPEN';
  const toggle = () => mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, status: next } });
  return <button onClick={toggle}>{next === 'DONE' ? 'Mark done' : 'Mark open'}</button>;
}
```

```graphql
mutation ToggleButton_toggle_toggleTodoMutation($id: ID!) { toggleTodo(id: $id) { id status } }
```

The result patches every query that shows the todo. The mutation selects only what this call
reads and writes, so a page that holds the todo by its id and shows its `text` is asked again,
unless the call reads `text` from the result too. Lists refresh because the compiler puts every type a query can
return into urql's `additionalTypenames`: after a mutation that returns a `Todo`, every query
that can return a `Todo` refetches (`refetch: false` for none, [Lists](mutations.md#lists-remove-and-insert)). A query whose
list's filter and order do not depend on the fields a mutation changes says so where it is written,
`startQuery({ stableUnder: ['text'] })`, and is patched instead ([a query's list that a mutation
leaves alone](mutations.md#a-querys-list-that-a-mutation-leaves-alone)). A mutation that fails
refetches nothing. See [the cache](mutations.md#the-cache). `optimistic` shows the new status before the
server answers; through a payload wrapper or for a mutation that returns a scalar, and to
add to or remove from lists, see [Optimistic updates](mutations.md#optimistic-updates).

**5. A Refresh button.**

```tsx
// src/Inbox.tsx
import { isRefreshing, refetch, startQuery } from './graphql';
export function Inbox() {
  const query = startQuery();
  const todos = query.todos({ limit: 5 }).map((todo) => <li key={todo.id}>{todo.text}</li>);
  return <div><button disabled={isRefreshing(query)} onClick={() => refetch(query)}>Refresh</button><ul>{todos}</ul></div>;
}
```

`refetch()` takes what `startQuery()` or `startPages()` returned (a child gets an `onRefresh`
prop), keeps the data on screen and resolves when fresh data is in, or rejects (the data
stays); `isRefreshing(query)` is `true` until then ([Keeping data on screen](#keeping-data-on-screen)).
The fresh data shows in the next render: a variable read before the `await` keeps
its old value. Lists already refresh after a mutation (pattern 4).

**6. Page numbers**: the page is an argument; one page at a time.

```tsx
// src/PagedTodos.tsx
import { startTransition, useState } from 'react';
import { startQuery } from './graphql';
export function PagedTodos() {
  const [page, setPage] = useState(0);
  const todos = startQuery().todos({ limit: 10, offset: page * 10 });
  const next = () => startTransition(() => setPage(page + 1));
  return <div><ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul><button onClick={next}>Next</button></div>;
}
```

```graphql
query PagedTodosQuery($offset: Int) { todos_dcffc55c: todos(limit: 10, offset: $offset) { id text } }
```

`startTransition` keeps the page on screen while the next loads (Preact shows the fallback).

**7. A filtered list loaded page by page, whose rows run a mutation**: a hook owns the
`startPages()` feed and takes the filter; the parent hands each row a callback.

```tsx
// src/useInbox.ts
import { startPages, type Status } from './graphql';
export function useInbox(status: Status | null) {
  return startPages(
    // One more than shown: a next page exists only when the extra item came back.
    (query, offset = 0) => query.todos({ limit: 11, offset, status }),
    (page, offset) => (page.length > 10 ? offset + 10 : undefined),
  );
}

// src/InboxRow.tsx
import type { Todo } from './graphql';
export function InboxRow({ todo, onToggle }: { todo: Todo; onToggle: (todo: Todo) => void }) {
  return <li><input type="checkbox" checked={todo.status === 'DONE'} onChange={() => onToggle(todo)} />{todo.text}</li>;
}

// src/InboxPage.tsx
import { useDeferredValue, useState } from 'react';
import { startMutation, type Status, type Todo } from './graphql';
import { InboxRow } from './InboxRow';
import { useInbox } from './useInbox';
export function InboxPage() {
  const [status, setStatus] = useState<Status | null>(null);
  const feed = useInbox(useDeferredValue(status)); // the old list stays until the new one is in
  const mutation = startMutation();
  const toggle = (todo: Todo) => {
    const next = todo.status === 'DONE' ? 'OPEN' : 'DONE';
    void mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, status: next } });
  };
  const rows = feed.pages.flatMap((page) => page.slice(0, 10)).map((todo) => <InboxRow key={todo.id} todo={todo} onToggle={toggle} />);
  const filter = <button onClick={() => setStatus(status ? null : 'OPEN')}>{status ? 'All' : 'Open only'}</button>;
  const more = (feed.hasMore || feed.error) && <button disabled={feed.loading} onClick={() => (feed.error ? feed.retry() : feed.loadMore())}>{feed.error ? 'Retry' : 'More'}</button>;
  return <div>{filter}<ul>{rows}</ul>{more}</div>;
}
```

```graphql
query useInboxPagesQuery($offset: Int, $status: Status) {
  todos_68520fe4: todos(limit: 11, offset: $offset, status: $status) { id ...InboxRow_todo }
}
fragment InboxRow_todo on Todo { id status text }
mutation InboxPage_toggle_toggleTodoMutation($id: ID!) { toggleTodo(id: $id) { id status } }
```

Both functions inline: the page from its query and the page parameter (its default is the
first page's), then the next parameter, or `null` or `undefined` when there is none. With `page.length === 10` a list of
exactly 20 shows a "More" that loads nothing: ask for one more, show 10. Cursors:
`(query, after: string | null = null) => query.todoPages({ first: 10, after })`, then
`(page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null)` (see
[Pagination](pagination.md#pagination)).

| `Pages` | |
|---|---|
| first page | suspends; its error goes to the `QueryBoundary`, and its retry asks again |
| `loadMore()` | sets `loading`; resolves when the page is in or failed (or one before it failed), never rejects; calls while loading share it |
| a page fails | `error` is set, `pages` stay, `hasMore` stays `true`; `error.during` says what the feed was doing, as the request log names it (`page` for `loadMore()`, `poll`, or why the cache or the feed asked a page again); `retry()` does that again (a response with neither data nor errors is a failure too, asked again only then) |
| `error` clears | when `retry()`, `loadMore()` or `refetch(feed)` is called (a `refetch(feed)` that fails rejects instead of setting it) |
| `refetch(feed)` | reloads from the first page while `pages` stay; rejects when a page fails |
| a mutation returns a `Todo` | each page refetches; the list changes once all agree |
| an argument changes | the list starts over from its first page, which suspends; with `keepPrevious`, the pages stay until it is in |

**8. A value every query computes for itself**, read where it is used: no prop on the way down.

```tsx
// src/Avatar.tsx
import { createContext, useContext } from 'react';
import type { User } from './graphql';
export const AvatarSize = createContext(24);
export function Avatar({ user }: { user: User }) {
  return <img src={user.avatar({ size: useContext(AvatarSize) })} alt={user.name} />;
}
```

A query with `Avatar` in it computes `useContext(AvatarSize)` where it starts (`$size`, pattern 9);
also a module const or a signal's `.value`. A prop is still the default: reach for these only
for what is truly global (currency, locale). See [Values every query can compute](#values-every-query-can-compute).

**9. Schema data through context**: a provider, and readers anywhere below it.

```tsx
// src/SessionProvider.tsx
import { createContext, useContext, type ReactNode } from 'react';
import { Avatar } from './Avatar';
import { startQuery, type User } from './graphql';
export const Session = createContext<User | null>(null);
export function SessionProvider({ children }: { children: ReactNode }) {
  return <Session value={startQuery().viewer}>{children}</Session>;
}
export function Me() { // a reader: any module below the provider
  const viewer = useContext(Session);
  return viewer && <Avatar user={viewer} />;
}
```

```graphql
query SessionProviderQuery($size: Int!) { viewer { id ...Avatar_user } }
fragment Avatar_user on User { avatar_659d836a: avatar(size: $size) id name }
```

What any `useContext(Session)`, `use(Session)` or `<Session.Consumer>` in the project reads goes
into the query of every provider. See [Data through context](#data-through-context).

### Costs to know

- A fragment spread on a list item is fetched for every item: a details panel given
  `todos.find(...)` adds its fields to every todo of the list: the object comes out of the
  list, so each item may be the one. When the schema fetches one item by id, pass the id
  instead (`<TodoDetails id={id} />`) and start a query there. `tactiql diff` says so when a
  change does it ([What a change costs](costs.md#what-a-change-costs)).
- `todo.comments().length` fetches every comment (its id) to count them: the snapshot says
  `unbounded` on the list's line. Use a count field when the schema has one, or a limit:
  `todo.comments({ first: 10 })`, `up to 10`.
- A guard the query cannot compute where it starts (query data, state declared after
  `startQuery()`, a call) is left out: what it covers is fetched whatever it says, for every
  item of the list. `tactiql check` notes it (TACTIQL1342); see
  [Guards the query keeps, and those it cannot](costs.md#guards-the-query-keeps-and-those-it-cannot).

## State, stores and class components

The compiler follows schema data through parameters, props, context and the code of the
project, and through a `useState`, a `useReducer` or a `useRef` that only its own component
sets. It does not follow it into other things that keep a value across renders: state whose
setter or `dispatch` is handed on, a ref handed on or a store. Such a value may hold an object of a query that has changed since, and the compiler
cannot see who reads it, so it cannot add the fields they read. Keep ids, or plain objects made
from the data, and look the schema objects up in the query's current data. `tactiql check`
reports each state or store once (TACTIQL1001), where the query's data is handed to it, says why
it is not followed, and lists the other places it is read or set.

**State set in its own component** is one more name for the data it is given. Each value it
gets must be null, the state as it was, or data of a query the component starts (or of its
props): the initial value, what a lazy initializer returns, each call of the setter and what
each update returns. The setter is only called there, never passed to a child or stored. A
read through the state is fetched like a read of that data, whatever condition it is read
under, since the object may come from an earlier render.

```tsx
// src/Selected.tsx
import { useState } from 'react';
import { startQuery, type Todo } from './graphql';
export function Selected() {
  const todos = startQuery().todos({ limit: 20 });
  const [selected, setSelected] = useState<Todo | null>(null);
  return (
    <div>
      {todos.map((todo) => (
        <button key={todo.id} onClick={() => setSelected((previous) => (previous?.id === todo.id ? null : todo))}>{todo.text}</button>
      ))}
      {selected && <p>{selected.status}</p>}
    </div>
  );
}
```

```graphql
query SelectedQuery { todos_eae30699: todos(limit: 20) { id status text } }
```

The state keeps the object it was given: after a refetch or new variables it shows the older
values until it is set again. In development the console says so the first time, once for each
component and state. To show the current object, keep the id, as in [pattern 3](#patterns).

**A ref set in its own component** is followed the same way: what it is made with and each
value assigned to `ref.current` there, used only as `ref.current` (a hook's list of dependencies
too), never handed on (`<input ref={ref} />`, a function given it) and never changed in place
(`ref.current.push(todo)`: assign a new list, `ref.current = [...ref.current, todo]`).

```tsx
// src/Picked.tsx
import { useRef } from 'react';
import { startQuery, type Todo } from './graphql';
export function Picked() {
  const todos = startQuery().todos({ limit: 20 });
  const picked = useRef<Todo | null>(null);
  return (
    <div>
      {todos.map((todo) => (
        <button key={todo.id} onClick={() => { picked.current = todo; }}>{todo.text}</button>
      ))}
      <button onClick={() => alert(picked.current?.status)}>Show</button>
    </div>
  );
}
```

**A reducer's state** is followed when its reducer is a function of the module handed to that
`useReducer` alone (written in place, or declared there and not exported) and `dispatch` is only
called in the component: the state holds what the first state and each value the reducer returns
hold, and the reducer's action is what each `dispatch` there is given. The reducer returns a new
state rather than changing the one it is given (`{ ...state, list: [...state.list, action.todo] }`,
not `state.list.push(action.todo)`). To let a child choose, hand it a function that calls
`dispatch`, not `dispatch` itself.

```tsx
// src/Chosen.tsx
import { useReducer } from 'react';
import { startQuery, type Todo } from './graphql';
type Choice = { chosen: Todo | null };
type Choose = { type: 'choose'; todo: Todo } | { type: 'clear' };
function choose(state: Choice, action: Choose): Choice {
  return action.type === 'choose' ? { chosen: action.todo } : { ...state, chosen: null };
}
export function Chosen() {
  const todos = startQuery().todos({ limit: 20 });
  const [state, dispatch] = useReducer(choose, { chosen: null });
  return (
    <div>
      {todos.map((todo) => (
        <button key={todo.id} onClick={() => dispatch({ type: 'choose', todo })}>{todo.text}</button>
      ))}
      {state.chosen && <p>{state.chosen.status}</p>}
    </div>
  );
}
```

**Read, never changed in place.** A state, a reducer's state or what a ref holds is followed
while each use of it, under any name, only reads it: a member, a test, a spread into a new
object or list, a method that does not change it (`map`, `filter`, `find`), a loop, a prop, a
function of the module that only reads what it is given. A use that may change it is TACTIQL1001
at that place: `const list = state.list; list.push(todo)`, `Object.assign(state, { todo })`, a
library's function handed the list. Make a new value instead. Writing a string, a number or a
boolean into it (`ids.push(todo.id)`) adds no data and is fine, and schema objects are read-only.

**A selection that a child sets** (the setter passed as a prop): keep the id, as in
[pattern 3](#patterns).

**A list the user reorders**: keep the order as ids, and look each row up in the query's
data. A todo the query brings later is not in the order until its id is added
(`setOrder((ids) => [...ids, todo.id])`); one the query no longer returns drops out of the rows.

```tsx
// src/Reorder.tsx
import { useState } from 'react';
import { startQuery } from './graphql';
export function Reorder() {
  const todos = startQuery().todos({ limit: 20 });
  const [order, setOrder] = useState(() => todos.map((todo) => todo.id));
  const rows = order.flatMap((id) => todos.filter((todo) => todo.id === id));
  return (
    <ul>
      {rows.map((todo) => <li key={todo.id}>{todo.text}</li>)}
      <button onClick={() => setOrder([...order].reverse())}>Reverse</button>
    </ul>
  );
}
```

```graphql
query ReorderQuery { todos_eae30699: todos(limit: 20) { id text } }
```

**A store** (zustand, or any hook made by a call): put ids in it, or plain objects with the
fields its readers need, made where the query's data is.

```tsx
// src/rows.ts
import { create } from 'zustand';
export interface Row { id: string; text: string }
export const useRows = create<{ rows: Row[]; setRows: (rows: Row[]) => void }>()((set) => ({
  rows: [],
  setRows: (rows) => set({ rows }),
}));

// src/RowLoader.tsx
import { useEffect } from 'react';
import { startQuery } from './graphql';
import { useRows } from './rows';
export function RowLoader() {
  const todos = startQuery().todos({ limit: 20 });
  const setRows = useRows((state) => state.setRows);
  useEffect(() => setRows(todos.map((todo) => ({ id: todo.id, text: todo.text }))), [todos, setRows]);
  return null;
}

// src/RowList.tsx
import { useRows } from './rows';
export function RowList() {
  const rows = useRows((state) => state.rows);
  return <ul>{rows.map((row) => <li key={row.id}>{row.text}</li>)}</ul>;
}
```

```graphql
query RowLoaderQuery { todos_eae30699: todos(limit: 20) { id text } }
```

Schema objects themselves cannot go in a store that other components read: the compiler sees
the query and the reader, but not that the store connects them, so the reader's fields would
never be fetched.

**Class components** are not followed: reading `this.props` is reported once per class
(TACTIQL1001), naming the class. Write the component as a function that takes its props as a
parameter, with the body of `render()`; its state goes to `useState`, and `componentDidMount`
and `componentDidUpdate` to `useEffect`. A class that is given no schema data, such as an error
boundary around a list, is fine.

## Tables

A table library calls the functions you give it (a column's accessor, a cell) with the rows you
gave the table. The compiler does not see that call, so a column typed by a schema type,
`createColumnHelper<Todo>()` with `helper.accessor((todo) => todo.author.name, ...)`, is
reported (TACTIQL1001): it cannot tell which query's todos the table hands the accessor, so
it cannot add `author.name` to one. Give the table plain rows made from the query's data, and
type the columns by that row:

```tsx
// src/TodoTable.tsx
import { createColumnHelper, flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table';
import { startQuery } from './graphql';

interface Row { id: string; text: string; author: string }

const helper = createColumnHelper<Row>();
const columns = [
  helper.accessor('text', { header: 'Text' }),
  helper.accessor('author', { header: 'Author' }),
];

export function TodoTable() {
  const todos = startQuery().todos({ limit: 20 });
  const rows = todos.map((todo): Row => ({ id: todo.id, text: todo.text, author: todo.author.name }));
  const table = useReactTable({ data: rows, columns, getCoreRowModel: getCoreRowModel(), getRowId: (row) => row.id });
  return (
    <table>
      <tbody>
        {table.getRowModel().rows.map((row) => (
          <tr key={row.id}>
            {row.getVisibleCells().map((cell) => <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
```

```graphql
query TodoTableQuery { todos_eae30699: todos(limit: 20) { author { id name } id text } }
```

The rows are made where the query's data is, so every field they take is fetched. The same
holds for a chart's accessors, a virtual list's item renderer typed by a schema type, or any
library that calls back with data it was given.

### Grids given the rows and the columns together

A grid that takes the rows and the columns as props of one element typed by the rows' type
(AG Grid's `<AgGridReact<Todo>>`, react-data-grid's `<DataGrid>`) ties its columns to the rows:
hand it the query's data, and each column selects what it names or reads.

```tsx
// src/TodoGrid.tsx
import { AgGridReact } from 'ag-grid-react';
import type { ColDef, ICellRendererParams } from 'ag-grid-community';
import { startQuery, type Todo } from './graphql';

const columns: ColDef<Todo>[] = [
  { field: 'text' },
  { field: 'author.name', headerName: 'Author' },
  { headerName: 'Open', cellRenderer: (params: ICellRendererParams<Todo>) => (params.data?.status === 'OPEN' ? 'yes' : 'no') },
];

export function TodoGrid() {
  const todos = startQuery().todos({ limit: 20 });
  return <AgGridReact<Todo> rowData={[...todos]} columnDefs={columns} />;
}

// src/TodoDataGrid.tsx
import { DataGrid, type Column } from 'react-data-grid';
import { startQuery, type Todo } from './graphql';

const columns: readonly Column<Todo>[] = [{ key: 'text', name: 'Text', renderCell: ({ row }) => row.text }];

export function TodoDataGrid() {
  const todos = startQuery().todos({ limit: 20 });
  return <DataGrid columns={columns} rows={todos} />;
}
```

```graphql
query TodoGridQuery { todos_eae30699: todos(limit: 20) { author { id name } id status text } }
query TodoDataGridQuery { todos_eae30699: todos(limit: 20) { id text } }
```

- Columns may be written in the element, in a `const` of the module, or in another module's
  `const`. A `field` names a field, and a dotted one a path (`'author.name'`).
- Props in a spread are read as if written as props when the object is written in the module
  (`<AgGridReact {...{ rowData, columnDefs }} />`, or a `const` holding it).
- A function at a member the library types `any` (AG Grid's `cellRenderer`) is read by its
  parameter's type. Untyped there, it is TACTIQL1352: type the parameter by the row
  (`(params: ICellRendererParams<Todo>) => ...`).
- Columns that arrive as a prop or a parameter are TACTIQL1352: write the list in a `const` of the
  module that renders the grid. A function written in another module is TACTIQL1055: write it in
  that module too.
- Props spread from a parameter (`<AgGridReact {...props} />`) are TACTIQL1007: pass the rows
  explicitly after the spread.

### Columns and series given as children

A library that takes its columns or series as child elements (PrimeReact's `<DataTable>` with a
`<Column field="text" />` for each column, a recharts chart with `<XAxis dataKey="text" />` and
`<Bar dataKey="status" />`) selects the fields those children name: hand the element the query's
data and write its children in the same place.

```tsx
// src/TodoColumns.tsx
import { Column } from 'primereact/column';
import { DataTable } from 'primereact/datatable';
import { startQuery, type Todo } from './graphql';

export function TodoColumns() {
  const todos = startQuery().todos({ limit: 20 });
  return (
    <DataTable value={[...todos]}>
      <Column field="text" header="Text" />
      <Column header="Author" body={(todo: Todo) => todo.author.name} />
    </DataTable>
  );
}

// src/TodoChart.tsx
import { Bar, BarChart, XAxis } from 'recharts';
import { startQuery } from './graphql';

export function TodoChart() {
  const todos = startQuery().todos({ limit: 20 });
  return (
    <BarChart data={[...todos]}>
      <XAxis dataKey="text" tickFormatter={(value) => value.toUpperCase()} />
      <Bar dataKey="status" />
    </BarChart>
  );
}
```

```graphql
query TodoColumnsQuery { todos_eae30699: todos(limit: 20) { author { id name } id text } }
query TodoChartQuery { todos_eae30699: todos(limit: 20) { id status text } }
```

- A function at a child's prop that the library calls with a row and types `any` (PrimeReact's
  `body`, a chart's `dataKey` given a function) is followed when its parameter is typed as the
  row: `(todo: Todo) => todo.author.name` fetches `author.name`. Left untyped, it is
  TACTIQL1352: type the parameter.
- A function the library calls with a value rather than a row (a chart's `tickFormatter`) may
  format it: `value.toFixed(1)`, `new Date(value).toLocaleDateString()` or `String(value)` reads
  no field. A field named on what it is given, as in `(issue) => new Date(issue.createdAt)`, is a
  read like any other.
- A string or an element at a prop that shows it (`header="Text"`, PrimeReact's `footer`) names
  no field.
- A key known only when the program runs is TACTIQL1013. A spread, or a component of your own
  among the children, is TACTIQL1352: hand the element plain rows of the fields it shows
  ([Tables](#tables)).

```tsx error TACTIQL1352
// src/AuthorColumn.tsx
import { Column } from 'primereact/column';
import { DataTable } from 'primereact/datatable';
import { startQuery } from './graphql';

export function AuthorColumn() {
  const todos = startQuery().todos({ limit: 20 });
  return (
    <DataTable value={[...todos]}>
      <Column header="Author" body={(todo) => todo.author.name} />
    </DataTable>
  );
}
```

The fix types the parameter as the row, `body={(todo: Todo) => todo.author.name}` with `Todo`
imported from `./graphql`, as in `TodoColumns` above.

## Libraries that read fields by name

A library's declared types say what one call ties to the data it is handed: whatever else that
call hands the library in terms of the data's type parameter (`T` in
`sortBy<T>(collection: List<T>, ...)`, `TData` in a table's options).

**A string typed as a key of `T`** names a field of that data, and the field is fetched. The key
may be written in the call, in a `const` the call is handed, or in a column a helper makes
(`accessorKey: 'text'`, `helper.accessor('text')`). A dotted string is a path
(`'author.name'`), as are lodash's shorthands for one. A grid's `field` is such a key
([Grids given the rows and the columns together](#grids-given-the-rows-and-the-columns-together)).
The same holds for each method of a chain (`_(todos).sortBy('text')`, `chain(todos)`), an
object or a `[key, value]` pair that matches the data (`filter(todos, { done: true })`), and a
record the library groups the data into (`groupBy`, `keyBy`, `countBy`, `partition`): its keys
are strings, and reading its values reads the data. An iteratee that another call makes
(`matches(...)`, `property(...)`, `iteratee(...)`) is a function the compiler cannot see into,
and is an error (TACTIQL1055): write the function out.

**A function taking `T`** is called with the data's items. Handed in the call that has the data
(`sortBy(todos, (todo) => todo.text)`), it is followed like any callback. Written in a column
handed beside the data (`accessorFn: (todo) => todo.author?.name`), the fields it reads of its
parameter are fetched; one that hands the row on whole is an error. Handed to a call
without the data (a column helper's `accessor((todo) => ...)`), it gets rows the compiler cannot
tie to a query, and is reported where it is handed: give the library plain rows
([Tables](#tables)).

**Data handed where the type lets the library read anything** (`any`, `unknown`, `object`, an
index signature) ties nothing, and is an error too (below).

```tsx
// src/SortedTodos.tsx
import { get, sortBy } from 'lodash';
import { startQuery } from './graphql';
export function SortedTodos() {
  const todos = startQuery().todos({ limit: 20 });
  return <ul>{sortBy(todos, 'text').map((todo) => <li key={todo.id}>{get(todo, 'author.name')}</li>)}</ul>;
}

// src/TodoTable.tsx
import { getCoreRowModel, useReactTable, type ColumnDef } from '@tanstack/react-table';
import { startQuery, type Todo } from './graphql';
const columns: ColumnDef<Todo>[] = [{ accessorKey: 'status', header: 'Status' }];
export function TodoTable() {
  const todos = startQuery().todos({ limit: 20 });
  const table = useReactTable({ data: [...todos], columns, getCoreRowModel: getCoreRowModel() });
  return <p>{table.getRowModel().rows.length} todos</p>;
}
```

```graphql
query SortedTodosQuery { todos_eae30699: todos(limit: 20) { author { id name } id text } }
query TodoTableQuery { todos_eae30699: todos(limit: 20) { id status } }
```

A string there that is known only when the program runs (`sortBy(todos, column)` with
`column: string`) is an error (TACTIQL1013): write the names out, or a union of them
(`column: 'text' | 'status'`), which fetches each. The same holds for `todo[column]`. A cast to
several names (`value as 'text' | 'status'`) says which the key can be, and is believed; a cast to
one name (`todo[column as 'text']`) is not, since the key may still be another. Columns that arrive as a prop are the same
case: their `accessorKey` is typed as any string, so declare them in a `const` the call can see.

**Data handed where the library's type lets it read anything** (a list of those types too): no
type says which fields it reads. A chart whose `data` is typed `any[]`:

```tsx error TACTIQL1352
// src/StatusChart.tsx
import { BarChart } from 'charts';
import { startQuery } from './graphql';
export function StatusChart() {
  const todos = startQuery().todos({ limit: 20 });
  return <BarChart data={[...todos]} dataKey="status" />;
}
```

Hand it the fields it needs as plain objects; the strings it is given then name fields of those:

```tsx
// src/StatusChart.tsx
import { BarChart } from 'charts';
import { startQuery } from './graphql';
export function StatusChart() {
  const todos = startQuery().todos({ limit: 20 });
  return <BarChart data={todos.map((todo) => ({ status: todo.status }))} dataKey="status" />;
}
```

The language's own functions that only compare or keep a value (`Object.is`, `Array.isArray`,
`Object.freeze`, a `Set`, a `Map`, `includes`), React's hooks and `console.log` stay quiet
(TACTIQL1096 warns about a log that would lack fields).

## Fragment arguments

Props of a component that aren't schema data can drive its fragment. A prop used in a
field's arguments, or as a condition, becomes a fragment argument that whoever renders
the component supplies:

```tsx
// src/TodoItem.tsx
import type { Todo } from './graphql';

export function TodoItem({ todo, showAuthor, comments = 3 }: { todo: Todo; showAuthor?: boolean; comments?: number }) {
  return (
    <li>
      {todo.text}
      {showAuthor && todo.author.name}
      {todo.comments({ first: comments }).length}
    </li>
  );
}

// src/TodoList.tsx
import { startQuery } from './graphql';
import { TodoItem } from './TodoItem';

export function TodoList(props: { detailed: boolean }) {
  return startQuery().todos({ limit: 10 }).map((todo) => (
    <TodoItem key={todo.id} todo={todo} showAuthor={props.detailed} comments={5} />
  ));
}
```

```graphql
query TodoListQuery($detailed: Boolean!) {
  todos_40b2a072: todos(limit: 10) { id ...TodoItem_todo_0dd82ab3 }
}
fragment TodoItem_todo_0dd82ab3 on Todo {
  author @include(if: $detailed) { id name } comments_6f3bf6b4: comments(first: 5) { id } id text
}
```

- **Values** (`first: comments`) take a literal default from the destructuring. The
  caller passes a literal, something the query can compute when it starts, or one of
  its own props (which then becomes its own fragment argument). Anything else, like a
  value read from the query data, is a compile error at the place it is passed.
- **Values computed from props** (`size: n * 2`, `first: big ? 10 : 2`,
  `` locale: `${lang}-${region ?? 'US'}` ``) are a fragment argument too, one per distinct
  expression, named after the field's argument: whoever spreads the fragment computes it
  from what it passes for those props. Literals fold (`<Avatar n={3} />` gives `size: 6`);
  values of the component that starts the query become a variable computed where it starts
  (`<Avatar n={count} />` gives `$size = count * 2`); a parent that passes its own prop, or
  an expression over its own props (`n={count + 1}`), takes the computation as its own
  argument, up to the query (`$size = (k + 1) * 2`). A prop's literal default applies where
  nothing (or `undefined`) is passed. The expression may use the component's props holding
  primitives (with literal defaults, if any), literals, constants, and the operators that run
  none of the program's code: arithmetic, comparison, logical, `?:`, `??`, unary and template
  literals. A call, a local, a prop holding an object or with a default that is not a literal,
  or a module-level value next to a prop is TACTIQL1005, which names that part.
- **Conditions** (`if`, `&&`, `||`, `?:`) on a prop become `@include`. If the condition
  can't be decided when the query starts (`showAuthor={todo.done}`, a spread
  `{...rest}` after the prop, a prop the component reassigns), the field is fetched
  regardless. So is one on a prop that a `cloneElement()` in your code sets, for an element that
  may reach it (`<Tabs><Tab todo={todo} /></Tabs>`), and one on a prop that a library's
  component may add to the elements you give it: `selected` by Material UI's `Tabs`, any prop
  by Radix UI's `Slot` and `asChild`. To leave the field out there, write the prop on the element:
  `<Slot><TodoCard todo={todo} compact={false} /></Slot>`.

By default the compiler compiles fragment arguments away: each fragment is specialized
per distinct set of argument values (`TodoItem_todo_0dd82ab3` above), so documents are plain
GraphQL any server accepts, and response keys don't depend on who renders the
component. Set `fragmentArguments: 'native'` to also produce the
[fragment arguments](https://github.com/graphql/graphql-spec/pull/1081) syntax
(`...TodoItem_todo(comments: 5, showAuthor: $detailed)`) for servers that support it
(such as graphql-js 17 with `experimentalFragmentArguments`). That document goes into
the persisted manifest and sets the operation id. Its text is never sent: urql's parser
does not accept spread arguments yet, so the client sends the inline document, or only
the id when documents are stripped. Where one value reaches the same object through
spreads of different fragments (`<Child first={n} />` next to a `<Wrapper first={n} />`
that renders `<Child first={first} />`), GraphQL cannot tell the fragments' variables
are equal, so the native document uses the inline specializations there.

**Two sites, two values, one object.** Where two JSX sites would put different arguments
under one response key on one object (`<Chip user={viewer} size={24} />` next to
`<Card user={viewer} size={96} />`, one component rendered twice with two sizes, or a
grandchild the size is passed straight on to), the later site's fields are aliased under keys
of its own (`avatar_5f0e11aa: avatar(size: 96)`) and the compiler passes that element a hidden
prop, `$tactiql={{ avatar_8958ccf1: 'avatar_5f0e11aa' }}`, which the component reads its keys
through and passes on wherever it passes the value on; equal values share a key. A component
that can take the prop always reads those fields through it, and rendered without it (alone in
a test with `mock()`, or where nothing collides) reads the shared key: its compiled code does
not depend on the modules rendering it, so a save of it compiles it alone. The compiler
does this only where it can prove the prop arrives (every component on the way is a function of
the project rendered by name in JSX, `memo()` of one included, whose props are destructured or
read by property, and whose read is in its own body); in development, with `verify`, a read
whose keys did not arrive throws, naming the site. These stay TACTIQL2005, whose message names the
components (`Chip`, not the fragment) and why, and whose help gives that cause's recipe (each
cause has one in the registry, `tactiql explain TACTIQL2005`): read the field where both are rendered
and pass the value, or give one of them its own query. The causes:

- a site rendered by a call (`Chip({ user, size })`) or through `createElement`, a component
  from a prop, or a wrapper the compiler cannot see through;
- a component that hands its props object on whole (`Object.keys(props)`); `<Inner {...props} />`
  is one TACTIQL1012 instead, which says the value is not passed by name there and shows
  `<Inner size={size} />`;
- a read in a helper function the value is passed to (`avatarOf(user, size)`);
- a field named in `insert: { into }` ([Lists](mutations.md#lists-remove-and-insert)), or a feed's page (`startPages(user, …)`);
- a read of data that is not only the component's (one expression over its own and another
  root's data), which keys of its site would rename too;
- values set inside two different children (`<One />` and `<Two />` each rendering
  `<Page n={…} />`), which no site passes, and two components reading one definition's data
  (`startQuery(profile)` in each) with two values.

The sites of a feed's items get the same keys on page one and on the pages `loadMore()`
adds. A fixture's field function, an inserted value's field (written once) and Graphcache
answer every key of a field; `print --fields` gives a keyed field the reason `siteKey`.

## Query options

`startQuery(options)`, and `startPages(page, next, options)` after its two functions:

| Option | `startQuery` | `startPages` | |
| --- | --- | --- | --- |
| `requestPolicy` | yes | | `'cache-first'` (default), `'cache-and-network'` or `'network-only'`, see [Request policies](#request-policies) |
| `partial` | yes | yes | Show data that came with errors, see [Partial data](#partial-data) |
| `keepPrevious` | yes | yes | Keep the data on screen while new variables load, see [Keeping data on screen](#keeping-data-on-screen) |
| `pollInterval` | yes | yes | Refetch every so many milliseconds, see [Polling](#polling) |

There is no `pause`: write the condition around the reads ([Not running a query](#not-running-a-query)).
A definition rendered with `startQuery(definition, arg, options)` takes the same options and
behaves the same; `errorsOf`, `isStale`, `isRefreshing` and `refetch` take what it returned, whatever that
is: called on the `const` declared with the call (`const name = startQuery(viewerName);
isStale(name)`), they are compiled against the call itself, so a string, a number, an array
or `null` works too. Where the result travelled (a prop, a hook's return value), they find it
by its identity, which only an object has: a result that may be anything else is an error
there (TACTIQL1161).

### Not running a query

```tsx
// src/Profile.tsx
import { startQuery } from './graphql';

export function Profile({ signedIn }: { signedIn: boolean }) {
  const query = startQuery();
  const viewer = signedIn ? query.viewer : null;
  return <p>{viewer ? viewer.name : 'Signed out'}</p>;
}
```

```graphql
query ProfileQuery($signedIn: Boolean!) { viewer @include(if: $signedIn) { id name } }
```

- When every root field of a query is excluded by its conditions, nothing is sent:
  `startQuery()` hands out the root with nothing in it (`__typename` only), and nothing
  suspends. `tactiql print` says when: `# not sent when !signedIn`. The hook stays, paused,
  so hooks are called in the same order.
- Turning the condition on is a first load (it suspends); turning it off lets go of the
  result. `refetch` of a query that is not sent resolves at once. A feed whose first page
  is excluded (`(query, after) => (enabled ? query.todoPages({ first: 10, after }) : null)`)
  has no pages and sends nothing.
- A condition the compiler cannot decide where the query starts, such as a call
  (`isTokenValid() ? query.viewer : null`), keeps the query sent, with a warning
  (TACTIQL1101): compute it into a variable before `startQuery()`.

### Polling

`startQuery({ pollInterval: 30_000 })` refetches every 30 seconds while the component is
mounted and the page is visible, one request at a time; a refetch that fails is ignored and
the data stays. A page that becomes visible again after an interval passed refetches at
once. It starts over when the variables change, waits while a Suspense boundary hides the
component, and stops at the commit that removes it: no tick asks after the other screen shows.

`startPages(page, next, { pollInterval })` polls a feed the same way. Each tick asks for
every loaded page again, as after a mutation: the list stays on screen until they are in,
and pages that overlap show each object once. A tick while `loadMore()`, a refresh or a
page's request is running is skipped. A poll that fails keeps the list and sets
`feed.error` (`during: 'poll'`); the next tick asks again, and clears the error when it gets
the pages, and `feed.retry()` refreshes once now (cause `retry`), the ticks going on at their
pace. The request log tags its requests `refetch` with cause `poll`.

### Keeping data on screen

```tsx
// src/SearchResults.tsx
import { isStale, startQuery } from './graphql';

export function SearchResults({ text }: { text: string }) {
  const query = startQuery({ keepPrevious: true });
  const results = query.search({ text });
  return (
    <ul style={{ opacity: isStale(query) ? 0.5 : 1 }}>
      {results.map((result) => <li key={result.id}>{result.__typename === 'Todo' ? result.text : result.name}</li>)}
    </ul>
  );
}
```

With `keepPrevious: true`, when the variables change the data of the previous ones stays
on screen, without a Suspense fallback, until the new data is in; `isStale(query)` is
`true` meanwhile. Only when no variable of a condition (`@include`) changed: data fetched
under another condition can lack the fields this render reads, so then it suspends. A feed
keeps its pages while the first page of the new variables loads (`isStale(feed)`). The
development check of arguments does not check reads on stale data.

`isRefreshing(query)` says the data on screen is being asked for again:

```tsx
// src/RecentTodos.tsx
import { isRefreshing, isStale, refetch, startQuery } from './graphql';

export function RecentTodos({ limit }: { limit: number }) {
  const query = startQuery({ keepPrevious: true });
  const todos = query.todos({ limit });
  return (
    <section aria-busy={isRefreshing(query)}>
      <button onClick={() => void refetch(query)}>Refresh</button>
      {isRefreshing(query) && <small>Updating…</small>}
      <ul style={{ opacity: isStale(query) ? 0.5 : 1 }}>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>
    </section>
  );
}
```

- `isStale(query)`: what is on screen is the data of earlier variables, kept while the new
  ones load.
- `isRefreshing(query)`: what is on screen is the data of these variables, and the network
  is being asked for it again.

Mounted with `limit` 5 and nothing on its way, both are `false`. Given `limit` 10,
`isStale` is `true` until the ten are in, and `isRefreshing` stays `false`. After a click on
Refresh, `isRefreshing` is `true` until the answer is in, and `isStale` stays `false`.

- `isRefreshing` is `true` from the request going out until its answer is in: a mutation
  that asks the query again ([the cache](mutations.md#the-cache)), `refetch(query)`, a
  `'cache-and-network'` request, the one refresh of data restored from the server's HTML.
  An answer with an error ends it too; the error is where it always is (`refetch` rejects).
  A query a mutation's result updates without asking is never refreshing.
- A poll is not refreshing: a list that dims every 30 seconds says nothing useful. The
  request log tells the two apart by the same tag (`refetch` with cause `poll`).
- A first load is not refreshing (it suspends), nor a page `loadMore()` asks for
  (`feed.loading`). `isRefreshing(feed)` is `true` while a page the feed shows is asked for
  again (`refetch(feed)`, a mutation); the feed has no field for it.
- It is `false` on the server and while hydrating, so the first client render matches the
  server's HTML; the restored data's refresh shows from the next render on.
- Like `isStale`, it takes what `startQuery()` or `startPages()` returned, a definition's
  result, or a live query's `current.data.value`; data read from them is an error
  (TACTIQL1066).

### Request policies

`requestPolicy` is passed to urql as written. A mount sends the request once, whatever the
policy: the component mounts with the result its render waited for (with `'network-only'`
or `'cache-and-network'` too), and its next request (new variables, a remount, a
`refetch`) follows the policy.

- **Hydration**: the first client render of server-rendered data uses it as it is; the
  policy applies from the next render on. Until a query on a client has committed, a call
  site reads `'cache-and-network'` and `'network-only'` as `'cache-first'`, whether the
  call or the client's default (`new Client({ requestPolicy })`) says so: data urql's
  `ssrExchange` restored is not fetched again. Its next request (new variables, a remount,
  a `refetch`) follows the policy. Without server rendering the cache is empty at that
  point, so the query is sent once. With `staleWhileRevalidate`, restored data is asked
  again once per key, for the first reader that subscribes (a component, a feed's first
  page, a live query, a `watch`; also when a render that suspended started over), never for two readers:
  `stale`, `restored` in the request log. What `<Hydrate>` sent is that request's own
  answer and is not asked again.
- **Without a cache exchange** (`exchanges: [fetchExchange]`, or `[ssrExchange, fetchExchange]`),
  urql sends a request each time something subscribes to one. A `'cache-first'` call site
  then holds what its own request brought instead of letting urql's hook subscribe again:
  a mount sends one request, readers of that request mounted meanwhile share it, and
  `refetch`, polling and later answers reach every one of them. A feed's page one, which
  the render's request brought, is held the same way: its first load is one request. Once
  none shows it, the next mount asks again, as a client without a cache does. Server-rendered data is read
  once, by the render that hydrates. tactiql knows a client has a cache exchange from the
  first answer from the network (urql's document cache and Graphcache mark what they pass
  on) or by asking it for a request it cannot have (`cache-only`, which a cache answers at
  once and which otherwise ends before anything is sent).

## Refetching

```tsx
// src/Inbox.tsx
import { refetch, startQuery } from './graphql';

export function Inbox({ onRefreshed }: { onRefreshed: () => void }) {
  const query = startQuery({ requestPolicy: 'cache-and-network' });
  const todos = query.todos({ limit: 5 });
  const refresh = () => refetch(query).then(onRefreshed, () => alert('The inbox could not refresh. Try again in a moment.'));
  return (
    <section>
      <button onClick={refresh}>Refresh</button>
      <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>
    </section>
  );
}
```

- `refetch(target, options?)` runs again the query `target` was returned by:
  `network-only` by default, or `{ requestPolicy: 'cache-and-network' }`. `target` is what
  `startQuery()` or `startPages()` returned, or what a hook returned of it
  (`return { viewer, refresh: () => refetch(query) }` works). Data read from a query, or
  passed to a component, is not (TACTIQL1066): a child that needs to refresh its parent's
  query takes an `onRefresh` prop. Refetching selects nothing more.
- The data stays on screen: no Suspense fallback. The promise resolves once fresh data is
  in. A refetch called while a request for the same data is on its way (another refetch, a
  poll, the cache asking again, a `network-only` fetch elsewhere) shares it when that
  request was sent after this client's last mutation (sent or settled): it takes that
  request's answer and sends nothing. That answer can be as old as the request has been on
  its way: a change made elsewhere meanwhile is seen by the next refetch. A request sent
  before the client's last mutation is not shared: the refetch sends its own, so `await
  mutation(...)` then `await refetch(query)`, or a `catch` that refetches after a failed
  mutation, shows data from after it (after a mutation whose result asks the query again,
  the refetch shares that request). When urql lets go of the request before its answer
  (its last reader left), the refetch asks itself. An answer never replaces a newer one:
  for the same query and variables, an answer to a request sent before the request of an
  answer already shown is dropped before the cache stores it (the request log's outcome
  `superseded`), by `afterCacheExchange()`, which `connect()` puts after the cache. The fresh data shows in the next render; a variable read before the `await`
  keeps its old value: after `await refetch(query)`, `query` is still the data of the
  render that called it.
- When it fails, the promise rejects with a `QueryError` (urql's `CombinedError`) and the
  last good data stays. Only a first load throws, to a `QueryBoundary`; its retry (or
  mounting the component again a moment later) sends the request again.
- A result with errors is a failure, also when it has partial data (a field's resolver
  threw): it never replaces data already on screen, whether it answers a refetch, new data
  after a mutation, or a page. A first load with errors throws, with partial data too,
  unless the query asked for it with `partial: true` ([Errors](#errors)). A response with
  neither data nor errors (`{ "data": null }`) is a failure too, however the query runs
  (`startQuery()`, a feed's page, `api.live()`, `api.fetch()`, `api.query()`, `api.watch()`,
  `api.preload()`, which then counts as no preload), and a subscription event with neither
  ends the stream with that error.
- Every mounted component that started the query refetches the request it has on screen
  (its committed variables: a render React has not committed yet, like a pending
  transition, does not count). Call it from an event handler or an effect; while
  rendering it throws in development.
- You rarely need it after a mutation ([the cache](mutations.md#the-cache)). A mounted query that
  has the objects a mutation returns with every field it reads is updated from the result
  and not asked again; one with a list of their type, or a field the result lacks, is asked
  again by itself. `tactiql print` on a mutation says which, per query, and why
  (`--json`: `afterMutation`):

  ```
  # after setStatus, with urql's document cache (mounted queries):
  #   BellMenuQuery: asked again: link to Ticket from Notification
  #   TicketPageQuery: updated from the result (asked again when the result sets Ticket.assignee or Ticket.customer to another object than it has, carrying less of it than the query reads)
  #   TimelineQuery: asked again when it holds the ticket: reads Ticket.timeline(first:)
  #   QueueQuery: asked again: list of Ticket
  ```

## Errors

A first load (`startQuery()`, a feed's first page, a query whose variables changed) has
nothing on screen to keep: when its result has any error, a GraphQL error or a network
error, with partial data or without, it throws while rendering. `QueryBoundary`, from the
generated module, catches it: `Suspense` and an error boundary in one.

```tsx
// src/InboxScreen.tsx
import { QueryBoundary, startQuery } from './graphql';

function Inbox() {
  const todos = startQuery().todos({ limit: 5 });
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}

export function InboxScreen() {
  return (
    <QueryBoundary pending={<p>Loading…</p>} fallback={(_error, retry) => <p>The inbox could not load. <button onClick={retry}>Try again</button></p>}>
      <Inbox />
    </QueryBoundary>
  );
}
```

- `pending` shows while a query below loads for the first time. `fallback` is an element,
  or a function of the error and `retry`: `retry` renders the children again, and the
  queries that failed ask the server again, once per retry. While the error shows, nothing
  is sent. A failed first load is held: the renders that ask for it before the boundary
  shows it (React renders again after an error, siblings under one boundary, a sibling's
  Suspense resolving) all get the same failure and send nothing. It is let go, and the next
  render that asks sends the request again, by a `QueryBoundary` retry; by input from the
  user anywhere in the page (a click, key or pointer press, a form submit, a back or
  forward navigation), which is what resets a hand-written error boundary or mounts the
  component again; and otherwise a second after the render pass that first threw it has
  finished (a reset or remount done by code alone). Another component's render or commit
  never lets it go. That second starts once the pass
  is over, so a render slower than a second does not send the request again before the
  boundary shows the error. A pass that React interrupts again and again, with pauses that
  add up to more than a second before the boundary shows, can still send it once more.
- An error is never dropped because a cache answered: Graphcache keeps the data of a
  result with errors (the `null` a failed field bubbled up to) and not its errors, so the
  runtime gives them back to what Graphcache answers later, on every mount and to every
  reader (`api.live()`, `api.fetch()`, `api.query()`, `api.watch()`), until an answer from
  the network without errors replaces them. A strict query throws them (a live query sets
  `error`), and `errorsOf` returns them, whatever the cache.
- It handles every error thrown below it, not only query errors: a boundary that let some
  through would surprise. Nest one around a part of the page to keep its failures there.
  It is the same for React and Preact.
- The error is a `QueryError`, urql's `CombinedError` with a message that names the
  operation and the failing path (`Inbox_InboxQuery failed at todos.0.text: …`), the
  operation as `operation` and every error as `errors`. `QueryError` is exported by
  `@tactiql/runtime/react` and `/preact`.
- **What to show a user.** `error.message` is written for developers: it names the operation
  and the path (a query's), or starts with `[GraphQL]` or `[Network]` (urql's, on a mutation's
  `CombinedError`). Show a text of the app's own with `retry`, as above, and take what you show
  from the error's fields: a `QueryError` (a first load, a part of `<Later>` that failed, `refetch`) has
  `errors`, each `{ message, path, extensions }` with the server's own message and `path` in
  field names, `operation`, and `networkError` when the request itself failed (no `errors`
  then). A mutation rejects with urql's `CombinedError`: `graphQLErrors[i].message` is the
  server's message, `networkError` the failed request. The boundary also catches errors that
  are not a query's (a bug in a component) and a part that never arrived (a plain `Error`):
  `error instanceof QueryError` tells them apart.
- Later failures (a refetch, a page after the first, new data after a mutation) never
  throw: the data stays, `refetch` rejects, a feed sets `error`: a `FeedError` (a
  `QueryError` with `during`, what the feed was doing), which `feed.retry()` does again.

### Partial data

`startQuery({ partial: true })` (`startPages(page, next, { partial: true })` for a feed's
pages) shows a result that came with data and errors instead of throwing: the failed fields
are `null` where the schema allows it. `errorsOf(query)` returns the errors of the result
that data came from, `{ message, path, extensions }[]`, with `path` in field names
(`['todos', 0, 'text']`), not the aliases in the document; empty when there are none. A
refresh with data and errors replaces both; one that fails without data keeps the data and
its errors.

```tsx
// src/Authors.tsx
import { errorsOf, startQuery } from './graphql';

export function Authors() {
  const query = startQuery({ partial: true });
  const todos = query.todos({ limit: 5 });
  const errors = errorsOf(query);
  return (
    <section>
      {errors.length > 0 && <p>Could not load {errors.map((error) => error.path?.join('.')).join(', ')}</p>}
      <ul>{todos.map((todo) => <li key={todo.id}>{todo.author.name}</li>)}</ul>
    </section>
  );
}
```

`errorsOf` takes what `startQuery()` or `startPages()` returned, like `refetch`
(TACTIQL1066). On a query started without `partial: true` it is an error (TACTIQL1100): such a
query never shows data that came with errors, so there are none to read.

---

Next: [Supported patterns](patterns.md) · [All guides](README.md)
