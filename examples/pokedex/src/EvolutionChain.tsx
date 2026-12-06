import type { evolutionchain } from './graphql';

/** The species of a chain, in order. A species' id is the id of its default Pokémon. */
export function EvolutionChain({ chain, onOpen }: { chain: evolutionchain; onOpen: (id: number) => void }) {
  const species = chain.pokemonspecies({ order_by: [{ order: 'asc' }] });
  return (
    <ol className="evolution">
      {species.map((each) => (
        <li key={each.id}>
          <button onClick={() => onOpen(each.id)}>{each.name}</button>
        </li>
      ))}
    </ol>
  );
}
