import type { Character } from './graphql';

/** A fragment component: every list of characters that renders it fetches these fields. */
export function CharacterCard({ character }: { character: Character }) {
  return (
    <li>
      <a href={`#/character/${character.id}`}>
        <img src={character.image ?? ''} alt="" width={64} height={64} loading="lazy" />
        <b>{character.name}</b>
      </a>{' '}
      <small>
        {character.status} · {character.species}
      </small>
    </li>
  );
}
