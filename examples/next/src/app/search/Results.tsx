'use client';
import type { SearchResult } from '../../graphql';

/** A client component given a list of union members: what it reads of each type is in the server's query. */
export function Results({ results }: { results: readonly SearchResult[] }) {
  return (
    <ul id="results">
      {results.map((result) =>
        result.__typename === 'Todo' ? <li key={result.id}>{result.text} ({result.status})</li> : <li key={result.id}>{result.name}</li>,
      )}
    </ul>
  );
}
