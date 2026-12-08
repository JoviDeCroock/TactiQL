/**
 * The screen on the fixture client, no network, with urql's document cache and with
 * Graphcache (`src/graphql.cache.ts`): the fixture began as what `nogql print --fixture App`
 * prints and was trimmed by hand; `pokemon` is a function of its arguments (`limit`,
 * `offset`, `where`), as Hasura's field is. requestLog(client) says what scrolling to the end
 * and picking a type send, and why.
 */
import { Provider } from '@nogql/runtime/react';
import { lineOf, requestLog } from '@nogql/runtime/testing';
import { cacheExchange } from '@urql/exchange-graphcache';
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { graphcache } from '../src/graphql.cache';
import { mockClient, type ClientFixture } from '../src/graphql.testing';

/** 30 Pokémon: every third one is fire, the others grass. */
const all = Array.from({ length: 30 }, (_, index) => ({ id: index + 1, name: `mon${index + 1}`, type: index % 3 === 0 ? 'fire' : 'grass' }));
const types = [{ id: 10, name: 'fire' }, { id: 12, name: 'grass' }];

const fixture = {
  query: {
    pokemon: ({ limit, offset, where }) => {
      const pattern = new RegExp(`^${(where?.name?._ilike ?? '%%').replaceAll('%', '.*')}$`);
      const type = where?.pokemontypes?.type?.name?._eq;
      const ids = where?.id?._in;
      return all
        .filter((each) => pattern.test(each.name) && (!type || each.type === type) && (!ids || ids.includes(each.id)))
        .slice(offset ?? 0, (offset ?? 0) + (limit ?? all.length))
        .map((each) => ({
          id: each.id,
          name: each.name,
          pokemonsprites: [{ id: each.id, sprites: `/sprites/${each.id}.png` }],
          pokemontypes: [{ id: each.id, slot: 1, type: types.find((type) => type.name === each.type)! }],
        }));
    },
    type: types.map((type) => ({ ...type, pokemontypes_aggregate: { aggregate: { count: all.filter((each) => each.type === type.name).length } } })),
  },
} satisfies ClientFixture;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function until(done: () => boolean) {
  for (let i = 0; i < 100 && !done(); i++) await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
}

describe.each([
  ['the document cache', () => mockClient(fixture)],
  ['Graphcache', () => mockClient(fixture, { exchanges: [cacheExchange({ ...graphcache })] })],
])('on %s', (_name, client) => {
  it('loads the next page at the end of the grid, and starts over for a type', async () => {
    const mock = client();
    const log = requestLog(mock);
    // An entry is an operation started, a cache's answer included: the requests are `network`.
    const sent = () => log.filter((entry) => entry.outcome === 'network');
    const container = document.createElement('div');
    await act(async () => createRoot(container).render(<Provider value={mock}><Suspense fallback="loading"><App /></Suspense></Provider>));
    const cards = () => container.querySelectorAll('main > ul.grid > li').length;
    await until(() => cards() === 24 && container.querySelectorAll('option').length === 3);
    expect(cards()).toBe(24);
    expect(sent().map(lineOf).sort()).toEqual(['page usePokedexPagesQuery (mount)', 'query TypeFilterQuery (mount)']);
    log.clear();

    // The end of the grid (the test clicks More; in the browser it scrolls into view): one page, from offset 24.
    await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'More')!.click());
    await until(() => cards() === 30);
    expect(sent().map((entry) => [lineOf(entry), entry.variables.offset])).toEqual([['page usePokedexPagesQuery (page)', 24]]);
    log.clear();

    // A type: the `where` object changes, so the feed starts over from its first page.
    const select = container.querySelector('select')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, 'fire');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await until(() => cards() === 10);
    expect(sent().map((entry) => [lineOf(entry), entry.cause?.variables, entry.variables])).toEqual([
      ['page usePokedexPagesQuery (arguments)', ['ofType'], { offset: 0, pattern: '%%', ofType: { type: { name: { _eq: 'fire' } } } }],
    ]);
    log.stop();
  });
});
