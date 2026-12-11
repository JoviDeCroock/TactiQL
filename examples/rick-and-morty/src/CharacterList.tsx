import { useEffect, useRef } from 'preact/hooks';
import { CharacterCard } from './CharacterCard';
import { characters } from './queries';

/**
 * The characters the filter matches, from the live feed in queries.ts. Reaching the end of the
 * list loads the next page (as More does); a failed page says so, and Retry asks for it again.
 */
export function CharacterList() {
  const pages = characters.pages.value;
  const list = pages.flatMap((page) => page?.results ?? []);
  const count = pages[0]?.info?.count ?? 0;
  const error = characters.error.value;
  // The end of the list, once there is one: reaching it loads the next page.
  const end = useRef<HTMLDivElement>(null);
  const shown = pages.length > 0;
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined' || !end.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting) && characters.hasMore.peek()) void characters.loadMore();
    });
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [shown]);
  if (!pages.length && error) {
    return (
      <p>
        Could not load characters: {error.message} <button onClick={() => void characters.retry()}>Retry</button>
      </p>
    );
  }
  if (!pages.length) return <p>Loading characters…</p>;
  return (
    <section>
      <p>{count} characters</p>
      <ul class="grid">{list.map((character) => character && <CharacterCard key={character.id} character={character} />)}</ul>
      {error && <p>Could not load more: {error.message}</p>}
      {characters.hasMore.value && (
        <button disabled={characters.loading.value} onClick={() => void (error ? characters.retry() : characters.loadMore())}>
          {characters.loading.value ? 'Loading…' : error ? 'Retry' : 'More'}
        </button>
      )}
      <div ref={end} />
    </section>
  );
}
