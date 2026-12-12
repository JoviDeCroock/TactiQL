/**
 * What `tactiql print --fixture PokemonGrid` prints, pasted unchanged between the two markers
 * (packages/cli's examples test checks it is what the command prints now), rendered as its
 * first line says: the screen shows the fixture's rows, and "More" loads the page after them, which ends the feed.
 */
import { Provider } from '@tactiql/runtime/react';
import { requestLog } from '@tactiql/runtime/testing';
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { PokemonGrid } from '../src/PokemonGrid';
import { mockClient, type ClientFixture } from '../src/graphql.testing';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  expect(done()).toBe(true);
}

// $ tactiql print --fixture PokemonGrid
// PokemonGrid in src/PokemonGrid.tsx starts usePokedexPagesQuery: <Provider value={mockClient(fixture)}><PokemonGrid search={'search'} type={'type'} team={[]} onOpen={() => {}} onToggleTeam={() => {}} /></Provider>, or connect(mockClient(fixture)) where it gets its api
// import { mockClient, type ClientFixture } from './graphql.testing';
const fixture = {
  query: {
    // one answer for every where; per value: pokemon: ({ where }) => (where !== undefined ? [{ ... }] : [])
    pokemon: ({ offset }) => (offset != null && offset !== 0 ? [] : [{
      id: 1,
      name: 'name',
      pokemonsprites: [{ id: 1, sprites: {} }],
      pokemontypes: [{ id: 1, slot: 0, type: { id: 1, name: 'name' } }],
    }]),
  },
} satisfies ClientFixture;
// (end of what it prints)

it('shows the printed fixture\'s rows, and "More" ends', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const client = mockClient(fixture);
  const log = requestLog(client);
  await act(async () => root.render(<Provider value={client}><Suspense fallback="loading"><PokemonGrid search={'search'} type={'type'} team={[]} onOpen={() => {}} onToggleTeam={() => {}} /></Suspense></Provider>));
  await until(() => container.querySelectorAll('li').length > 0);
  const more = () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'More');
  // The app asks for one more than it shows and has a next page only when it came back: the first page, one row, is the last.
  expect(more()).toBeUndefined();
  expect(container.querySelectorAll('li').length).toBeGreaterThan(0);
  // Page one has the rows, on the one request mounting sends.
  expect(log.sent).toHaveLength(1);
  log.stop();
  await act(async () => root.unmount());
});
