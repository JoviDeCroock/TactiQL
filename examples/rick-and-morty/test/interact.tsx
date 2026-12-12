// Runs the app in a DOM against recorded responses and uses it like a person would. The
// end-to-end test builds this with the Vite plugin and runs it with happy-dom's window
// installed as the global one.
import { mock } from '@tactiql/runtime/testing';
import { signal } from '@preact/signals';
import { render } from 'preact';
import { App } from '../src/App';
import { CharacterDetails } from '../src/CharacterDetails';
import { replaceFetch } from '../src/client';
import type { Character } from '../src/graphql';
import { Root } from '../src/Root';
import { recordedFetch } from './recorded';
import recordings from './recordings.json';

let sent: readonly string[] = [];

async function until(condition: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}. The page is:\n${document.body.innerHTML}\nThe requests sent:\n${sent.join('\n')}`);
}

const button = (container: Element, label: string) =>
  [...container.querySelectorAll('button')].find((element) => element.textContent?.includes(label))!;

const link = (container: Element, label: string) =>
  [...container.querySelectorAll('a')].find((element) => element.textContent?.includes(label))!;

export async function interact(): Promise<Record<string, unknown>> {
  const recorded = recordedFetch(recordings);
  sent = recorded.requests;
  const container = document.createElement('div');
  document.body.append(container);
  const text = () => container.textContent ?? '';
  const snapshots: Record<string, unknown> = {};

  // Offline at first: the error boundary shows, and Retry loads the page.
  recorded.goOffline(1);
  replaceFetch(recorded.fetch);
  render(
    <Root>
      <App />
    </Root>,
    container,
  );
  await until(() => text().includes('Retry'), 'the error boundary');
  snapshots.offline = text();
  button(container, 'Retry').click();
  await until(() => text().includes('Rick Sanchez'), 'the first page of characters');
  snapshots.loaded = text();

  // Hovering a character's card starts loading their page.
  link(container, 'Rick Sanchez').dispatchEvent(new Event('mouseenter'));
  await until(() => recorded.requests.length === 3, 'the preload of the character page');

  // The next page, by its number.
  button(container, 'More').click();
  await until(() => container.querySelectorAll('li').length === 40, 'the second page');
  snapshots.twoPages = container.querySelectorAll('li').length;

  // A filter held in a signal: the list starts over from its first page.
  const status = container.querySelector('select')!;
  status.value = 'Dead';
  status.dispatchEvent(new Event('change', { bubbles: true }));
  await until(() => !text().includes('Rick Sanchez') && text().includes('characters'), 'the dead characters');
  snapshots.dead = text();

  // Navigate: a character, one of its episodes, then where the character was last seen.
  window.location.hash = '#/character/1';
  await until(() => text().includes('Last seen') || text().includes('last seen'), 'the character page');
  snapshots.character = text();
  link(container, 'S01E01').click();
  await until(() => text().includes('Aired'), 'the episode page');
  snapshots.episode = text();
  window.history.back();
  await until(() => text().includes('last seen'), 'the character page again');
  link(container, 'Citadel of Ricks').click();
  await until(() => text().includes('Residents'), 'the location page');
  snapshots.location = text();

  snapshots.requests = recorded.requests;
  render(null, container);

  // The details component, given a fixture in a signal as a test would.
  const fixture = mock<Character>({
    name: 'Fixture Rick',
    image: null,
    status: 'Alive',
    species: 'Human',
    type: '',
    gender: 'Male',
    origin: null,
    location: { id: '3', name: 'Citadel of Ricks' },
    episode: [{ id: '1', episode: 'S01E01', name: 'Pilot' }],
  });
  render(<CharacterDetails character={signal(fixture)} />, container);
  snapshots.fixture = text();
  render(null, container);
  return snapshots;
}
