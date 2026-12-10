import { useState } from 'react';
import { gql, useMutation, useQuery } from 'urql';

// Stays on urql: a document written by hand, its result typed by hand.
const BooksQuery = gql`
  query Books {
    books {
      id
      title
      year
      author {
        id
        name
      }
    }
  }
`;

const AddBookMutation = gql`
  mutation AddBook($title: String!, $authorId: ID!) {
    addBook(title: $title, authorId: $authorId) {
      id
      title
      year
      author {
        id
      }
    }
  }
`;

interface BooksData {
  books: { id: string; title: string; year: number | null; author: { id: string; name: string } }[];
}

export function BookList({ onPick }: { onPick: (id: string) => void }) {
  const [{ data, fetching, error }] = useQuery<BooksData>({ query: BooksQuery });
  const [, addBook] = useMutation(AddBookMutation);
  const [title, setTitle] = useState('');
  if (fetching && !data) return <p>Loading books…</p>;
  if (error) return <p role="alert">{error.message}</p>;
  return (
    <section>
      <h2>Books</h2>
      <ul>
        {data!.books.map((book) => (
          <li key={book.id}>
            <button type="button" onClick={() => onPick(book.id)}>
              {book.title}
            </button>{' '}
            by {book.author.name}
          </li>
        ))}
      </ul>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void addBook({ title, authorId: 'a1' }).then(() => setTitle(''));
        }}
      >
        <input aria-label="Title" value={title} onChange={(event) => setTitle(event.target.value)} />
        <button type="submit">Add a book by Le Guin</button>
      </form>
    </section>
  );
}
