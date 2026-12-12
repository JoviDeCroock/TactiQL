/**
 * The screen on the fixture client, no network: the fixture began as what
 * `tactiql print --fixture App` prints and was trimmed by hand (two continents, three
 * countries, `countries` a function of its filter as the API's is). requestLog(client) says
 * what choosing a continent and typing a search send, and why; with no country picked, the
 * details pane sends nothing.
 */
import { Provider } from '@tactiql/runtime/react';
import { lineOf, requestLog } from '@tactiql/runtime/testing';
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { App } from '../src/App';
import { mockClient, type ClientFixture } from '../src/graphql.testing';

const all = [
  { code: 'BE', name: 'Belgium', continent: 'EU' },
  { code: 'BY', name: 'Belarus', continent: 'EU' },
  { code: 'FJ', name: 'Fiji', continent: 'OC' },
];
const fixture = {
  query: {
    continents: [{ code: 'EU', name: 'Europe' }, { code: 'OC', name: 'Oceania' }],
    // The API's filter: a continent code, and a regex on the name.
    countries: ({ filter }) => all
      .filter((country) => country.continent === filter?.continent?.eq && new RegExp(filter.name?.regex ?? '').test(country.name))
      .map(({ code, name }) => ({ code, name, emoji: code })),
    country: ({ code }) => ({ name: all.find((country) => country.code === code)!.name, emoji: code, native: code, capital: 'Brussels', currencies: ['EUR'], languages: [{ name: 'Dutch' }], phone: '32' }),
  },
} satisfies ClientFixture;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function until(done: () => boolean) {
  for (let i = 0; i < 100 && !done(); i++) await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
}

function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

it('lists the countries of a continent, and asks again only for what changed', async () => {
  const client = mockClient(fixture);
  const log = requestLog(client);
  // An entry is an operation started, a cache's answer included (Suspense renders again): the requests are `network`.
  const sent = () => log.filter((entry) => entry.outcome === 'network');
  const container = document.createElement('div');
  await act(async () => createRoot(container).render(<Provider value={client}><Suspense fallback="loading"><App /></Suspense></Provider>));
  const text = () => container.textContent ?? '';
  await until(() => text().includes('Belarus'));
  expect(text()).toContain('BE Belgium');
  expect(log.sent.sort()).toEqual(['query App_ContinentsQuery (mount)', 'query useCountriesQuery (mount)']);
  log.clear();

  // Another continent: the list's query again, with the variable that changed named.
  await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Oceania')!.click());
  await until(() => text().includes('Fiji'));
  expect(sent().map((entry) => [lineOf(entry), entry.cause?.variables, entry.variables])).toEqual([
    ['query useCountriesQuery (arguments)', ['continent'], { continent: 'OC', namePattern: '' }],
  ]);
  log.clear();

  // A search: the same query, now for the pattern the search becomes.
  await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Europe')!.click());
  await act(async () => type(container.querySelector('input')!, 'bel'));
  await until(() => text().includes('Belgium') && !text().includes('Fiji'));
  expect(sent().map((entry) => entry.variables).at(-1)).toEqual({ continent: 'EU', namePattern: '^Bel' });
  log.stop();
});

it('sends no details query while no country is picked, and asks for one when picked', async () => {
  const client = mockClient(fixture);
  const log = requestLog(client);
  const container = document.createElement('div');
  await act(async () => createRoot(container).render(<Provider value={client}><Suspense fallback="loading"><App /></Suspense></Provider>));
  const text = () => container.textContent ?? '';
  await until(() => text().includes('Belarus'));
  // The pane is on screen, its query not sent: its only root field is under `code ? ... : null`.
  expect(text()).toContain('Pick a country.');
  expect(log.sent.filter((line) => line.includes('CountryDetailsQuery'))).toEqual([]);

  await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'BE Belgium')!.click());
  await until(() => text().includes('Brussels'));
  // Turning the condition on is the query's first load.
  expect(log.sent).toEqual(['query App_ContinentsQuery (mount)', 'query useCountriesQuery (mount)', 'query CountryDetailsQuery (mount)']);
  log.stop();
});
