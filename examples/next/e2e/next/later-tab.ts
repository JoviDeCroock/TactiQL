/**
 * `<Later>` in a tab, on the production build (`next build and next start`): the shell hydrates
 * from the first part and the part follows, the browser asking nothing; and what a visitor does
 * while the part is still open: back and forward, a prefetch before the click, server actions, the
 * reader gone and back, router.refresh(), loading.tsx, and a server component that throws once
 * the first part was sent. The tests of `<Later>` without a tab are in `later.ts`.
 */
import { Browser } from 'happy-dom';
import { expect, it } from 'vitest';
import { $, browserRequests, click, isHydrated, load, shows, streamedLoad, text, windowOf } from './browser';
import { clear, holdParts, log, names, quietOf, releaseParts, type Server, stateOf, streaming, toggleBack, until, untilAnswered, untilProgress } from './harness';
import { answersInParts, COMMENTS, EDGE_LATER, failedPartShows, LATER_PAGES, laterInPayloads, type LaterPage, leavesLater, navigationStreams, prefetchesLater, queryInAfter, rowsAskAgain, sentFirstPart, streamsTheFirstPartFirst } from './later';
import type { App } from './start';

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

/** The tests of the production build's `<Later>` pages, and of the rows that each ask for more. */
export function laterOnStart(app: App): void {
  // Next.js streams: a server api's query in parts answers with its first part (later-rules.md, "Next.js streams by default").
  it('<Later> streamed: the HTML streams the first part, then the part (a server component\'s api.fetch, a client component\'s preload, and the HTML pass)', async () => {
    await streamsTheFirstPartFirst(app.server);
  });

  it('<Later>: once the stream has finished, the browser hydrates the part without a request or an error; a soft navigation renders it from the payload, or without a preload the browser asks and shows the part when it comes', async () => {
    await laterInPayloads(app.server);
    await hydratesLater(app.server, app.browser);
  });

  it('<Later>: a prefetch of a dynamic route holds nothing of the data; a full prefetch ends once the part came, and holds it', async () => {
    await prefetchesLater(app.server);
  });

  it('a page that streams (<Suspense> around a held fetch) hydrates its shell before the rest arrives, then the rest, asking nothing (the harness of the streamed <Later> tests)', async () => {
    await streamedLoadWorks(app.server, app.browser);
  });

  // The shell hydrates from the first part; the part follows with its rest, nothing asked in the browser.
  it('<Later> streamed: the shell hydrates before the part\'s HTML arrived (a slow part), then the part, the browser asking nothing', async () => {
    await slowPartHydrates(app.server, app.browser);
  });

  it('QA13 <Later> streamed, before the part came: the reader gone and back shows the first part again and asks nothing; router.refresh() asks nothing in the browser', async () => {
    await windowOfLater(app.server, app.browser);
  });

  it('<Later> streamed: a navigation\'s payload streams the first part, then the part', async () => {
    await navigationStreams(app.server);
  });

  // A part that failed is its <Later>'s: the page streams, and the fallback shows in the HTML and after hydration.
  it('<Later>: a part that fails shows the <Later> fallback in the HTML and after hydration, asking nothing in the browser', async () => {
    await failedPartShows(app.server, app.browser);
  });

  it('<Later> back and forward: a page left while its part is open shows the first part on return, with the part held and with it released meanwhile, and nothing is asked again', async () => {
    await backAndForward(app.server, app.browser);
  });

  it('<Later> a full prefetch, then the click: nothing asked twice, and the part not lost when the prefetch came before the click', async () => {
    await prefetchThenClick(app.server, app.browser);
  });

  it('<Later> a server action while the part is open (its refresh before the part), and one that changes what the part reads: the page shows the part as it is now', async () => {
    await actionWhileOpen(app.server, app.browser);
  });

  it('<Later> more server actions while the part is open: one that revalidates a tag, one that updates it, one from a form in the part as soon as it came, two in a row; the page shows the part as it is now, and nothing is left open', async () => {
    await moreActionsWithLater(app.server, app.browser);
  });

  it('<Later> under loading.tsx: the route\'s loading, then the first part with the pending fallback, then the part, never back to the loading; the HTML in the same order', async () => {
    await laterUnderLoading(app.server, app.browser);
  });

  it('<Later>: a server component that throws once the first part was sent shows the route\'s error.tsx; the response ends, and the browser asks nothing', async () => {
    await throwsAfterFirstPart(app.server, app.browser);
  });

  it('<Later>: redirect() and notFound() before the query and once its first part came answer without waiting for the part, and leave no answer in parts open', async () => {
    await leavesLater(app.server);
  });

  it('a query sent in after(), once the response ended, runs to its end', async () => {
    await queryInAfter(app.server);
  });

  it('<Later> on the edge runtime: the HTML streams the first part, then the part; the shell hydrates before the part, then the part, the browser asking nothing', async () => {
    await streamsTheFirstPartFirst(app.server, [EDGE_LATER]);
    await slowPartHydrates(app.server, app.browser, [EDGE_LATER]);
  });

  it('startQuery(todo) in each row of a server component\'s list: the HTML pass asks once per row, all at once; the browser hydrates without a request, and asks once per row after a soft navigation', async () => {
    await rowsAskAgain(app.server, app.browser);
  });
}
