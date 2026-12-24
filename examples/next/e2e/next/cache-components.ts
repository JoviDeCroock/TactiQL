/**
 * The example built with Cache Components (`next build with Cache Components`, one build per
 * bundler, shared by the tests): runtime prefetches render each visitor's flagged api as
 * themselves; 'use cache: private' and a shared 'use cache' around a fetch, a `<Later>` among
 * them, store the complete result and nothing of one visitor for another; a shared api told
 * apart by the component's argument; and a signed-in visitor's hole in a prerendered shell.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Browser } from 'happy-dom';
import { expect, it } from 'vitest';
import { $, browserRequests, click, isHydrated, load, newBrowser, shows, text, visibleText } from './browser';
import { build, type Bundler, clear, failParts, holdParts, log, names, releaseParts, root, serve, type Server, stateOf, streaming, until, untilProgress } from './harness';
import { routerTree } from './later';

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

/** One Cache Components build per bundler, for the tests that use it. */
const cacheComponentsBuilds = new Map<Bundler, Promise<string>>();
function cacheComponentsBuild(bundler: Bundler): Promise<string> {
  let built = cacheComponentsBuilds.get(bundler);
  if (!built) cacheComponentsBuilds.set(bundler, (built = build(bundler, `.next-e2e-cc-build-${bundler}`)));
  return built;
}

/** The tests of the describe 'next build with Cache Components (%s)', for one bundler. */
export function cacheComponents(bundler: Bundler): void {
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
}
