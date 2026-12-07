import type { Character } from './graphql';
import { preloadCharacter } from './queries';

/** A fragment component: every list of characters that renders it fetches these fields. Hovering starts loading the character's page. */
export function CharacterCard({ character }: { character: Character }) {
  return (
    <li>
      <a href={`#/character/${character.id}`} onMouseEnter={() => character.id && preloadCharacter(character.id)}>
        <img src={character.image ?? ''} alt="" width={64} height={64} loading="lazy" />
        <b>{character.name}</b>
      </a>{' '}
      <small>
        {character.status} · {character.species}
      </small>
    </li>
  );
}
