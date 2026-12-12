/**
 * The fixture client's answers: begun as `tactiql print --fixture App`, trimmed by hand.
 * `characters` is a function of its arguments (`page`, `filter`), as the API's field is:
 * 25 characters, 20 a page, every other one dead.
 */
import type { ClientFixture } from '../src/graphql.testing';

const all = Array.from({ length: 25 }, (_, index) => ({
  id: String(index + 1),
  name: `Character ${index + 1}`,
  image: null,
  status: index % 2 === 0 ? 'Alive' : 'Dead',
  species: 'Human',
}));

const details = (character: (typeof all)[number]) => ({
  ...character,
  type: '',
  gender: 'unknown',
  origin: null,
  location: { id: '3', name: 'Citadel of Ricks' },
  episode: [{ id: '1', episode: 'S01E01', name: 'Pilot' }],
});

export const fixture = {
  query: {
    characters: ({ page, filter }) => {
      const matching = all.filter((each) => (!filter?.status || each.status === filter.status) && each.name.includes(filter?.name ?? ''));
      const start = ((page ?? 1) - 1) * 20;
      return { info: { count: matching.length, next: start + 20 < matching.length ? (page ?? 1) + 1 : null }, results: matching.slice(start, start + 20) };
    },
    character: ({ id }) => {
      const found = all.find((each) => each.id === id);
      return found ? details(found) : null;
    },
  },
} satisfies ClientFixture;
