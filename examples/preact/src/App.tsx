import { Suspense } from 'preact/compat';
import { useState } from 'preact/hooks';
import { QueryBoundary } from './graphql';
import { AddTodo } from './AddTodo';
import { AllTodos } from './AllTodos';
import { LatestTodo } from './LatestTodo';
import { TodoList } from './TodoList';
import { Avatar, Greeting } from './Viewer';

export function App() {
  const [limit, setLimit] = useState(3);
  const [detailed, setDetailed] = useState(false);

  return (
    <QueryBoundary
      pending={<p>Loading…</p>}
      fallback={(error, retry) => (
        <p role="alert">
          Could not load: {error.message} <button onClick={retry}>Retry</button>
        </p>
      )}
    >
      <main>
        <h1>Todos</h1>
        <Suspense fallback={<p>Loading…</p>}>
          <header>
            <Avatar /> <Greeting />
          </header>
        </Suspense>
        <label>
          Show <input type="number" min={1} max={8} value={limit} onInput={(event) => setLimit(Number(event.currentTarget.value))} />
        </label>{' '}
        <label>
          <input type="checkbox" checked={detailed} onChange={(event) => setDetailed(event.currentTarget.checked)} />
          details
        </label>
        <Suspense fallback={<p>Loading…</p>}>
          <TodoList limit={limit} detailed={detailed} />
        </Suspense>
        <AddTodo />
        <LatestTodo />
        <h2>All todos</h2>
        <Suspense fallback={<p>Loading…</p>}>
          <AllTodos />
        </Suspense>
      </main>
    </QueryBoundary>
  );
}
