import { startQuery } from './graphql';

/** The types, each with how many Pokémon have it: an aggregate over a relation. */
export function TypeFilter({ selected, onPick }: { selected: string; onPick: (type: string) => void }) {
  const types = startQuery().type({ where: { id: { _lt: 10000 } }, order_by: [{ id: 'asc' }] });
  return (
    <select value={selected} onChange={(event) => onPick(event.target.value)}>
      <option value="">Any type</option>
      {types.map((type) => (
        <option key={type.id} value={type.name}>
          {type.name} ({type.pokemontypes_aggregate({ where: { pokemon: { is_default: { _eq: true } } } }).aggregate?.count()})
        </option>
      ))}
    </select>
  );
}
