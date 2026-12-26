/**
 * `<Later>` as the server streams it (a response in parts, `@defer`; the example server holds or
 * fails the comments on request): the HTML streams the first part, then the part, as does a
 * navigation's payload; prefetches; a part that fails shows the `<Later>`'s fallback; redirect(),
 * notFound() and after() leave nothing open; and a list whose rows each ask, all at once. The
 * pages are those of `next start` and of `next dev`; in a tab: `later-tab.ts`, which on `next start`
 * also covers what `streamsTheFirstPartFirst` and `navigationStreams` check on `next dev`.
 */
import { Browser } from 'happy-dom';
import { expect } from 'vitest';
import { $, browserRequests, click, isHydrated, load, text } from './browser';
import { clear, failParts, holdParts, log, names, quietOf, releaseParts, type Server, stateOf, streaming, toggleBack, until, untilAnswered, untilProgress } from './harness';

/** A `<Later>` page of the fixtures: its path, the link to it on /e2e/later/start, its operation, the ids it shows, who asks. */
export interface LaterPage {
  path: string;
  link: string;
  operation: string;
  title: string;
  comments: string;
  pending: string;
  failed: string;
  by: 'server' | 'html';
}

/**
 * The pages of `<Later>` (see `LATER_ROUTES`): a server component's `api.fetch`; a client component's
 * `startQuery()` under `<Hydrate>` that the server preloads (asked by the server); the same
 * without the preload (asked by the HTML pass, and by the browser on a navigation).
 */
export const LATER_PAGES: readonly LaterPage[] = [
  { path: '/e2e/later/server', link: '#to-later-server', operation: 'later_queries_laterTodoQuery', title: 'title', comments: 'comments', pending: 'pending', failed: 'failed', by: 'server' },
  { path: '/e2e/later/client', link: '#to-later-client', operation: 'later_queries_laterLiveQuery', title: 'client-title', comments: 'client-comments', pending: 'client-pending', failed: 'client-failed', by: 'server' },
  { path: '/e2e/later/browser', link: '#to-later-browser', operation: 'later_queries_laterLiveQuery', title: 'browser-title', comments: 'browser-comments', pending: 'browser-pending', failed: 'browser-failed', by: 'html' },
] as const;
export const COMMENTS = 'Looks goodShip it';

/** The example server answers a document with `@defer` in parts: multipart/mixed, the first payload, then the part. */
export async function answersInParts(server: Server): Promise<void> {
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
export async function streamsTheFirstPartFirst(server: Server): Promise<void> {
  const streamed: Record<string, string> = {};
  for (const later of LATER_PAGES) {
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
  expect(streamed).toEqual(Object.fromEntries(LATER_PAGES.map((later) => [later.path, 'first part, then the part'])));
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
export async function laterInPayloads(server: Server): Promise<void> {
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


/** Next's router state tree for a route under /e2e, as it sends it with a request for a payload. */
export function routerTree(...segments: string[]): string {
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
export async function prefetchesLater(server: Server): Promise<void> {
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
 * `startQuery(todo)` in each row of a server component's list (`/e2e/again`): the HTML pass asks
 * once per row, all at once (the rows' requests all reach the server while the first is held),
 * and the HTML has each row's answer. With `browser`: the browser hydrates the rows from what
 * `<Hydrate>` sent, without a request; a soft navigation, whose payload has the list but not the
 * rows' queries (the HTML pass made them), asks once per row in the browser.
 */
export async function rowsAskAgain(server: Server, browser?: Browser): Promise<void> {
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

/** How many requests of `operation` the example server has sent the first part (or `payloads` parts) of. */
export const sentFirstPart = async (server: Server, operation: string, payloads = 1) => (await log(server)).filter((entry) => entry.operation === operation && (entry.payloads ?? 0) >= payloads).length;

/**
 * `redirect()` and `notFound()` from a `<Later>` page (`/e2e/later/gone`), before its query and
 * once its first part came, the part held: the answer comes without waiting for the part (307
 * to /e2e/later/start, or 404), and no answer in parts is left open on the example server once
 * it has.
 */
export async function leavesLater(server: Server): Promise<void> {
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

const AFTER_QUERY = 'queries_todoByIdQuery';
const AFTER_TOGGLE = 'e2e_later_after_page_toggleRead_toggleTodoMutation';

/**
 * A query a page sends in `after()` (`/e2e/later/after`): the response is over by then, so it is
 * sent under no signal of the response (one aborted already would tear it down at once), and
 * runs to its end: the toggle its answer allows follows it.
 */
export async function queryInAfter(server: Server): Promise<void> {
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
export const EDGE_LATER: LaterPage = { path: '/e2e/later/edge', link: '#to-later-edge', operation: 'later_queries_laterTodoQuery', title: 'edge-title', comments: 'edge-comments', pending: 'edge-pending', failed: 'edge-failed', by: 'server' };

/** A navigation's payload (Flight) of each `<Later>` page the server asks for streams the first part (the todo's text), then the part. */
export async function navigationStreams(server: Server): Promise<void> {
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
export async function failedPartShows(server: Server, browser?: Browser): Promise<void> {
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
