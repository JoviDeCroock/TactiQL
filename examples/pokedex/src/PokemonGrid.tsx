import { PokemonCard } from './PokemonCard';
import { PAGE, usePokedex } from './usePokedex';

interface Props {
  search: string;
  type: string;
  team: number[];
  onOpen: (id: number) => void;
  onToggleTeam: (id: number) => void;
}

/** The grid, loaded page by page as its end scrolls into view (or More is clicked). */
export function PokemonGrid({ search, type, team, onOpen, onToggleTeam }: Props) {
  const feed = usePokedex(search, type);
  // Observed again after every render: while the end stays in view, the next page loads. Not after
  // an error: the end is still in view then, and would ask again and again. Retry asks once.
  const loadWhenSeen = (end: HTMLButtonElement | null) => {
    if (!end || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => entry?.isIntersecting && feed.loadMore());
    observer.observe(end);
    return () => observer.disconnect();
  };

  const pokemon = feed.pages.flatMap((page) => page.slice(0, PAGE));
  if (pokemon.length === 0) return <p>No Pokémon match.</p>;
  return (
    <>
      <ul className="grid">
        {pokemon.map((each) => (
          <PokemonCard key={each.id} pokemon={each} inTeam={team.includes(each.id)} onOpen={onOpen} onToggleTeam={onToggleTeam} />
        ))}
      </ul>
      {feed.error && <p>Could not load more: {feed.error.message}</p>}
      {feed.hasMore && (
        <button ref={feed.error ? undefined : loadWhenSeen} disabled={feed.loading} onClick={() => (feed.error ? feed.retry() : feed.loadMore())}>
          {feed.loading ? 'Loading…' : feed.error ? 'Retry' : 'More'}
        </button>
      )}
    </>
  );
}
