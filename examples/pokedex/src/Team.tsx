import { startQuery } from './graphql';
import { PokemonCard } from './PokemonCard';

/** The team is kept as ids in state; this query fetches them, whatever the grid shows. */
export function Team({ ids, onOpen, onToggle }: { ids: number[]; onOpen: (id: number) => void; onToggle: (id: number) => void }) {
  const team = startQuery().pokemon({ where: { id: { _in: ids } }, order_by: [{ id: 'asc' }] });
  return (
    <ul className="grid">
      {team.map((member) => (
        <PokemonCard key={member.id} pokemon={member} inTeam onOpen={onOpen} onToggleTeam={onToggle} />
      ))}
    </ul>
  );
}
