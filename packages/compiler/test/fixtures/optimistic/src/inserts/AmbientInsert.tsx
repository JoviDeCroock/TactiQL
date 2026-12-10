import { startMutation, startQuery, temporaryId, type User } from '../graphql';

// The items read the author's avatar at a size every query computes (a module const): what an inserted author lacks is named as written.
const AVATAR = Math.round(globalThis.devicePixelRatio ?? 1) * 32;

function Owner({ user }: { user: User }) {
  return <img src={user.avatar({ size: AVATAR }) ?? ''} alt={user.name} />;
}

export function AmbientInsert({ me }: { me: User }) {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ limit: 7 });
  return [
    todos.map((todo) => todo.author && <Owner user={todo.author} />),
    () => mutation.addTodo({ text: 'x' }, { insert: { into: query.todos({ limit: 7 }), value: { id: temporaryId(), text: 'x', done: false, commentCount: 0, author: me } } }),
  ];
}
