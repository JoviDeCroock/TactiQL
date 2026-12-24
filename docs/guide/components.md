# Sharing data between components

Most components get data as a prop and read what they need. This page covers the other ways to hand
data around, and how a prop such as `size` or `showAuthor` reaches the query.

On this page:

- [Passing data through a callback](#passing-data-through-a-callback)
- [Data through context](#data-through-context), such as the signed-in user
- [Values every query can compute](#values-every-query-can-compute), such as a currency
- [Fragment arguments](#fragment-arguments): props that change what is fetched
- [Details](#details): limits of context, one object with two sets of arguments

If a child needs a todo, start with a prop typed `Todo`, as in [Reading data](queries.md#queries).

## Passing data through a callback

Some components take a function and decide themselves when to call it. Read the field inside the
callback and return the value to display. The query below includes `author { name }`.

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

Keep the types precise. If you return the whole todo through a callback typed `() => any`, the
compiler can't see which fields the child reads. It reports where the data loses its type
(TACTIQL1160).

## Data through context

Put query data in a context and read it anywhere below. The fields that readers use are added to the
provider's query.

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

`Greeting` reads `viewer.name`, so the provider's query fetches it:

```graphql
query ViewerProviderQuery {
  viewer {
    id
    name
  }
}
```

To make this work:

- Create the context at the top of a module, in a `const`, with a default that holds no schema data,
  such as `null`.
- Give the value its generated type, `createContext<User | null>(null)`. With `any` the compiler
  can't see what readers use (TACTIQL1160).
- Provide query data, an object literal that holds it, or the same object in `useMemo`. You can also
  provide a prop that holds schema data.

Read it with `useContext(Ctx)`, `use(Ctx)` or `<Ctx.Consumer>`, in React or Preact.

Every reader adds its fields to **every** provider of that context, whichever one is above it on
screen. If two providers feed very different screens, give them two contexts. `tactiql print` shows
which fields a reader added.

State is not followed into a context. Provide the query's data instead:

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

## Values every query can compute

A currency, a locale or a display density applies to the whole app. You don't have to pass it as a
prop through every component. A component that receives data can use these directly in a field
argument or a condition:

- a module-level `const`, such as `AVATAR.size`;
- the `.value` of a module-level [signal](libraries.md#preact-signals), such as `currency.value`;
- `useContext(Ctx)` of a context made in a module-level `const`;
- operators over these and literals.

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

The value becomes a variable of each query that includes the component. It is computed where the
query starts. When a signal or context changes, the query starts again with the new value.
`tactiql print` shows where each value comes from.

Prefer a prop for anything that isn't global. A few rules apply:

- **Export the value** when it lives in another module (TACTIQL1135).
- **Do not change it while rendering.** The compiler reports a write between the start of the query
  and the read (TACTIQL1004). Set a signal in an event handler or an effect.
- **Do not provide the context again** between the component that starts the query and the reader
  (TACTIQL1137). The query would see another value than the reader.
- **Do not mix it with a prop** in one expression. `n + CFG.size` is refused (TACTIQL1005): pass
  `CFG.size` in as a prop too, from the component that starts the query.
- **Context does not reach a definition.** `defineQuery()` runs outside components, so a component
  that reads a context this way can't take a definition's data (TACTIQL1138). Pass the value as the
  definition's argument and as a prop.

## Fragment arguments

A component's own props can decide what it fetches. A prop used in a field's arguments or as a
condition becomes an argument of its fragment, and whoever renders the component supplies the value.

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
  todos_40b2a072: todos(limit: 10) {
    id
    ...TodoItem_todo_0dd82ab3
  }
}

fragment TodoItem_todo_0dd82ab3 on Todo {
  author @include(if: $detailed) {
    id
    name
  }
  comments_6f3bf6b4: comments(first: 5) {
    id
  }
  id
  text
}
```

**A prop used in an argument** (`first: comments`) may have a literal default. The parent passes a
literal, a value the query can compute when it starts, or one of its own props. A value read from
the query's data is a compile error.

**An expression over props** works too: `size: n * 2`, `first: big ? 10 : 2`. Use props that hold
strings, numbers or booleans, with operators and conversions such as `Number(size)`. Calling your
own function or using a local variable is refused (TACTIQL1005).

**A prop used as a condition** (`showAuthor && ...`) becomes `@include`. When the condition can't be
decided as the query starts, such as `showAuthor={todo.status === 'OPEN'}`, the field is always
fetched.

A condition is also ignored on a prop that a library may set on your element: `selected` under
Material UI's `Tabs`, or any prop under Radix UI's `Slot` and `asChild`. The same goes for a prop
your own `cloneElement()` sets. Write the prop on the element to keep the condition:
`<Slot><TodoCard todo={todo} compact={false} /></Slot>`.

## Details

### Limits of context

| What you write | What to write instead |
| --- | --- |
| A `Map`, a `Set` or a record of schema objects as the value (TACTIQL1001) | Provide the list and look the item up in the reader |
| A field argument from the reader's own props or state (TACTIQL1005) | A constant, or [a value every query can compute](#values-every-query-can-compute) |
| Schema data more than three objects deep in the value (TACTIQL1001) | A flatter value |
| `<Ctx.Consumer>` with a function the compiler can't find, such as a prop (TACTIQL1139) | The function written in place, or `useContext(Ctx)` |

A value that is one type of a union, as in
`result.__typename === 'User' && <Person value={result}>`, gets the readers' fields under
`... on User`. A reader may provide the context again with more in it:
`<Ctx value={{ ...ctx, extra }}>`.

**A feed in a context.** You can provide what `startPages()` returned, alone or as a member of an
object. What readers read of `feed.pages` joins the feed's query, and they can call
`feed.loadMore()` and `refetch(feed)`. Type the context with `Pages` from the generated module.

### One object, two values

Two components can ask for the same field of the same object with different arguments:

```tsx fragment
<Chip user={viewer} size={24} />
<Card user={viewer} size={96} />
```

TactiQL fetches both under different names, and each component reads its own. You'll see a hidden
`$tactiql` prop in the compiled code that carries the names.

This works when every component on the way is one of your own, rendered by name in JSX, and reads
the field in its own body. In other cases you get TACTIQL2005. Common causes are:

- a component that is called as a function, or created with `createElement`;
- the read happening in a helper function that gets the value;
- a component that hands on its whole props object (`Object.keys(props)`);
- a list named in a mutation's [`insert`](lists.md#remove-and-insert), or a feed's pages;
- two components that read one definition's data with different values.

To fix it, read the field in the parent and pass the value, or give one of the components its own
query. `tactiql explain TACTIQL2005` prints the change for each cause.

### Native fragment arguments

By default each set of values gets a fragment of its own, such as `TodoItem_todo_0dd82ab3` above.
The result is plain GraphQL that any server accepts.

Set `fragmentArguments: 'native'` in the config if your server supports the proposed [fragment
arguments](https://github.com/graphql/graphql-spec/pull/1081) syntax, such as graphql-js 17 with
`experimentalFragmentArguments`. The [persisted manifest](persisted.md) then holds
`...TodoItem_todo(comments: 5, showAuthor: $detailed)`. The client still sends the plain document,
or only the id when documents are stripped, because urql can't parse the new syntax yet.

### Reading a signal without subscribing

A signal's `.peek()` works too. In a component that receives data it is computed as `.value` is. In
the component that starts the query it does not subscribe, so setting the signal starts nothing
until something else renders the component.

---

Next: [Supported patterns](patterns.md) · [All guides](README.md)
