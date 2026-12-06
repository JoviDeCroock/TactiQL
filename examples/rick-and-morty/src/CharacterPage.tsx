import { EpisodeRow } from './EpisodeRow';
import { startQuery } from './graphql';
import { LocationLink } from './LocationLink';

export function CharacterPage({ id }: { id: string }) {
  const character = startQuery().character({ id });
  if (!character) return <p>No character {id}.</p>;
  return (
    <article>
      <h2>{character.name}</h2>
      <img src={character.image ?? ''} alt="" width={150} height={150} />
      <p>
        {character.status} {character.species}
        {character.type ? ` (${character.type})` : ''}, {character.gender}
      </p>
      <p>
        From <LocationLink location={character.origin} />, last seen on <LocationLink location={character.location} />.
      </p>
      <h3>Episodes</h3>
      <ul>{character.episode.map((episode) => episode && <EpisodeRow key={episode.id} episode={episode} />)}</ul>
    </article>
  );
}
