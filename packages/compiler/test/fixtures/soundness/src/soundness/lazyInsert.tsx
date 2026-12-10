import { lazy } from 'react';
import { startMutation, startQuery, temporaryId } from '../graphql';

// An insert into a list a lazily loaded component renders: checked against what it reads (text), as for one imported.
const Details = lazy(() => import('./lazyDetails'));
export function LazyList() {
  const query = startQuery();
  const mutation = startMutation();
  const add = () => mutation.addTodo({ text: 'new' }, { insert: { into: query.todos({ limit: 30 }), value: { id: temporaryId(), done: false } } });
  return (
    <div>
      {query.todos({ limit: 30 }).map((todo) => <Details key={todo.id} todo={todo} />)}
      <button onClick={add}>add</button>
    </div>
  );
}
