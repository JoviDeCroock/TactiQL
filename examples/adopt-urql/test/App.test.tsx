/**
 * Two screens on urql's useQuery and one on TactiQL, on the app's one client, with urql's
 * document cache and with Graphcache: what one side fetches the other reads, and a mutation
 * from each side. The server is the in-page one; `sent` lists the requests it answered.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'urql';
import { describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { BookDetails as Before } from '../src/before/BookDetails';
import { createClient } from '../src/client';
import { createServer } from '../src/server';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  expect(done()).toBe(true);
}

/** Waits for requests that may still come (a refetch after a mutation) to settle. */
async function settle() {
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
}

async function render(cache: 'document' | 'graphcache', details?: typeof Before) {
  const server = createServer();
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => root.render(<Provider value={createClient(server.fetch, { cache })}><App details={details} /></Provider>));
  const text = () => container.textContent ?? '';
  const click = async (label: string) => {
    const button = [...container.querySelectorAll('button')].find((each) => each.textContent === label);
    if (!button) throw new Error(`No button ${label} in: ${text()}`);
    await act(async () => button.click());
  };
  await until(() => text().includes('Kindred') && text().includes('Octavia E. Butler: 1 books'));
  return { server, container, text, click, unmount: () => act(async () => root.unmount()) };
}

describe.each(['document', 'graphcache'] as const)('on %s', (cache) => {
  it('the TactiQL screen reads what the urql screens fetched', async () => {
    const app = await render(cache);
    expect(app.server.sent).toEqual(['Books', 'Authors']);
    await app.click('Kindred');
    await until(() => app.text().includes('1979, by Octavia E. Butler (1 books)'));
    await settle();
    // Graphcache has every field the TactiQL query selects (Books and Authors fetched them, and
    // the app's resolver says book(id) is Book:id): no request. The document cache keeps
    // whole documents, so the new one is sent.
    expect(app.server.sent.slice(2)).toEqual(cache === 'graphcache' ? [] : ['BookDetailsQuery']);
    await app.unmount();
  });

  it('a mutation on the urql side (useMutation) updates the TactiQL screen', async () => {
    const app = await render(cache);
    await app.click('A Wizard of Earthsea');
    await until(() => app.text().includes('1968, by Ursula K. Le Guin (2 books)'));
    await settle();
    const before = app.server.sent.length;
    const input = app.container.querySelector('input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'The Lathe of Heaven');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => app.container.querySelector('form')!.requestSubmit());
    await until(() => app.text().includes('The Lathe of Heaven') && app.text().includes('Ursula K. Le Guin: 3 books'));
    await until(() => app.text().includes('1968, by Ursula K. Le Guin (3 books)'));
    await settle();
    // addBook returns a Book. The document cache asks again every query whose result has a
    // Book, the TactiQL one too; Graphcache asks again what the app's updates invalidated
    // (Query.books and the author's books), the TactiQL query among them, since it reads them.
    expect(app.server.sent.slice(before)).toEqual(['AddBook', 'Books', 'Authors', 'BookDetailsQuery']);
    await app.unmount();
  });

  it('a mutation on the TactiQL side updates the urql screens, which read what it fetched', async () => {
    const app = await render(cache);
    await app.click('Kindred');
    await until(() => app.text().includes('1979, by Octavia E. Butler'));
    await settle();
    const before = app.server.sent.length;
    await app.click('Rename');
    await until(() => [...app.container.querySelectorAll('li button')].some((each) => each.textContent === 'Kindred (revised)'));
    await until(() => app.container.querySelector('article h2')?.textContent === 'Kindred (revised)');
    await settle();
    // The document cache asks the urql screens' queries again (their results have a Book), as
    // it does after their own mutations. Graphcache writes the Book the TactiQL mutation fetched
    // and the urql screens read it from there: no request but the mutation.
    expect(app.server.sent.slice(before)).toEqual(
      cache === 'graphcache' ? ['BookDetails_renameBookMutation'] : ['BookDetails_renameBookMutation', 'Books', 'Authors', 'BookDetailsQuery'],
    );
    await app.unmount();
  });

  it('the screen before it moved (useQuery + gql) shows the same', async () => {
    const after = await render(cache);
    await after.click('Kindred');
    await until(() => after.text().includes('1979, by Octavia E. Butler (1 books)'));
    const shown = after.container.querySelector('article')!.textContent;
    await after.unmount();
    const before = await render(cache, Before);
    await before.click('Kindred');
    await until(() => before.text().includes('1979, by Octavia E. Butler (1 books)'));
    expect(before.container.querySelector('article')!.textContent).toBe(shown);
    await before.unmount();
  });
});

// After renameBook, Graphcache writes the book and asks nothing; tactiql asks the TactiQL query once
// only where the author's list of books it shows is empty: the renamed book could belong there.
// Here the server answers Octavia E. Butler's books as none until the call.
it("with Graphcache, the TactiQL query is asked once after renameBook where the author's list of books it shows is empty", async () => {
  const server = createServer();
  let empty = true;
  const clear = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(clear);
    else if (value && typeof value === 'object') {
      const object = value as Record<string, unknown>;
      if (object.__typename === 'Author' && object.id === 'a2' && Array.isArray(object.books)) object.books = [];
      Object.values(object).forEach(clear);
    }
  };
  const fetch = (async (input: string, init: RequestInit) => {
    const response = await server.fetch(input, init);
    if (!empty) return response;
    const body: unknown = await response.json();
    clear(body);
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  }) as typeof globalThis.fetch;
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => root.render(<Provider value={createClient(fetch, { cache: 'graphcache' })}><App /></Provider>));
  const text = () => container.textContent ?? '';
  const click = async (label: string) => {
    const button = [...container.querySelectorAll('button')].find((each) => each.textContent === label)!;
    await act(async () => button.click());
  };
  await until(() => text().includes('Kindred') && text().includes('Octavia E. Butler: 0 books'));
  await click('Kindred');
  await until(() => text().includes('1979, by Octavia E. Butler (0 books)'));
  await settle();
  empty = false;
  const before = server.sent.length;
  await click('Rename');
  await until(() => container.querySelector('article h2')?.textContent === 'Kindred (revised)');
  await until(() => text().includes('(revised)') && text().includes('1979, by Octavia E. Butler (1 books)'));
  await settle();
  expect(server.sent.slice(before)).toEqual(['BookDetails_renameBookMutation', 'BookDetailsQuery']);
  await act(async () => root.unmount());
});
