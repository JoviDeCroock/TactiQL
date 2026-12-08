/**
 * The app on the fixture client, no network. queries.ts makes its api from the app's one
 * client (`connect(client)`), so the test puts the fixture client in that module's place:
 * the list, the live query and the preload all run on it, and requestLog(client) sees each
 * request with its reason. mockLive() puts data in the live query without a request.
 */
import { lineOf, mock, mockLive, requestLog } from '@nogql/runtime/testing';
import { render } from 'preact';
import { afterAll, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { client } from '../src/client';
import type { Character } from '../src/graphql';
import { character } from '../src/queries';
import { Root } from '../src/Root';

vi.mock('../src/client', async () => {
  const { mockClient } = await import('../src/graphql.testing');
  const { fixture } = await import('./fixture');
  return { client: mockClient(fixture), replaceFetch: () => {} };
});

const log = requestLog(client);
// An entry is an operation started, a cache's answer included: the requests are `network`.
const sent = () => log.filter((entry) => entry.outcome === 'network');
const container = document.createElement('div');
document.body.append(container);
const text = () => container.textContent ?? '';
const cards = () => [...container.querySelectorAll('ul.grid > li')];
afterAll(() => render(null, container));

async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(done(), text()).toBe(true);
}

function go(hash: string) {
  window.location.hash = hash;
  window.dispatchEvent(new Event('hashchange'));
}

it('loads the next page, and starts over when a filter signal changes', async () => {
  render(<Root><App /></Root>, container);
  await until(() => cards().length === 20);
  expect(sent().map(lineOf)).toEqual(['page CharacterList_feedPagesQuery (mount)']);
  log.clear();

  // More: page 2, the API's `info.next`.
  [...container.querySelectorAll('button')].find((button) => button.textContent === 'More')!.click();
  await until(() => cards().length === 25);
  expect(sent().map((entry) => [lineOf(entry), entry.variables.page])).toEqual([['page CharacterList_feedPagesQuery (page)', 2]]);
  log.clear();

  // The status select sets a signal; the list gets a new `filter` and starts over from page 1.
  const status = container.querySelector('select')!;
  status.value = 'Dead';
  status.dispatchEvent(new Event('change', { bubbles: true }));
  await until(() => cards().length === 12);
  expect(sent().map((entry) => [lineOf(entry), entry.cause?.variables, entry.variables])).toEqual([
    ['page CharacterList_feedPagesQuery (arguments)', ['filter'], { page: 1, filter: { name: '', status: 'Dead', species: '' } }],
  ]);
  log.clear();
});

it('preloads a character when its card is hovered: its page then opens from the cache', async () => {
  cards()[0]!.querySelector('a')!.dispatchEvent(new Event('mouseenter'));
  await until(() => sent().length === 1);
  // Started by the code (`reason: 'call'`), by api.preload (`detail`).
  expect(sent().map((entry) => [lineOf(entry), entry.reason, entry.detail, entry.variables])).toEqual([['query queries_characterDetailsQuery', 'call', 'preload', { id: '2' }]]);
  log.clear();

  go('#/character/2');
  await until(() => text().includes('last seen on Citadel of Ricks'));
  expect(text()).toContain('Character 2');
  expect(sent()).toEqual([]);
});

it('shows what mockLive() puts in the live query, and requests nothing', async () => {
  mockLive(character, mock<Character>({
    name: 'Fixture Rick',
    image: null,
    status: 'Alive',
    species: 'Human',
    type: '',
    gender: 'Male',
    origin: null,
    location: { id: '3', name: 'Citadel of Ricks' },
    episode: [{ id: '1', episode: 'S01E01', name: 'Pilot' }],
  }));
  go('#/character/9');
  await until(() => text().includes('Fixture Rick'));
  expect(sent()).toEqual([]);
  log.stop();
});
