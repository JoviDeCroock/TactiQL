/**
 * The Next.js example, built and served, with Turbopack and with webpack. Heavy (a dozen
 * builds and dev servers): it runs with `pnpm test:e2e` in this directory, not in the
 * repository's `pnpm test`.
 *
 * The browser is happy-dom running the client bundle Next serves: hydration, clicks, and the
 * requests the tab makes (the GraphQL server's log, `GET /graphql`). The harness (the run's
 * journal, the servers, the waits), the tab and the routes the run writes are modules of their
 * own in `next/`.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Browser, type BrowserPage } from 'happy-dom';
import { isCall, wroteAfterScheduling, type TracedCall } from '@tactiql/next/loader';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared';
import { GENERATED } from './generated';
import { $, browserRequests, click, isHydrated, load, manifestOf, newBrowser, open, type Requests, requestsOf, shows, streamedLoad, text, visibleText, windowOf } from './next/browser';
import { ADDED, addIsland, addRoute, addShelled, addUnchecked, AUTHOR, AVATAR_48, BIGGER, FIXTURES_DIR, UNCHECKED_WAYS, writeFixtures } from './next/fixtures';
import { alive, build, type Bundler, calls, clear, compiled, COMPILING, edit, env, failParts, holdParts, JOURNAL, journal, leftoversIn, log, MARKER, names, nextBin, ownTsconfigs, parentOf, quietOf, releaseParts, removeOwnTsconfigs, root, running, runningDev, serve, type Server, type ServerState, stateOf, status, statusBefore, step, streaming, tactiqlBin, temporaryDir, testName, TIMINGS, timings, toggle, toggleBack, traced, treeOf, unjournal, until, untilAnswered, untilProgress, visit, writesOwed } from './next/harness';

// Before the first test (not as the file loads): a run whose -t matches nothing writes none.
beforeAll(writeFixtures);

/** The pages of the example and of the test's routes, for what may never reach them. */
const PAGES = ['/', '/todos/t1', '/search?q=a', '/e2e/policy', '/e2e/client-only', '/e2e/streamed', '/e2e/mixed', '/e2e/nested', '/e2e/refresh', '/e2e/private', '/e2e/static/t3', '/e2e/member'];

/** A page's HTML and its Flight payload (what a client-side navigation fetches). */
async function payloads(server: Server, path: string): Promise<{ html: string; flight: string }> {
  const html = await (await fetch(server.url + path)).text();
  const response = await fetch(`${server.url}${path}${path.includes('?') ? '&' : '?'}_rsc=e2e`, { headers: { RSC: '1' } });
  return { html, flight: await response.text() };
}

/**
 * Nothing of a server's connect() options beyond what the browser's client gets (url,
 * preferGetMethod, requestPolicy) is in any page: not its credentials, not the client
 * (React's development payload describes the props of server components, <Hydrate api> too).
 */
async function nothingOfTheServersOptions(server: Server, paths: readonly string[] = PAGES): Promise<void> {
  for (const path of paths) {
    const { html, flight } = await payloads(server, path);
    expect(flight, `${path}: a Flight payload`).toMatch(/^\d+:/m);
    for (const [what, text] of [['HTML', html], ['Flight', flight]] as const) {
      expect(text, `${path} (${what})`).not.toContain(MARKER);
      expect(text, `${path} (${what})`).not.toMatch(/user:\w+|fetchOptions|authorization/i);
    }
  }
}

/** Two requests at once, as two users: each sees only its own data, on the server and in what <Hydrate> sends. */
async function eachSeesItsOwn(server: Server): Promise<void> {
  const [alice, bob] = await Promise.all(['alice', 'bob'].map(async (user) => (await fetch(`${server.url}/e2e/private`, { headers: { 'x-user': user } })).text()));
  for (const [user, other, html] of [['alice', 'bob', alice!], ['bob', 'alice', bob!]] as const) {
    expect([/id="server">(\w+)</.exec(html)?.[1], /id="live">(\w+)</.exec(html)?.[1]], user).toEqual([user, user]);
    expect(html, user).not.toContain(other);
  }
}

/**
 * Two requests at once on one api made for every request (`shared: true`), their queries told
 * apart by a variable: each page (its HTML, with the Flight payload in it) holds its own result
 * only, also when the other's <Hydrate> rendered first, and its client component reads it.
 */
async function sharedApiEachItsOwn(server: Server): Promise<void> {
  const page = async (user: string) => (await fetch(`${server.url}/e2e/shared-variable`, { headers: { 'x-user': user } })).text();
  const alice = page('alice');
  // Bob's request comes while Alice's renders: his <Hydrate> renders before hers.
  await new Promise((resolve) => setTimeout(resolve, 100));
  const [aliceHtml, bobHtml] = await Promise.all([alice, page('bob')]);
  const shown = (html: string, id: string) => new RegExp(`id="${id}">([^<]+)<`).exec(html)?.[1];
  const [aliceTodo, bobTodo] = [shown(aliceHtml, 'server'), shown(bobHtml, 'server')];
  expect(aliceTodo).toBeTruthy();
  expect(bobTodo).toBeTruthy();
  expect(aliceTodo).not.toBe(bobTodo);
  expect([shown(aliceHtml, 'live'), shown(bobHtml, 'live')]).toEqual([aliceTodo, bobTodo]);
  expect(aliceHtml).not.toContain(bobTodo!);
  expect(bobHtml).not.toContain(aliceTodo!);
}

/**
 * A shared api in a shared 'use cache' component (Cache Components builds), its query told apart
 * by the component's argument: two visitors rendering at once each get a page with their own
 * result only, and the entry stored for one answers another only for the same argument (part of
 * the cache key), asking nothing and holding nothing of the other argument's result.
 */
async function sharedApiCached(server: Server): Promise<void> {
  const page = async (user: string) => (await fetch(`${server.url}/e2e/shared-cached`, { headers: { 'x-user': user } })).text();
  const shown = (html: string) => ['server', 'live'].map((id) => new RegExp(`id="${id}">([^<]+)<`).exec(html)?.[1]);
  const [T1, T2] = ['Write the compiler', 'Wire up urql'];
  await clear(server);
  const alice = page('alice');
  // Bob's entry renders while Alice's does.
  await new Promise((resolve) => setTimeout(resolve, 100));
  const [aliceHtml, bobHtml] = await Promise.all([alice, page('bob')]);
  expect(shown(aliceHtml)).toEqual([T1, T1]);
  expect(shown(bobHtml)).toEqual([T2, T2]);
  expect(aliceHtml).not.toContain(T2);
  expect(bobHtml).not.toContain(T1);
  // One request each: the HTML pass was given its result, and asked nothing.
  expect((await log(server)).map((entry) => entry.variables['id']).sort()).toEqual(['t1', 't2']);

  // Carol asks for t1: Alice's entry answers her, asking nothing; Bob's still answers t2.
  await clear(server);
  const carolHtml = await page('carol');
  expect(shown(carolHtml)).toEqual([T1, T1]);
  expect(carolHtml).not.toContain(T2);
  const bobAgain = await page('bob');
  expect(shown(bobAgain)).toEqual([T2, T2]);
  expect(bobAgain).not.toContain(T1);
  expect(await log(server)).toEqual([]);
}

/**
 * A signed-in visitor (a cookie) whose client component's query no server component
 * fetched: with clientComponentsAsVisitor the server's HTML pass sends it as the visitor, the
 * page holds the data, the browser does not ask again, the token is in no page, two visitors
 * at once never see each other's, and the process holds nothing of theirs once the responses
 * ended. Without the flag the HTML pass is anonymous (the API refuses it).
 */
async function signedIn(server: Server, browser?: Browser): Promise<void> {
  const as = (member: string) => ({ cookie: `member=${member}` });
  const pages = await Promise.all(['alice', 'bob'].map(async (member) => {
    const html = await (await fetch(`${server.url}/e2e/member`, { headers: as(member) })).text();
    const flight = await (await fetch(`${server.url}/e2e/member?_rsc=e2e`, { headers: { ...as(member), RSC: '1' } })).text();
    return { member, html, flight };
  }));
  for (const { member, html, flight } of pages) {
    const other = member === 'alice' ? 'bob' : 'alice';
    expect(/id="member">(\w+)</.exec(html)?.[1], member).toBe(member);
    expect(html, member).not.toContain(other);
    for (const text of [html, flight]) {
      expect(text, member).not.toMatch(/user:\w+|authorization|fetchOptions/i);
      expect(text, member).not.toContain(MARKER);
    }
  }
  const anonymous = await (await fetch(`${server.url}/e2e/member/anonymous`, { headers: as('alice') })).text();
  expect(anonymous).not.toContain('id="member"');
  expect(anonymous).toContain('id="pending"');
  // after() released every entry.
  await untilAnswered(async () => (await (await fetch(`${server.url}/e2e/visitors`)).json()) === 0, 10_000);

  // (happy-dom runs the client bundle of next start, not next dev's.)
  if (!browser) return;
  browser.defaultContext.cookieContainer.addCookies([{ key: 'member', value: 'carol', originURL: new URL(server.url), path: '/' }]);
  try {
    const { page, requests } = await load(server, browser, '/e2e/member', (page) => isHydrated($(page, '#member')));
    expect(text(page, '#member')).toBe('carol');
    // Sent by the HTML pass as the visitor (no server credentials), not again by the browser.
    expect(requests).toEqual({ server: [], html: ['viewer_meQuery'], browser: [] });
    // A server action's mutation is the member's: its api reads the cookie, as the page's does.
    click(page, '#add');
    await until(() => text(page, '#add') === 'carol', 10_000, () => page.virtualConsolePrinter.readAsString());
    // Signing out: the action deletes the cookie, then a full page load; the browser asks as an anonymous visitor, refused.
    click(page, '#sign-out');
    await until(() => $(page, '#anonymous') !== null && $(page, '#member') === null, 15_000, () =>
      `url ${page.mainFrame.url} member ${text(page, '#member')} cookies ${JSON.stringify(browser.defaultContext.cookieContainer.getCookies(new URL(server.url), false))} requests ${browserRequests} ${page.virtualConsolePrinter.readAsString()}`);
    expect(browserRequests).toContain('viewer_meQuery');
    await page.close();
  } finally {
    browser.defaultContext.cookieContainer.clearCookies();
  }
}

/**
 * The inbox (src/app/inbox): a feed definition whose first page the server component fetches.
 * The HTML has it and the server's log has one request, the server component's. In a browser
 * (next start: happy-dom runs its client bundle, not next dev's) nothing more is asked on load,
 * "Load more" asks for page two, and Compose's todo shows at the top while the server, slow for
 * it, has not answered.
 */
async function inbox(server: Server, browser?: Browser): Promise<void> {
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

/**
 * The pages of `<Later>` (see FIXTURES): a server component's `api.fetch`; a client component's
 * `startQuery()` under `<Hydrate>` that the server preloads (asked by the server); the same
 * without the preload (asked by the HTML pass, and by the browser on a navigation).
 */
/** A `<Later>` page of the fixtures: its path, the link to it on /e2e/later/start, its operation, the ids it shows, who asks. */
interface LaterPage {
  path: string;
  link: string;
  operation: string;
  title: string;
  comments: string;
  pending: string;
  failed: string;
  by: 'server' | 'html';
}

const LATER_PAGES: readonly LaterPage[] = [
  { path: '/e2e/later/server', link: '#to-later-server', operation: 'later_queries_laterTodoQuery', title: 'title', comments: 'comments', pending: 'pending', failed: 'failed', by: 'server' },
  { path: '/e2e/later/client', link: '#to-later-client', operation: 'later_queries_laterLiveQuery', title: 'client-title', comments: 'client-comments', pending: 'client-pending', failed: 'client-failed', by: 'server' },
  { path: '/e2e/later/browser', link: '#to-later-browser', operation: 'later_queries_laterLiveQuery', title: 'browser-title', comments: 'browser-comments', pending: 'browser-pending', failed: 'browser-failed', by: 'html' },
] as const;
const COMMENTS = 'Looks goodShip it';

/** The example server answers a document with `@defer` in parts: multipart/mixed, the first payload, then the part. */
async function answersInParts(server: Server): Promise<void> {
  const response = await fetch(`${server.url}/graphql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'multipart/mixed' },
    body: JSON.stringify({ query: 'query e2e_parts { todo(id: "t1") { text ... @defer(label: "comments") { comments(first: 1) { body } } } }' }),
  });
  expect(response.headers.get('content-type')).toMatch(/^multipart\/mixed; boundary="-"/);
  const body = await response.text();
  expect(body.match(/Content-Type: application\/json/g)).toHaveLength(2);
  expect(body.indexOf('"hasNext":true')).toBeLessThan(body.indexOf('Looks good'));
  expect(body).toMatch(/"hasNext":false[^]*\r\n-----\r\n$/);
}

/**
 * Each `<Later>` page's HTML streams the first part before the part arrives: the comments held,
 * the title and the pending fallback are in the HTML within ten times the page's complete render
 * (warm), counted from the first payload the server sent.
 */
async function streamsTheFirstPartFirst(server: Server, pages: readonly LaterPage[] = LATER_PAGES): Promise<void> {
  const streamed: Record<string, string> = {};
  for (const later of pages) {
    await (await fetch(server.url + later.path)).text();
    const started = Date.now();
    expect(await (await fetch(server.url + later.path)).text(), later.path).toContain(`<ul id="${later.comments}"><li>Looks good</li>`);
    const quiet = Date.now() - started;
    await clear(server);
    await holdParts(server);
    let page: ReturnType<typeof streaming> | undefined;
    try {
      page = streaming(server.url + later.path);
      await untilProgress(async () => (await log(server)).some((entry) => entry.operation === later.operation && entry.payloads === 1), server.output, { quiet: 60_000, cap: 180_000 });
      const sent = Date.now();
      try {
        await until(() => page!.text().includes(`id="${later.title}"`), Math.max(10 * quiet, 2_000));
        streamed[later.path] = page.text().includes(`id="${later.pending}"`) && !page.text().includes('Looks good') ? 'first part, then the part' : `the first part without its pending fallback: ${page.text().slice(-300)}`;
      } catch {
        streamed[later.path] = `nothing of the first part ${Date.now() - sent}ms after it was sent (complete, the page takes ${quiet}ms)`;
      }
    } finally {
      await releaseParts(server);
    }
    expect(await page.done, later.path).toContain(`<ul id="${later.comments}"><li>Looks good</li>`);
  }
  expect(streamed).toEqual(Object.fromEntries(pages.map((later) => [later.path, 'first part, then the part'])));
}

/**
 * Whether the element with this id shows once a streamed HTML document finished: it is in it,
 * and not in the fallback of a Suspense boundary whose content a later script reveals (React's
 * `$RC("B:n", ...)`).
 */
function showsOnceStreamed(html: string, id: string): boolean {
  const at = html.indexOf(`id="${id}"`);
  if (at < 0) return false;
  const before = html.slice(0, at);
  const opened = [...before.matchAll(/<!--\$\?--><template id="(B:\d+)"><\/template>/g)].at(-1);
  if (!opened || before.slice(opened.index).includes('<!--/$-->')) return true;
  return !html.includes(`$RC("${opened[1]}"`);
}

/**
 * Each `<Later>` page's HTML, once the stream has finished, has the part and shows no pending
 * fallback (a streamed shell's is replaced by the part), asking once (the server component, or
 * the HTML pass), and the script `<Hydrate>` sends has the part for the browser; its Flight payload (what a soft navigation fetches) has the
 * part too. (Development's client does not run in happy-dom: Turbopack's chunks need
 * `document.currentScript`. `hydratesLater` runs the browser on next start.)
 */
async function laterInPayloads(server: Server): Promise<void> {
  await answersInParts(server);
  for (const later of LATER_PAGES) {
    await clear(server);
    const html = await (await fetch(server.url + later.path)).text();
    expect(html, later.path).toContain(`<ul id="${later.comments}"><li>Looks good</li><li>Ship it</li></ul>`);
    // A streamed shell may hold the pending fallback: the part's segment replaces it ($RC).
    expect(showsOnceStreamed(html, later.pending), later.path).toBe(false);
    if (later.by === 'html') expect(html, later.path).toMatch(/Looks good[^<]*<\/script>|<script>[^<]*Looks good/);
    expect((await log(server)).map((entry) => [entry.operation, entry.credentials, entry.payloads]), later.path).toEqual([[later.operation, later.by === 'server', 2]]);
    await clear(server);
    const flight = await (await fetch(`${server.url}${later.path}?_rsc=e2e`, { headers: { RSC: '1' } })).text();
    expect(flight, later.path).toMatch(/^\d+:/m);
    // Without a preload the client component's query is not in it: the browser asks (see hydratesLater).
    if (later.by === 'server') expect(flight, later.path).toContain('Looks good');
    else expect(flight, later.path).not.toContain('Looks good');
    expect(names(await log(server)), later.path).toEqual(later.by === 'server' ? [later.operation] : []);
  }
}

/**
 * Each `<Later>` page once the stream has finished: the HTML has the part, the browser hydrates
 * it without a request and without an error. A soft navigation renders the part from the
 * server's payload, the browser asking nothing; without a preload the browser asks, and shows
 * the first part, then the part.
 */
async function hydratesLater(server: Server, browser: Browser): Promise<void> {
  await answersInParts(server);
  for (const later of LATER_PAGES) {
    const { page, requests } = await load(server, browser, later.path, (page) => isHydrated($(page, `#${later.comments}`)));
    expect(text(page, `#${later.comments}`), later.path).toBe(COMMENTS);
    expect($(page, `#${later.pending}`), later.path).toBeNull();
    expect(requests, later.path).toEqual({ server: later.by === 'server' ? [later.operation] : [], html: later.by === 'html' ? [later.operation] : [], browser: [] });
    expect(page.virtualConsolePrinter.readAsString(), later.path).not.toMatch(/error|hydrat/i);
    await page.close();
  }
  for (const later of LATER_PAGES) {
    const { page } = await load(server, browser, '/e2e/later/start', (page) => isHydrated($(page, later.link)));
    await clear(server);
    browserRequests.length = 0;
    // Without a preload the browser asks: a first load in the browser, the part held, shows the
    // first part and the pending fallback, then the part.
    const browserAsks = later.by === 'html';
    if (browserAsks) await holdParts(server);
    try {
      click(page, later.link);
      if (browserAsks) {
        await until(() => $(page, `#${later.title}`) !== null && $(page, `#${later.pending}`) !== null, 15_000, () => `${later.link}: ${browserRequests} ${page.virtualConsolePrinter.readAsString()}`);
        expect($(page, `#${later.comments}`), later.link).toBeNull();
      }
    } finally {
      await releaseParts(server);
    }
    await until(() => text(page, `#${later.comments}`) === COMMENTS, 15_000, () => `${later.link}: ${browserRequests} ${page.virtualConsolePrinter.readAsString()}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(browserRequests, later.link).toEqual(browserAsks ? [later.operation] : []);
    expect(names(await log(server)), later.link).toEqual([later.operation]);
    expect(page.virtualConsolePrinter.readAsString(), later.link).not.toMatch(/error|hydrat/i);
    await page.close();
  }
}

/** Next's router state tree for a route under /e2e, as it sends it with a request for a payload. */
function routerTree(...segments: string[]): string {
  let tree: unknown[] = ['__PAGE__', {}];
  for (const segment of [...segments].reverse()) tree = [segment, { children: tree }];
  return encodeURIComponent(JSON.stringify(['', { children: ['e2e', { children: tree }] }, null, 'refetch']));
}

/**
 * What Next's prefetches of a `<Later>` page hold. The prefetch of a dynamic route (`<Link>`'s
 * default, `next-router-prefetch: 1`) renders only up to its loading boundary: it asks nothing
 * and holds nothing of the data. A full prefetch (`prefetch={true}`) is the navigation's request
 * made ahead: it ends once the part came, and holds it.
 */
async function prefetchesLater(server: Server): Promise<void> {
  const later = LATER_PAGES[0];
  const headers = { rsc: '1', 'next-router-state-tree': routerTree('later', 'server') };
  await clear(server);
  const partial = await (await fetch(server.url + later.path, { headers: { ...headers, 'next-router-prefetch': '1' } })).text();
  expect(partial).toMatch(/^\d+:/m);
  expect(partial).not.toContain('Looks good');
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(await log(server)).toEqual([]);
  await holdParts(server);
  let full: ReturnType<typeof streaming> | undefined;
  try {
    full = streaming(server.url + later.path, { headers });
    await untilProgress(async () => (await log(server)).some((entry) => entry.operation === later.operation && entry.payloads === 1), server.output, { quiet: 60_000, cap: 180_000 });
  } finally {
    await releaseParts(server);
  }
  expect(await full.done).toContain('Looks good');
  expect(names(await log(server))).toEqual([later.operation]);
}

/**
 * Cache Components around a fetch in parts. A shared `'use cache'` stores the complete result:
 * the part held, the entry waits for it, and another visitor's request is answered from the
 * entry, part and all, asking nothing. A runtime prefetch (`next-router-prefetch: 2`) of a
 * `'use cache: private'` waits for the part and holds it.
 */
/** The ids of a `<Later>` page under 'use cache' that a response's HTML has, outside React's hidden streamed content. */
const CACHED_IDS = ['hole', 'title', 'pending', 'comments', 'failed', 'cached-error'];
function cachedIdsIn(html: string): string {
  const shown = html.replace(/<div hidden[^>]*>[\s\S]*?<\/div>/g, '');
  return CACHED_IDS.filter((id) => shown.includes(`id="${id}"`)).join(',') || 'none';
}

/** What `next build` printed about a route: its row in the route table, or what a failed build said of it and of the part. */
function buildSays(output: string, route: string): string {
  const lines = output.split('\n').map((line) => line.trim());
  const row = lines.find((line) => new RegExp(`\\s${route.replaceAll('/', '\\/')}(\\s|$)`).test(line));
  if (row) return row.replace(/^[├└┌│]\s*/, '').replace(/\s+/g, ' ');
  const named = [...new Set(lines.filter((line) => line.includes(route)))];
  // The part's error, once (each prerender worker that tried says it).
  const error = lines.find((line) => /comments service is down/.test(line));
  return [...named, ...(error ? [error] : [])].join(' | ');
}

/**
 * `<Later>` under a shared 'use cache' at a request (`/e2e/later-cached-fails`, todo t3): the
 * part's field errors (PATCH /graphql?fail) at the first visit, then the comments come back.
 * At each step what the HTML has, what the browser shows once hydrated, and what the example
 * server answered.
 */
async function cachedLaterFails(server: Server, browser: Browser): Promise<Record<string, string>> {
  const seen: Record<string, string> = {};
  const visit = async (step: string) => {
    await clear(server);
    browserRequests.length = 0;
    const response = await fetch(`${server.url}/e2e/later-cached-fails`);
    const html = await response.text();
    await new Promise((resolve) => setTimeout(resolve, 500));
    const server_ = names(await log(server)).join(' ') || 'nothing';
    const { page } = await load(server, browser, '/e2e/later-cached-fails', (page) => $(page, '#title') !== null || $(page, '#cached-error') !== null || $(page, '#failed') !== null);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const shown = shows(page, CACHED_IDS);
    await page.close();
    await clear(server);
    seen[step] = `${response.status}, the HTML has ${cachedIdsIn(html)}, asked ${server_}; the browser shows ${shown}, asked ${browserRequests.join(' ') || 'nothing'}`;
  };
  await failParts(server);
  try {
    await visit('failing');
  } finally {
    await releaseParts(server);
  }
  await visit('then not failing');
  await visit('again');
  seen.open = String((await stateOf(server)).open);
  return seen;
}

async function cachesLater(server: Server): Promise<void> {
  const html = (path: string, member: string) => fetch(server.url + path, { headers: { cookie: `member=${member}` } }).then((response) => response.text());
  // The shared cache: filled while the part is held, then a request it answers.
  await clear(server);
  await holdParts(server);
  let filled: Promise<string> | undefined;
  try {
    filled = html('/e2e/later-cached', 'alice');
    await untilProgress(async () => (await log(server)).some((entry) => entry.operation === 'later_queries_laterTodoQuery' && entry.payloads === 1), server.output, { quiet: 60_000, cap: 180_000 });
  } finally {
    await releaseParts(server);
  }
  expect(await filled).toContain('<ul id="comments"><li>Looks good</li><li>Ship it</li></ul>');
  await clear(server);
  await holdParts(server);
  try {
    // Another visitor, the part held: the entry answers, whole.
    const cached = await html('/e2e/later-cached', 'bob');
    expect(cached).toContain('<ul id="comments"><li>Looks good</li><li>Ship it</li></ul>');
    expect(cached).not.toContain('id="pending"');
    expect(await log(server)).toEqual([]);
  } finally {
    await releaseParts(server);
  }
  // The private cache in a runtime prefetch, the part held: the prefetch ends once it came, and holds it.
  await clear(server);
  await holdParts(server);
  let prefetched: ReturnType<typeof streaming> | undefined;
  try {
    prefetched = streaming(`${server.url}/e2e/later-private`, { headers: { rsc: '1', 'next-router-state-tree': routerTree('later-private'), 'next-router-prefetch': '2' } });
    await untilProgress(async () => (await log(server)).some((entry) => entry.operation === 'later_queries_laterTodoQuery' && entry.payloads === 1), server.output, { quiet: 60_000, cap: 180_000 });
  } finally {
    await releaseParts(server);
  }
  const body = await prefetched.done;
  expect(body).toMatch(/^\d+:/m);
  expect(body).toContain('Looks good');
  expect(names(await log(server))).toEqual(['later_queries_laterTodoQuery']);
}

/**
 * `startQuery(todo)` in each row of a server component's list (`/e2e/again`): the HTML pass asks
 * once per row, all at once (the rows' requests all reach the server while the first is held),
 * and the HTML has each row's answer. With `browser`: the browser hydrates the rows from what
 * `<Hydrate>` sent, without a request; a soft navigation, whose payload has the list but not the
 * rows' queries (the HTML pass made them), asks once per row in the browser.
 */
async function rowsAskAgain(server: Server, browser?: Browser): Promise<void> {
  const ROWS = 3;
  await (await fetch(`${server.url}/e2e/again`)).text();
  await clear(server);
  await holdParts(server);
  let page: ReturnType<typeof streaming> | undefined;
  try {
    page = streaming(`${server.url}/e2e/again`);
    await untilProgress(async () => names(await log(server)).filter((name) => name === 'RowQuery').length === ROWS, server.output, { quiet: 60_000, cap: 180_000 });
  } finally {
    await releaseParts(server);
  }
  const html = await page.done;
  expect(html.match(/<li id="row-t\d+">[^<]+<!-- --> by <!-- -->[A-Z][a-z]+<!-- -->: <!-- -->Looks good<\/li>/g)).toHaveLength(ROWS);
  const entries = await log(server);
  expect(entries.map((entry) => [entry.operation, entry.credentials])).toEqual([['again_queries_againTodosQuery', true], ...Array.from({ length: ROWS }, () => ['RowQuery', false])]);
  expect(new Set(entries.slice(1).map((entry) => entry.variables.id)).size).toBe(ROWS);
  if (!browser) return;
  const { page: hydrated, requests } = await load(server, browser, '/e2e/again', (page) => isHydrated($(page, '#row-t1')));
  expect(requests.browser).toEqual([]);
  expect(text(hydrated, '#row-t1')).toMatch(/ by [A-Z][a-z]+: Looks good$/);
  expect(hydrated.virtualConsolePrinter.readAsString()).not.toMatch(/error|hydrat/i);
  await hydrated.close();
  const { page: start } = await load(server, browser, '/e2e/again/start', (page) => isHydrated($(page, '#to-again')));
  await clear(server);
  browserRequests.length = 0;
  click(start, '#to-again');
  await until(() => (text(start, '#rows') ?? '').split('Looks good').length === ROWS + 1, 15_000, () => `${browserRequests} ${start.virtualConsolePrinter.readAsString()}`);
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(browserRequests).toEqual(Array.from({ length: ROWS }, () => 'RowQuery'));
  expect(start.virtualConsolePrinter.readAsString()).not.toMatch(/error|hydrat/i);
  await start.close();
}

/** The harness: a page that streams today (`<Suspense>` around a held fetch) hydrates its shell, then the rest as it comes, asking nothing in the browser. */
async function streamedLoadWorks(server: Server, browser: Browser): Promise<void> {
  const url = `${server.url}/e2e/later/suspended`;
  await (await fetch(url)).text();
  await clear(server);
  browserRequests.length = 0;
  await holdParts(server);
  let loaded: Awaited<ReturnType<typeof streamedLoad>> | undefined;
  try {
    loaded = await streamedLoad(browser, url, { shell: 'id="slow-loading"', hydrated: (page) => isHydrated($(page, '#shell')), timeout: await quietOf(`${server.url}/e2e/later/start`) });
    expect($(loaded.page, '#slow-comments')).toBeNull();
  } finally {
    await releaseParts(server);
  }
  await loaded.rest;
  const page = loaded.page;
  await until(() => text(page, '#slow-comments') === COMMENTS && isHydrated($(page, '#slow-comments')), 15_000, () => `${text(page, 'main')} ${page.virtualConsolePrinter.readAsString()}`);
  expect(browserRequests).toEqual([]);
  expect(page.virtualConsolePrinter.readAsString()).not.toMatch(/error|hydrat/i);
  await page.close();
}

/**
 * Each `<Later>` page streamed, its shell hydrated before the part's HTML arrived (a slow part):
 * the first part and the pending fallback show and hydrate, then the part, the browser asking
 * nothing.
 */
async function slowPartHydrates(server: Server, browser: Browser, pages: readonly LaterPage[] = LATER_PAGES): Promise<void> {
  for (const later of pages) {
    const url = server.url + later.path;
    const timeout = await quietOf(url);
    await clear(server);
    browserRequests.length = 0;
    await holdParts(server);
    let loaded: Awaited<ReturnType<typeof streamedLoad>> | undefined;
    try {
      loaded = await streamedLoad(browser, url, { shell: `id="${later.pending}"`, hydrated: (page) => isHydrated($(page, `#${later.title}`)), timeout });
      expect($(loaded.page, `#${later.comments}`), later.path).toBeNull();
    } finally {
      await releaseParts(server);
    }
    await loaded.rest;
    const page = loaded.page;
    await until(() => text(page, `#${later.comments}`) === COMMENTS && isHydrated($(page, `#${later.comments}`)), 15_000, () => `${later.path}: ${text(page, 'main')} ${page.virtualConsolePrinter.readAsString()}`);
    expect($(page, `#${later.pending}`), later.path).toBeNull();
    expect(browserRequests, later.path).toEqual([]);
    expect(page.virtualConsolePrinter.readAsString(), later.path).not.toMatch(/error|hydrat/i);
    await page.close();
  }
}

/** Whether the example server has sent the first part (or all) of `operation`. */
const sentFirstPart = async (server: Server, operation: string, payloads = 1) => (await log(server)).filter((entry) => entry.operation === operation && (entry.payloads ?? 0) >= payloads).length;

/**
 * Back and forward: each `<Later>` page reached by a link from `/e2e/later/start` with the part
 * held, left (history back) while the part is still open, and come back to (forward), once with
 * the part still held and once with it released while away. On return the page shows what it
 * showed (the first part and the pending fallback, never its Suspense boundary's fallback), and
 * the part when it comes. A part still coming on the server's stream is asked for by nobody again;
 * the browser's own response (a client component without a preload) ended with its last reader, so
 * the browser asks once more, the kept first part showing meanwhile.
 */
async function backAndForward(server: Server, browser: Browser): Promise<void> {
  const seen: Record<string, string> = {};
  const expected: Record<string, unknown> = {};
  for (const later of LATER_PAGES) {
    // The Suspense boundary's fallback of the client components' pages (client-loading, browser-loading).
    const ids = [later.title, later.pending, later.comments, ...(later.title === 'title' ? [] : [later.title.replace('title', 'loading')])];
    for (const away of ['held', 'released'] as const) {
      const key = `${later.path}, the part ${away} while away`;
      const browserAsks = later.by === 'html';
      // The browser's own response (asked after the navigation) ended with its last reader: back, the
      // first part the cache kept shows with the part pending while the browser asks once more.
      // Released while away, the new response's part is not held: it may be in before the page is read.
      const asked = `asked: server ${later.operation} ${later.operation}, browser ${later.operation} ${later.operation}`;
      expected[key] = browserAsks
        ? away === 'held'
          ? `left: ${later.title},${later.pending}; back: ${later.title},${later.pending}; then ${later.title},${later.comments}; ${asked}`
          : expect.stringMatching(new RegExp(`^left: ${later.title},${later.pending}; back: (${later.title},${later.pending}; then )?${later.title},${later.comments}; ${asked}$`))
        : `left: ${later.title},${later.pending}; back: ${away === 'held' ? `${later.title},${later.pending}; then ` : ''}${later.title},${later.comments}; asked: server ${later.operation}, browser nothing`;
      const { page } = await load(server, browser, '/e2e/later/start', (page) => isHydrated($(page, later.link)));
      await clear(server);
      browserRequests.length = 0;
      await holdParts(server);
      const steps: string[] = [];
      try {
        click(page, later.link);
        await until(() => $(page, `#${later.title}`) !== null, 15_000, () => `${key}: no first part. ${page.virtualConsolePrinter.readAsString()}`);
        steps.push(`left: ${shows(page, ids)}`);
        windowOf(page).history.back();
        await until(() => $(page, later.link) !== null && $(page, `#${later.title}`) === null, 15_000, () => `${key}: not back on the start page`);
        if (away === 'released') {
          await releaseParts(server);
          await untilProgress(async () => (await sentFirstPart(server, later.operation, 2)) > 0, server.output, { quiet: 60_000, cap: 180_000 });
        }
        windowOf(page).history.forward();
        try {
          await until(() => $(page, later.link) === null && ids.some((id) => $(page, `#${id}`) !== null), 15_000);
        } catch {
          const where = (page.mainFrame.window as unknown as { location: { pathname: string } }).location.pathname;
          steps.push(`back: nothing of the page 15 s on (at ${where}, ${$(page, later.link) ? 'the start page shown' : shows(page, ids)}; the server asked ${names(await log(server)).join(' ') || 'nothing'})`);
          await releaseParts(server);
          await until(() => $(page, `#${later.comments}`) !== null, 15_000).then(() => steps.push(`after the release: ${shows(page, ids)}`), () => steps.push('nor after the release'));
        }
        const back = shows(page, ids);
        if (steps.length > 1) {
          // Recorded above.
        } else if (away === 'held') {
          await releaseParts(server);
          await until(() => $(page, `#${later.comments}`) !== null, 15_000, () => `${key}: no part after the release`);
          steps.push(`back: ${back}; then ${shows(page, ids)}`);
        } else {
          try {
            await until(() => $(page, `#${later.comments}`) !== null, 15_000);
            steps.push(`back: ${back === shows(page, ids) ? back : `${back}; then ${shows(page, ids)}`}`);
          } catch {
            steps.push(`back: ${back}, and no part 15 s on`);
          }
        }
      } finally {
        await releaseParts(server);
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
      steps.push(`asked: server ${names(await log(server)).join(' ') || 'nothing'}, browser ${browserRequests.join(' ') || 'nothing'}`);
      seen[key] = steps.join('; ');
      await page.close();
    }
  }
  expect(seen).toEqual(expected);
}

/**
 * A full prefetch (`router.prefetch(href, { kind: 'full' })`, what `<Link prefetch>` does) of
 * each `<Later>` page the server asks for, then a click on the link: once with the prefetch
 * complete before the click, once with the part still held when the link is clicked (the
 * prefetch came before the click, the part after). The page shows the first part, then the part;
 * the query is asked once, by the prefetch, and never by the browser.
 */
async function prefetchThenClick(server: Server, browser: Browser): Promise<void> {
  const seen: Record<string, string> = {};
  const expected: Record<string, string> = {};
  for (const later of LATER_PAGES.filter((later) => later.by === 'server')) {
    const ids = [later.title, later.pending, later.comments];
    for (const part of ['came before the click', 'held at the click'] as const) {
      const key = `${later.path}, the part ${part}`;
      expected[key] = `${part === 'held at the click' ? `clicked: ${later.title},${later.pending}; then ` : 'clicked: '}${later.title},${later.comments}; asked: server ${later.operation}, browser nothing`;
      const prefetch = `#prefetch-later-${later.path.split('/').pop()}`;
      const { page } = await load(server, browser, '/e2e/later/start', (page) => isHydrated($(page, prefetch)));
      await clear(server);
      browserRequests.length = 0;
      if (part === 'held at the click') await holdParts(server);
      const steps: string[] = [];
      try {
        click(page, prefetch);
        await untilProgress(async () => (await sentFirstPart(server, later.operation, part === 'held at the click' ? 1 : 2)) > 0, server.output, { quiet: 60_000, cap: 180_000 });
        click(page, later.link);
        try {
          await until(() => $(page, later.link) === null && ids.some((id) => $(page, `#${id}`) !== null), 15_000);
        } catch {
          steps.push('clicked: nothing of the page 15 s on');
        }
        if (part === 'held at the click' && !steps.length) steps.push(`clicked: ${shows(page, ids)}`);
        await releaseParts(server);
        try {
          await until(() => $(page, `#${later.comments}`) !== null, 15_000);
          steps.push(`${steps.length ? 'then ' : 'clicked: '}${shows(page, ids)}`);
        } catch {
          steps.push(`no part 15 s on: ${shows(page, ids)}`);
        }
      } finally {
        await releaseParts(server);
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
      seen[key] = `${steps.join('; ')}; asked: server ${names(await log(server)).join(' ') || 'nothing'}, browser ${browserRequests.join(' ') || 'nothing'}`;
      await page.close();
    }
  }
  expect(seen).toEqual(expected);
}

/**
 * A server action on a `<Later>` page reached with the part held (`/e2e/later/action`): one that
 * only renders the page again (revalidatePath), one that changes what the part reads (the todo's
 * status) first. The action's refresh comes while the first render's part is still open; once
 * the parts are released the page shows the part as it is now, the browser asking nothing.
 */
async function actionWhileOpen(server: Server, browser: Browser): Promise<void> {
  const seen: Record<string, string> = {};
  const expected: Record<string, string> = {};
  const ids = ['action-title', 'action-pending', 'action-comments'];
  const status = async () => (await stateOf(server)).todos.find((todo) => todo.startsWith('t1 '))!.split(' ')[1];
  for (const action of ['refresh', 'toggle'] as const) {
    const before = await stateOf(server);
    const mutation = 'later_action_actions_toggleLater_toggleTodoMutation';
    const { page } = await load(server, browser, '/e2e/later/start', (page) => isHydrated($(page, '#to-later-action')));
    await clear(server);
    browserRequests.length = 0;
    await holdParts(server);
    const steps: string[] = [];
    let now = '';
    try {
      click(page, '#to-later-action');
      await until(() => isHydrated($(page, `#${action}-action`)) && $(page, '#action-pending') !== null, 15_000, () => `${action}: no first part. ${page.virtualConsolePrinter.readAsString()}`);
      click(page, `#${action}-action`);
      // The action's render of the page asked again: its first part is sent, the first render's part still held.
      await untilProgress(async () => (await sentFirstPart(server, 'later_queries_laterActedQuery')) >= 2, server.output, { quiet: 60_000, cap: 180_000 });
      await new Promise((resolve) => setTimeout(resolve, 500));
      steps.push(`acted: ${shows(page, ids)}`);
      await releaseParts(server);
      now = await status();
      try {
        await until(() => text(page, '#action-status') === now && $(page, '#action-comments') !== null && text(page, '#acting') === 'idle', 15_000);
        steps.push(`then ${shows(page, ids)} with the status as it is now`);
      } catch {
        steps.push(`then ${shows(page, ids)}, the status ${text(page, '#action-status')} where it is ${now}, ${text(page, '#acting')}`);
      }
    } finally {
      await releaseParts(server);
      await toggleBack(server, before);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    const asked = names(await log(server)).filter((name) => !name.startsWith('e2e_toggleBack'));
    seen[action] = `${steps.join('; ')}; asked: server ${asked.join(' ')}, browser ${browserRequests.join(' ') || 'nothing'}`;
    expected[action] = `acted: action-title,action-pending; then action-title,action-comments with the status as it is now; asked: server ${['later_queries_laterActedQuery', ...(action === 'toggle' ? [mutation] : []), 'later_queries_laterActedQuery'].join(' ')}, browser nothing`;
    await page.close();
  }
  expect(seen).toEqual(expected);
}

/**
 * A `<Later>` under the route's loading.tsx (`/e2e/later/loading`), the part held. A navigation
 * shows the route's loading, then the first part with the pending fallback, then the part, and
 * never the route's loading again once the page showed; the HTML has them in the same order.
 */
async function laterUnderLoading(server: Server, browser: Browser): Promise<void> {
  const ids = ['route-loading', 'loading-title', 'loading-pending', 'loading-comments'];
  const url = `${server.url}/e2e/later/loading`;
  // The HTML: the route's loading, then the first part and the pending fallback, then the part.
  await (await fetch(url)).text();
  await clear(server);
  await holdParts(server);
  let html: ReturnType<typeof streaming> | undefined;
  let first = '';
  try {
    html = streaming(url);
    await untilProgress(async () => (await sentFirstPart(server, 'later_queries_laterTodoQuery')) > 0, server.output, { quiet: 60_000, cap: 180_000 });
    await until(() => html!.text().includes('id="loading-pending"'), await quietOf(`${server.url}/e2e/later/start`), () => html!.text().slice(-300)).catch(() => {});
    first = html.text();
  } finally {
    await releaseParts(server);
  }
  const whole = await html.done;
  const at = (id: string) => whole.indexOf(`id="${id}"`);
  expect({
    'before the part': ['loading-title', 'loading-pending', 'loading-comments'].filter((id) => first.includes(`id="${id}"`)),
    order: ids.filter((id) => at(id) >= 0).sort((a, b) => at(a) - at(b)),
  }).toEqual({ 'before the part': ['loading-title', 'loading-pending'], order: ids });

  // A navigation: every change of what shows, recorded as the tab's DOM changes.
  const { page } = await load(server, browser, '/e2e/later/start', (page) => isHydrated($(page, '#to-later-loading')));
  await clear(server);
  browserRequests.length = 0;
  const sequence: string[] = [];
  const record = () => {
    const now = $(page, '#to-later-loading') !== null ? 'start' : shows(page, ids);
    if (sequence.at(-1) !== now) sequence.push(now);
  };
  const window = page.mainFrame.window as unknown as { MutationObserver: new (callback: () => void) => { observe(node: unknown, options: object): void; disconnect(): void } };
  const observer = new window.MutationObserver(record);
  observer.observe(page.mainFrame.document, { childList: true, subtree: true });
  record();
  await holdParts(server);
  try {
    click(page, '#to-later-loading');
    await until(() => $(page, '#loading-pending') !== null, 15_000, () => `no first part: ${sequence.join(' > ')}`);
  } finally {
    await releaseParts(server);
  }
  await until(() => $(page, '#loading-comments') !== null, 15_000, () => `no part: ${sequence.join(' > ')}`);
  await new Promise((resolve) => setTimeout(resolve, 500));
  observer.disconnect();
  const shown = sequence.filter((state) => state !== 'none of them');
  // The route's loading may not show at all when the first part comes at once; never after the page showed.
  expect(shown.filter((state) => state !== 'route-loading')).toEqual(['start', 'loading-title,loading-pending', 'loading-title,loading-comments']);
  expect(shown.lastIndexOf('route-loading')).toBeLessThan(Math.max(0, shown.indexOf('loading-title,loading-pending')));
  expect({ server: names(await log(server)), browser: browserRequests }).toEqual({ server: ['later_queries_laterTodoQuery'], browser: [] });
  await page.close();
}

/**
 * QA13: before the part of a streamed `<Later>` page came (its shell hydrated), the reader of the
 * query unmounts and mounts again, or the route is refreshed: what the page shows meanwhile and
 * who asked what, with the server's preload (`<Hydrate>`'s payload) and without (the HTML pass).
 */
async function windowOfLater(server: Server, browser: Browser): Promise<void> {
  const QUERY = 'later_queries_laterLiveQuery';
  const seen: Record<string, unknown> = {};
  for (const [by, path] of [['preload', '/e2e/later/window-client'], ['html pass', '/e2e/later/window-browser']] as const) {
    for (const act of ['toggle', 'refresh'] as const) {
      const url = server.url + path;
      const timeout = await quietOf(url);
      await clear(server);
      browserRequests.length = 0;
      await holdParts(server);
      let loaded: Awaited<ReturnType<typeof streamedLoad>> | undefined;
      let during: unknown;
      try {
        loaded = await streamedLoad(browser, url, { shell: 'id="window-pending"', hydrated: (page) => isHydrated($(page, '#window-title')), timeout });
        const page = loaded.page;
        if (act === 'toggle') {
          click(page, '#toggle');
          await until(() => $(page, '#hidden') !== null, 5_000, () => `${path}: the reader did not go. ${page.virtualConsolePrinter.readAsString()}`);
          click(page, '#toggle');
          await until(() => $(page, '#hidden') === null, 5_000, () => `${path}: the reader did not come back. ${page.virtualConsolePrinter.readAsString()}`);
        } else click(page, '#refresh');
        // Nothing to wait for: what the page shows and who asked, a moment on, the part still held.
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        during = { shows: [$(page, '#window-title') && 'title', $(page, '#window-pending') && 'pending', $(page, '#window-loading') && 'the Suspense fallback', $(page, '#window-comments') && 'comments'].filter(Boolean).join(', '), browser: [...browserRequests], server: names(await log(server)) };
      } finally {
        await releaseParts(server);
      }
      await loaded.rest;
      const page = loaded.page;
      await until(() => text(page, '#window-comments') === COMMENTS, 15_000, () => `${path}, ${act}: ${text(page, 'main')} ${browserRequests} ${page.virtualConsolePrinter.readAsString()}`);
      await new Promise((resolve) => setTimeout(resolve, 500));
      seen[`${by}, ${act}`] = { during, after: { pending: $(page, '#window-pending') !== null, browser: [...browserRequests], server: names(await log(server)), console: (/error|hydrat/i.exec(page.virtualConsolePrinter.readAsString()) ?? [''])[0] } };
      await page.close();
    }
  }
  const once = { shows: 'title, pending', browser: [], server: [QUERY] };
  const done = { pending: false, browser: [], server: [QUERY], console: '' };
  expect(seen).toEqual({
    'preload, toggle': { during: once, after: done },
    // A refresh renders the server components again: their preload asks again.
    'preload, refresh': { during: { ...once, server: [QUERY, QUERY] }, after: { ...done, server: [QUERY, QUERY] } },
    'html pass, toggle': { during: once, after: done },
    // No HTML pass on a refresh, and no server component asks.
    'html pass, refresh': { during: once, after: done },
  });
}

/**
 * A server component that throws once the page's first part was sent (`/e2e/later/throws`: its
 * <Suspense> sibling waits for the held comments, then throws), the part held until then. The
 * shell hydrates with the first part; when the rest comes, the route's error.tsx shows, the
 * response ends, and the browser asks nothing (no `<Later>` is left showing a first part).
 */
async function throwsAfterFirstPart(server: Server, browser: Browser): Promise<void> {
  const ids = ['throws-title', 'throws-pending', 'throws-loading', 'throws-comments', 'throws-error'];
  const url = `${server.url}/e2e/later/throws`;
  const timeout = await quietOf(url);
  await clear(server);
  browserRequests.length = 0;
  await holdParts(server);
  let loaded: Awaited<ReturnType<typeof streamedLoad>> | undefined;
  let shell = '';
  try {
    loaded = await streamedLoad(browser, url, { shell: 'id="throws-pending"', hydrated: (page) => isHydrated($(page, '#throws-title')), timeout });
    shell = shows(loaded.page, ids);
  } finally {
    await releaseParts(server);
  }
  const page = loaded.page;
  let after: string;
  try {
    await loaded.rest;
    await until(() => $(page, '#throws-error') !== null, 15_000);
    after = shows(page, ids);
  } catch {
    after = `no error.tsx 15 s on: ${shows(page, ids)}`;
  }
  await new Promise((resolve) => setTimeout(resolve, 500));
  const { held, open } = await stateOf(server);
  expect({ shell, after, browser: browserRequests, server: names(await log(server)).sort(), held, open }).toEqual({
    shell: 'throws-title,throws-pending,throws-loading',
    after: 'throws-error',
    browser: [],
    server: ['later_queries_laterTodoQuery', 'later_queries_slowTodoQuery'],
    held: false,
    open: 0,
  });
  await page.close();
}

/**
 * `redirect()` and `notFound()` from a `<Later>` page (`/e2e/later/gone`), before its query and
 * once its first part came, the part held: the answer comes without waiting for the part (307
 * to /e2e/later/start, or 404), and no answer in parts is left open on the example server once
 * it has.
 */
async function leavesLater(server: Server): Promise<void> {
  const seen: Record<string, string> = {};
  const expected: Record<string, string> = {};
  const timeout = await quietOf(`${server.url}/e2e/later/start`);
  for (const how of ['redirect', 'notFound'] as const) {
    for (const when of ['before', 'after'] as const) {
      const key = `${how} ${when} the query`;
      const status = how === 'redirect' ? 307 : 404;
      expected[key] = `${status}; asked ${when === 'before' ? 'nothing' : 'later_queries_laterTodoQuery'}; open after the answer: 0`;
      const url = `${server.url}/e2e/later/gone?how=${how}&when=${when}`;
      await clear(server);
      await holdParts(server);
      try {
        let answer: string;
        try {
          const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(Math.max(timeout, 10_000)) });
          await response.text();
          answer = String(response.status);
        } catch {
          answer = `no answer ${Math.max(timeout, 10_000)}ms on, the part held`;
        }
        // The page's request to the example server is cancelled with its render, if it is.
        await untilAnswered(async () => (await stateOf(server)).open === 0, 5_000).catch(() => {});
        const asked = names(await log(server));
        seen[key] = `${answer}; asked ${asked.join(' ') || 'nothing'}; open after the answer: ${(await stateOf(server)).open}`;
      } finally {
        await releaseParts(server);
      }
      await untilAnswered(async () => (await stateOf(server)).open === 0, 10_000, () => `${key}: an answer in parts still open after the release`);
    }
  }
  expect(seen).toEqual(expected);
}

/**
 * A query a page sends in `after()` (`/e2e/later/after`): the response is over by then, so it is
 * sent under no signal of the response (one aborted already would tear it down at once), and
 * runs to its end: the toggle its answer allows follows it.
 */
const AFTER_QUERY = 'queries_todoByIdQuery';
const AFTER_TOGGLE = 'e2e_later_after_page_toggleRead_toggleTodoMutation';

async function queryInAfter(server: Server): Promise<void> {
  const timeout = await quietOf(`${server.url}/e2e/later/start`);
  const before = await stateOf(server);
  await clear(server);
  try {
    await (await fetch(`${server.url}/e2e/later/after`)).text();
    let asked: string[] = [];
    await untilAnswered(async () => (asked = names(await log(server))).includes(AFTER_TOGGLE), Math.max(timeout, 10_000), () => `asked: ${asked.join(' ') || 'nothing'}`);
    expect(asked).toEqual([AFTER_QUERY, AFTER_TOGGLE]);
  } finally {
    await toggleBack(server, before);
  }
}

/** The server component's `<Later>` page on the edge runtime (`/e2e/later/edge`). */
const EDGE_LATER: LaterPage = { path: '/e2e/later/edge', link: '#to-later-edge', operation: 'later_queries_laterTodoQuery', title: 'edge-title', comments: 'edge-comments', pending: 'edge-pending', failed: 'edge-failed', by: 'server' };

/**
 * More server actions on the `<Later>` page with server actions (`/e2e/later/action`), reached
 * with the part held: one that revalidates a tag while the part is open; one started from a
 * form inside the part's own content as soon as the part arrived; two in a row while the part is
 * open. What the page shows at each step, what the example server saw, and that no answer in
 * parts is left open once the parts came.
 */
async function moreActionsWithLater(server: Server, browser: Browser): Promise<void> {
  const seen: Record<string, string> = {};
  const expected: Record<string, string> = {};
  const ids = ['action-title', 'action-pending', 'action-comments'];
  const QUERY = 'later_queries_laterActedQuery';
  const MUTATION = 'later_action_actions_toggleLater_toggleTodoMutation';
  const status = async () => (await stateOf(server)).todos.find((todo) => todo.startsWith('t1 '))!.split(' ')[1];
  const renders = (count: number) => untilProgress(async () => (await sentFirstPart(server, QUERY)) >= count, server.output, { quiet: 60_000, cap: 180_000 });
  for (const scenario of ['revalidateTag', 'updateTag', 'a form in the part, once it came', 'two in a row'] as const) {
    const before = await stateOf(server);
    const { page } = await load(server, browser, '/e2e/later/start', (page) => isHydrated($(page, '#to-later-action')));
    await clear(server);
    browserRequests.length = 0;
    await holdParts(server);
    const steps: string[] = [];
    try {
      click(page, '#to-later-action');
      await until(() => isHydrated($(page, '#refresh-action')) && $(page, '#action-pending') !== null, 15_000, () => `${scenario}: no first part. ${page.virtualConsolePrinter.readAsString()}`);
      steps.push(`opened: ${shows(page, ids)}`);
      if (scenario === 'revalidateTag' || scenario === 'updateTag') {
        click(page, scenario === 'revalidateTag' ? '#retag-action' : '#update-action');
        await until(() => text(page, '#tagged') === '1', 30_000, () => `${scenario}: the action did not answer. ${page.virtualConsolePrinter.readAsString()}`);
        await new Promise((resolve) => setTimeout(resolve, 500));
        steps.push(`acted (rendered ${(await sentFirstPart(server, QUERY)) - 1} time(s) again): ${shows(page, ids)}`);
        await releaseParts(server);
      } else if (scenario === 'two in a row') {
        click(page, '#refresh-action');
        await renders(2);
        click(page, '#toggle-action');
        await renders(3);
        await new Promise((resolve) => setTimeout(resolve, 500));
        steps.push(`acted twice: ${shows(page, ids)}`);
        await releaseParts(server);
      } else {
        await releaseParts(server);
        await until(() => isHydrated($(page, '#part-toggle')), 15_000, () => `${scenario}: the part's form did not hydrate. ${shows(page, ids)}`);
        steps.push(`the part came: ${shows(page, ids)}`);
        click(page, '#part-toggle');
        await renders(2);
      }
      const now = await status();
      try {
        await until(() => text(page, '#action-status') === now && $(page, '#action-comments') !== null && text(page, '#acting') === 'idle', 15_000);
        steps.push(`then ${shows(page, ids)} with the status as it is now`);
      } catch {
        steps.push(`then ${shows(page, ids)}, the status ${text(page, '#action-status')} where it is ${now}, ${text(page, '#acting')}`);
      }
    } finally {
      await releaseParts(server);
    }
    await untilAnswered(async () => (await stateOf(server)).open === 0, 5_000).catch(() => {});
    const { open } = await stateOf(server);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const asked = names(await log(server));
    await toggleBack(server, before);
    seen[scenario] = `${steps.join('; ')}; asked: server ${asked.join(' ')}, browser ${browserRequests.join(' ') || 'nothing'}; open: ${open}`;
    const opened = 'opened: action-title,action-pending';
    const after = 'then action-title,action-comments with the status as it is now';
    expected[scenario] = {
      // Next.js renders nothing again for a tag revalidated with a profile (stale while it revalidates).
      revalidateTag: `${opened}; acted (rendered 0 time(s) again): action-title,action-pending; ${after}; asked: server ${QUERY}, browser nothing; open: 0`,
      updateTag: `${opened}; acted (rendered 1 time(s) again): action-title,action-pending; ${after}; asked: server ${QUERY} ${QUERY}, browser nothing; open: 0`,
      'a form in the part, once it came': `${opened}; the part came: action-title,action-comments; ${after}; asked: server ${QUERY} ${MUTATION} ${QUERY}, browser nothing; open: 0`,
      'two in a row': `${opened}; acted twice: action-title,action-pending; ${after}; asked: server ${QUERY} ${QUERY} ${MUTATION} ${QUERY}, browser nothing; open: 0`,
    }[scenario];
    await page.close();
  }
  expect(seen).toEqual(expected);
}

/** A navigation's payload (Flight) of each `<Later>` page the server asks for streams the first part (the todo's text), then the part. */
async function navigationStreams(server: Server): Promise<void> {
  const streamed: Record<string, string> = {};
  const pages = LATER_PAGES.filter((later) => later.by === 'server');
  for (const later of pages) {
    const url = server.url + later.path;
    const init = { headers: { rsc: '1', 'next-router-state-tree': routerTree(...later.path.split('/').slice(2)) } };
    const timeout = await quietOf(url, init);
    await clear(server);
    await holdParts(server);
    let flight: ReturnType<typeof streaming> | undefined;
    try {
      flight = streaming(url, init);
      await untilProgress(async () => (await log(server)).some((entry) => entry.operation === later.operation && entry.payloads === 1), server.output, { quiet: 60_000, cap: 180_000 });
      try {
        await until(() => flight!.text().includes('Write the compiler'), timeout);
        streamed[later.path] = flight.text().includes('Looks good') ? 'the part with the first part' : 'first part, then the part';
      } catch {
        streamed[later.path] = `nothing of the first part ${timeout}ms after it was sent`;
      }
    } finally {
      await releaseParts(server);
    }
    expect(await flight.done, later.path).toContain('Looks good');
  }
  expect(streamed).toEqual(Object.fromEntries(pages.map((later) => [later.path, 'first part, then the part'])));
}

/**
 * A part that fails: each `<Later>` page's HTML shows its fallback, not the comments, asked once;
 * with `browser`, the page hydrates with the fallback, asking nothing.
 */
async function failedPartShows(server: Server, browser?: Browser): Promise<void> {
  const shown: Record<string, string> = {};
  await failParts(server);
  try {
    for (const later of LATER_PAGES) {
      await clear(server);
      const response = await fetch(server.url + later.path);
      const html = await response.text();
      const asked = names(await log(server));
      if (!html.includes(`id="${later.failed}"`) || html.includes('Looks good') || asked.join() !== later.operation) {
        const what = [html.includes('__next_error__') && 'the error page', html.includes(`id="${later.failed}"`) && 'the fallback', /id="\w+-loading"/.test(html) && 'the Suspense fallback', html.includes(`id="${later.title}"`) && 'the title'];
        shown[later.path] = `${response.status}: ${what.filter(Boolean).join(', ') || 'none of the page'}; asked ${asked.join() || 'nothing'}`;
        continue;
      }
      if (browser) {
        const { page, requests } = await load(server, browser, later.path, (page) => isHydrated($(page, `#${later.failed}`)));
        const after = requests.browser.length ? `, then the browser asked ${requests.browser.join()}` : $(page, `#${later.failed}`) ? '' : ', gone after hydration';
        await page.close();
        if (after) {
          shown[later.path] = `the fallback${after}`;
          continue;
        }
      }
      shown[later.path] = 'the fallback';
    }
  } finally {
    await releaseParts(server);
  }
  expect(shown).toEqual(Object.fromEntries(LATER_PAGES.map((later) => [later.path, 'the fallback'])));
}

// A test that timed out leaves its server running, and `next dev` refuses a second server in
// the same directory: stop it before the next test starts.
afterEach(async () => {
  for (const server of [...runningDev]) await server.stop();
});

afterAll(async () => {
  for (const server of [...running]) await server.stop();
  for (const path of GENERATED) rmSync(join(root, path), { recursive: true, force: true });
  console.log(timings.join('\n'));
  // Everything the run touched is as it found it: git says the same of those files.
  expect(status()).toBe(statusBefore);
  // The tsconfigs of the run's build directories go with it.
  removeOwnTsconfigs();
  expect(ownTsconfigs(), "the build directories' tsconfigs").toEqual([]);
});

describe('the operations snapshot the example commits', () => {
  // Each cold server compiles three routes. Check each bundler on its own
  // so its result does not depend on the time the CLI or the other one took.
  describe('the plain example', () => {
    const file = 'tactiql.operations.graphql';
    let committed: string;
    beforeAll(() => {
      committed = readFileSync(join(root, file), 'utf8');
      journal(file);
      // The example as a developer has it: none of the run's routes.
      for (const path of GENERATED) rmSync(join(root, path), { recursive: true, force: true });
    });
    afterAll(() => {
      unjournal(file);
      writeFixtures();
    });

    it('is current according to tactiql check', () => {
      const check = spawnSync(process.execPath, [join(root, '..', '..', 'packages', 'cli', 'bin', 'tactiql.js'), 'check'], { cwd: root, encoding: 'utf8' });
      expect(check.status, check.stdout + check.stderr).toBe(0);
      expect(check.stdout + check.stderr).not.toMatch(/TACTIQL134\d/);
      expect(readFileSync(join(root, file), 'utf8')).toBe(committed);
    });

    for (const bundler of ['turbopack', 'webpack'] as const) {
      it(`next dev (${bundler}) leaves the committed snapshot unchanged`, async () => {
        const trace = join(JOURNAL, `snapshot-trace-${bundler}.jsonl`);
        rmSync(trace, { force: true });
        const server = await step(`${bundler} next dev ready`, () => serve('dev', bundler, `.next-e2e-plain-${bundler}`, { plain: true, env: { TACTIQL_NEXT_LOADER_TRACE: trace } }));
        try {
          // Each page read to its end: /todos/t1 streams a Suspense boundary, whose modules compile after the status came.
          for (const path of ['/', '/todos/t1']) {
            await step(`${bundler} ${path} answered`, async () => {
              const response = await fetch(server.url + path);
              const html = await response.text();
              expect(response.status, `${bundler} ${path}: ${html.slice(0, 500)}`).toBe(200);
            });
          }
          // A normal run serves GraphQL without the tests' log and controls.
          for (const method of ['GET', 'PATCH', 'DELETE']) {
            const response = await fetch(server.url + '/graphql', { method });
            expect(response.status, method).toBe(405);
            expect(response.headers.get('allow')).toBe('POST');
          }
          // Turbopack writes once a worker's compiles settle (300 ms after its last loader call), which
          // the loader traces: each worker whose calls scheduled a write wrote after the last of them.
          // Webpack writes as it emits, before the page answers.
          if (bundler === 'turbopack') await step(`${bundler} next dev wrote the snapshot`, () => untilProgress(() => wroteAfterScheduling(traced(trace)), server.output, { quiet: 60_000, cap: 180_000 }));
        } finally {
          await server.stop();
        }
        // Nothing compiled after the last write: none was cut short by the stop.
        if (bundler === 'turbopack') expect(wroteAfterScheduling(traced(trace)), 'each worker wrote after its last call that scheduled a write').toBe(true);
        expect(readFileSync(join(root, file), 'utf8'), bundler).toBe(committed);
      });
    }
  });

  it("next dev after withTactiql's options changed, over the same persistent cache (turbopack): the build runs with the new ones", { timeout: compileLimit(21) }, async () => {
    // Turbopack runs cached loader tasks again with the options of the config they were cached
    // under (e2e/upstream/turbopack-stale-loader-options): without the loader's own way to the
    // current options, the second run below kept the snapshot current as the first one did.
    const bundler = 'turbopack';
    const file = 'tactiql.operations.graphql';
    const committed = readFileSync(join(root, file), 'utf8');
    const snapshot = () => readFileSync(join(root, file), 'utf8');
    const distDir = `.next-e2e-options-${bundler}`;
    rmSync(join(root, distDir), { recursive: true, force: true });
    // Each loader call of a run, with the options it carried and those it ran with
    // (TACTIQL_NEXT_LOADER_TRACE in @tactiql/next). It makes a stale call only now and then; the trace
    // shows what every call ran with.
    const traceOf = (run: string) => join(JOURNAL, `loader-trace-${bundler}-${run}.jsonl`);
    const calls = (run: string): TracedCall[] => traced(traceOf(run)).filter((line) => 'file' in line);
    const ranQueries = (run: string) => calls(run).some((call) => call.file === join(root, QUERIES));
    const runs = async (run: string, options: { plain?: boolean }) => {
      rmSync(traceOf(run), { force: true });
      const server = await step(`${run} next dev ready`, () => serve('dev', bundler, distDir, { ...options, keepCache: true, env: { TACTIQL_NEXT_LOADER_TRACE: traceOf(run) } }));
      try {
        // `/` imports src/queries.ts (its definitions), the module the second run finds changed.
        await step(`${run} next dev compiled /`, () => compiled(server, '/'));
        await step(`${run} next dev ran the loader on ${QUERIES}`, () => untilProgress(() => ranQueries(run), server.output, { quiet: 60_000, cap: 180_000 }));
        if (options.plain) await step(`${run} next dev wrote the snapshot`, () => untilProgress(() => snapshot() !== committed, server.output, { quiet: 60_000, cap: 180_000 }));
      } finally {
        await server.stop();
      }
      return calls(run);
    };
    journal(file);
    try {
      // The example's config as a developer has it: next dev keeps the snapshot current (with the
      // fixtures' operations, so it changes).
      const first = await runs('first', { plain: true });
      expect(first.length).toBeGreaterThan(0);
      expect(first.every((call) => call.used && call.current)).toBe(true);
      writeFileSync(join(root, file), committed);
      // Then snapshot: false (the tests' config), and a module every route imports changed.
      const queries = readFileSync(join(root, QUERIES), 'utf8');
      const change = edit(QUERIES, queries, `${queries}\n// Changed between two runs of next dev.\n`);
      let second: TracedCall[];
      try {
        second = await runs('second', {});
      } finally {
        change.restore();
      }
      timings.push(`${testName()}second next dev: ${second.length} loader calls, ${second.filter((call) => call.given).length} with the first run's options`);
      // Every call ran with the current options, whichever it carried: none could write the snapshot.
      expect(second.filter((call) => call.used || !call.current)).toEqual([]);
      expect(readFileSync(join(root, file), 'utf8')).toBe(committed);
    } finally {
      unjournal(file);
    }
  });

  it("webpack's next dev keeps the snapshot current, and versions its persistent cache by withTactiql's options: a run with other options starts without it", { timeout: compileLimit(32) }, async () => {
    // Webpack runs @tactiql/unplugin's plugin in the process, made from the current config; what a
    // run could take from one of other options is only webpack's persistent cache, which webpack
    // drops whole when its version differs. So one run, and the version its cache was stored under.
    const bundler = 'webpack';
    const file = 'tactiql.operations.graphql';
    const committed = readFileSync(join(root, file), 'utf8');
    const distDir = `.next-e2e-options-${bundler}`;
    rmSync(join(root, distDir), { recursive: true, force: true });
    journal(file);
    try {
      const server = await step('next dev ready', () => serve('dev', bundler, distDir, { plain: true, keepCache: true }));
      try {
        await step('next dev compiled /', () => compiled(server, '/'));
        await step('next dev wrote the snapshot', () => untilProgress(() => readFileSync(join(root, file), 'utf8') !== committed, server.output, { quiet: 60_000, cap: 180_000 }));
        // Webpack stores a new cache once its compilers are idle for 5 s (idleTimeoutForInitialStore).
        await step('webpack stored its cache', () => until(() => WEBPACK_COMPILERS.every((name) => cacheVersionOf(distDir, name) !== undefined), 60_000, () => `the caches of ${distDir}: ${WEBPACK_COMPILERS.map((name) => `${name} ${cacheVersionOf(distDir, name)}`).join(', ')}`));
      } finally {
        await server.stop();
      }
      // The stamp of the config the run had (a developer's: the snapshot kept current), which one of
      // the tests' options (snapshot: false) does not share.
      const stamp = stampOf(env(distDir, { plain: true }));
      expect(WEBPACK_COMPILERS.map((name) => cacheVersionOf(distDir, name))).toEqual(WEBPACK_COMPILERS.map(() => stamp));
      expect(stampOf(env(distDir))).not.toBe(stamp);
    } finally {
      unjournal(file);
      rmSync(join(root, distDir), { recursive: true, force: true });
    }
  });
});

/** The compilers of webpack's next dev, each with a persistent cache of its own. */
const WEBPACK_COMPILERS = ['client-development', 'server-development'];

/** The withTactiql stamp in the version of a webpack compiler's persistent cache, once it was stored. */
function cacheVersionOf(distDir: string, compiler: string): string | undefined {
  try {
    return /\|tactiql:([0-9a-f]{16})/.exec(gunzipSync(readFileSync(join(root, distDir, 'dev', 'cache', 'webpack', compiler, 'index.pack.gz'))).toString('latin1'))?.[1];
  } catch {
    // Not stored yet, or being written.
    return undefined;
  }
}

/** The stamp withTactiql gives the example's next.config.ts in an environment (TACTIQL_E2E turns the snapshot off). */
function stampOf(environment: NodeJS.ProcessEnv): string {
  const script = `const { default: config } = await import(${JSON.stringify(pathToFileURL(join(root, 'next.config.ts')).href)});
console.log(Object.values(config.turbopack.rules).flatMap((rule) => rule.loaders ?? []).find((loader) => loader.options?.stamp).options.stamp);`;
  return execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, env: environment, encoding: 'utf8' }).trim();
}

describe('notes on the fixtures', () => {
  // A server component's list always comes from a definition (api.fetch(definition)): the request
  // per row in /e2e/again is noted there too, by tactiql check of the page and its row alone.
  it('TACTIQL1349 on a server component\'s list whose rows (client components) call startQuery(todo): a request per row', () => {
    const check = spawnSync(process.execPath, [tactiqlBin, 'check', `${FIXTURES_DIR}/again/page.tsx`, `${FIXTURES_DIR}/again/Row.tsx`], { cwd: root, encoding: 'utf8' });
    expect(check.stdout + check.stderr).toContain('TACTIQL1349');
  });
});

/** A module every route imports (through the definitions it holds). */
const QUERIES = 'src/queries.ts';

/** What `next build` says of the modules that failed to compile, without what differs from run to run (times). */
function compileErrorsOf(output: string): string {
  const lines = output.split('\n');
  const start = lines.findIndex((line) => /Failed to compile|Build error occurred|build failed/i.test(line));
  return lines.slice(Math.max(start, 0)).filter((line) => !/\b\d+(\.\d+)?\s?m?s\b/.test(line)).join('\n').trim();
}

describe('the shared compiler of a Turbopack build', () => {
  it('a build whose process is killed (SIGKILL) leaves no compiler process, type checker, socket or directory behind', { timeout: compileLimit(5) }, async () => {
    const distDir = '.next-e2e-shared-killed';
    const trace = join(JOURNAL, 'shared-killed-trace.jsonl');
    rmSync(trace, { force: true });
    const temporary = temporaryDir();
    const child = spawn(process.execPath, [nextBin, 'build'], { cwd: root, env: env(distDir, { env: { TACTIQL_NEXT_LOADER_TRACE: trace, TMPDIR: temporary } }), stdio: 'ignore' });
    const exited = new Promise((resolve) => child.once('exit', resolve));
    let tree: number[] = [];
    try {
      await until(() => child.exitCode !== null || traced(trace).some(isCall), 120_000, () => 'the build compiled no module');
      expect(child.exitCode, 'the build still runs').toBeNull();
      const [first] = traced(trace).filter(isCall);
      tree = treeOf(child.pid!);
      // A worker that compiles on its own is the build's child; the compiler process is a worker's.
      const workers = tree.filter((pid) => parentOf(pid) === child.pid);
      expect(workers, "the build's workers").not.toContain(first!.pid);
      child.kill('SIGKILL');
      await exited;
      // Once the build is gone (this test took its exit), no compile of its can start.
      const before = traced(trace).filter(isCall).length;
      await until(() => !alive(first!.pid) && !(first!.checker !== undefined && alive(first!.checker)), compileLimit(2), () => `the compiler process (${alive(first!.pid) ? 'alive' : 'ended'}) or its checker (${first!.checker !== undefined && alive(first!.checker) ? 'alive' : 'ended'}) outlived the killed build`);
      // What the compiler process did for the killed build since: at most the compile it was in (a
      // compile blocks it), none of the requests that waited for it.
      expect(traced(trace).filter(isCall).length - before, 'compiles that ended after the build was killed').toBeLessThanOrEqual(1);
      expect(leftoversIn(temporary)).toEqual([]);
    } finally {
      // The build's loader workers, which a killed build leaves to end on their own.
      for (const pid of tree.filter(alive)) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
      }
      rmSync(temporary, { recursive: true, force: true });
      rmSync(join(root, distDir), { recursive: true, force: true });
    }
  });

  it('next dev restarted by a change of next.config.ts: the old compiler process ends with the old server and the new server starts its own; none is left once next dev stops', { timeout: compileLimit(16) }, async () => {
    const trace = join(JOURNAL, 'shared-dev-trace.jsonl');
    rmSync(trace, { force: true });
    const temporary = temporaryDir();
    const calls = () => traced(trace).filter(isCall);
    const server = await serve('dev', 'turbopack', '.next-e2e-shared-dev', { env: { TACTIQL_NEXT_LOADER_TRACE: trace, TMPDIR: temporary } });
    let config: { restore(): void } | undefined;
    try {
      expect((await fetch(`${server.url}/`)).status).toBe(200);
      expect(new Set(calls().map((call) => call.checker)), "the checkers of next dev's first server").toHaveLength(1);
      const before = calls().at(-1)!;
      config = edit('next.config.ts', 'agentRules: false,', "agentRules: false, // the shared compiler's test: next dev restarts");
      await untilProgress(async () => {
        await fetch(`${server.url}/`).catch(() => {});
        return calls().some((call) => call.pid !== before.pid);
      }, server.output, COMPILING);
      await until(() => !alive(before.pid) && !(before.checker !== undefined && alive(before.checker)), 15_000, () => "the old server's compiler process or its checker outlived it");
      // The old server's last lines may come after the new one's first.
      const newer = calls().filter((call) => call.pid !== before.pid);
      expect(new Set(newer.map((call) => call.checker)), "the checkers of next dev's new server").toHaveLength(1);
      const after = newer.at(-1)!;
      expect(after.checker).not.toBe(before.checker);
      await server.stop();
      await until(() => !alive(after.pid) && !(after.checker !== undefined && alive(after.checker)), 15_000, () => 'the compiler process or its checker outlived next dev');
      expect(leftoversIn(temporary)).toEqual([]);
    } finally {
      config?.restore();
      await server.stop();
      rmSync(temporary, { recursive: true, force: true });
    }
  });

  it("next dev: the same edits (a route added, its reader edited, then removed) give the same modules, documents and snapshot with the shared compiler as with each worker's own", { timeout: compileLimit(68) }, async () => {
    const file = 'tactiql.operations.graphql';
    const committed = readFileSync(join(root, file), 'utf8');
    const reader = join(root, ADDED, 'Reader.tsx');
    // A size no operation of the app reads: todoById already reads 64 (Avatar.tsx).
    const EDITED = 'avatar(size: 96)';
    /** What a run served after each edit, once its compiles settled: each route's document, each module's last output, the snapshot. */
    const run = async (shared: '0' | '1') => {
      const distDir = `.next-e2e-shared-edits-${shared}`;
      const trace = join(JOURNAL, `shared-edits-trace-${shared}.jsonl`);
      rmSync(join(root, distDir), { recursive: true, force: true });
      rmSync(trace, { force: true });
      writeFileSync(join(root, file), committed);
      const route = addRoute();
      route.remove();
      const server = await step(`next dev (shared ${shared}) ready`, () => serve('dev', 'turbopack', distDir, { env: { TACTIQL_NEXT_SHARED_COMPILER: shared, TACTIQL_NEXT_LOADER_TRACE: trace, TACTIQL_E2E_SNAPSHOT: '1' } }));
      const states: { step: string; documents: Record<string, string | undefined>; outputs: Record<string, string | undefined>; snapshot: string }[] = [];
      /**
       * Waits until the routes send the documents `asked` describes and every process that compiled wrote the snapshot
       * after its last call that scheduled a write. What it saw goes to the timings journal each time it changes, so a
       * run cut off (a sleep, a kill) still says what the wait was at; a timeout says it too.
       */
      const settled = (name: string, paths: string[], asked: string, served: (documents: Record<string, string | undefined>) => boolean) =>
        step(`next dev (shared ${shared}) ${name}`, async () => {
          let documents: Record<string, string | undefined> = {};
          let saw = 'nothing yet';
          const see = (now: string) => {
            if (now !== saw) appendFileSync(TIMINGS, `${new Date().toISOString()} ${testName()}next dev (shared ${shared}) ${name}: saw ${now}\n`);
            saw = now;
          };
          await untilProgress(async () => {
            try {
              documents = {};
              const routes: string[] = [];
              for (const path of paths) {
                const visited = await visit(server, path);
                documents[path] = visited.document;
                const avatars = visited.document?.match(/avatar\(size: \d+\)/g)?.join(', ') ?? 'no avatar';
                routes.push(`${path} ${visited.status} ${visited.document === undefined ? 'without a document' : `with ${avatars}`}`);
              }
              const owed = writesOwed(traced(trace));
              const ok = served(documents);
              see(`${routes.join('; ')}; ${ok ? 'as asked' : 'not as asked'}; ${owed}`);
              return ok && owed === 'the snapshot written';
            } catch (error) {
              see(`a visit failed: ${(error as Error).message}`);
              return false;
            }
          }, server.output, COMPILING).catch((error: Error) => {
            throw new Error(`waited for ${asked}, and the snapshot written after the last call that scheduled a write; saw ${saw}. ${error.message}`);
          });
          const outputs: Record<string, string | undefined> = {};
          for (const call of traced(trace).filter(isCall)) outputs[relative(root, call.file)] = call.output;
          states.push({ step: name, documents, outputs, snapshot: readFileSync(join(root, file), 'utf8') });
        });
      try {
        await settled('started', ['/todos/t1'], "/todos/t1's document", (documents) => documents['/todos/t1'] !== undefined);
        addRoute();
        // Both routes fetch todoById: each sends the new document (Turbopack compiles a route's modules again when it is asked for).
        await settled('a route added', ['/todos/t1', '/added'], `/added's and /todos/t1's documents the same, with ${AVATAR_48}`, (documents) => !!documents['/added']?.includes(AVATAR_48) && documents['/todos/t1'] === documents['/added']);
        writeFileSync(reader, readFileSync(reader, 'utf8').replace('size: 48', 'size: 96'));
        await settled('its reader edited', ['/todos/t1', '/added'], `/added's and /todos/t1's documents the same, with ${EDITED} and without ${AVATAR_48}`, (documents) => !!documents['/added']?.includes(EDITED) && !documents['/added'].includes(AVATAR_48) && documents['/todos/t1'] === documents['/added']);
        route.remove();
        await settled('its reader removed', ['/todos/t1'], `/todos/t1's document without ${EDITED}`, (documents) => !documents['/todos/t1']?.includes(EDITED));
        expect(server.output()).not.toMatch(/TACTIQL\d+/);
      } finally {
        route.remove();
        await server.stop();
      }
      // Kept as soon as the run ends: a run cut off before the comparison still leaves what each mode served.
      writeFileSync(join(JOURNAL, `shared-edits-states-${shared}.json`), JSON.stringify(states, null, 1));
      return { states, checkers: new Set(traced(trace).filter(isCall).map((call) => call.checker)).size };
    };
    journal(file);
    try {
      const shared = await run('1');
      const own = await run('0');
      // Two modes indeed: one checker for every worker, and one for each.
      expect(shared.checkers).toBe(1);
      expect(own.checkers).toBeGreaterThan(1);
      expect(shared.states.map((state) => state.step)).toEqual(['started', 'a route added', 'its reader edited', 'its reader removed']);
      // Step by step: a difference names the step it is in.
      for (const [index, state] of shared.states.entries()) expect(state, `${state.step}: the shared compiler's against each worker's own`).toEqual(own.states[index]);
    } finally {
      unjournal(file);
      for (const shared of ['0', '1']) rmSync(join(root, `.next-e2e-shared-edits-${shared}`), { recursive: true, force: true });
    }
  });

  it.each(['0', '1'])('next dev (TACTIQL_NEXT_SHARED_COMPILER=%s): the generated schema module deleted: the loader writes it back, and the routes answer as before, also once it is written back again with the same bytes', { timeout: compileLimit(19) }, async (shared) => {
    const generated = 'src/graphql.ts';
    const bytes = readFileSync(join(root, generated));
    const distDir = `.next-e2e-shared-generated-${shared}`;
    const trace = join(JOURNAL, `shared-generated-trace-${shared}.jsonl`);
    rmSync(trace, { force: true });
    rmSync(join(root, distDir), { recursive: true, force: true });
    const server = await serve('dev', 'turbopack', distDir, { env: { TACTIQL_NEXT_SHARED_COMPILER: shared, TACTIQL_NEXT_LOADER_TRACE: trace } });
    const ROUTES = ['/', '/todos/t1'];
    const answers = async () => Promise.all(ROUTES.map(async (path) => {
      const response = await fetch(server.url + path);
      const text = await response.text();
      return `${path} ${response.status}${response.status === 200 ? '' : `: ${/tactiql: [^<\n]*/.exec(text)?.[0] ?? text.slice(0, 200)}`}`;
    }));
    const ok = ROUTES.map((path) => `${path} 200`);
    journal(generated);
    try {
      expect(await answers()).toEqual(ok);
      const calls = traced(trace).filter(isCall).length;
      rmSync(join(root, generated));
      // The loader ran after it went, and wrote it back.
      await untilProgress(async () => {
        await answers();
        return traced(trace).filter(isCall).length > calls && existsSync(join(root, generated));
      }, server.output, COMPILING);
      expect(readFileSync(join(root, generated))).toEqual(bytes);
      // As an editor's undo or a git checkout writes it.
      rmSync(join(root, generated));
      writeFileSync(join(root, generated), bytes);
      let last: string[] = [];
      await untilProgress(async () => JSON.stringify((last = await answers())) === JSON.stringify(ok), server.output, COMPILING).catch((error: Error) => {
        throw new Error(`the routes answered ${JSON.stringify(last)}; ${error.message}`);
      });
    } finally {
      unjournal(generated);
      await server.stop();
      rmSync(join(root, distDir), { recursive: true, force: true });
    }
  });

  it("next build with a compiler in each worker (TACTIQL_NEXT_SHARED_COMPILER=0) writes the persisted manifest whole, though each worker that compiled exits with the build: the same file as tactiql persist writes", { timeout: compileLimit(20) }, async () => {
    // With the shared compiler, "next build and next start (turbopack)" holds the same. Each worker
    // writes the whole manifest after a compile that has operations, before it answers: none is
    // left to the closing of its session as the worker exits.
    const distDir = '.next-e2e-shared-manifest-0';
    const manifest = 'persisted-operations.json';
    rmSync(join(root, manifest), { force: true });
    try {
      await build('turbopack', distDir, { TACTIQL_NEXT_SHARED_COMPILER: '0' });
      const written = readFileSync(join(root, manifest), 'utf8');
      const persist = spawnSync(process.execPath, [tactiqlBin, 'persist', join(root, distDir, 'persist.json')], { cwd: root, encoding: 'utf8' });
      expect(persist.status, persist.stderr).toBe(0);
      expect(written).toBe(readFileSync(join(root, distDir, 'persist.json'), 'utf8'));
      expect(readFileSync(join(root, distDir, 'tactiql', manifest), 'utf8')).toBe(written);
    } finally {
      rmSync(join(root, distDir), { recursive: true, force: true });
    }
  });

  it("a module's TACTIQL error: next build says it byte for byte as a worker's own session says it", { timeout: compileLimit(33) }, async () => {
    const unchecked = addUnchecked();
    const said: string[] = [];
    try {
      for (const shared of ['0', '1']) {
        const trace = join(JOURNAL, `shared-errors-trace-${shared}.jsonl`);
        rmSync(trace, { force: true });
        const output = await build('turbopack', `.next-e2e-shared-errors-${shared}`, { TACTIQL_NEXT_SHARED_COMPILER: shared, TACTIQL_NEXT_LOADER_TRACE: trace }).then(
          (output) => { throw new Error(`the build succeeded:\n${output}`); },
          (error: Error) => error.message,
        );
        said.push(compileErrorsOf(output));
        // What was said by the shared compiler: one checker answered the build.
        if (shared === '1') expect(new Set(traced(trace).filter(isCall).map((call) => call.checker)), 'the checkers of the shared build').toHaveLength(1);
      }
      expect(said[0]).toContain('TACTIQL1352');
      expect(said[1]).toBe(said[0]);
    } finally {
      unchecked.remove();
      for (const shared of ['0', '1']) rmSync(join(root, `.next-e2e-shared-errors-${shared}`), { recursive: true, force: true });
    }
  });
});

describe.each(['turbopack', 'webpack'] as const)('next build and next start (%s)', (bundler) => {
  const distDir = `.next-e2e-${bundler}`;
  let server: Server;
  let browser: Browser;

  it('builds, with the operations of server and client components in the manifest', async () => {
    const trace = join(JOURNAL, `build-trace-${bundler}.jsonl`);
    rmSync(trace, { force: true });
    const temporary = temporaryDir();
    try {
      await build(bundler, distDir, { TACTIQL_NEXT_LOADER_TRACE: trace, TMPDIR: temporary });
      if (bundler === 'turbopack') {
        // Turbopack runs the loader in a worker process per core: they all ask one compiler
        // process, so the build runs one type checker (counted by the ids the loader's trace
        // gives, never by name).
        const calls = traced(trace).filter(isCall);
        expect(calls.length).toBeGreaterThan(0);
        const checkers = [...new Set(calls.map((call) => call.checker))];
        expect(checkers, 'the checkers of the build').toHaveLength(1);
        const compilers = [...new Set(calls.map((call) => call.pid))];
        expect(compilers, 'the compiler processes of the build').toHaveLength(1);
        // Gone with the build: the compiler process, its checker, its socket and withTactiql's
        // directory; and no worker made this user's directory (tactiql-<uid>): every one of them
        // found withTactiql's, which Turbopack's workers inherit.
        await until(() => ![...compilers, ...(checkers as number[])].some(alive), 15_000, () => 'the compiler process or its checker outlived the build');
        expect(leftoversIn(temporary)).toEqual([]);
      }
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
    const written = readFileSync(join(root, 'persisted-operations.json'), 'utf8');
    // The same file as tactiql persist writes, byte for byte, and the build's own copy (process.env.TACTIQL_MANIFEST).
    const persist = spawnSync(process.execPath, [tactiqlBin, 'persist', join(root, distDir, 'persist.json')], { cwd: root, encoding: 'utf8' });
    expect(persist.status, persist.stderr).toBe(0);
    expect(written).toBe(readFileSync(join(root, distDir, 'persist.json'), 'utf8'));
    expect(readFileSync(join(root, distDir, 'tactiql', 'persisted-operations.json'), 'utf8')).toBe(written);
    const manifest: Record<string, string> = JSON.parse(written);
    const operations = Object.values(manifest).map((document) => /^(?:query|mutation) (\w+)/.exec(document)?.[1]);
    expect(operations.sort()).toEqual([
      'Compose_onSubmit_addTodoMutation',
      'LiveStatus_toggleTodoMutation',
      'RowQuery',
      // Routes of the test (see FIXTURES): e2e_faces_page_lead, e2e_nested_page_Later, viewer_me. A module that shares
      // its file name with others takes the directories that tell it apart, and the one nearest the root keeps its name
      // (src/queries.ts, src/app/actions.ts, e2e/Live.tsx; e2e/action/actions.ts beside later/action/actions.ts).
      'action_actions_toggleMissing_toggleTodoMutation',
      'actions_toggleOnServer_toggleTodoMutation',
      'again_queries_againTodosQuery',
      'e2e_faces_page_leadQuery',
      'e2e_later_action_page_LaterActionPage_Acted_retry',
      'e2e_later_after_page_toggleRead_toggleTodoMutation',
      'e2e_later_edge_page_LaterEdgePage_Comments_retry',
      'e2e_later_gone_page_LaterGonePage_Comments_retry',
      'e2e_later_loading_page_LaterLoadingPage_Comments_retry',
      'e2e_later_server_page_LaterServerPage_Comments_retry',
      'e2e_later_throws_page_LaterThrowsPage_Comments_retry',
      'e2e_laterbuilt_page_Cached_Comments_retry',
      'e2e_latercached_page_Cached_Comments_retry',
      'e2e_latercachedfails_page_Cached_Comments_retry',
      'e2e_laterprivate_page_Private_Comments_retry',
      'e2e_nested_page_Later_toggleTodoMutation',
      'keyed_queries_keyedLeadQuery',
      // A <Later>'s retry of one part, persisted with its query (the part's object is asked by its key).
      'later_Live_Comments_retry',
      'later_action_actions_toggleLater_toggleTodoMutation',
      'later_queries_laterActedQuery',
      'later_queries_laterLiveQuery',
      'later_queries_laterTodoQuery',
      'later_queries_slowTodoQuery',
      'member_actions_addAsMember_addTodoMutation',
      'member_actions_addAsMember_deleteTodoMutation',
      'member_todos_actions_addKept_addTodoMutation',
      'queries_allTodosQuery',
      'queries_commentsOfQuery',
      'queries_inboxPagesQuery',
      'queries_searchForQuery',
      'queries_slowOpenTodosQuery',
      'queries_todoByIdQuery',
      'viewer_meQuery',
    ]);
    // What the client component Author reads of the server's snapshot is in the server's query.
    expect(Object.values(manifest).find((document) => document.includes('queries_todoByIdQuery'))).toMatch(/avatar_\w+: avatar\(size: 32\)/);
    // A page prerendered at build time with an api that runs the schema in process (no server listens then).
    expect(readFileSync(join(root, distDir, 'server', 'app', 'e2e', 'built.html'), 'utf8')).toContain('<p id="server">Take a nap</p>');
    server = await serve('start', bundler, distDir);
    browser = newBrowser();
  });

  it('streams a promise the server started to a client component that reads it with use(), with what it reads in the document', async () => {
    const { status, html, document } = await visit(server, '/e2e/streamed');
    expect(status).toBe(200);
    expect(html).toMatch(/<p id="streamed">[^<]+<!-- --> by <!-- -->[A-Z][a-z]+<\/p>/);
    expect(document).toMatch(/\w*StreamedReader_todo on Todo \{[^}]*author \{[^}]*name/);
  });

  it("puts nothing of the server's connect() options in any page, HTML or Flight", async () => {
    await nothingOfTheServersOptions(server);
  });

  // Next.js streams: a server api's query in parts answers with its first part (later-rules.md, "Next.js streams by default").
  it('<Later> streamed: the HTML streams the first part, then the part (a server component\'s api.fetch, a client component\'s preload, and the HTML pass)', async () => {
    await streamsTheFirstPartFirst(server);
  });

  it('<Later>: once the stream has finished, the browser hydrates the part without a request or an error; a soft navigation renders it from the payload, or without a preload the browser asks and shows the part when it comes', async () => {
    await laterInPayloads(server);
    await hydratesLater(server, browser);
  });

  it('<Later>: a prefetch of a dynamic route holds nothing of the data; a full prefetch ends once the part came, and holds it', async () => {
    await prefetchesLater(server);
  });

  it('a page that streams (<Suspense> around a held fetch) hydrates its shell before the rest arrives, then the rest, asking nothing (the harness of the streamed <Later> tests)', async () => {
    await streamedLoadWorks(server, browser);
  });

  // The shell hydrates from the first part; the part follows with its rest, nothing asked in the browser.
  it('<Later> streamed: the shell hydrates before the part\'s HTML arrived (a slow part), then the part, the browser asking nothing', async () => {
    await slowPartHydrates(server, browser);
  });

  it('QA13 <Later> streamed, before the part came: the reader gone and back shows the first part again and asks nothing; router.refresh() asks nothing in the browser', async () => {
    await windowOfLater(server, browser);
  });

  it('<Later> streamed: a navigation\'s payload streams the first part, then the part', async () => {
    await navigationStreams(server);
  });

  // A part that failed is its <Later>'s: the page streams, and the fallback shows in the HTML and after hydration.
  it('<Later>: a part that fails shows the <Later> fallback in the HTML and after hydration, asking nothing in the browser', async () => {
    await failedPartShows(server, browser);
  });

  it('<Later> back and forward: a page left while its part is open shows the first part on return, with the part held and with it released meanwhile, and nothing is asked again', async () => {
    await backAndForward(server, browser);
  });

  it('<Later> a full prefetch, then the click: nothing asked twice, and the part not lost when the prefetch came before the click', async () => {
    await prefetchThenClick(server, browser);
  });

  it('<Later> a server action while the part is open (its refresh before the part), and one that changes what the part reads: the page shows the part as it is now', async () => {
    await actionWhileOpen(server, browser);
  });

  it('<Later> more server actions while the part is open: one that revalidates a tag, one that updates it, one from a form in the part as soon as it came, two in a row; the page shows the part as it is now, and nothing is left open', async () => {
    await moreActionsWithLater(server, browser);
  });

  it('<Later> under loading.tsx: the route\'s loading, then the first part with the pending fallback, then the part, never back to the loading; the HTML in the same order', async () => {
    await laterUnderLoading(server, browser);
  });

  it('<Later>: a server component that throws once the first part was sent shows the route\'s error.tsx; the response ends, and the browser asks nothing', async () => {
    await throwsAfterFirstPart(server, browser);
  });

  it('<Later>: redirect() and notFound() before the query and once its first part came answer without waiting for the part, and leave no answer in parts open', async () => {
    await leavesLater(server);
  });

  it('a query sent in after(), once the response ended, runs to its end', async () => {
    await queryInAfter(server);
  });

  it('<Later> on the edge runtime: the HTML streams the first part, then the part; the shell hydrates before the part, then the part, the browser asking nothing', async () => {
    await streamsTheFirstPartFirst(server, [EDGE_LATER]);
    await slowPartHydrates(server, browser, [EDGE_LATER]);
  });

  it('startQuery(todo) in each row of a server component\'s list: the HTML pass asks once per row, all at once; the browser hydrates without a request, and asks once per row after a soft navigation', async () => {
    await rowsAskAgain(server, browser);
  });

  it('serves two users at once each their own data; a route rendered once and served from the cache holds no credentials', async () => {
    await eachSeesItsOwn(server);
    const first = await (await fetch(`${server.url}/e2e/static/t3`)).text();
    const second = await (await fetch(`${server.url}/e2e/static/t3`)).text();
    expect(/id="live">([A-Z]+)</.exec(second)?.[1]).toBe(/id="server">([A-Z]+)</.exec(first)?.[1]);
    expect(second).not.toContain(MARKER);
  });

  it("serves two users at once on a shared api whose queries differ by a variable: each page holds its own result only", async () => {
    await sharedApiEachItsOwn(server);
  });

  it("a signed-in visitor's client components are rendered as the visitor by the HTML pass (clientComponentsAsVisitor), the token in no page", async () => {
    await signedIn(server, browser);
  });

  it('the GraphQL route answers a persisted id for the member its cookie names, and refuses it without one', async () => {
    const manifest = manifestOf();
    const documentId = Object.keys(manifest).find((id) => manifest[id]!.startsWith('query viewer_meQuery'))!;
    const ask = async (headers: Record<string, string>) =>
      (await fetch(`${server.url}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ documentId, variables: {} }) })).json();
    expect(await ask({ cookie: 'member=dave' })).toMatchObject({ data: { viewer: { name: 'dave' } } });
    expect(await ask({})).toMatchObject({ errors: [{ message: 'Not signed in' }] });
  });

  it('a route prerendered under a service api flagged as the visitor\'s: refused, and the cached HTML holds the fallback', async () => {
    const first = await (await fetch(`${server.url}/e2e/member-static/t1`)).text();
    const second = await (await fetch(`${server.url}/e2e/member-static/t1`)).text();
    for (const html of [first, second]) {
      expect(html).toMatch(/id="server">[A-Z]+</);
      expect(html).not.toContain('id="member"');
      expect(html).toContain('id="pending"');
      expect(html).toContain('<p id="member-browser"></p>');
      expect(html).not.toContain(MARKER);
    }
    expect(server.output()).toContain('in a render whose output serves other visitors');
    // The browser asks for who is signed in, with its own cookie.
    browser.defaultContext.cookieContainer.addCookies([{ key: 'member', value: 'erin', originURL: new URL(server.url), path: '/' }]);
    try {
      const { page, requests } = await load(server, browser, '/e2e/member-static/t1', (page) => text(page, '#member-browser') === 'erin');
      expect(requests.browser).toContain('viewer_meQuery');
      await page.close();
    } finally {
      browser.defaultContext.cookieContainer.clearCookies();
    }
  });

  it('tells a visitor\'s render from one without a visitor on the installed Next.js: a static page and generateStaticParams are prerenders and unstable_cache a shared cache (refused); a route handler, generateMetadata and a server action are a request', async () => {
    const html = async (path: string) => (await fetch(server.url + path)).text();
    expect(await html('/e2e/kinds/static')).toContain('<p id="kind">prerender</p>');
    const params = await fetch(`${server.url}/e2e/kinds/params/prerender`);
    expect(params.status).toBe(200);
    expect(await params.text()).toContain('<p id="kind">prerender</p>');
    expect(await html('/e2e/kinds/cached')).toContain('<p id="kind">cache</p>');
    expect(await (await fetch(`${server.url}/e2e/kinds/route`)).json()).toBe('request');
    const meta = await html('/e2e/kinds/meta');
    expect(meta).toContain('<title>kind:request</title>');
    expect(meta).toContain('<p id="kind">request</p>');
    const { page } = await load(server, browser, '/e2e/kinds/action', (page) => isHydrated($(page, '#ask')));
    click(page, '#ask');
    await until(() => text(page, '#ask') === 'request', 10_000, () => page.virtualConsolePrinter.readAsString());
    await page.close();
  });

  it('signed-in apps, all at once: the visitor\'s api with clientComponentsAsVisitor, client components under <Hydrate>, and a browser session (connect(signal)) that switches accounts while the page is open', async () => {
    const as = (member: string) => ({ cookie: `member=${member}` });
    // Two visitors: each HTML and Flight payload holds its own name only, and no credentials.
    for (const [member, other] of [['alice', 'bob'], ['bob', 'alice']] as const) {
      const html = await (await fetch(`${server.url}/e2e/combo`, { headers: as(member) })).text();
      const flight = await (await fetch(`${server.url}/e2e/combo?_rsc=e2e`, { headers: { ...as(member), RSC: '1' } })).text();
      expect(/id="member">(\w+)</.exec(html)?.[1], member).toBe(member);
      for (const body of [html, flight]) {
        expect(body, member).not.toContain(other);
        expect(body, member).not.toMatch(/user:\w+|authorization|fetchOptions/i);
      }
    }
    browser.defaultContext.cookieContainer.addCookies([{ key: 'member', value: 'alice', originURL: new URL(server.url), path: '/' }]);
    try {
      // Hydrated into the session's client without a request: the HTML pass asked as alice.
      const { page, requests } = await load(server, browser, '/e2e/combo', (page) => isHydrated($(page, '#member')));
      expect(text(page, '#member')).toBe('alice');
      expect(requests.browser).toEqual([]);
      expect((await log(server)).map((entry) => [entry.operation, entry.member])).toEqual([['viewer_meQuery', 'alice']]);
      // Signing out in the browser: nothing of alice on screen, nothing asked.
      await clear(server);
      browserRequests.length = 0;
      click(page, '#sign-out');
      await until(() => $(page, '#signed-out') !== null, 10_000, () => page.virtualConsolePrinter.readAsString());
      expect(visibleText(page)).not.toContain('alice');
      // Nor in the document's text: the HTML pass's script removed itself once it ran.
      expect(page.mainFrame.document.documentElement.outerHTML).not.toContain('alice');
      // Signing in as bob without a navigation: bob's client asks, once, as bob; nothing of alice comes back.
      click(page, '#sign-in');
      await until(() => text(page, '#member') === 'bob', 10_000, () => `${browserRequests} ${page.virtualConsolePrinter.readAsString()}`);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(browserRequests).toEqual(['viewer_meQuery']);
      expect((await log(server)).map((entry) => [entry.operation, entry.member])).toEqual([['viewer_meQuery', 'bob']]);
      expect(visibleText(page)).not.toContain('alice');
      await page.close();
      // A navigation after that is rendered with the cookie the sign-in set: bob's, hydrated, nothing asked.
      const next = await load(server, browser, '/e2e/combo', (page) => isHydrated($(page, '#member')));
      expect(text(next.page, '#member')).toBe('bob');
      expect(next.requests.browser).toEqual([]);
      await next.page.close();
    } finally {
      browser.defaultContext.cookieContainer.clearCookies();
    }
  });

  it('a session the API refuses (401): a server component\'s fetch rejects with the status, and one helper sends the visitor to sign in', async () => {
    const expired = await fetch(`${server.url}/e2e/expired`, { headers: { cookie: 'member=expired' }, redirect: 'manual' });
    expect(expired.status).toBe(307);
    expect(expired.headers.get('location')).toContain('/e2e/member/anonymous');
    const signedIn = await (await fetch(`${server.url}/e2e/expired`, { headers: { cookie: 'member=alice' } })).text();
    expect(signedIn).toContain('<p id="member">alice</p>');
  });

  it('the visitor\'s api in a route handler and in generateMetadata: the same options as in a page', async () => {
    expect(await (await fetch(`${server.url}/e2e/member-route`, { headers: { cookie: 'member=alice' } })).json()).toBe('alice');
    expect(await (await fetch(`${server.url}/e2e/member-meta`, { headers: { cookie: 'member=bob' } })).text()).toContain('<title>member:bob</title>');
  });

  it('a server action adds a todo as the member and calls revalidatePath: the page\'s client components show it, without a request of their own', async () => {
    browser.defaultContext.cookieContainer.addCookies([{ key: 'member', value: 'dana', originURL: new URL(server.url), path: '/' }]);
    try {
      const { page, requests } = await load(server, browser, '/e2e/member-todos', (page) => isHydrated($(page, '#todos')));
      expect(requests.browser).toEqual([]);
      browserRequests.length = 0;
      click(page, '#add-kept');
      await until(() => (text(page, '#todos') ?? '').includes('Kept by the member by dana'), 15_000, () => `${text(page, '#todos')} ${browserRequests} ${page.virtualConsolePrinter.readAsString()}`);
      expect(browserRequests).toEqual([]);
      const id = text(page, '#add-kept');
      await page.close();
      await fetch(`${server.url}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: `mutation e2e_delete { deleteTodo(id: "${id}") }` }) });
    } finally {
      browser.defaultContext.cookieContainer.clearCookies();
    }
  });

  it('<Hydrate> waits for a preload that was not awaited: the client component reads it without a request', async () => {
    const { page, requests } = await load(server, browser, '/e2e/preload', (page) => isHydrated($(page, '#live')));
    expect(text(page, '#live')).toMatch(/^(OPEN|DONE)$/);
    expect(requests).toEqual({ server: ['queries_todoByIdQuery'], html: [], browser: [] });
    await page.close();
  });

  it('a fetch that fails shows error.tsx after loading.tsx, and the browser does not ask again', async () => {
    const { page, requests } = await load(server, browser, '/e2e/failing', (page) => $(page, '#failed') !== null);
    expect($(page, '#never')).toBeNull();
    expect(requests).toEqual({ server: ['queries_todoByIdQuery'], html: [], browser: [] });
    await page.close();
  });

  it('renders one client component twice on one user with two sizes, the second under keys of its own passed across the boundary', async () => {
    const manifest: Record<string, string> = JSON.parse(readFileSync(join(root, 'persisted-operations.json'), 'utf8'));
    const document = Object.values(manifest).find((each) => each.includes('e2e_faces_page_leadQuery'))!;
    expect(document).toMatch(/avatar_8958ccf1: avatar\(size: 24\)/);
    expect(document).toMatch(/avatar_(?!8958ccf1)[0-9a-f]{8}: avatar\(size: 96\)/);
    const html = await (await fetch(`${server.url}/e2e/faces`)).text();
    const sizes = [...(/<p id="faces">(.*?)<\/p>/.exec(html)?.[1] ?? '').matchAll(/src="[^"?]*\/(\d+)\?u=ada" width="(\d+)"/g)].map((match) => [match[1], match[2]]);
    expect(sizes).toEqual([['24', '24'], ['96', '96']]);
  });

  it('notFound() after a fetch that found nothing answers 404', async () => {
    const response = await fetch(`${server.url}/e2e/missing`);
    expect(response.status).toBe(404);
    expect(await response.text()).toMatch(/could not be found|404/i);
  });

  it('a route handler fetches with a client of its own', async () => {
    const response = await fetch(`${server.url}/e2e/json?id=t2`);
    expect(await response.json()).toEqual({ text: 'Wire up urql', author: 'Grace' });
  });

  it('renders a page on the edge runtime, hydrated without a request', async () => {
    const { page, requests } = await load(server, browser, '/e2e/edge', (page) => isHydrated($(page, '#live')));
    expect(text(page, '#live')).toBe(text(page, '#server'));
    expect(requests).toEqual({ server: ['queries_todoByIdQuery'], html: [], browser: [] });
    await page.close();
  });

  it('revalidates a route served from the cache: a later request shows what changed', async () => {
    const value = async () => /id="server">([A-Z]+)</.exec(await (await fetch(`${server.url}/e2e/static/t5`)).text())?.[1];
    const before = await value();
    await toggle(server, 't5');
    // Stale while it revalidates: once a second has passed, a request renders it again for the next.
    await untilAnswered(async () => (await value()) !== before, 15_000);
    await toggle(server, 't5');
  });

  it('a server action that throws: the client component that called it carries on', async () => {
    const { page } = await load(server, browser, '/e2e/action', (page) => isHydrated($(page, '#action')));
    click(page, '#action');
    await until(() => text(page, '#action') === 'failed', 10_000, () => page.virtualConsolePrinter.readAsString());
    await page.close();
  });

  it('serves a module whose helper the server calls and whose component only a client component renders', async () => {
    const html = await (await fetch(`${server.url}/e2e/mixed`)).text();
    expect(html).toContain('<h1 id="label">Server label</h1>');
    expect(html).toMatch(/<p id="panel">\d+<!-- --> todos<\/p>/);
  });

  it('renders server components with the data of the operations it sends, by id', async () => {
    await clear(server);
    const began = Date.now();
    const html = await (await fetch(`${server.url}/todos/t1`)).text();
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
    const entries = await log(server);
    const said = JSON.stringify({ began, ended, entries: entries.map(({ query: _query, ...entry }) => entry) });
    const [first, ...rest] = calls(entries);
    expect(first, said).toEqual({ operation: 'queries_todoByIdQuery', variables: { id: 't1' }, persisted: true });
    expect(rest.sort((a, b) => a.operation.localeCompare(b.operation)), said).toEqual([
      { operation: 'queries_commentsOfQuery', variables: { id: 't1' }, persisted: true },
      { operation: 'queries_slowOpenTodosQuery', variables: {}, persisted: true },
    ]);
  });

  it('passes a fetched list of union members to a client component, fetched with Promise.all', async () => {
    const response = await fetch(`${server.url}/search?q=a`);
    const html = await response.text();
    expect(response.status, html).toBe(200);
    expect(html).toContain('<p id="count">5<!-- --> of <!-- -->5</p>');
    expect(html).toContain('<ul id="results"><li>Ship persisted operations<!-- --> (<!-- -->OPEN<!-- -->)</li>');
    expect(html).toContain('<li>Ada</li><li>Grace</li></ul>');
  });

  it('hydrates in the browser without a request, and mutations update the live readers', async () => {
    await clear(server);
    const page = await open(browser, `${server.url}/todos/t1`, (page) => isHydrated($(page, '#toggle')) && isHydrated($(page, '#open')));
    // Once each, the todo first: the page starts the other two side by side, and they arrive in either order.
    const [first, ...rest] = names(await log(server));
    expect([first, ...rest.sort()]).toEqual(['queries_todoByIdQuery', 'queries_commentsOfQuery', 'queries_slowOpenTodosQuery']);
    expect(text(page, '#status')).toBe('OPEN');
    expect(text(page, '#comments')).toBe('Looks good (Grace)Ship it (Ada)');
    const avatars = () => [...page.mainFrame.document.querySelectorAll('img.avatar')].map((img) => img.getAttribute('src'));
    const sizes = ['https://i.pravatar.cc/64?u=ada', 'https://i.pravatar.cc/24?u=ada', 'https://i.pravatar.cc/48?u=grace', 'https://i.pravatar.cc/16?u=grace', 'https://i.pravatar.cc/16?u=ada'];
    expect(avatars()).toEqual(sizes);

    await clear(server);
    click(page, '#toggle');
    await until(() => text(page, '#status') === 'DONE', 10_000);
    await untilAnswered(async () => {
      const sent = names(await log(server));
      return ['queries_commentsOfQuery', 'queries_slowOpenTodosQuery', 'queries_todoByIdQuery'].every((name) => sent.includes(name));
    }, 10_000);
    // The comments asked again by the tab's client: each site keeps its own size.
    expect(avatars()).toEqual(sizes);
    // The mutation from the tab, then the queries its result cannot patch in full, asked again by the tab's client: a list
    // of todos, the comments (a list the result lacks), and the todo, of which the result has the id and the status: `tactiql print LiveStatus_toggleTodoMutation`.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(names(await log(server)).sort()).toEqual(['LiveStatus_toggleTodoMutation', 'queries_commentsOfQuery', 'queries_slowOpenTodosQuery', 'queries_todoByIdQuery']);

    await clear(server);
    click(page, '#toggle-server');
    await until(() => text(page, '#status') === 'OPEN', 10_000, () => page.virtualConsolePrinter.readAsString());
    expect(names(await log(server))).toContain('actions_toggleOnServer_toggleTodoMutation');
    expect(page.virtualConsolePrinter.readAsString()).not.toMatch(/error|hydrat/i);
    await page.close();
  });

  it('loads a feed in a client component and its next page', async () => {
    await clear(server);
    const page = await open(browser, server.url, (page) => isHydrated($(page, '#feed')) && $(page, '#more') !== null);
    expect(text(page, '#todos')).toContain('Write the compiler');
    expect($(page, '#feed')!.children.length).toBe(2);
    click(page, '#more');
    await until(() => $(page, '#feed')!.children.length === 4, 10_000);
    // Page one preloaded by the page on the server, the next from the browser.
    expect(names(await log(server)).filter((name) => name === 'queries_inboxPagesQuery').length).toBeGreaterThanOrEqual(2);
    await page.close();
  });

  it('the inbox: page one from the server, "Load more" from the browser, a new todo shown at its top while it is added', async () => {
    await inbox(server, browser);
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
      const { page, requests } = await load(server, browser, path, ready);
      // Once each: a page's server components may start theirs side by side, in any order.
      expect({ path, ...requests, server: [...requests.server].sort() }).toEqual({ path, ...expected, server: [...expected.server].sort() });
      expect(page.virtualConsolePrinter.readAsString(), path).not.toMatch(/error|hydrat/i);
      await page.close();
    }
  });

  it('a <Hydrate> in a boundary that streams later gives its readers the newer result, and every reader shows it', async () => {
    const { page, requests } = await load(server, browser, '/e2e/nested', (page) => isHydrated($(page, '#second-live')));
    const first = text(page, '#first-server');
    const second = text(page, '#second-server');
    expect(first).not.toBe(second);
    expect(text(page, '#second-live')).toBe(second);
    expect(text(page, '#first-live')).toBe(second);
    expect(requests).toEqual({ server: ['queries_todoByIdQuery', 'e2e_nested_page_Later_toggleTodoMutation', 'queries_todoByIdQuery'], html: [], browser: [] });
    await page.close();
  });

  it('router.refresh() and a navigation give the live readers what the server components show, without a request', async () => {
    const { page } = await load(server, browser, '/e2e/refresh', (page) => isHydrated($(page, '#refresh')));
    expect(text(page, '#live')).toBe(text(page, '#server'));
    for (const action of ['#refresh', '#navigate']) {
      const before = text(page, '#server');
      await toggle(server, 't4');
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
    const { page, requests } = await load(server, browser, `/e2e/policy?policy=${policy}`, (page) => isHydrated($(page, '#live')) && isHydrated($(page, '#bounded')));
    expect(text(page, '#live')).toBe(text(page, '#server'));
    expect(text(page, '#bounded')).toBe(text(page, '#server'));
    expect(text(page, '#live-count')).toBe(text(page, '#server-count'));
    expect({ ...requests, server: requests.server.sort() }).toEqual({ server: ['queries_allTodosQuery', 'queries_todoByIdQuery'], html: [], browser: [] });
    await page.close();
  });

  it('builds again with the cache after a client component reads more: no stale document', async () => {
    await browser?.close();
    await server?.stop();
    const change = edit(AUTHOR, ...BIGGER);
    try {
      await build(bundler, distDir);
      server = await serve('start', bundler, distDir);
      const html = await (await fetch(`${server.url}/todos/t1`)).text();
      expect(html).toContain('<img id="big" src="https://i.pravatar.cc/64?u=ada"');
    } finally {
      change.restore();
      await server.stop();
    }
  });

  it('builds again with the cache after a route is added that reads more of a definition: every route sends the new document', async () => {
    const route = addRoute();
    try {
      await build(bundler, distDir);
      server = await serve('start', bundler, distDir);
      const added = await visit(server, '/added');
      expect(added.html).toContain('<p id="added">https://i.pravatar.cc/48?u=ada</p>');
      expect(added.document).toContain(AVATAR_48);
      expect((await visit(server, '/todos/t1')).document).toContain(AVATAR_48);
    } finally {
      route.remove();
      await server.stop();
    }
  });
});

/** One Cache Components build per bundler, for the tests that use it. */
const cacheComponentsBuilds = new Map<Bundler, Promise<string>>();
function cacheComponentsBuild(bundler: Bundler): Promise<string> {
  let built = cacheComponentsBuilds.get(bundler);
  if (!built) cacheComponentsBuilds.set(bundler, (built = build(bundler, `.next-e2e-cc-build-${bundler}`)));
  return built;
}

describe.each(['turbopack', 'webpack'] as const)('next build with Cache Components (%s)', (bundler) => {
  const distDir = `.next-e2e-cc-build-${bundler}`;
  it("a runtime prefetch (<Link prefetch> to a route with Partial Prefetching) renders each visitor's flagged api as themselves; nothing of one reaches another or a shared cache", async () => {
    await cacheComponentsBuild(bundler);
    const server = await serve('start', bundler, distDir);
    // What Next.js's router sends for a per-link prefetch at runtime (`next-router-prefetch: 2`):
    // happy-dom reports no link in view, so the test sends it.
    const tree = ['', { children: ['e2e', { children: ['member-prefetched', { children: ['__PAGE__', {}] }] }] }, null, 'refetch'];
    const ask = async (member: string, prefetch: boolean) => {
      const headers: Record<string, string> = { cookie: `member=${member}`, rsc: '1', 'next-router-state-tree': encodeURIComponent(JSON.stringify(tree)) };
      if (prefetch) headers['next-router-prefetch'] = '2';
      const response = await fetch(`${server.url}/e2e/member-prefetched`, { headers });
      return { status: response.status, body: await response.text() };
    };
    const field = (body: string, id: string) => new RegExp(`"id":"${id}","children":"(\\w+)"`).exec(body)?.[1];
    try {
      for (const member of ['alice', 'bob', 'alice']) {
        const other = member === 'alice' ? 'bob' : 'alice';
        await clear(server);
        const prefetched = await ask(member, true);
        expect(prefetched.status, member).toBe(200);
        // The render for this visitor's prefetch, and the private cache in it.
        expect([field(prefetched.body, 'kind'), field(prefetched.body, 'cached-kind')], member).toEqual(['private', 'private']);
        expect(field(prefetched.body, 'server'), member).toBe(member);
        expect(prefetched.body, member).not.toContain(other);
        // Asked as this visitor every time: no server cache answered the last one's prefetch.
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect((await log(server)).map((entry) => [entry.operation, entry.member]), member).toEqual([['viewer_meQuery', member]]);
        // The navigation after it, as the request.
        const navigation = await ask(member, false);
        expect([field(navigation.body, 'kind'), field(navigation.body, 'server')], member).toEqual(['request', member]);
        expect(navigation.body, member).not.toContain(other);
      }
      // Nothing of a visitor in what the server keeps for everyone.
      const kept = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)) : []);
      for (const file of kept(join(root, distDir, 'cache'))) expect(readFileSync(file, 'latin1'), file).not.toMatch(/"name":"(alice|bob)"/);
      expect(server.output()).not.toMatch(/tactiql:/);
    } finally {
      await server.stop();
    }
  });

  it("a client component's query in a runtime prefetch: preloaded in 'use cache: private', <Hydrate> sends each visitor's result with the payload, and the navigation asks nothing in the browser; without the preload, the browser asks", async () => {
    await cacheComponentsBuild(bundler);
    const server = await serve('start', bundler, distDir);
    const browser = newBrowser();
    const prefetch = async (route: string, member: string) => {
      const tree = ['', { children: ['e2e', { children: [route, { children: ['__PAGE__', {}] }] }] }, null, 'refetch'];
      const response = await fetch(`${server.url}/e2e/${route}`, {
        headers: { cookie: `member=${member}`, rsc: '1', 'next-router-state-tree': encodeURIComponent(JSON.stringify(tree)), 'next-router-prefetch': '2' },
      });
      return { status: response.status, body: await response.text() };
    };
    try {
      for (const member of ['alice', 'bob', 'alice']) {
        const other = member === 'alice' ? 'bob' : 'alice';
        // The prefetch holds the result <Hydrate> sends: the member's, asked as them, once.
        await clear(server);
        const prefetched = await prefetch('member-client-prefetched', member);
        expect(prefetched.status, member).toBe(200);
        expect(prefetched.body, member).toMatch(new RegExp(`name\\\\?":\\\\?"${member}`));
        expect(prefetched.body, member).not.toContain(other);
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect((await log(server)).map((entry) => [entry.operation, entry.member]), member).toEqual([['viewer_meQuery', member]]);
        // Without the preload, nothing of it: the server asked nothing.
        await clear(server);
        const unloaded = await prefetch('member-client-unloaded', member);
        expect(unloaded.status, member).toBe(200);
        expect(unloaded.body, member).not.toMatch(/alice|bob/);
        expect(await log(server), member).toEqual([]);
      }
      for (const member of ['alice', 'bob']) {
        browser.defaultContext.cookieContainer.addCookies([{ key: 'member', value: member, originURL: new URL(server.url), path: '/' }]);
        for (const [link, asked] of [['#to-prefetched', []], ['#to-unloaded', ['viewer_meQuery']]] as const) {
          const { page } = await load(server, browser, '/e2e/member-client-start', (page) => isHydrated($(page, link)));
          browserRequests.length = 0;
          click(page, link);
          await until(() => text(page, '#member') === member, 15_000, () => `${member} ${link}: ${browserRequests} ${page.virtualConsolePrinter.readAsString()}`);
          await new Promise((resolve) => setTimeout(resolve, 500));
          expect(browserRequests, `${member} ${link}`).toEqual(asked);
          expect(visibleText(page), `${member} ${link}`).not.toContain(member === 'alice' ? 'bob' : 'alice');
          await page.close();
        }
      }
      expect(server.output()).not.toMatch(/tactiql:/);
    } finally {
      await browser.close();
      await server.stop();
    }
  });

  it("<Later> under Cache Components: a shared 'use cache' around a fetch in parts stores the complete result, never half, and a second visitor gets it whole; a runtime prefetch of a 'use cache: private' holds the part", async () => {
    await cacheComponentsBuild(bundler);
    const server = await serve('start', bundler, distDir);
    try {
      await cachesLater(server);
      expect(server.output()).not.toMatch(/tactiql:/);
    } finally {
      await server.stop();
    }
  });

  it("<Later> under a shared 'use cache' when the part's field errors and when it does not, at the build: what next build says and what the page shows", async () => {
    const output = await cacheComponentsBuild(bundler);
    const seen: Record<string, string> = { 'not failing, build': buildSays(output, '/e2e/later-built') };
    const server = await serve('start', bundler, distDir);
    try {
      await clear(server);
      const html = await (await fetch(`${server.url}/e2e/later-built`)).text();
      await new Promise((resolve) => setTimeout(resolve, 500));
      seen['not failing, page'] = `the HTML has ${cachedIdsIn(html)}, comments ${/<ul id="comments">(.*?)<\/ul>/.exec(html)?.[1]}, asked ${names(await log(server)).join(' ') || 'nothing'}`;
    } finally {
      await server.stop();
    }
    // The comments fail at the build: a build of its own.
    const failing = `.next-e2e-cc-fails-${bundler}`;
    let built: string | undefined;
    try {
      built = await build(bundler, failing, { TACTIQL_E2E_LATER_PART_FAILS: '1' });
      seen['failing, build'] = `built: ${buildSays(built, '/e2e/later-built')}`;
    } catch (error) {
      seen['failing, build'] = `failed: ${buildSays((error as Error).message, '/e2e/later-built')}`;
    }
    if (built !== undefined) {
      const server = await serve('start', bundler, failing, { env: { TACTIQL_E2E_LATER_PART_FAILS: '1' } });
      try {
        await clear(server);
        const response = await fetch(`${server.url}/e2e/later-built`);
        const html = await response.text();
        seen['failing, page'] = `${response.status}, the HTML has ${cachedIdsIn(html)}, asked ${names(await log(server)).join(' ') || 'nothing'}`;
      } finally {
        await server.stop();
      }
    }
    // A part that fails in a prerender fails the query (docs/guide/later.md), and so the build:
    // nothing of the page is kept, its <Later>'s fallback neither.
    expect(seen).toEqual({
      'not failing, build': '○ /e2e/later-built 1h 1d',
      'not failing, page': 'the HTML has title,comments, comments <li>Looks good</li><li>Ship it</li>, asked nothing',
      'failing, build':
        'failed: Error occurred prerendering page "/e2e/later-built". Read more: https://nextjs.org/docs/messages/prerender-error | Export encountered an error on /e2e/later-built/page: /e2e/later-built, exiting the build. | ⨯ Error [CombinedError]: [GraphQL] The comments service is down',
    });
  });

  it("<Later> under a shared 'use cache' at a request: the part's field errors at the first visit, then it does not", async () => {
    await cacheComponentsBuild(bundler);
    const server = await serve('start', bundler, distDir);
    const browser = newBrowser();
    try {
      const QUERY = 'later_queries_laterTodoQuery';
      // The query fails in a 'use cache' scope (docs/guide/later.md): the route's error boundary, not
      // the <Later>'s fallback; nothing cached, so the next visit asks again and the one after it does not.
      expect(await cachedLaterFails(server, browser)).toEqual({
        failing: `200, the HTML has hole, asked ${QUERY}; the browser shows cached-error, asked nothing`,
        'then not failing': `200, the HTML has hole, asked ${QUERY}; the browser shows title,comments, asked nothing`,
        again: '200, the HTML has hole, asked nothing; the browser shows title,comments, asked nothing',
        open: '0',
      });
    } finally {
      await browser.close();
      await server.stop();
    }
  });

  it("'use cache: private' around a flagged <Hydrate> renders each visitor as themselves, asking once; a shared 'use cache' around a fetch as the visitor is refused", async () => {
    await cacheComponentsBuild(bundler);
    const server = await serve('start', bundler, distDir);
    try {
      for (const member of ['alice', 'bob', 'alice']) {
        await clear(server);
        const html = await (await fetch(`${server.url}/e2e/member-private`, { headers: { cookie: `member=${member}` } })).text();
        const other = member === 'alice' ? 'bob' : 'alice';
        expect(/id="server">(\w+)</.exec(html)?.[1], member).toBe(member);
        expect(/id="member">(\w+)</.exec(html)?.[1], member).toBe(member);
        expect(html, member).not.toContain(other);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        expect((await log(server)).map((entry) => [entry.operation, entry.member]), member).toEqual([['viewer_meQuery', member]]);
      }
      expect(server.output()).not.toMatch(/tactiql:/);

      await clear(server);
      const cached = await fetch(`${server.url}/e2e/member-cached`, { headers: { cookie: 'member=alice' } });
      expect(await cached.text()).not.toContain('id="cached"');
      await until(() => server.output().includes("an api with clientComponentsAsVisitor: true was made inside a 'use cache' function or component"), 10_000, () => server.output());
      expect(await log(server)).toEqual([]);
    } finally {
      await server.stop();
    }
  });

  it("a shared api in a shared 'use cache' component, its query told apart by the component's argument: two visitors at once each get their own result only, and an entry answers another visitor only for the same argument", async () => {
    await cacheComponentsBuild(bundler);
    const server = await serve('start', bundler, distDir);
    try {
      await sharedApiCached(server);
      expect(server.output()).not.toMatch(/tactiql:/);
    } finally {
      await server.stop();
    }
  });

  it("a signed-in visitor's hole in a prerendered shell asks once per visit, as the visitor; the shell asks nothing", async () => {
    const output = await cacheComponentsBuild(bundler);
    // Prerendered with a hole (partial prerendering), and nothing refused while it was.
    expect(output).toMatch(/[◐].*\/e2e\/member-hole/);
    expect(output).not.toMatch(/tactiql:/);
    const server = await serve('start', bundler, distDir);
    try {
      for (const member of ['alice', 'bob', 'alice']) {
        await clear(server);
        const html = await (await fetch(`${server.url}/e2e/member-hole`, { headers: { cookie: `member=${member}` } })).text();
        expect(html, member).toContain('id="shell"');
        expect(/id="member">(\w+)</.exec(html)?.[1], member).toBe(member);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        expect((await log(server)).map((entry) => [entry.operation, entry.member]), member).toEqual([['viewer_meQuery', member]]);
      }
      expect(server.output()).not.toMatch(/in two requests|tactiql:/);
    } finally {
      await server.stop();
    }
  });
});

/** The describe of a case with a cold `next dev` of its own (`coldDev`). */
const COLD_DEV = 'with a cold next dev of its own';

/**
 * A cold `next dev` (`serve`: "Ready in", then /graphql compiled) alone on a quiet machine,
 * with webpack, the slower bundler: the limit of the hook that starts a case's own server.
 */
const COLD_DEV_LIMIT = compileLimit(30);

/**
 * A case's own cold `next dev`, started in a `beforeAll` of the case's describe with the limit
 * of a cold start, not inside the case: under load webpack's start alone took most of a case's
 * limit before anything was checked. `prepare` writes what must exist before the server starts
 * (webpack's next dev can miss a route directory created while it starts) and its `remove()`
 * runs after the case; the top-level afterEach stops the server once the case ran.
 */
function coldDev<T extends { remove(): void } | undefined = undefined>(bundler: Bundler, distDir: string, prepare?: () => T): { server: () => Server; prepared: () => T } {
  let server: Server | undefined;
  let made: T | undefined;
  beforeAll(async () => {
    made = prepare?.();
    server = await serve('dev', bundler, distDir);
  }, COLD_DEV_LIMIT);
  afterAll(() => made?.remove());
  return { server: () => server!, prepared: () => made as T };
}

describe.each(['turbopack', 'webpack'] as const)('next dev (%s)', (bundler) => {
  it("with Cache Components, a signed-in visitor's hole asks once, as the visitor: the development validation's HTML passes of the page ask nothing, and nothing is refused as seen in two requests", async () => {
    const server = await serve('dev', bundler, `.next-e2e-cc-dev-${bundler}`);
    try {
      for (const member of ['alice', 'bob', 'alice']) {
        await clear(server);
        const html = await (await fetch(`${server.url}/e2e/member-hole`, { headers: { cookie: `member=${member}` } })).text();
        expect(/id="member">(\w+)</.exec(html)?.[1], member).toBe(member);
        // Next.js validates the page after the response, rendering its HTML again from the
        // request's payload (\`validation-client\`, \`prerender-client\`): those asked a second
        // and third time, anonymously.
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        expect((await log(server)).map((entry) => [entry.operation, entry.member]), member).toEqual([['viewer_meQuery', member]]);
      }
      expect(server.output()).not.toMatch(/in two requests|tactiql:/);
    } finally {
      await server.stop();
    }
  });

  // The tests that only read pages share one next dev (a start of webpack's takes half a minute
  // and more, and compiles each page again): each leaves the example server as it found it, which
  // the afterEach below checks of the test that just ran. A test that needs a cold start or edits
  // files has a server of its own (below).
  describe('on one server', () => {
    let started: Promise<Server> | undefined;
    let found: ServerState | undefined;
    /** The group's next dev, in a build directory of its own: started by the first test that asks for it. */
    const shared = (): Promise<Server> =>
      (started ??= serve('dev', bundler, `.next-e2e-dev-shared-${bundler}`, { shared: true }).then(
        async (server) => {
          found = await stateOf(server);
          return server;
        },
        (error: unknown) => {
          started = undefined;
          throw error;
        },
      ));

    // A test that left the comments held or failing, or the todos changed, fails here, not the
    // next one; the server is put back (held or failing released; changed todos: a new server).
    afterEach(async () => {
      const server = await started?.catch(() => undefined);
      if (!server || !found) return;
      const now = await stateOf(server);
      if (JSON.stringify(now) === JSON.stringify(found)) return;
      await releaseParts(server);
      if (JSON.stringify(now.todos) !== JSON.stringify(found.todos)) {
        started = undefined;
        await server.stop();
      }
      expect(now, 'the example server after this test (held or failing comments, the todos), against before it').toEqual(found);
    });

    afterAll(async () => {
      const server = await started?.catch(() => undefined);
      started = undefined;
      await server?.stop();
    });

    // Next.js streams: a server api's query in parts answers with its first part (later-rules.md, "Next.js streams by default").
    it('<Later> streamed: the HTML streams the first part, then the part (a server component\'s api.fetch, a client component\'s preload, and the HTML pass)', async () => {
      await streamsTheFirstPartFirst(await shared());
    });

    it('startQuery(todo) in each row of a server component\'s list: the HTML pass asks once per row, all at once', async () => {
      await rowsAskAgain(await shared());
    });

    it('<Later> streamed: a navigation\'s payload streams the first part, then the part', async () => {
      await navigationStreams(await shared());
    });

    it('<Later>: a part that fails shows the <Later> fallback in the HTML', async () => {
      await failedPartShows(await shared());
    });

    it('<Later>: once the stream has finished, the HTML and a navigation\'s payload have the part, asked once', async () => {
      await laterInPayloads(await shared());
    });

    it.each(['network-only', 'cache-and-network'])('renders what <Hydrate> sent under %s in the HTML, without asking again', async (policy) => {
      const server = await shared();
      await fetch(`${server.url}/e2e/policy?policy=${policy}`);
      await clear(server);
      const html = await (await fetch(`${server.url}/e2e/policy?policy=${policy}`)).text();
      const value = (id: string) => new RegExp(`id="${id}">([A-Z]+)<`).exec(html)?.[1];
      expect(value('server')).toBeDefined();
      expect([value('live'), value('bounded')]).toEqual([value('server'), value('server')]);
      expect(/id="live-count">(\d+)</.exec(html)?.[1]).toBe(/id="server-count">(\d+)</.exec(html)?.[1]);
      expect(names(await log(server)).sort()).toEqual(['queries_allTodosQuery', 'queries_todoByIdQuery']);
    });

    it("the inbox's page one is in the HTML, fetched once by the page's server component", async () => {
      await inbox(await shared());
    });

    it('passes a fetched list of union members to a client component: React reads its development probes of the data', async () => {
      const server = await shared();
      const response = await fetch(`${server.url}/search?q=a`);
      const html = await response.text();
      expect(response.status, server.output()).toBe(200);
      expect(html).toContain('<ul id="results"><li>Ship persisted operations<!-- --> (<!-- -->OPEN<!-- -->)</li>');
      expect(html).toContain('<li>Ada</li><li>Grace</li></ul>');
    });

    // Development prints the HTML pass's note once per query and process: this test is the first of
    // the group to render /e2e/member, and reads only what the server printed while it ran.
    it("a signed-in visitor's client components are rendered as the visitor by the HTML pass (clientComponentsAsVisitor); without the flag development names the query and the flag", async () => {
      const server = await shared();
      const from = server.output().length;
      await signedIn(server);
      expect(server.output().slice(from)).toContain("tactiql: viewer_meQuery was sent by the server's HTML pass");
      expect(server.output().slice(from)).toContain('add clientComponentsAsVisitor: true');
    });

    // Last in the group: most of its pages are compiled by then. A test per page: a page webpack
    // has not compiled yet takes it half a minute at a load of 20 (the HTML's compile, then the
    // client's, which the Flight request waits for), twelve of them longer than one test's limit.
    // Each page is compiled (a step that ends when it answered, or when the server printed nothing
    // for a minute), then read.
    describe("puts nothing of the server's connect() options in any page, HTML or Flight (React's development payload included), and serves two users each their own data", () => {
      it.each(PAGES)('%s', async (path) => {
        const server = await shared();
        const before = await stateOf(server);
        try {
          await step(`${path} compiled`, () => compiled(server, path));
          await step(`${path} holds none of the options`, () => nothingOfTheServersOptions(server, [path]));
        } finally {
          // /e2e/nested toggles t3 at each render: the todos go back to how the test found them.
          await toggleBack(server, before);
        }
      });

      it('serves two users at once each their own data', async () => {
        await step('two users at once', async () => eachSeesItsOwn(await shared()));
      });
    });
  });

  describe(COLD_DEV, () => {
    const dev = coldDev(bundler, `.next-e2e-dev-${bundler}`);
    it('compiles the server query again when a client component it renders reads more, into its own manifest: a production build\'s stays as it was', async () => {
      const production = join(root, 'persisted-operations.json');
      const read = (file: string) => {
        try {
          return readFileSync(file, 'utf8');
        } catch {
          return undefined;
        }
      };
      const before = read(production);
      const distDir = `.next-e2e-dev-${bundler}`;
      const server = dev.server();
      const page = () => fetch(`${server.url}/todos/t1`).then((response) => response.text());
      try {
        expect(await page()).toContain('by <!-- -->Ada');
        expect(await page()).not.toContain('id="big"');
        const change = edit(AUTHOR, ...BIGGER);
        try {
          await untilProgress(async () => (await page()).includes('<img id="big" src="https://i.pravatar.cc/64?u=ada"'), () => server.output(), COMPILING);
          // The dev server's manifest, which the route handler reads (process.env.TACTIQL_MANIFEST), has the new document.
          await untilProgress(() => !!read(join(root, distDir, 'tactiql', 'persisted-operations.json'))?.includes('avatar(size: 64)'), () => server.output(), COMPILING);
          expect(read(production)).toBe(before);
        } finally {
          change.restore();
        }
        await untilProgress(async () => !(await page()).includes('id="big"'), () => server.output(), COMPILING);
        expect(server.output()).not.toMatch(/TACTIQL\d+/);
      } finally {
        await server.stop();
      }
    });
  });

  describe(COLD_DEV, () => {
    const dev = coldDev(bundler, `.next-e2e-dev-${bundler}`, addUnchecked);
    it('checks what client components read of server data, however it arrives: a field the document lacks throws, naming it', async () => {
      const routes = dev.prepared();
      const server = dev.server();
      try {
        for (const way of UNCHECKED_WAYS) {
          const before = server.output().length;
          const response = await fetch(`${server.url}/unchecked/${way}`);
          const html = await response.text();
          await until(() => /"secret" was read from the data of \w+ \(props from a server component\)/.test(server.output().slice(before)), 20_000, () => `${way}: ${response.status}\n${server.output().slice(before)}`);
          // Never the page with the field silently empty.
          expect(html, way).not.toMatch(/<p>Write the compiler<\/p>/);
        }
        // Two sizes on one user across the boundary, with the development checks on: each site reads its own key.
        const faces = await (await fetch(`${server.url}/e2e/faces`)).text();
        const sizes = [...(/<p id="faces">(.*?)<\/p>/.exec(faces)?.[1] ?? '').matchAll(/src="[^"?]*\/(\d+)\?u=ada" width="(\d+)"/g)].map((match) => [match[1], match[2]]);
        expect(sizes).toEqual([['24', '24'], ['96', '96']]);
        // The same read through a parameter typed object never reaches the guard: it does not compile.
        const before = server.output().length;
        const refused = await fetch(`${server.url}/unchecked/refused`);
        await refused.text();
        await untilProgress(() => server.output().slice(before).includes('TACTIQL1352'), () => server.output(), COMPILING);
        expect(refused.status).toBe(500);
      } finally {
        routes.remove();
        await server.stop();
      }
    });
  });

  describe(COLD_DEV, () => {
    const dev = coldDev(bundler, `.next-e2e-dev-${bundler}`, addIsland);
    it('reports TACTIQL1185 without a restart when a module with a hook becomes a server module through a new import', async () => {
      // Written before the server started (coldDev): webpack's next dev can miss a route directory
      // created while it is starting (see `serve`). The change the test is about comes after.
      const island = dev.prepared();
      let server: Server | undefined;
      try {
        server = dev.server();
        let html = '';
        await untilProgress(async () => (html = await (await fetch(`${server!.url}/island`)).text()).includes('<p id="island">'), () => server!.output(), COMPILING);
        expect(html).toContain('<p id="island">5</p>');
        expect(server.output()).not.toContain('TACTIQL1185');
        island.serverImports();
        await untilProgress(async () => {
          await fetch(`${server!.url}/island`);
          return server!.output().includes('TACTIQL1185');
        }, () => server!.output(), COMPILING);
      } finally {
        island.remove();
        await server?.stop();
      }
    });
  });

  // Each edit starts with the same empty shell on a running server. Check the first page
  // before making the edit so that both cases exercise invalidation of an existing build.
  async function emptyShell(server: Server): Promise<void> {
    let html = '';
    await step(`${bundler} served the empty shell`, () => untilProgress(async () => {
      const response = await fetch(`${server.url}/shelled`);
      html = await response.text();
      return response.status === 200 && html.includes('<div id="shell">');
    }, server.output, COMPILING));
    expect(html).toContain('<div id="shell">empty</div>');
    expect(server.output()).not.toContain('TACTIQL1185');
  }

  describe(COLD_DEV, () => {
    const dev = coldDev(bundler, `.next-e2e-dev-${bundler}`, addShelled);
    it('reports TACTIQL1185 without a restart when a shell renders the hook component a page hands it', async () => {
      const server = dev.server();
      const shelled = dev.prepared();
      await emptyShell(server);
      // The shell does not import the module with the hook. Its render now runs that module on the server.
      const status = async () => (await fetch(`${server.url}/shelled`)).status;
      shelled.render(true);
      try {
        await step(`${bundler} rejected the hook in Shell`, () => untilProgress(async () => (await status()) === 500 && server.output().includes('TACTIQL1185'), server.output, COMPILING));
        expect(server.output()).toMatch(/Island runs on the server: it is rendered at src\/app\/shelled\/Shell\.tsx:\d+:\d+, in Shell, which runs for the page src\/app\/shelled\/page\.tsx/);
      } finally {
        shelled.render(false);
      }
      await step(`${bundler} recovered after the shell edit`, () => untilProgress(async () => (await status()) === 200, server.output, COMPILING));
    });
  });

  describe(COLD_DEV, () => {
    const dev = coldDev(bundler, `.next-e2e-dev-${bundler}`, addShelled);
    it('reports TACTIQL1185 without a restart when a new route re-exports a hook component as its page', async () => {
      const server = dev.server();
      await emptyShell(server);
      const before = server.output().length;
      const output = () => server.output().slice(before);
      dev.prepared().reexport();
      await step(`${bundler} rejected the re-exported hook`, () => untilProgress(async () =>
        (await fetch(`${server.url}/shelled/again`)).status === 500 && output().includes('TACTIQL1185'), output, COMPILING));
      expect(output()).toContain('Island runs on the server: it is the page src/app/shelled/again/page.tsx, a server component.');
    });
  });

  describe(COLD_DEV, () => {
    const dev = coldDev(bundler, `.next-e2e-dev-${bundler}`);
    it('serves a route added while it runs with the current documents, and drops a removed reader', async () => {
      const server = dev.server();
      const route = addRoute();
      try {
        route.remove();
        const before = await visit(server, '/todos/t1');
        expect(before.document).toBeDefined();
        expect(before.document).not.toContain(AVATAR_48);
        addRoute();
        // Each answer is the new field or an error naming it; never the page without it.
        let added = await visit(server, '/added');
        await untilProgress(async () => (added = await visit(server, '/added')).status !== 404, () => server.output(), COMPILING);
        expect({ status: added.status, document: added.document?.includes(AVATAR_48) }).toEqual({ status: 200, document: true });
        expect(added.html).toContain('<p id="added">https://i.pravatar.cc/48?u=ada</p>');
        // The route that was there first sends the same document.
        expect((await visit(server, '/todos/t1')).document).toContain(AVATAR_48);
        route.remove();
        await untilProgress(async () => !(await visit(server, '/todos/t1')).document?.includes(AVATAR_48), () => server.output(), COMPILING);
        expect(server.output()).not.toMatch(/TACTIQL\d+/);
      } finally {
        route.remove();
        await server.stop();
      }
    });
  });

  // A cold build reports TACTIQL1002 in keyed/field.ts once a page hands it 'avatar'. The running server must too: a route
  // no existing file imports changes none of the helper's files, so the helper compiles again only because a module a
  // file it was not told of can change compiles again at every change (before that, Turbopack kept the helper's old
  // output: no error, and the page failed at run time on the read its document left out).
  describe(COLD_DEV, () => {
    const dev = coldDev(bundler, `.next-e2e-dev-${bundler}`);
    it('reports the error of a keyed helper when a route added while it runs hands it a key whose field takes arguments, and drops it when the route goes', async () => {
      const added = join(root, FIXTURES_DIR, 'keyed', 'added');
      const addKeyed = () => {
        mkdirSync(added, { recursive: true });
        writeFileSync(
          join(added, 'page.tsx'),
          `import { getApi } from '../../../../api';
  import { field } from '../field';
  import { keyedLead } from '../queries';

  export const dynamic = 'force-dynamic';

  export default async function KeyedAdded() {
    const todo = await getApi().fetch(keyedLead);
    return todo && <p id="keyed-added">{String(field(todo.author, 'avatar'))}</p>;
  }
  `,
        );
      };
      const server = dev.server();
      const page = async (path: string) => {
        const response = await fetch(server.url + path);
        return { status: response.status, html: await response.text() };
      };
      const ERROR = /field\.ts[^]{0,200}TACTIQL1002|TACTIQL1002[^]{0,200}"avatar" takes arguments/;
      try {
        await step('the helper\'s page before', async () => {
          const before = await page('/e2e/keyed');
          expect(before.html).toContain('<p id="keyed">Ada</p>');
          expect(server.output()).not.toMatch(/TACTIQL1002/);
        });
        const from = server.output().length;
        addKeyed();
        let answer = { status: 404, html: '' };
        await step('the added route compiled', () =>
          untilProgress(async () => (answer = await page('/e2e/keyed/added')).status !== 404, server.output, { quiet: 60_000, cap: 180_000 }));
        // Its output reaches the terminal by the next answer.
        await page('/e2e/keyed/added');
        // What the server said about the added route, for a run that fails.
        writeFileSync(join(root, '.next-e2e-journal', `keyed-${bundler}.txt`), server.output().slice(from));
        await step('the helper\'s error reported', async () => {
          expect({ status: answer.status, error: ERROR.test(server.output().slice(from)) }, `${answer.html.slice(0, 300)}\n${server.output().slice(from)}`).toEqual({ status: 500, error: true });
        });
        rmSync(added, { recursive: true, force: true });
        await step('the helper\'s page after the route went', () =>
          untilProgress(async () => (await page('/e2e/keyed')).html.includes('<p id="keyed">Ada</p>'), server.output, { quiet: 60_000, cap: 180_000 }));
        const after = server.output().length;
        await page('/e2e/keyed');
        expect(server.output().slice(after)).not.toMatch(/TACTIQL1002/);
      } finally {
        rmSync(added, { recursive: true, force: true });
        await server.stop();
      }
    });
  });
});
