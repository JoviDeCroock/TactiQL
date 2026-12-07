import { startPages, type FilterCharacter } from './graphql';
import { CharacterCard } from './CharacterCard';

/**
 * Every character the filter matches, a page (20, the API's size) at a time. `info.next` is
 * `null` on the last page, which ends the feed; the list stays while a new filter loads.
 */
export function CharacterList({ filter }: { filter: FilterCharacter }) {
  const feed = startPages(
    (query, page = 1) => query.characters({ page, filter }),
    (characters) => characters?.info?.next,
    { keepPrevious: true },
  );
  const characters = feed.pages.flatMap((page) => page?.results ?? []);
  const count = feed.pages[0]?.info?.count ?? 0;
  return (
    <section>
      <p>{count} characters</p>
      <ul class="grid">{characters.map((character) => character && <CharacterCard key={character.id} character={character} />)}</ul>
      {feed.error && <p>Could not load more: {feed.error.message}</p>}
      {feed.hasMore && (
        <button disabled={feed.loading} onClick={() => feed.loadMore()}>
          {feed.loading ? 'Loading…' : feed.error ? 'Retry' : 'More'}
        </button>
      )}
    </section>
  );
}
