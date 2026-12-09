/**
 * What `nogql print --fixture CharacterList` prints, pasted unchanged between the two markers
 * (packages/cli's examples test checks it is what the command prints now), rendered as its
 * first line says: the screen shows the fixture's rows, and "More" loads the page after them, which ends the feed.
 */
import { Provider } from '@nogql/runtime/preact';
import { render } from 'preact';
import { Suspense } from 'preact/compat';
import { expect, it } from 'vitest';
import { CharacterList } from '../src/CharacterList';
import { mockClient, type ClientFixture } from '../src/graphql.testing';
import { client } from '../src/client';

async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(done()).toBe(true);
}

// $ nogql print --fixture CharacterList
// CharacterList in src/CharacterList.tsx starts CharacterList_feedPagesQuery, queries_characterDetailsQuery: <Provider value={mockClient(fixture)}><CharacterList filter={{}} /></Provider>, or connect(mockClient(fixture)) where it gets its api
// filter: FilterCharacter; sent as $filter of CharacterList_feedPagesQuery: the fixture's answer is the same for every value, unless its function reads it
// src/queries.ts runs on api = connect(client), a signal of the client: the test sets it
// import { client } from './client';
// client.value = mockClient(fixture);
// import { mockClient, type ClientFixture } from './graphql.testing';
const fixture = {
  query: {
    // one answer for every filter; per value: characters: ({ filter }) => (filter?.name === 'name' ? { ... } : null)
    characters: ({ page }) => (page != null && page !== 1 ? { info: { count: 0, next: null }, results: [] } : {
      info: { count: 0, next: 2 },
      results: [{ id: '1', image: 'image', name: 'name', species: 'species', status: 'status' }],
    }),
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

it('shows the printed fixture\'s rows, and "More" ends', async () => {
  client.value = mockClient(fixture);
  const container = document.createElement('div');
  document.body.append(container);
  render(<Provider value={mockClient(fixture)}><Suspense fallback={<p>loading</p>}><CharacterList filter={{}} /></Suspense></Provider>, container);
  await until(() => container.querySelectorAll('li').length > 0);
  const more = () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'More');
  // The first page says a next one exists; the next has no rows and ends the feed.
  expect(more()).toBeDefined();
  more()!.click();
  await until(() => !more());
  expect(container.querySelectorAll('li').length).toBeGreaterThan(0);
  render(null, container);
});
