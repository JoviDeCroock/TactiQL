import type { pokemon } from './graphql';
import { TypeBadge } from './TypeBadge';

interface Props {
  pokemon: pokemon;
  inTeam: boolean;
  onOpen: (id: number) => void;
  onToggleTeam: (id: number) => void;
}

/** A card of the grid: its fragment, and the fragment of each type badge, are spread on every Pokémon of the list. */
export function PokemonCard({ pokemon, inTeam, onOpen, onToggleTeam }: Props) {
  const sprite = pokemon.pokemonsprites({ limit: 1 })[0]?.sprites({ path: 'front_default' });
  return (
    <li className="card">
      <button className="open" onClick={() => onOpen(pokemon.id)}>
        {typeof sprite === 'string' && <img src={sprite} alt="" width={96} height={96} loading="lazy" />}
        <small>#{pokemon.id}</small> {pokemon.name}
      </button>
      {pokemon.pokemontypes({ order_by: [{ slot: 'asc' }] }).map((slot) => (
        <TypeBadge key={slot.slot} type={slot.type} />
      ))}
      <button onClick={() => onToggleTeam(pokemon.id)}>{inTeam ? 'Remove' : 'Add to team'}</button>
    </li>
  );
}
