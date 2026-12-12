import { startMutation, startPages, startQuery, temporaryId, type Todo, type User } from '../graphql';

// One field read with two sizes on one object: the later site reads under keys of its own,
// which the compiler passes it in $tactiql. Rendered with the runtime (runtime/test/react-keys.test.ts).

export function Face({ user, size }: { user: User; size: number }) {
  return <i>{size}:{user.avatar({ size })}</i>;
}

function Badge({ user, size }: { user: User; size: number }) {
  return <b>{size}:{user.avatar({ size })}</b>;
}

/** The same component twice on the viewer, two sizes. */
export function Header() {
  const viewer = startQuery().viewer;
  return viewer && <header>{viewer.name}<Face user={viewer} size={96} /><Face user={viewer} size={24} /></header>;
}

/** Two unrelated components on the viewer, two sizes. */
export function Mixed() {
  const viewer = startQuery().viewer;
  return viewer && <p><Face user={viewer} size={24} /><Badge user={viewer} size={48} /></p>;
}

function Row({ todo }: { todo: Todo }) {
  const mutation = startMutation();
  const rename = () => mutation.updateTodo({ input: { id: todo.id, text: 'renamed' } }, { optimistic: { id: todo.id, text: 'renamed' } });
  const remove = () => mutation.deleteTodo({ id: todo.id }, { remove: todo });
  return (
    <li>
      {todo.text}
      {todo.author && <><Face user={todo.author} size={16} /><Face user={todo.author} size={64} /></>}
      <button id={`rename-${todo.id}`} onClick={rename}>rename</button>
      <button id={`remove-${todo.id}`} onClick={remove}>remove</button>
    </li>
  );
}

/** A list whose rows show their author's face twice, with edits, inserts and a typed patch. */
export function Rows() {
  const viewer = startQuery().viewer;
  const mutation = startMutation();
  if (!viewer) return null;
  const add = () =>
    mutation.addTodo({ text: 'added' }, {
      insert: { into: viewer.todos, value: { id: temporaryId(), text: 'added', done: false, comments: [], author: { id: 'u7', name: 'new', avatar: 'pic', todos: [] } } },
    });
  const clear = () => mutation.clearCompleted({ optimistic: viewer.todos.map((todo) => ({ __typename: 'Todo' as const, id: todo.id, text: `cleared ${todo.id}` })) });
  return (
    <section>
      <ul>{viewer.todos.map((todo) => <Row key={todo.id} todo={todo} />)}</ul>
      <button id="add" onClick={add}>add</button>
      <button id="clear" onClick={clear}>clear</button>
    </section>
  );
}

/** A feed whose items show their author's face twice. */
export function Paged() {
  const query = startQuery();
  const feed = startPages(query, (query, after: string | null = null) => query.todoPages({ first: 1, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));
  return (
    <ol>
      {feed.pages.flatMap((page) => page.edges).map((edge) => edge.node.author && <li key={edge.cursor}><Face user={edge.node.author} size={8} /><Face user={edge.node.author} size={80} /></li>)}
      {feed.hasMore && <button id="more" onClick={() => feed.loadMore()}>more</button>}
    </ol>
  );
}
