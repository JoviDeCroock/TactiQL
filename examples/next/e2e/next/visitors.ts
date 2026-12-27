/**
 * Visitors of the Next.js example: nothing of the server's connect() options (its credentials)
 * in any page, HTML or Flight; two users at once, each with their own data, also on a shared api
 * whose queries differ by a variable; a signed-in visitor (a cookie) whose client components the
 * HTML pass renders as the visitor (clientComponentsAsVisitor), their actions and session, and
 * the kinds of render that tell a visitor's request from a prerender or a shared cache.
 */
import { Browser } from 'happy-dom';
import { expect, it } from 'vitest';
import { $, browserRequests, click, isHydrated, load, manifestOf, text, visibleText } from './browser';
import { clear, log, MARKER, nameIn, type Server, until, untilAnswered } from './harness';
import type { App } from './start';

/** The pages of the example and of the test's routes, for what may never reach them. */
export const PAGES = ['/', '/todos/t1', '/search?q=a', '/e2e/policy', '/e2e/client-only', '/e2e/streamed', '/e2e/mixed', '/e2e/nested', '/e2e/refresh', '/e2e/private', '/e2e/static/t3', '/e2e/member'];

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
export async function nothingOfTheServersOptions(server: Server, paths: readonly string[] = PAGES): Promise<void> {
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
export async function eachSeesItsOwn(server: Server): Promise<void> {
  const [alice, bob] = await Promise.all(['alice', 'bob'].map(async (user) => (await fetch(`${server.url}/e2e/private`, { headers: { 'x-user': user } })).text()));
  for (const [user, other, html] of [['alice', 'bob', alice!], ['bob', 'alice', bob!]] as const) {
    expect([/id="server">(\w+)</.exec(html)?.[1], /id="live">(\w+)</.exec(html)?.[1]], user).toEqual([user, user]);
    expect(html, user).not.toMatch(nameIn(other));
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
 * A signed-in visitor (a cookie) whose client component's query no server component
 * fetched: with clientComponentsAsVisitor the server's HTML pass sends it as the visitor, the
 * page holds the data, the browser does not ask again, the token is in no page, two visitors
 * at once never see each other's, and the process holds nothing of theirs once the responses
 * ended. Without the flag the HTML pass is anonymous (the API refuses it).
 */
export async function signedIn(server: Server, browser?: Browser): Promise<void> {
  const as = (member: string) => ({ cookie: `member=${member}` });
  const pages = await Promise.all(['alice', 'bob'].map(async (member) => {
    const html = await (await fetch(`${server.url}/e2e/member`, { headers: as(member) })).text();
    const flight = await (await fetch(`${server.url}/e2e/member?_rsc=e2e`, { headers: { ...as(member), RSC: '1' } })).text();
    return { member, html, flight };
  }));
  for (const { member, html, flight } of pages) {
    const other = member === 'alice' ? 'bob' : 'alice';
    expect(/id="member">(\w+)</.exec(html)?.[1], member).toBe(member);
    expect(html, member).not.toMatch(nameIn(other));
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

/** The production build's pages hold nothing of the server's connect() options. */
export function nothingOfTheServersOptionsOnStart(app: App): void {
  it("puts nothing of the server's connect() options in any page, HTML or Flight", async () => {
    await nothingOfTheServersOptions(app.server);
  });
}

/** The tests of the production build's visitors, after those of `<Later>`. */
export function visitorsOnStart(app: App): void {
  it('serves two users at once each their own data; a route rendered once and served from the cache holds no credentials', async () => {
    await eachSeesItsOwn(app.server);
    const first = await (await fetch(`${app.server.url}/e2e/static/t3`)).text();
    const second = await (await fetch(`${app.server.url}/e2e/static/t3`)).text();
    expect(/id="live">([A-Z]+)</.exec(second)?.[1]).toBe(/id="server">([A-Z]+)</.exec(first)?.[1]);
    expect(second).not.toContain(MARKER);
  });

  it("serves two users at once on a shared api whose queries differ by a variable: each page holds its own result only", async () => {
    await sharedApiEachItsOwn(app.server);
  });

  it("a signed-in visitor's client components are rendered as the visitor by the HTML pass (clientComponentsAsVisitor), the token in no page", async () => {
    await signedIn(app.server, app.browser);
  });

  it('the GraphQL route answers a persisted id for the member its cookie names, and refuses it without one', async () => {
    const manifest = manifestOf();
    const documentId = Object.keys(manifest).find((id) => manifest[id]!.startsWith('query viewer_meQuery'))!;
    const ask = async (headers: Record<string, string>) =>
      (await fetch(`${app.server.url}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ documentId, variables: {} }) })).json();
    expect(await ask({ cookie: 'member=dave' })).toMatchObject({ data: { viewer: { name: 'dave' } } });
    expect(await ask({})).toMatchObject({ errors: [{ message: 'Not signed in' }] });
  });

  it('a route prerendered under a service api flagged as the visitor\'s: refused, and the cached HTML holds the fallback', async () => {
    const first = await (await fetch(`${app.server.url}/e2e/member-static/t1`)).text();
    const second = await (await fetch(`${app.server.url}/e2e/member-static/t1`)).text();
    for (const html of [first, second]) {
      expect(html).toMatch(/id="server">[A-Z]+</);
      expect(html).not.toContain('id="member"');
      expect(html).toContain('id="pending"');
      expect(html).toContain('<p id="member-browser"></p>');
      expect(html).not.toContain(MARKER);
    }
    expect(app.server.output()).toContain('in a render whose output serves other visitors');
    // The browser asks for who is signed in, with its own cookie.
    app.browser.defaultContext.cookieContainer.addCookies([{ key: 'member', value: 'erin', originURL: new URL(app.server.url), path: '/' }]);
    try {
      const { page, requests } = await load(app.server, app.browser, '/e2e/member-static/t1', (page) => text(page, '#member-browser') === 'erin');
      expect(requests.browser).toContain('viewer_meQuery');
      await page.close();
    } finally {
      app.browser.defaultContext.cookieContainer.clearCookies();
    }
  });

  it('tells a visitor\'s render from one without a visitor on the installed Next.js: a static page and generateStaticParams are prerenders and unstable_cache a shared cache (refused); a route handler, generateMetadata and a server action are a request', async () => {
    const html = async (path: string) => (await fetch(app.server.url + path)).text();
    expect(await html('/e2e/kinds/static')).toContain('<p id="kind">prerender</p>');
    const params = await fetch(`${app.server.url}/e2e/kinds/params/prerender`);
    expect(params.status).toBe(200);
    expect(await params.text()).toContain('<p id="kind">prerender</p>');
    expect(await html('/e2e/kinds/cached')).toContain('<p id="kind">cache</p>');
    expect(await (await fetch(`${app.server.url}/e2e/kinds/route`)).json()).toBe('request');
    const meta = await html('/e2e/kinds/meta');
    expect(meta).toContain('<title>kind:request</title>');
    expect(meta).toContain('<p id="kind">request</p>');
    const { page } = await load(app.server, app.browser, '/e2e/kinds/action', (page) => isHydrated($(page, '#ask')));
    click(page, '#ask');
    await until(() => text(page, '#ask') === 'request', 10_000, () => page.virtualConsolePrinter.readAsString());
    await page.close();
  });

  it('signed-in apps, all at once: the visitor\'s api with clientComponentsAsVisitor, client components under <Hydrate>, and a browser session (connect(signal)) that switches accounts while the page is open', async () => {
    const as = (member: string) => ({ cookie: `member=${member}` });
    // Two visitors: each HTML and Flight payload holds its own name only, and no credentials.
    for (const [member, other] of [['alice', 'bob'], ['bob', 'alice']] as const) {
      const html = await (await fetch(`${app.server.url}/e2e/combo`, { headers: as(member) })).text();
      const flight = await (await fetch(`${app.server.url}/e2e/combo?_rsc=e2e`, { headers: { ...as(member), RSC: '1' } })).text();
      expect(/id="member">(\w+)</.exec(html)?.[1], member).toBe(member);
      for (const body of [html, flight]) {
        expect(body, member).not.toMatch(nameIn(other));
        expect(body, member).not.toMatch(/user:\w+|authorization|fetchOptions/i);
      }
    }
    app.browser.defaultContext.cookieContainer.addCookies([{ key: 'member', value: 'alice', originURL: new URL(app.server.url), path: '/' }]);
    try {
      // Hydrated into the session's client without a request: the HTML pass asked as alice.
      const { page, requests } = await load(app.server, app.browser, '/e2e/combo', (page) => isHydrated($(page, '#member')));
      expect(text(page, '#member')).toBe('alice');
      expect(requests.browser).toEqual([]);
      expect((await log(app.server)).map((entry) => [entry.operation, entry.member])).toEqual([['viewer_meQuery', 'alice']]);
      // Signing out in the browser: nothing of alice on screen, nothing asked.
      await clear(app.server);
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
      expect((await log(app.server)).map((entry) => [entry.operation, entry.member])).toEqual([['viewer_meQuery', 'bob']]);
      expect(visibleText(page)).not.toContain('alice');
      await page.close();
      // A navigation after that is rendered with the cookie the sign-in set: bob's, hydrated, nothing asked.
      const next = await load(app.server, app.browser, '/e2e/combo', (page) => isHydrated($(page, '#member')));
      expect(text(next.page, '#member')).toBe('bob');
      expect(next.requests.browser).toEqual([]);
      await next.page.close();
    } finally {
      app.browser.defaultContext.cookieContainer.clearCookies();
    }
  });

  it('a session the API refuses (401): a server component\'s fetch rejects with the status, and one helper sends the visitor to sign in', async () => {
    const expired = await fetch(`${app.server.url}/e2e/expired`, { headers: { cookie: 'member=expired' }, redirect: 'manual' });
    expect(expired.status).toBe(307);
    expect(expired.headers.get('location')).toContain('/e2e/member/anonymous');
    const signedIn = await (await fetch(`${app.server.url}/e2e/expired`, { headers: { cookie: 'member=alice' } })).text();
    expect(signedIn).toContain('<p id="member">alice</p>');
  });

  it('the visitor\'s api in a route handler and in generateMetadata: the same options as in a page', async () => {
    expect(await (await fetch(`${app.server.url}/e2e/member-route`, { headers: { cookie: 'member=alice' } })).json()).toBe('alice');
    expect(await (await fetch(`${app.server.url}/e2e/member-meta`, { headers: { cookie: 'member=bob' } })).text()).toContain('<title>member:bob</title>');
  });

  it('a server action adds a todo as the member and calls revalidatePath: the page\'s client components show it, without a request of their own', async () => {
    app.browser.defaultContext.cookieContainer.addCookies([{ key: 'member', value: 'dana', originURL: new URL(app.server.url), path: '/' }]);
    try {
      const { page, requests } = await load(app.server, app.browser, '/e2e/member-todos', (page) => isHydrated($(page, '#todos')));
      expect(requests.browser).toEqual([]);
      browserRequests.length = 0;
      click(page, '#add-kept');
      await until(() => (text(page, '#todos') ?? '').includes('Kept by the member by dana'), 15_000, () => `${text(page, '#todos')} ${browserRequests} ${page.virtualConsolePrinter.readAsString()}`);
      expect(browserRequests).toEqual([]);
      const id = text(page, '#add-kept');
      await page.close();
      await fetch(`${app.server.url}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: `mutation e2e_delete { deleteTodo(id: "${id}") }` }) });
    } finally {
      app.browser.defaultContext.cookieContainer.clearCookies();
    }
  });
}
