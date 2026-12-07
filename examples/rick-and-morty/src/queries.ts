import { effect, signal } from '@preact/signals';
import { client } from './client';
import { connect, defineQuery } from './graphql';
import { route } from './state';

const api = connect(client);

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
