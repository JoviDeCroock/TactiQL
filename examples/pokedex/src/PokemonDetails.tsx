import { EvolutionChain } from './EvolutionChain';
import { startQuery } from './graphql';
import { StatBar } from './StatBar';
import { TypeBadge } from './TypeBadge';

/** One Pokémon by id: its own query, so the grid does not fetch stats for every card. */
export function PokemonDetails({ id, onOpen }: { id: number; onOpen: (id: number) => void }) {
  const pokemon = startQuery().pokemon({ where: { id: { _eq: id } }, limit: 1 })[0];
  if (!pokemon) return <p>No Pokémon #{id}.</p>;
  const artwork = pokemon.pokemonsprites({ limit: 1 })[0]?.sprites({ path: 'other.official-artwork.front_default' });
  const chain = pokemon.pokemonspecy?.evolutionchain;
  return (
    <article>
      <h2>
        #{pokemon.id} {pokemon.name}
      </h2>
      {typeof artwork === 'string' && <img src={artwork} alt="" width={200} height={200} />}
      <p>
        {pokemon.pokemontypes({ order_by: [{ slot: 'asc' }] }).map((slot) => (
          <TypeBadge key={slot.slot} type={slot.type} />
        ))}{' '}
        {(pokemon.height ?? 0) / 10} m, {(pokemon.weight ?? 0) / 10} kg
      </p>
      <table>
        <tbody>
          {pokemon.pokemonstats().map((stat) => (
            <StatBar key={stat.id} stat={stat} />
          ))}
        </tbody>
      </table>
      <p>
        Abilities:{' '}
        {pokemon
          .pokemonabilities()
          .map((ability) => `${ability.ability?.name}${ability.is_hidden ? ' (hidden)' : ''}`)
          .join(', ')}
      </p>
      {chain && <EvolutionChain chain={chain} onOpen={onOpen} />}
    </article>
  );
}
