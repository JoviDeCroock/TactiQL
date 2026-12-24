# Subscriptions

Show events as they arrive, and put them into the lists on screen without a refetch.

## Connect to your server

Queries go over HTTP. Events usually need a WebSocket, so give your client urql's
`subscriptionExchange`. With `npm install graphql-ws`:

```ts fragment
// src/api.ts
import { createClient } from 'graphql-ws';
import { cacheExchange, fetchExchange, subscriptionExchange } from 'urql';
import { connect } from './graphql';

const socket = createClient({
  url: 'wss://example.com/graphql',
  // Only if your server needs a token: the headers of `fetchOptions` don't reach a WebSocket.
  connectionParams: () => ({ authorization: `Bearer ${localStorage.getItem('token') ?? ''}` }),
});

export const api = connect({
  url: '/graphql',
  // Queries and mutations still go over HTTP, with the token in a header.
  fetchOptions: () => ({ headers: { authorization: `Bearer ${localStorage.getItem('token') ?? ''}` } }),
  exchanges: [
    cacheExchange,
    fetchExchange,
    subscriptionExchange({
      forwardSubscription: (request) => ({
        subscribe: (sink) => ({ unsubscribe: socket.subscribe({ ...request, query: request.query ?? '' }, sink) }),
      }),
    }),
  ],
});
```

This `api` replaces the one in your entry point. Import it there and pass `api.client` to the `Provider`,
as in [Setup](setup.md#render-your-first-query).

## Subscribing

Call `startSubscription()` at the top of a component and call the field you want. This one works on the
[Todos schema](../../examples/todos/schema.graphql):

```tsx
// src/Feed.tsx
import { startSubscription } from './graphql';

export function Feed() {
  const subscription = startSubscription();
  // The latest event, undefined until the first one arrives.
  const latest = subscription.todoAdded();
  // Or collect events into a value. The function gets the value so far and the new event.
  const texts = subscription.todoAdded((all: string[] = [], todo) => [...all, todo.text]);
  return (
    <section>
      <p>Latest: {latest?.text ?? 'nothing yet'}</p>
      <ul>{texts?.map((text, index) => <li key={index}>{text}</li>)}</ul>
    </section>
  );
}
```

The fields you read from an event are the fields the subscription asks for.

- These calls follow the rules of hooks: call them at the top level, on every render.
- To stop listening for a while, pass `pause` as the last argument:
  `subscription.todoAdded({ pause: !live })`.
- When the arguments change, the value is `undefined` again until the first new event.
- Two calls of one field with the same arguments in a component or hook share one stream. Each keeps its
  own value and options.
- An error throws while rendering, so an error boundary catches it.

```tsx
// src/PausedFeed.tsx
import { startSubscription } from './graphql';

export function PausedFeed({ live }: { live: boolean }) {
  const latest = startSubscription().todoAdded({ pause: !live });
  return <p>{latest?.text}</p>;
}
```

### What an event updates

An event updates the object it carries in every query on screen, as a mutation's result does. It
never causes a request unless you ask for one with `refetch`.

Because nothing is asked, the event has to carry what other screens show. The subscription
therefore also selects the plain fields that your queries read of the same types. It cannot do that
for fields with arguments and lists of objects with keys. A screen that shows those keeps the old
value, and `tactiql print` lists them:

```text
a todoAdded event cannot bring what queries read of: User.avatar
```

Set `subscriptionResults: 'own'` in the [config](configuration.md#every-option) to select only what
the subscribing component reads. Do this when no other screen shows what the events change.

## A subscription's events in a list

Pass `insert` to put each event's object into a list, and `remove` to take objects out:

```graphql schema
# added to the Todos schema
extend type Subscription {
  commentAdded(todo: ID!): Comment!
  commentDeleted(todo: ID!): ID!
}
```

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

- `insert: { into, at }` names the list as [a mutation's insert](lists.md#insert-an-object)
  does. The event is the value, or the field of its payload that has the list's type.
- `remove: 'Comment'` treats each event as the id of a comment to remove.
- `remove: true` removes the object the event carries from every list on screen. To remove it from
  one feed, name the feed, as a mutation's [`remove`](lists.md#remove-an-object) does.

The subscription selects what the list's rows read, here the author's name. A new row shows at once
and stays until the list is next asked. A comment you posted yourself shows once, even though the
server also sends it as an event.

`tactiql print` says what each event does:

```text
$ tactiql print LiveComments_commentAddedSubscription
...
# each commentAdded event inserts into Todo.comments at its end: asked again: nothing (an event's row: it is at the end until the list is next asked)
```

### When the list needs a refetch

An event adds a row and nothing else. A `totalCount` or `pageInfo` next to the rows keeps its old
value, and TACTIQL1364 warns about it. Ask the list again on each event with `refetch`. `LiveLabels` uses
issues with labels, as GitHub has them:

```graphql schema
# added to the Todos schema
extend type Subscription {
  labelAdded(labelable: ID!): Label!
  labelRemoved(labelable: ID!): Label!
}

type Issue implements Node {
  id: ID!
  labels(first: Int): LabelConnection
}

type LabelConnection {
  nodes: [Label]
  totalCount: Int!
}
```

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
  subscription.todoAdded({ refetch: ['Todo'] });
  return <span>{todo.comments({ first: 50 }).length} comments</span>;
}
```

Use `refetch: ['Comment']` without `insert` in two other cases: when the rows read a field whose
argument comes from a prop or state (TACTIQL1361), or when the event has no object to insert
(TACTIQL1362).

## Details

**Growing lists.** `at: 'end'` does nothing in a list whose `first` is already full, since the
server's list would not have the row either. For a chat or a log, use
[a feed read from its end](pagination.md#a-list-read-from-its-end--previous-).

**Events during a mutation.** If an event and a mutation's answer disagree about a field, the event's
value stays on screen and the queries that show the object are asked once, also with
`refetch: false` on [the mutation](cache.md#choose-what-is-asked-again).

**Outside a component.** A subscription of [`connect(client)`](definitions.md#queries-outside-components)
takes the same options: `for await (const comment of api.subscription.commentAdded(args, options))`.
Leaving the loop ends the subscription. Rows already added stay until the list is next asked.

---

Next: [Client state](client-state.md) · [All guides](README.md)
