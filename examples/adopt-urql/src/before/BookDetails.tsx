import { gql, useMutation, useQuery } from 'urql';

// The same screen before it moved: urql's useQuery with a gql document. Go back by importing
// this one in App.tsx again; nothing else changed.
const BookQuery = gql`
  query Book($id: ID!) {
    book(id: $id) {
      id
      title
      year
      author {
        id
        name
        books {
          id
        }
      }
    }
  }
`;

const RenameBookMutation = gql`
  mutation RenameBook($id: ID!, $title: String!) {
    renameBook(id: $id, title: $title) {
      id
      title
    }
  }
`;

interface BookData {
  book: { id: string; title: string; year: number | null; author: { id: string; name: string; books: { id: string }[] } } | null;
}

export function BookDetails({ id }: { id: string }) {
  const [{ data, fetching, error }] = useQuery<BookData>({ query: BookQuery, variables: { id } });
  const [, renameBook] = useMutation(RenameBookMutation);
  if (fetching && !data) return <p>Loading book…</p>;
  if (error) return <p role="alert">{error.message}</p>;
  const book = data?.book;
  if (!book) return <p>Not found</p>;
  return (
    <article>
      <h2>{book.title}</h2>
      <p>
        {book.year ?? 'Year unknown'}, by {book.author.name} ({book.author.books.length} books)
      </p>
      <button type="button" onClick={() => void renameBook({ id, title: `${book.title} (revised)` })}>
        Rename
      </button>
    </article>
  );
}
