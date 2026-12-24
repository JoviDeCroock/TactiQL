/**
 * Pages of the production build (`next build and next start`): server components and the data of
 * the operations they send by id, client components that hydrate without a request and that
 * mutations update, a feed and the inbox, a preload not awaited, errors, notFound(), a route
 * handler, the edge runtime, a route served from the cache and revalidated, router.refresh(), and
 * the request policies. Each page asks for each query once, by the server components, the HTML
 * pass or the browser.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Browser, type BrowserPage } from 'happy-dom';
import { expect, it } from 'vitest';
import { $, browserRequests, click, isHydrated, load, open, type Requests, requestsOf, text } from './browser';
import { calls, clear, log, names, root, type Server, toggle, until, untilAnswered, visit } from './harness';
import type { App } from './start';

/**
 * The inbox (src/app/inbox): a feed definition whose first page the server component fetches.
 * The HTML has it and the server's log has one request, the server component's. In a browser
 * (next start: happy-dom runs its client bundle, not next dev's) nothing more is asked on load,
 * "Load more" asks for page two, and Compose's todo shows at the top while the server, slow for
 * it, has not answered.
 */
export async function inbox(server: Server, browser?: Browser): Promise<void> {
  await clear(server);
  browserRequests.length = 0;
  const html = await (await fetch(`${server.url}/inbox`)).text();
  expect(html).toMatch(/<ol id="inbox"><li>[^<]+<\/li><li>[^<]+<\/li><\/ol>/);
  expect(await requestsOf(server)).toEqual({ server: ['queries_inboxPagesQuery'], html: [], browser: [] });
  if (!browser) return;

  const { page, requests } = await load(server, browser, '/inbox', (page) => isHydrated($(page, '#inbox')) && isHydrated($(page, '#compose button')));
  expect(requests).toEqual({ server: ['queries_inboxPagesQuery'], html: [], browser: [] });
  const items = () => [...page.mainFrame.document.querySelectorAll('#inbox li')].map((item) => item.textContent);
  expect(items()).toHaveLength(2);
  click(page, '#inbox-more');
  await until(() => items().length === 4, 10_000, () => page.virtualConsolePrinter.readAsString());
  expect(browserRequests).toEqual(['queries_inboxPagesQuery']);

  const input = $(page, '#compose input') as unknown as { value: string };
  input.value = 'Slow reply';
  let status: string | null = null;
  click(page, '#compose button');
  await until(() => {
    if (items()[0] === 'Slow reply') status ??= text(page, '#compose-status');
    return status !== null;
  }, 10_000, () => page.virtualConsolePrinter.readAsString());
  // Shown at once: the server had not answered yet.
  expect(status).toBe('Sending…');
  await until(() => text(page, '#compose-status') === 'Added “Slow reply”', 10_000, () => page.virtualConsolePrinter.readAsString());
  expect(items()[0]).toBe('Slow reply');
  expect(page.virtualConsolePrinter.readAsString()).not.toMatch(/error|hydrat/i);
  await page.close();
  // The todo goes again: the other tests see the todos as they were.
  const top = await (await fetch(`${server.url}/graphql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: 'query e2e_top { todoPages(first: 1) { edges { node { id text } } } }' }),
  })).json() as { data: { todoPages: { edges: { node: { id: string; text: string } }[] } } };
  const added = top.data.todoPages.edges[0]!.node;
  expect(added.text).toBe('Slow reply');
  await fetch(`${server.url}/graphql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: `mutation e2e_delete { deleteTodo(id: "${added.id}") }` }),
  });
}

/** A promise a server component started, streamed to a client component that reads it with use(). */
export function streamedPromise(app: App): void {
  it('streams a promise the server started to a client component that reads it with use(), with what it reads in the document', async () => {
    const { status, html, document } = await visit(app.server, '/e2e/streamed');
    expect(status).toBe(200);
    expect(html).toMatch(/<p id="streamed">[^<]+<!-- --> by <!-- -->[A-Z][a-z]+<\/p>/);
    expect(document).toMatch(/\w*StreamedReader_todo on Todo \{[^}]*author \{[^}]*name/);
  });
}

/** The tests of the production build's pages, after those of its visitors. */
export function pagesOnStart(app: App): void {
  it('<Hydrate> waits for a preload that was not awaited: the client component reads it without a request', async () => {
    const { page, requests } = await load(app.server, app.browser, '/e2e/preload', (page) => isHydrated($(page, '#live')));
    expect(text(page, '#live')).toMatch(/^(OPEN|DONE)$/);
    expect(requests).toEqual({ server: ['queries_todoByIdQuery'], html: [], browser: [] });
    await page.close();
  });

  it('a fetch that fails shows error.tsx after loading.tsx, and the browser does not ask again', async () => {
    const { page, requests } = await load(app.server, app.browser, '/e2e/failing', (page) => $(page, '#failed') !== null);
    expect($(page, '#never')).toBeNull();
    expect(requests).toEqual({ server: ['queries_todoByIdQuery'], html: [], browser: [] });
    await page.close();
  });

  it('renders one client component twice on one user with two sizes, the second under keys of its own passed across the boundary', async () => {
    const manifest: Record<string, string> = JSON.parse(readFileSync(join(root, 'persisted-operations.json'), 'utf8'));
    const document = Object.values(manifest).find((each) => each.includes('e2e_faces_page_leadQuery'))!;
    expect(document).toMatch(/avatar_8958ccf1: avatar\(size: 24\)/);
    expect(document).toMatch(/avatar_(?!8958ccf1)[0-9a-f]{8}: avatar\(size: 96\)/);
    const html = await (await fetch(`${app.server.url}/e2e/faces`)).text();
    const sizes = [...(/<p id="faces">(.*?)<\/p>/.exec(html)?.[1] ?? '').matchAll(/src="[^"?]*\/(\d+)\?u=ada" width="(\d+)"/g)].map((match) => [match[1], match[2]]);
    expect(sizes).toEqual([['24', '24'], ['96', '96']]);
  });

  it('notFound() after a fetch that found nothing answers 404', async () => {
    const response = await fetch(`${app.server.url}/e2e/missing`);
    expect(response.status).toBe(404);
    expect(await response.text()).toMatch(/could not be found|404/i);
  });

  it('a route handler fetches with a client of its own', async () => {
    const response = await fetch(`${app.server.url}/e2e/json?id=t2`);
    expect(await response.json()).toEqual({ text: 'Wire up urql', author: 'Grace' });
  });

  it('renders a page on the edge runtime, hydrated without a request', async () => {
    const { page, requests } = await load(app.server, app.browser, '/e2e/edge', (page) => isHydrated($(page, '#live')));
    expect(text(page, '#live')).toBe(text(page, '#server'));
    expect(requests).toEqual({ server: ['queries_todoByIdQuery'], html: [], browser: [] });
    await page.close();
  });

  it('revalidates a route served from the cache: a later request shows what changed', async () => {
    const value = async () => /id="server">([A-Z]+)</.exec(await (await fetch(`${app.server.url}/e2e/static/t5`)).text())?.[1];
    const before = await value();
    await toggle(app.server, 't5');
    // Stale while it revalidates: once a second has passed, a request renders it again for the next.
    await untilAnswered(async () => (await value()) !== before, 15_000);
    await toggle(app.server, 't5');
  });

  it('a server action that throws: the client component that called it carries on', async () => {
    const { page } = await load(app.server, app.browser, '/e2e/action', (page) => isHydrated($(page, '#action')));
    click(page, '#action');
    await until(() => text(page, '#action') === 'failed', 10_000, () => page.virtualConsolePrinter.readAsString());
    await page.close();
  });

  it('serves a module whose helper the server calls and whose component only a client component renders', async () => {
    const html = await (await fetch(`${app.server.url}/e2e/mixed`)).text();
    expect(html).toContain('<h1 id="label">Server label</h1>');
    expect(html).toMatch(/<p id="panel">\d+<!-- --> todos<\/p>/);
  });

  it('renders server components with the data of the operations it sends, by id', async () => {
    await clear(app.server);
    const began = Date.now();
    const html = await (await fetch(`${app.server.url}/todos/t1`)).text();
    const ended = Date.now();
    // Server component, then a client component given a snapshot, then live readers, then the streamed boundary.
    expect(html).toContain('<h1 id="title">Write the compiler</h1>');
    expect(html).toMatch(/<p id="author"><img src="https:\/\/i.pravatar.cc\/32\?u=ada"[^>]*\/> by <!-- -->Ada<\/p>/);
    expect(html).toContain('<span id="status">OPEN</span>');
    // A server component renders the client component Avatar twice on the author: the second site's key crosses as a prop.
    expect(html).toContain('<p id="author-sizes"><img class="avatar" src="https://i.pravatar.cc/64?u=ada" alt="Ada" width="64" height="64"/><img class="avatar" src="https://i.pravatar.cc/24?u=ada" alt="Ada" width="24" height="24"/></p>');
    // Avatar at two sizes on one user, both client components: the header's 48, each row's 16 under a key of its own.
    expect(html).toContain('<p id="first-commenter"><img class="avatar" src="https://i.pravatar.cc/48?u=grace" alt="Grace" width="48" height="48"/></p>');
    expect(html).toContain('<li><img class="avatar" src="https://i.pravatar.cc/16?u=grace" alt="Grace" width="16" height="16"/>Looks good<!-- --> (<!-- -->Grace<!-- -->)</li>');
    expect(html).toMatch(/<p id="open-loading">.*<ul id="open"><li>Write the compiler<\/li>/s);
    // The page waits for the todo before it starts the other two side by side: those arrive in either order.
    // Each request whole on failure (who sent it, when): a request sent twice says by itself whose it was.
    const entries = await log(app.server);
    const said = JSON.stringify({ began, ended, entries: entries.map(({ query: _query, ...entry }) => entry) });
    const [first, ...rest] = calls(entries);
    expect(first, said).toEqual({ operation: 'queries_todoByIdQuery', variables: { id: 't1' }, persisted: true });
    expect(rest.sort((a, b) => a.operation.localeCompare(b.operation)), said).toEqual([
      { operation: 'queries_commentsOfQuery', variables: { id: 't1' }, persisted: true },
      { operation: 'queries_slowOpenTodosQuery', variables: {}, persisted: true },
    ]);
  });

  it('passes a fetched list of union members to a client component, fetched with Promise.all', async () => {
    const response = await fetch(`${app.server.url}/search?q=a`);
    const html = await response.text();
    expect(response.status, html).toBe(200);
    expect(html).toContain('<p id="count">5<!-- --> of <!-- -->5</p>');
    expect(html).toContain('<ul id="results"><li>Ship persisted operations<!-- --> (<!-- -->OPEN<!-- -->)</li>');
    expect(html).toContain('<li>Ada</li><li>Grace</li></ul>');
  });

  it('hydrates in the browser without a request, and mutations update the live readers', async () => {
    await clear(app.server);
    const page = await open(app.browser, `${app.server.url}/todos/t1`, (page) => isHydrated($(page, '#toggle')) && isHydrated($(page, '#open')));
    // Once each, the todo first: the page starts the other two side by side, and they arrive in either order.
    const [first, ...rest] = names(await log(app.server));
    expect([first, ...rest.sort()]).toEqual(['queries_todoByIdQuery', 'queries_commentsOfQuery', 'queries_slowOpenTodosQuery']);
    expect(text(page, '#status')).toBe('OPEN');
    expect(text(page, '#comments')).toBe('Looks good (Grace)Ship it (Ada)');
    const avatars = () => [...page.mainFrame.document.querySelectorAll('img.avatar')].map((img) => img.getAttribute('src'));
    const sizes = ['https://i.pravatar.cc/64?u=ada', 'https://i.pravatar.cc/24?u=ada', 'https://i.pravatar.cc/48?u=grace', 'https://i.pravatar.cc/16?u=grace', 'https://i.pravatar.cc/16?u=ada'];
    expect(avatars()).toEqual(sizes);

    await clear(app.server);
    click(page, '#toggle');
    await until(() => text(page, '#status') === 'DONE', 10_000);
    await untilAnswered(async () => {
      const sent = names(await log(app.server));
      return ['queries_commentsOfQuery', 'queries_slowOpenTodosQuery', 'queries_todoByIdQuery'].every((name) => sent.includes(name));
    }, 10_000);
    // The comments asked again by the tab's client: each site keeps its own size.
    expect(avatars()).toEqual(sizes);
    // The mutation from the tab, then the queries its result cannot patch in full, asked again by the tab's client: a list
    // of todos, the comments (a list the result lacks), and the todo, of which the result has the id and the status: `tactiql print LiveStatus_toggleTodoMutation`.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(names(await log(app.server)).sort()).toEqual(['LiveStatus_toggleTodoMutation', 'queries_commentsOfQuery', 'queries_slowOpenTodosQuery', 'queries_todoByIdQuery']);

    await clear(app.server);
    click(page, '#toggle-server');
    await until(() => text(page, '#status') === 'OPEN', 10_000, () => page.virtualConsolePrinter.readAsString());
    expect(names(await log(app.server))).toContain('actions_toggleOnServer_toggleTodoMutation');
    expect(page.virtualConsolePrinter.readAsString()).not.toMatch(/error|hydrat/i);
    await page.close();
  });

  it('loads a feed in a client component and its next page', async () => {
    await clear(app.server);
    const page = await open(app.browser, app.server.url, (page) => isHydrated($(page, '#feed')) && $(page, '#more') !== null);
    expect(text(page, '#todos')).toContain('Write the compiler');
    expect($(page, '#feed')!.children.length).toBe(2);
    click(page, '#more');
    await until(() => $(page, '#feed')!.children.length === 4, 10_000);
    // Page one preloaded by the page on the server, the next from the browser.
    expect(names(await log(app.server)).filter((name) => name === 'queries_inboxPagesQuery').length).toBeGreaterThanOrEqual(2);
    await page.close();
  });

  it('the inbox: page one from the server, "Load more" from the browser, a new todo shown at its top while it is added', async () => {
    await inbox(app.server, app.browser);
  });

  it('asks for each query once per page: server components, the HTML pass and the browser', async () => {
    const pages: [string, (page: BrowserPage) => boolean, Requests][] = [
      // The feed's page one, preloaded by the page with the request's api beside its list: Feed reads
      // what <Hydrate> sent, so the HTML pass asks nothing (it would ask without the api's
      // credentials, which development warns about) and neither does the browser.
      ['/', (page) => isHydrated($(page, '#feed')), { server: ['queries_allTodosQuery', 'queries_inboxPagesQuery'], html: [], browser: [] }],
      [
        '/todos/t1',
        (page) => isHydrated($(page, '#toggle')) && isHydrated($(page, '#open')),
        { server: ['queries_todoByIdQuery', 'queries_commentsOfQuery', 'queries_slowOpenTodosQuery'], html: [], browser: [] },
      ],
      ['/search?q=a', (page) => isHydrated($(page, '#results')), { server: ['queries_searchForQuery', 'queries_allTodosQuery'], html: [], browser: [] }],
      ['/e2e/client-only', (page) => isHydrated($(page, '#live')), { server: [], html: ['queries_todoByIdQuery'], browser: [] }],
      ['/e2e/streamed', (page) => isHydrated($(page, '#streamed')), { server: ['queries_todoByIdQuery'], html: [], browser: [] }],
      ['/e2e/mixed', (page) => isHydrated($(page, '#panel')), { server: [], html: ['queries_allTodosQuery'], browser: [] }],
      // A feed definition's page one, fetched by the page's server component: Inbox and Compose read what <Hydrate> sent.
      ['/inbox', (page) => isHydrated($(page, '#inbox')) && isHydrated($(page, '#compose button')), { server: ['queries_inboxPagesQuery'], html: [], browser: [] }],
    ];
    for (const [path, ready, expected] of pages) {
      const { page, requests } = await load(app.server, app.browser, path, ready);
      // Once each: a page's server components may start theirs side by side, in any order.
      expect({ path, ...requests, server: [...requests.server].sort() }).toEqual({ path, ...expected, server: [...expected.server].sort() });
      expect(page.virtualConsolePrinter.readAsString(), path).not.toMatch(/error|hydrat/i);
      await page.close();
    }
  });

  it('a <Hydrate> in a boundary that streams later gives its readers the newer result, and every reader shows it', async () => {
    const { page, requests } = await load(app.server, app.browser, '/e2e/nested', (page) => isHydrated($(page, '#second-live')));
    const first = text(page, '#first-server');
    const second = text(page, '#second-server');
    expect(first).not.toBe(second);
    expect(text(page, '#second-live')).toBe(second);
    expect(text(page, '#first-live')).toBe(second);
    expect(requests).toEqual({ server: ['queries_todoByIdQuery', 'e2e_nested_page_Later_toggleTodoMutation', 'queries_todoByIdQuery'], html: [], browser: [] });
    await page.close();
  });

  it('router.refresh() and a navigation give the live readers what the server components show, without a request', async () => {
    const { page } = await load(app.server, app.browser, '/e2e/refresh', (page) => isHydrated($(page, '#refresh')));
    expect(text(page, '#live')).toBe(text(page, '#server'));
    for (const action of ['#refresh', '#navigate']) {
      const before = text(page, '#server');
      await toggle(app.server, 't4');
      browserRequests.length = 0;
      click(page, action);
      await until(() => text(page, '#server') !== before, 10_000, () => `${action}: ${text(page, '#server')}`);
      await until(() => text(page, '#live') === text(page, '#server'), 5_000, () => `${action}: live ${text(page, '#live')}, server ${text(page, '#server')}`);
      expect(browserRequests, action).toEqual([]);
    }
    expect(text(page, '#view')).toBe('2');
    await page.close();
  });

  it.each(['network-only', 'cache-and-network'])('renders what <Hydrate> sent first under %s, on the server and in the browser', async (policy) => {
    const { page, requests } = await load(app.server, app.browser, `/e2e/policy?policy=${policy}`, (page) => isHydrated($(page, '#live')) && isHydrated($(page, '#bounded')));
    expect(text(page, '#live')).toBe(text(page, '#server'));
    expect(text(page, '#bounded')).toBe(text(page, '#server'));
    expect(text(page, '#live-count')).toBe(text(page, '#server-count'));
    expect({ ...requests, server: requests.server.sort() }).toEqual({ server: ['queries_allTodosQuery', 'queries_todoByIdQuery'], html: [], browser: [] });
    await page.close();
  });
}
