import { Suspense, useState } from 'react';
import { QueryBoundary } from './graphql';
import { AllTodos } from './AllTodos';
import { Header } from './Header';
import { LatestTodo } from './LatestTodo';
import { Search } from './Search';
import { Team } from './Team';
import { TodoList } from './TodoList';

export function App() {
  const [limit, setLimit] = useState(3);
  const [showComments, setShowComments] = useState(false);
  const [text, setText] = useState('a');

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
        <Suspense fallback={null}>
          <Header />
        </Suspense>
        <label>
          Show{' '}
          <input type="number" min={1} max={5} value={limit} onChange={(event) => setLimit(Number(event.target.value))} />
        </label>{' '}
        <label>
          <input type="checkbox" checked={showComments} onChange={(event) => setShowComments(event.target.checked)} />
          comments
        </label>
        <Suspense fallback={<p>Loading…</p>}>
          <TodoList limit={limit} showComments={showComments} />
        </Suspense>
        <LatestTodo />

        <h2>Search</h2>
        <input value={text} onChange={(event) => setText(event.target.value)} />
        <Suspense fallback={<p>Searching…</p>}>
          <Search text={text} />
        </Suspense>

        <h2>All todos</h2>
        <Suspense fallback={<p>Loading…</p>}>
          <AllTodos />
        </Suspense>

        <h2>Team</h2>
        <Suspense fallback={<p>Loading…</p>}>
          <Team />
        </Suspense>
      </main>
    </QueryBoundary>
  );
}
