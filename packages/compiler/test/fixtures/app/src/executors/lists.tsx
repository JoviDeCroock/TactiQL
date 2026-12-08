import { startMutation, startPages, startQuery, startSubscription, temporaryId, useAction, type Todo, type User } from '../graphql';

// A payload wrapper is the path to the keyed objects inside it.
export function Wrapper(props: { id: string }) {
  const mutation = startMutation();
  return () => mutation.saveTodo({ input: { id: props.id } }, { optimistic: { todo: { id: props.id, done: true } } });
}

// Nothing read from the payload: its keyed objects are selected for the cache anyway.
export function Plain(props: { id: string }) {
  const mutation = startMutation();
  return () => mutation.saveTodo({ input: { id: props.id, text: 'a' } });
}

// A mutation that returns a scalar names the objects it changes; remove hides them from lists.
export function Remove(props: { todo: Todo; id: string }) {
  const mutation = startMutation();
  const archive = () => mutation.deleteTodo({ id: props.id }, { optimistic: { __typename: 'Todo', id: props.id, done: true }, refetch: ['Todo'] });
  const drop = () => mutation.deleteTodo({ id: props.todo.id }, { remove: props.todo });
  const quiet = () => mutation.deleteTodo({ id: props.id }, { remove: [{ __typename: 'Todo', id: props.id }], refetch: false });
  return [archive, drop, quiet];
}

// insert names the list where it is read: a root field, a field of a keyed object, a feed.
export function Insert() {
  const query = startQuery();
  const mutation = startMutation();
  const viewer = query.viewer;
  const feed = startPages(
    (root, after: string | null = null) => root.todoPages({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
  );
  const add = (text: string) =>
    mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10, status: 'OPEN' }), value: { id: temporaryId(), text, done: false, author: viewer } } });
  const own = (text: string) =>
    viewer && mutation.addTodo({ text }, { insert: { into: viewer.todos, value: { id: temporaryId(), text, author: null, comments: [] }, at: 'end' } });
  const paged = (text: string) => mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text, done: false } } });
  return [viewer?.name, add, own, paged];
}

// A list read with arguments known when the code runs: the same read, so the same response key.
export function InsertShown({ limit }: { limit: number }) {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ limit });
  const add = (text: string) => mutation.addTodo({ text }, { insert: { into: query.todos({ limit }), value: { id: temporaryId(), text, done: false, author: null, comments: [], note: null } } });
  return [todos.length, add];
}

// A list a fragment reads with arguments known when the code runs: each query that spreads the
// fragment names its variables its own way.
export function InsertFragment({ user, first }: { user: User; first: number }) {
  const mutation = startMutation();
  const pages = user.todoPages({ first });
  const add = (text: string) =>
    mutation.addTodo({ text }, { insert: { into: user.todoPages({ first }), value: { id: temporaryId(), text, done: false } } });
  return [pages.edges.length, add];
}

export function InsertFragmentHost({ first }: { first: number }) {
  const query = startQuery();
  return query.viewer && <InsertFragment user={query.viewer} first={first} />;
}

// A nested object written in insert has the field's type: the compiler writes its __typename in.
export function InsertNested() {
  const query = startQuery();
  const mutation = startMutation();
  return () =>
    mutation.addTodo({ text: 'a' }, { insert: { into: query.todos(), value: { id: temporaryId(), text: 'a', done: false, author: { id: 'u2', name: 'Bea', avatar: null }, comments: [], note: null } } });
}

// useAction tracks a mutation with every option: the call inside it compiles as any other.
export function InsertAction({ limit }: { limit: number }) {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ limit });
  const [add, adding] = useAction(async (text: string) =>
    (await mutation.addTodo({ text }, { insert: { into: query.todos({ limit }), value: { id: temporaryId(), text, done: false, author: null, comments: [], note: null } }, refetch: false })).id);
  const [drop] = useAction((id: string) => mutation.deleteTodo({ id }, { remove: { __typename: 'Todo', id }, refetch: ['User'] }));
  return [todos.length, add, adding, drop];
}

// Events patch what is on screen too: the keyed objects in them select what other queries read.
export function Events() {
  const subscription = startSubscription();
  return subscription.todoAdded({}, { refetch: ['User'] })?.id;
}
