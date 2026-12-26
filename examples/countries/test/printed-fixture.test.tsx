/**
 * What `tactiql print --fixture App` prints, pasted unchanged between the two markers
 * (packages/cli's examples test checks it is what the command prints now), rendered as its
 * first line says: the screen shows the fixture's rows.
 */
import { Provider } from '@tactiql/runtime/react';
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { App } from '../src/App';
import { mockClient, type ClientFixture } from '../src/graphql.testing';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  expect(done()).toBe(true);
}

// $ tactiql print --fixture App
// App in src/App.tsx starts App_ContinentsQuery, CountryDetailsQuery, useCountriesQuery: <Provider value={mockClient(fixture)}><App /></Provider>, or connect(mockClient(fixture)) where it gets its api
// import { mockClient, type ClientFixture } from './graphql.testing';
const fixture = {
  query: {
    continents: [{ code: '1', name: 'name' }],
    // one answer for every code; per value: country: ({ code }) => (code === '2' ? { ... } : null)
    country: ({ code }) => ({
      capital: 'capital',
      currencies: ['currencies'],
      emoji: 'emoji',
      languages: [{ name: 'name' }],
      name: 'name',
      native: 'native',
      phone: 'phone',
    }),
    // one answer for every filter; per value: countries: ({ filter }) => (filter !== undefined ? [{ ... }] : [])
    countries: ({ filter }) => [{ code: '1', emoji: 'emoji', name: 'name' }],
  },
} satisfies ClientFixture;
// (end of what it prints)

it("shows the printed fixture's rows", async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => root.render(<Provider value={mockClient(fixture)}><Suspense fallback="loading"><App /></Suspense></Provider>));
  const rows = () => [...container.querySelectorAll('li')].map((row) => row.textContent);
  await until(() => rows().length > 0);
  expect(rows()).toEqual(['emoji name']);
  await act(async () => root.unmount());
});
