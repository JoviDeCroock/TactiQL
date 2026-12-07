import { effect, type ReadonlySignal } from '@preact/signals';
import { refetch, type Todo, type User } from './graphql';
import { todo, list, viewer } from './queries';

function Author({ user }: { user: User }) {
  return <span>{user.name}</span>;
}

// A signal of the data as a prop: what is read of its value.
function Comments({ data }: { data: ReadonlySignal<Todo | undefined> }) {
  return <ul>{data.value?.comments({ first: 3 }).map((comment) => <li>{comment.body}</li>)}</ul>;
}

function useDone() {
  return todo.data.value?.done ?? false;
}

export function Detail() {
  const done = useDone();
  const { data, loading } = todo;
  if (loading.value) return <p>Loading</p>;
  const current = data.value;
  return (
    <section>
      <h1>{current?.tags.join(', ')} {done ? 'done' : 'open'}</h1>
      {current?.author ? <Author user={current.author} /> : null}
      <Comments data={todo.data} />
      <button onClick={() => void refetch(todo)}>Reload</button>
    </section>
  );
}

export function List() {
  // Read first in a handler: the fragment is still List's.
  return <ul onClick={() => void refetch(list)}>{list.data.value?.map((item) => <li>{item.text}</li>)}</ul>;
}

export function Me() {
  return <p>{viewer.data.peek()?.name}</p>;
}

effect(() => {
  console.log(todo.data.value?.note());
});
