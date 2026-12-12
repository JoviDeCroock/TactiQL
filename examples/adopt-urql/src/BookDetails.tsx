import { startMutation, startQuery } from './graphql';

// The screen that moved to TactiQL: no document, no result type, no loading or error branch
// (QueryRoot has them). The compiler writes the query from what it reads.
export function BookDetails({ id }: { id: string }) {
  const query = startQuery();
  const mutation = startMutation();
  const book = query.book({ id });
  if (!book) return <p>Not found</p>;
  return (
    <article>
      <h2>{book.title}</h2>
      <p>
        {book.year ?? 'Year unknown'}, by {book.author.name} ({book.author.books.length} books)
      </p>
      <button type="button" onClick={() => void mutation.renameBook({ id, title: `${book.title} (revised)` })}>
        Rename
      </button>
    </article>
  );
}
