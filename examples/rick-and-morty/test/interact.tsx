// Runs the app in a DOM against recorded responses and uses it like a person would. The
// end-to-end test builds this with the Vite plugin and runs it with happy-dom's window
// installed as the global one.
import { render } from 'preact';
import { App } from '../src/App';
import { Root } from '../src/Root';
import { recordedFetch } from './recorded';
import recordings from './recordings.json';

async function until(condition: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}. The page is:\n${document.body.innerHTML}`);
}

const button = (container: Element, label: string) =>
  [...container.querySelectorAll('button')].find((element) => element.textContent?.includes(label))!;

const link = (container: Element, label: string) =>
  [...container.querySelectorAll('a')].find((element) => element.textContent?.includes(label))!;

export async function interact(): Promise<Record<string, unknown>> {
  const recorded = recordedFetch(recordings);
  const container = document.createElement('div');
  document.body.append(container);
  const text = () => container.textContent ?? '';
  const snapshots: Record<string, unknown> = {};

  // Offline at first: the error boundary shows, and Retry loads the page.
  recorded.goOffline(1);
  render(
    <Root fetch={recorded.fetch}>
      <App />
    </Root>,
    container,
  );
  await until(() => text().includes('Retry'), 'the error boundary');
  snapshots.offline = text();
  button(container, 'Retry').click();
  await until(() => text().includes('Rick Sanchez'), 'the first page of characters');
  snapshots.loaded = text();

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
  return snapshots;
}
