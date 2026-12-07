import type { ReadonlySignal } from '@preact/signals';
import { EpisodeRow } from './EpisodeRow';
import type { Character } from './graphql';
import { LocationLink } from './LocationLink';

/**
 * A character's page, from the signal of its data: what it reads is in the operation of the
 * live query it is given (`character.data`). A test gives it `signal(mock<Character>(...))`.
 */
export function CharacterDetails({ character }: { character: ReadonlySignal<Character | null | undefined> }) {
  const current = character.value;
  if (!current) return <p>No such character.</p>;
  return (
    <article>
      <h2>{current.name}</h2>
      <img src={current.image ?? ''} alt="" width={150} height={150} />
      <p>
        {current.status} {current.species}
        {current.type ? ` (${current.type})` : ''}, {current.gender}
      </p>
      <p>
        From <LocationLink location={current.origin} />, last seen on <LocationLink location={current.location} />.
      </p>
      <h3>Episodes</h3>
      <ul>{current.episode.map((episode) => episode && <EpisodeRow key={episode.id} episode={episode} />)}</ul>
    </article>
  );
}
