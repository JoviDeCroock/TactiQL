import { getApi } from '../../api';
import { allTodos, searchFor } from '../../queries';
import { Results } from './Results';

export const dynamic = 'force-dynamic';

/** Two definitions at once, and a list of union members passed to a client component as it is. */
export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q = 'a' } = await searchParams;
  const api = getApi();
  const [results, todos] = await Promise.all([api.fetch(searchFor, q), api.fetch(allTodos)]);
  return (
    <main>
      <p id="count">{results.length} of {todos.length}</p>
      <Results results={results} />
    </main>
  );
}
