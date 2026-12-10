// A GraphQL server that lives in the page, standing in for the app's real endpoint.
import { buildSchema, graphql } from 'graphql';
import sdl from '../schema.graphql?raw';

const schema = buildSchema(sdl);

interface BookRow { id: string; title: string; year: number | null; authorId: string }
interface AuthorRow { id: string; name: string }

/** A fresh database and a `fetch` that answers from it; `sent` lists each request's operation name. */
export function createServer() {
  const authors: AuthorRow[] = [{ id: 'a1', name: 'Ursula K. Le Guin' }, { id: 'a2', name: 'Octavia E. Butler' }];
  const books: BookRow[] = [
    { id: 'b1', title: 'A Wizard of Earthsea', year: 1968, authorId: 'a1' },
    { id: 'b2', title: 'The Dispossessed', year: 1974, authorId: 'a1' },
    { id: 'b3', title: 'Kindred', year: 1979, authorId: 'a2' },
  ];
  const author = (row: AuthorRow): object => ({
    __typename: 'Author',
    ...row,
    books: () => books.filter((each) => each.authorId === row.id).map(book),
  });
  const book = (row: BookRow): object => ({
    __typename: 'Book',
    ...row,
    author: () => author(authors.find((each) => each.id === row.authorId)!),
  });
  const rootValue = {
    books: () => books.map(book),
    book: ({ id }: { id: string }) => {
      const row = books.find((each) => each.id === id);
      return row ? book(row) : null;
    },
    authors: () => authors.map(author),
    addBook: ({ title, authorId }: { title: string; authorId: string }) => {
      const row = { id: `b${books.length + 1}`, title, year: null, authorId };
      books.push(row);
      return book(row);
    },
    renameBook: ({ id, title }: { id: string; title: string }) => {
      const row = books.find((each) => each.id === id)!;
      row.title = title;
      return book(row);
    },
  };
  const sent: string[] = [];
  const fetch = (async (_url: string, init: RequestInit) => {
    const { query, variables, operationName } = JSON.parse(String(init.body));
    sent.push(operationName ?? /(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? 'anonymous');
    const result = await graphql({ schema, source: query, rootValue, variableValues: variables });
    return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}
