/**
 * What `nogql print --fixture PokemonGrid` prints, pasted unchanged between the two markers
 * (packages/cli's examples test checks it is what the command prints now), rendered as its
 * first line says: the screen shows the fixture's rows, and "More" loads the page after them, which ends the feed.
 */
import { Provider } from '@nogql/runtime/react';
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

// $ nogql print --fixture PokemonGrid
// PokemonGrid in src/PokemonGrid.tsx starts usePokedexPagesQuery: <Provider value={mockClient(fixture)}><PokemonGrid search={'search'} type={'type'} team={[]} onOpen={() => {}} onToggleTeam={() => {}} /></Provider>, or connect(mockClient(fixture)) where it gets its api
// search: string
// type: string
// team: number[]
// onOpen: (id: number) => void
// onToggleTeam: (id: number) => void
// import { mockClient, type ClientFixture } from './graphql.testing';
const fixture = {
  query: {
    // one answer for every where; per value: pokemon: ({ where }) => (where !== undefined ? [{ ... }] : [])
    pokemon: ({ offset }) => (offset ? [] : [{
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
  await act(async () => root.render(<Provider value={mockClient(fixture)}><Suspense fallback="loading"><PokemonGrid search={'search'} type={'type'} team={[]} onOpen={() => {}} onToggleTeam={() => {}} /></Suspense></Provider>));
  await until(() => container.querySelectorAll('li').length > 0);
  const more = () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'More');
  if (more()) {
    await act(async () => more()!.click());
    await until(() => !more());
  }
  expect(container.querySelectorAll('li').length).toBeGreaterThan(0);
  await act(async () => root.unmount());
});
