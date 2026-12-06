import type { pokemonstat } from './graphql';

export function StatBar({ stat }: { stat: pokemonstat }) {
  return (
    <tr>
      <th>{stat.stat?.name}</th>
      <td>{stat.base_stat}</td>
      <td>
        <meter min={0} max={255} value={stat.base_stat} />
      </td>
    </tr>
  );
}
