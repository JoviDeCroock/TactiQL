import { CharacterCard } from './CharacterCard';
import { startQuery } from './graphql';

export function LocationPage({ id }: { id: string }) {
  const location = startQuery().location({ id });
  if (!location) return <p>No location {id}.</p>;
  return (
    <article>
      <h2>{location.name}</h2>
      <p>
        {location.type} in {location.dimension}
      </p>
      <h3>Residents</h3>
      <ul class="grid">{location.residents.map((character) => character && <CharacterCard key={character.id} character={character} />)}</ul>
    </article>
  );
}
