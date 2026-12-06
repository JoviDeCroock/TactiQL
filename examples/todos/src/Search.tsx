import { startQuery } from './graphql';

export function Search({ text }: { text: string }) {
  // The results stay on screen while the next search loads.
  const query = startQuery({ keepPrevious: true });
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
