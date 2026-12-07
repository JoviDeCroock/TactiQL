import { getApi } from '../../api';
import type { Todo } from '../../graphql';
import { promised } from '../../queries';
import { Suspense } from '../../react';
import { Reader } from './Reader';

/** An async server child awaits the promise it is handed. */
async function Later({ todo }: { todo: Promise<Todo | null> }) {
  const value = await todo;
  return <i>{value?.tags.length}</i>;
}

/** `.then()` with a callback written there. */
async function Then({ todo }: { todo: Promise<Todo | null> }) {
  return <b>{await todo.then((value) => (value?.done ? 'done' : 'open'))}</b>;
}

/** Started, not awaited: the children wait for it under Suspense. */
export default function PromisePage() {
  const todo = getApi().fetch(promised);
  return (
    <Suspense fallback={<p>Loading</p>}>
      <Reader todo={todo} />
      <Later todo={todo} />
      <Then todo={todo} />
    </Suspense>
  );
}
