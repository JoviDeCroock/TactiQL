import { startQuery } from './graphql';

export function Search({ text }: { text: string }) {
  const query = startQuery();
  const results = query.search({ text });

  return (
    <ul>
      {results.map((result) => (
        // Narrowing on __typename is what turns into `... on Todo` / `... on User`.
        <li key={result.id}>{result.__typename === 'Todo' ? `Todo: ${result.text}` : `User: ${result.name}`}</li>
      ))}
    </ul>
  );
}
