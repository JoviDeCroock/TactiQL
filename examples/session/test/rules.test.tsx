/**
 * The guide's rules for `connect(signal)` (docs/guide/definitions.md) ("Sign-in and sign-out"), one test each, on the
 * app as it runs: sign in as either user, switch while the notes are on screen, a mutation
 * on its way at the switch, sign out. `requestLog` says why each request was sent.
 */
import '@preact/signals';
import { batch } from '@preact/signals';
import { requestLog } from '@tactiql/runtime/testing';
import { render } from 'preact';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { holdResponses, notesOf, requests } from '../src/server';
import { api, me, session, token, viewer } from '../src/session';

const container = document.createElement('div');
document.body.append(container);
const text = () => container.textContent ?? '';
/**
 * What the screen showed, in order: read between tasks, where a browser paints (Preact
 * renders in microtasks, so what it holds within a task is never on screen).
 */
let shown: string[] = [];
let sampling: ReturnType<typeof setTimeout> | undefined;
const sample = () => {
  if (shown.at(-1) !== text()) shown.push(text());
  sampling = setTimeout(sample, 0);
};

async function until(done: () => boolean) {
  for (let i = 0; i < 400 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(done(), text()).toBe(true);
}
const click = (label: string) => [...container.querySelectorAll('button')].find((button) => button.textContent === label)!.click();

beforeEach(async () => {
  token.value = null;
  requests.length = 0;
  render(<App />, container);
  await until(() => text().includes('Signed out'));
  shown = [];
  sample();
});
afterEach(() => {
  clearTimeout(sampling);
  render(null, container);
});

it('a change of the signal shows nothing of the last client, in the same batch; loading with a client, not for null', async () => {
  click('Alice');
  await until(() => text().includes('Buy milk'));
  const draft = container.querySelector('input')!;
  draft.value = '   ';
  container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await until(() => text().includes('Write something first'));
  draft.value = 'A private draft for Alice';
  let inBatch: unknown[] = [];
  const switched = shown.length;
  batch(() => {
    token.value = 'bob-token';
    inBatch = [me.data.value, me.error.value, me.loading.value];
  });
  expect(inBatch).toEqual([undefined, undefined, true]);
  await until(() => text().includes('Call mum'));
  expect(container.querySelector('input')!.value).toBe('A note of Bob');
  expect(container.querySelector('[role=alert]')).toBeNull();
  // From the switch on, nothing of Alice's: not her name, not her notes.
  expect(shown.slice(switched).filter((screen) => screen.includes('as Alice') || screen.includes('Buy milk'))).toEqual([]);
  token.value = null;
  expect([me.data.value, me.loading.value]).toEqual([undefined, false]);
  await until(() => text().includes('Signed out'));
});

it('calls use the client current when made: a mutation on its way settles on its own client, a fetch on its way rejects, none waits while signed out', async () => {
  click('Alice');
  await until(() => text().includes('Buy milk'));
  const release = holdResponses();
  const adding = api.mutation.addNote({ text: 'Written as Alice' }).then((result) => result.note?.text);
  const fetching = api.fetch(viewer, { requestPolicy: 'network-only' });
  const alice = () => requests.filter((request) => request.user === 'Alice').map((request) => request.operation);
  await until(() => alice().some((operation) => operation.endsWith('addNoteMutation')) && alice().filter((operation) => operation === 'session_viewerQuery').length >= 2);
  click('Bob');
  release();
  // The mutation settles on Alice's client and server; Bob's screen never shows it.
  await expect(adding).resolves.toBe('Written as Alice');
  await expect(fetching).rejects.toMatchObject({ name: 'AbortError' });
  await until(() => text().includes('Call mum'));
  expect(notesOf('Alice')).toContain('Written as Alice');
  expect(text()).not.toContain('Written as Alice');
  // Signed out: preload sends nothing, fetch and mutations reject, nothing is kept for the next client.
  token.value = null;
  requests.length = 0;
  await expect(api.preload(viewer)).resolves.toBeUndefined();
  await expect(api.fetch(viewer)).rejects.toThrow(/needs a client/);
  await expect(api.mutation.addNote({ text: 'nobody' })).rejects.toThrow(/needs a client/);
  click('Bob');
  await until(() => text().includes('Call mum'));
  expect(requests.filter((request) => request.operation.endsWith('addNoteMutation'))).toEqual([]);
  expect(notesOf('Bob')).not.toContain('nobody');
});

it('api.client is the client now, or null; the request log says client for the first request of the new one', async () => {
  click('Alice');
  await until(() => text().includes('Buy milk'));
  expect(api.client).toBe(session.value);
  let log!: ReturnType<typeof requestLog>;
  // The log listens before anything asks Bob's client (in the batch, before the live query follows).
  batch(() => {
    token.value = 'bob-token';
    log = requestLog(api.client!);
  });
  await until(() => text().includes('Call mum'));
  expect(log.sent).toContain('query session_viewerQuery (client)');
  log.stop();
  token.value = null;
  expect(api.client).toBeNull();
});

it('in development, a component that starts a query on another client of the same endpoint as the signal says so once', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    click('Alice');
    await until(() => text().includes('Buy milk'));
    // A Provider of its own with another client of the session's endpoint: the session moved on, this did not.
    const { Provider } = await import('@tactiql/runtime/preact');
    const { Notes } = await import('../src/Notes');
    const { Client, cacheExchange, fetchExchange } = await import('@urql/core');
    const { localFetch } = await import('../src/server');
    const stray = new Client({ url: '/graphql', exchanges: [cacheExchange, fetchExchange], fetch: localFetch, fetchOptions: { headers: { authorization: 'Bearer bob-token' } }, preferGetMethod: false });
    const other = document.createElement('div');
    const { Suspense } = await import('preact/compat');
    render(<Provider value={stray}><Suspense fallback="Loading"><Notes /></Suspense></Provider>, other);
    await until(() => (other.textContent ?? '').includes('Call mum'));
    expect(warn.mock.calls.map((call) => String(call[0])).filter((message) => message.includes('connect(signal)'))).toHaveLength(1);
    render(null, other);
  } finally {
    warn.mockRestore();
  }
});
