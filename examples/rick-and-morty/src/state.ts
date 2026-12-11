import { signal } from '@preact/signals';

/** The page on screen, from the URL's hash: `#/character/1`, `#/episode/28`, `#/location/3`. */
export type Route = { page: 'characters' } | { page: 'character' | 'episode' | 'location'; id: string };

function parse(hash: string): Route {
  const [, page, id] = hash.split('/');
  if ((page === 'character' || page === 'episode' || page === 'location') && id) return { page, id };
  return { page: 'characters' };
}

export const route = signal(parse(window.location.hash));
window.addEventListener('hashchange', () => (route.value = parse(window.location.hash)));

/** The filters of the character list: the inputs set them, and `characterFilter` in queries.ts follows them. */
export const filters = {
  name: signal(''),
  status: signal(''),
  species: signal(''),
};
