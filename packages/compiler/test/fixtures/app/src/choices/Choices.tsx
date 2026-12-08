import { startMutation, startQuery, temporaryId, type Todo, type User } from '../graphql';

// Optimistic and inserted values written as conditions: each arm is checked alone.

function Line({ todo }: { todo: Todo }) {
  return <li>{todo.text} {todo.done ? 'done' : 'open'} {todo.author?.name ?? 'nobody'}</li>;
}

export function Choices({ todo, user, todos, bodies, quick }: { todo: Todo; user: User | null; todos: Todo[]; bodies: string[]; quick: boolean }) {
  const query = startQuery();
  const mutation = startMutation();
  const list = query.todos({ limit: 15 });
  const viewer = query.viewer;
  const input = { id: todo.id };
  return [
    viewer?.name,
    list.map((item) => <Line key={item.id} todo={item} />),
    // The whole value: two literals, or one and nothing.
    () => mutation.updateTodo({ input }, { optimistic: todo.done ? { id: todo.id, done: false } : { id: todo.id, done: true, text: `${todo.text}!` } }),
    () => mutation.updateTodo({ input }, { optimistic: quick ? { id: todo.id, done: true } : null }),
    () => mutation.updateTodo({ input }, { optimistic: quick && { id: todo.id, done: true } }),
    // A nested object: a literal or null, and the right of &&.
    () => mutation.updateTodo({ input }, { optimistic: { id: todo.id, author: user ? { id: user.id, name: user.name } : null } }),
    () => mutation.updateTodo({ input }, { optimistic: { id: todo.id, author: user && { id: user.id, name: user.name } } }),
    // A typed patch: the list as a condition, and the callback's literal as one.
    () => mutation.clearCompleted({ optimistic: quick ? todos.map((each) => ({ __typename: 'Todo' as const, id: each.id, done: true })) : [] }),
    () => mutation.clearCompleted({ optimistic: todos.map((each) => (each.done ? { __typename: 'Todo' as const, id: each.id, done: false } : null)) }),
    // An inserted value: two literals, query data or null nested, items as a condition.
    () => mutation.addTodo({ text: 'a' }, {
      insert: {
        into: query.todos({ limit: 15 }),
        value: quick
          ? { id: temporaryId(), text: 'a', done: false, author: null }
          : { id: temporaryId(), text: 'a', done: true, author: viewer ?? null },
      },
    }),
    () => mutation.addTodo({ text: 'b' }, {
      insert: {
        into: query.todos({ limit: 15 }),
        value: {
          id: temporaryId(),
          text: 'b',
          done: false,
          author: quick ? { id: 'u9', name: 'Ann' } : viewer,
          comments: quick ? bodies.map((body) => ({ id: temporaryId(), body, author: { id: 'u9', name: 'Ann' } })) : [],
        },
      },
    }),
  ];
}
