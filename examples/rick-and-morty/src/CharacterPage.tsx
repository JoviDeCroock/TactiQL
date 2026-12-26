import { CharacterDetails } from './CharacterDetails';
import { refetch } from './graphql';
import { character } from './queries';

/** The character in the URL, read from the live query in queries.ts: no Suspense, its own loading and error states. */
export function CharacterPage() {
  const error = character.error.value;
  // The data first: a refresh that runs or failed leaves the character on screen.
  if (character.data.value !== undefined) return <CharacterDetails character={character.data} />;
  if (error && !character.loading.value) {
    return (
      <p role="alert">
        Could not load the character: {error.message} <button onClick={() => void refetch(character).catch(() => {})}>Retry</button>
      </p>
    );
  }
  return <p>Loading character…</p>;
}
