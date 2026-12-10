import { gql, useQuery } from 'urql';

// Stays on urql.
const AuthorsQuery = gql`
  query Authors {
    authors {
      id
      name
      books {
        id
      }
    }
  }
`;

interface AuthorsData {
  authors: { id: string; name: string; books: { id: string }[] }[];
}

export function AuthorList() {
  const [{ data, fetching, error }] = useQuery<AuthorsData>({ query: AuthorsQuery });
  if (fetching && !data) return <p>Loading authors…</p>;
  if (error) return <p role="alert">{error.message}</p>;
  return (
    <section>
      <h2>Authors</h2>
      <ul>
        {data!.authors.map((author) => (
          <li key={author.id}>
            {author.name}: {author.books.length} books
          </li>
        ))}
      </ul>
    </section>
  );
}
