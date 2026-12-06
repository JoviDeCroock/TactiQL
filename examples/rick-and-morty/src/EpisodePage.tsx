import { CharacterCard } from './CharacterCard';
import { startQuery } from './graphql';

export function EpisodePage({ id }: { id: string }) {
  const episode = startQuery().episode({ id });
  if (!episode) return <p>No episode {id}.</p>;
  return (
    <article>
      <h2>
        {episode.episode} {episode.name}
      </h2>
      <p>Aired {episode.air_date}</p>
      <ul class="grid">{episode.characters.map((character) => character && <CharacterCard key={character.id} character={character} />)}</ul>
    </article>
  );
}
