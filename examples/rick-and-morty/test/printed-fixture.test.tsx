/**
 * What `tactiql print --fixture CharacterList` prints, pasted unchanged between the two markers
 * (packages/cli's examples test checks it is what the command prints now), rendered as it says:
 * the list reads the live feed in queries.ts, so mockLive() puts its pages there without a
 * request, and the fixture client answers the character a hover preloads.
 */
import { Provider } from '@tactiql/runtime/preact';
import { mock, mockLive } from '@tactiql/runtime/testing';
import { render } from 'preact';
import { Suspense } from 'preact/compat';
import { expect, it } from 'vitest';
import { CharacterList } from '../src/CharacterList';
import { client } from '../src/client';
import type { Characters } from '../src/graphql';
import { mockClient, type ClientFixture } from '../src/graphql.testing';
import { characters } from '../src/queries';

it('shows the printed live feed\'s rows; its one page is the last', () => {
// $ tactiql print --fixture CharacterList
// CharacterList_characters in src/CharacterList.tsx
mockLive(characters, mock<Characters[]>([{
  results: [{ id: '1', image: 'image', name: 'name', status: 'status', species: 'species' }],
  info: { count: 0 },
}]))

// CharacterList in src/CharacterList.tsx starts queries_characterDetailsQuery: <Provider value={mockClient(fixture)}><CharacterList /></Provider>, or connect(mockClient(fixture)) where it gets its api
// src/queries.ts runs on api = connect(client), a signal of the client: the test sets it
// import { client } from './client';
// client.value = mockClient(fixture);
// import { mockClient, type ClientFixture } from './graphql.testing';
const fixture = {
  query: {
    // one answer for every id; per value: character: ({ id }) => (id === '2' ? { ... } : null)
    character: ({ id }) => ({
      id,
      episode: [{ id: '1', episode: 'episode', name: 'name' }],
      gender: 'gender',
      image: 'image',
      location: { id: '1', name: 'name' },
      name: 'name',
      origin: { id: '2', name: 'name' },
      species: 'species',
      status: 'status',
      type: 'type',
    }),
  },
} satisfies ClientFixture;
// (end of what it prints)
  client.value = mockClient(fixture);
  const container = document.createElement('div');
  document.body.append(container);
  render(<Provider value={client.value}><Suspense fallback={<p>loading</p>}><CharacterList /></Suspense></Provider>, container);
  expect(container.querySelectorAll('li')).toHaveLength(1);
  expect(container.textContent).toContain('name');
  // The page has no `next`: the feed has no more, and no "More" shows.
  expect([...container.querySelectorAll('button')].some((button) => button.textContent === 'More')).toBe(false);
  render(null, container);
});
