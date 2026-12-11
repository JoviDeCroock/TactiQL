import { computed, effect, signal } from '@preact/signals';
import { client } from './client';
import { connect, defineQuery, definePages, type FilterCharacter } from './graphql';
import { filters, route } from './state';

const api = connect(client);

/**
 * Every character a filter matches, a page (20, the API's size) at a time, by page number.
 * `info.next` is `null` on the last page, which ends the feed. What every reader of its pages
 * reads, in any module, is in its operation.
 */
export const characterList = definePages(
  (query, page = 1, filter: FilterCharacter = {}) => query.characters({ page, filter }),
  (characters) => characters?.info?.next,
);

/** The filter the inputs set, as one `FilterCharacter`: the `$filter` variable. */
export const characterFilter = computed<FilterCharacter>(() => ({ name: filters.name.value, status: filters.status.value, species: filters.species.value }));

/**
 * The list on screen, as signals: `characters.pages.value`, `.hasMore`, `.loading`, `.error`.
 * A new filter starts it over from page one; the previous list stays meanwhile (`keepPrevious`).
 * It runs only while a component reads it.
 */
export const characters = api.live(characterList, characterFilter, { keepPrevious: true });

/** One character by id. What every reader of it reads, in any module, is in its operation. */
export const characterDetails = defineQuery((query, id: string) => query.character({ id }));

/** The last character the URL showed: it stays when another page shows, so leaving one sends nothing. */
export const characterId = signal('1');
effect(() => {
  const current = route.value;
  if (current.page === 'character') characterId.value = current.id;
});

/**
 * The character on screen, as signals: `character.data.value`, `.loading.value`, `.error.value`.
 * It follows the route, and runs only while a component reads it.
 */
export const character = api.live(characterDetails, characterId);

/** Starts loading a character before its page shows (on hover): the page then finds it in the cache. */
export function preloadCharacter(id: string): void {
  void api.preload(characterDetails, id);
}
