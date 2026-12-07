import { CharacterDetails } from './CharacterDetails';
import { refetch } from './graphql';
import { character } from './queries';

/** The character in the URL, read from the live query in queries.ts: no Suspense, its own loading and error states. */
export function CharacterPage() {
  if (character.loading.value) return <p>Loading character…</p>;
  const error = character.error.value;
  if (error) {
    return (
      <p role="alert">
        Could not load the character: {error.message} <button onClick={() => void refetch(character).catch(() => {})}>Retry</button>
      </p>
    );
  }
  return <CharacterDetails character={character.data} />;
}
