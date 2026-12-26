/**
 * The app on the fixture client, no network. The app's client is a signal that queries.ts
 * connects to (`connect(client)`) and Root provides, so the test sets it to the fixture
 * client: the list, the live query and the preload all run on it, and requestLog sees each
 * request with its reason. mockLive() puts data in the live query without a request.
 */
import { lineOf, mock, mockLive, requestLog } from '@tactiql/runtime/testing';
import { render } from 'preact';
import { afterAll, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { client } from '../src/client';
import { refetch, type Character } from '../src/graphql';
import { mockClient } from '../src/graphql.testing';
import { character } from '../src/queries';
import { Root } from '../src/Root';
import { fixture } from './fixture';

client.value = mockClient(fixture);
const log = requestLog(client.value);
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

// The end of the list shows when the test says so (happy-dom has no IntersectionObserver).
const observing = new Set<IntersectionObserverCallback>();
vi.stubGlobal('IntersectionObserver', class {
  callback: IntersectionObserverCallback;
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
  }
  observe() {
    observing.add(this.callback);
  }
  disconnect() {
    observing.delete(this.callback);
  }
});
const reachEnd = () => {
  for (const callback of observing) callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
};

function go(hash: string) {
  window.location.hash = hash;
  window.dispatchEvent(new Event('hashchange'));
}

it('loads the next page at the end of the list, and starts over when a filter signal changes', async () => {
  render(<Root><App /></Root>, container);
  await until(() => cards().length === 20);
  expect(log.sent).toEqual(['page queries_characterListPagesQuery (mount)']);
  log.clear();

  // Reaching the end of the list (as More does): page 2, the API's `info.next`, the last.
  expect([...container.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['More']);
  // Effects run after paint: then the list's end is observed.
  await until(() => observing.size === 1);
  reachEnd();
  await until(() => cards().length === 25);
  expect(sent().map((entry) => [lineOf(entry), entry.variables.page])).toEqual([['page queries_characterListPagesQuery (page)', 2]]);
  expect(container.querySelectorAll('button')).toHaveLength(0);
  // At the end of the last page: nothing more to ask for.
  reachEnd();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(sent()).toHaveLength(1);
  log.clear();

  // The status select sets a signal; the list gets a new `filter` and starts over from page 1.
  const status = container.querySelector('select')!;
  status.value = 'Dead';
  status.dispatchEvent(new Event('change', { bubbles: true }));
  await until(() => cards().length === 12);
  expect(sent().map((entry) => [lineOf(entry), entry.cause?.variables, entry.variables])).toEqual([
    ['page queries_characterListPagesQuery (arguments)', ['filter'], { page: 1, filter: { name: '', status: 'Dead', species: '' } }],
  ]);
  log.clear();
});

it('preloads a character when its card is hovered: its page then opens from the cache', async () => {
  cards()[0]!.querySelector('a')!.dispatchEvent(new Event('mouseenter'));
  await until(() => sent().length === 1);
  // Started by the code (`reason: 'call'`), by api.preload (`detail`).
  expect(sent().map((entry) => [lineOf(entry), entry.reason, entry.detail, entry.variables])).toEqual([['query queries_characterDetailsQuery (call: preload)', 'call', 'preload', { id: '2' }]]);
  log.clear();

  go('#/character/2');
  await until(() => text().includes('last seen on Citadel of Ricks'));
  expect(text()).toContain('Character 2');
  expect(sent()).toEqual([]);

  // A refresh leaves it on screen while it runs.
  const refreshed = refetch(character);
  await until(() => character.loading.value);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(text()).toContain('Character 2');
  await refreshed;
  log.clear();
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
