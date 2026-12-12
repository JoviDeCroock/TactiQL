import { Suspense, useState, type ComponentType } from 'react';
import { AuthorList } from './AuthorList';
import { BookDetails } from './BookDetails';
import { BookList } from './BookList';
import { QueryRoot } from './QueryRoot';

/**
 * Two screens on urql's useQuery and one on TactiQL, under the app's one Provider. `details`
 * is the screen that moved: BookDetails (TactiQL) by default; the test passes the urql version
 * it replaced (`before/BookDetails.tsx`) to show both behave the same.
 */
export function App({ details: Details = BookDetails }: { details?: ComponentType<{ id: string }> }) {
  const [bookId, setBookId] = useState<string | null>(null);
  return (
    <main>
      <Suspense fallback={<p>Loading…</p>}>
        <BookList onPick={setBookId} />
        <AuthorList />
      </Suspense>
      {bookId && (
        <QueryRoot>
          <Details id={bookId} />
        </QueryRoot>
      )}
    </main>
  );
}
