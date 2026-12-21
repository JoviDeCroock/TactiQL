/**
 * The example end to end: a production build (client and server) once, the server in this
 * process, happy-dom's browser for the pages. Each test counts what the server's render and the
 * browser asked the GraphQL endpoint; a wait is for an event (a response held at the endpoint
 * until the test releases it), never for a time.
 */
import { rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import tactiql from '@tactiql/vite-plugin';
import react from '@vitejs/plugin-react';
import { Browser, type BrowserPage } from 'happy-dom';
import { build } from 'vite';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { reset, state } from '../server/graphql.ts';
import { startServer, type AppServer, type Render } from '../server/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'node_modules', '.tactiql-ssr-e2e');

let server: AppServer;
let mistakes: { boundaries: Render; shell: Render };

beforeAll(async () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const plugins = () => [tactiql(), react()];
    await build({ root, configFile: false, logLevel: 'silent', plugins: plugins(), build: { outDir: join(dist, 'client'), emptyOutDir: true } });
    await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: plugins(),
      build: { ssr: true, outDir: join(dist, 'server'), emptyOutDir: true, rollupOptions: { input: { 'entry-server': join(root, 'src/entry-server.tsx'), mistakes: join(root, 'test/mistakes.tsx') } } },
    });
  } finally {
    process.env.NODE_ENV = previous;
  }
  mistakes = (await import(pathToFileURL(join(dist, 'server/mistakes.js')).href)) as typeof mistakes;
  server = await startServer({ production: true, dist });
}, compileLimit(6));

afterAll(async () => {
  await server?.close();
  rmSync(dist, { recursive: true, force: true });
});

beforeEach(() => {
  reset({ recordRequests: true });
  vi.restoreAllMocks();
});

/** A response held at the endpoint until released. */
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}

const until = async (check: () => boolean, what: () => string) => {
  for (let attempt = 0; !check(); attempt++) {
    if (attempt > 2000) throw new Error(`waited in vain: ${what()}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

const asked = (from: 'server' | 'browser') => state.requests.filter((each) => each.from === from).map((each) => each.operation);

/** A page as the server streams it: its text so far, and when it ended. */
function stream(url: string, headers: Record<string, string> = {}) {
  let text = '';
  let status = 0;
  let ended = false;
  const done = new Promise<void>((resolve, reject) => {
    httpRequest(url, { headers }, (response) => {
      status = response.statusCode ?? 0;
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => (text += chunk));
      response.on('end', () => {
        ended = true;
        resolve();
      });
    }).on('error', reject).end();
  });
  return { text: () => text, status: () => status, ended: () => ended, done };
}

function newBrowser(): Browser {
  return new Browser({
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
      fetch: {
        interceptor: {
          async beforeAsyncRequest({ window }) {
            // happy-dom gives the tab Node's stream.Transform as TransformStream: a response in parts
            // (@defer), which the runtime reads through one, gets the web one, as a browser has it.
            if ((window.TransformStream as unknown) !== TransformStream) Object.assign(window, { TransformStream });
          },
        },
      },
    },
  });
}

const $ = (page: BrowserPage, selector: string) => page.mainFrame.document.querySelector(selector);
const all = (page: BrowserPage, selector: string) => [...page.mainFrame.document.querySelectorAll(selector)];
const text = (page: BrowserPage, selector: string) => $(page, selector)?.textContent ?? null;
const click = (page: BrowserPage, selector: string) => ($(page, selector) as unknown as { click(): void }).click();
/** React attaches its fiber to elements it hydrated. */
const hydrated = (page: BrowserPage, selector: string) => Object.keys($(page, selector) ?? {}).some((key) => key.startsWith('__reactFiber'));
const consoleOf = (page: BrowserPage) => page.virtualConsolePrinter.readAsString();

/** Signs in as `name` (the server sets the cookie and sends the page), and waits until the page is live. */
async function signIn(browser: Browser, name: string): Promise<BrowserPage> {
  const page = browser.newPage();
  await page.goto(`${server.url}/sign-in?name=${name}`);
  await page.waitUntilComplete();
  await until(() => all(page, '.comments').length === 3 && hydrated(page, '#more'), () => `${page.mainFrame.document.body.innerHTML} ${consoleOf(page)}`);
  return page;
}

describe('a page rendered on the server, hydrated in the browser', () => {
  it('gives the renderer the local GraphQL origin behind a reverse proxy', async () => {
    const app = await startServer({
      production: true,
      dist,
      async render({ origin, res }) {
        res.end(origin);
      },
    });
    try {
      const page = stream(app.url, { host: 'dashboard.example' });
      await page.done;
      expect(page.text()).toBe(app.url);
    } finally {
      await app.close();
    }
  });

  it('a signed-in visitor: the server asks each query once as them, the browser asks nothing; then the page is live', async () => {
    const browser = newBrowser();
    try {
      const page = await signIn(browser, 'ada');
      expect(text(page, '#name')).toBe('Ada');
      expect(asked('server').sort()).toEqual(['App_Feed_feedPagesQuery', 'queries_latestQuery', 'queries_viewerQuery']);
      expect(state.requests.filter((each) => each.from === 'server').every((each) => each.user === 'ada')).toBe(true);
      expect(asked('browser')).toEqual([]);
      expect(consoleOf(page)).not.toMatch(/error|hydrat|tactiql/i);
      // A toggle: the mutation, then what it changes asked again (the list and the feed).
      click(page, '.toggle');
      await until(() => text(page, '.toggle') === 'Done' && asked('browser').length === 3, () => `${JSON.stringify(asked('browser'))} ${consoleOf(page)}`);
      expect(asked('browser')[0]).toBe('App_Row_toggleTodoMutation');
      expect(asked('browser').slice(1).sort()).toEqual(['App_Feed_feedPagesQuery', 'queries_latestQuery']);
      const before = asked('browser').length;
      // More: one page of the feed.
      click(page, '#more');
      await until(() => all(page, '#feed li').length === 4, () => consoleOf(page));
      expect(asked('browser').slice(before)).toEqual(['App_Feed_feedPagesQuery']);
      expect(consoleOf(page)).not.toMatch(/error|hydrat|tactiql/i);
    } finally {
      await browser.close();
    }
  });

  it('a <Later> part streams after the rest of the page (stream: true), its script ahead of its HTML', async () => {
    const comments = gate();
    state.comments = () => comments.promise;
    const page = stream(`${server.url}/`, { cookie: 'user=ada' });
    await until(() => page.text().includes('id="latest"'), () => page.text());
    // The list is in, each row's comments pending; nothing of them yet.
    expect(page.text().match(/class="comments-pending"/g)).toHaveLength(3);
    expect(page.text()).not.toContain('Looks good');
    const before = page.text().length;
    comments.release();
    await page.done;
    const html = page.text();
    // What came after the release starts with the comments' script, then their HTML.
    expect(html.startsWith('<script>', before)).toBe(true);
    const script = html.indexOf('Looks good');
    expect(script).toBeGreaterThan(before);
    expect(html.lastIndexOf('<script>', script)).toBe(before);
    expect(script).toBeLessThan(html.indexOf('class="comments"'));
    expect(asked('server')).toHaveLength(3);
  });

  it.each([
    ['before the shell', 'viewer', 'queries_viewerQuery'],
    ['while comments stream', 'comments', 'queries_latestQuery'],
  ] as const)('closes the GraphQL request when the visitor leaves %s', async (_when, part, operation) => {
    const held = gate();
    const started = gate();
    state[part] = () => {
      started.release();
      return held.promise;
    };
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const visitor = new AbortController();
    const response = fetch(server.url, {
      headers: { cookie: 'user=ada', 'user-agent': part === 'viewer' ? 'crawler' : 'visitor' },
      signal: visitor.signal,
    });
    try {
      await started.promise;
      if (part === 'comments') expect((await response).status).toBe(200);
      visitor.abort();
      await response.catch(() => {});
      // The held resolver has not answered. The endpoint must already
      // have seen the connection close, even for a multipart response.
      await until(() => state.requests.some(r => r.operation === operation && r.cancelled), () => JSON.stringify(state.requests));
      expect(errors).not.toHaveBeenCalled();
    } finally {
      visitor.abort();
      held.release();
      errors.mockRestore();
    }
  }, compileLimit(1));

  it('a crawler gets the whole page in one flush, every part in it', async () => {
    const comments = gate();
    state.comments = () => comments.promise;
    const page = stream(`${server.url}/`, { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)', cookie: 'user=ada' });
    // Every query asked, the comments held: nothing is sent yet, not even the headers.
    await until(() => asked('server').length === 3, () => JSON.stringify(state.requests));
    await new Promise((resolve) => setImmediate(resolve));
    expect(page.status()).toBe(0);
    comments.release();
    await page.done;
    expect(page.text().match(/class="comments"/g)).toHaveLength(3);
    expect(page.text()).not.toContain('comments-pending');
    expect(page.text()).not.toContain('Loading');
  });

  it('signing out: the next page holds nothing of the last visitor, in its HTML or its scripts', async () => {
    const browser = newBrowser();
    try {
      const page = await signIn(browser, 'ada');
      expect(text(page, '#name')).toBe('Ada');
      await page.goto(`${server.url}/sign-out`);
      await page.waitUntilComplete();
      await until(() => (text(page, '#viewer') ?? '').startsWith('Signed out') && hydrated(page, '#more'), () => consoleOf(page));
      // The page as the server sent it: its viewer is null, and no "Ada" but the sign-in link's.
      const response = await fetch(`${server.url}/`);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      const html = await response.text();
      expect(html).toContain('Signed out');
      expect(html.split('Ada')).toHaveLength(2);
      expect(html).toContain('>Ada</a>');
      expect(asked('browser')).toEqual([]);
    } finally {
      await browser.close();
    }
  });

  it('a text that would end a script (</script>, U+2028) reaches the page as it is, and runs nothing', async () => {
    state.todos[0]!.text = '</script><script>window.__pwned = 1</script>  done';
    const browser = newBrowser();
    try {
      const page = await signIn(browser, 'ada');
      expect(text(page, '.text')).toBe('</script><script>window.__pwned = 1</script>  done');
      expect((page.mainFrame.window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
      expect(asked('browser')).toEqual([]);
      expect(consoleOf(page)).not.toMatch(/error|hydrat/i);
    } finally {
      await browser.close();
    }
  });
});

describe('an api made once for every request (what the guide says not to do)', () => {
  it('under the boundaries: the second visitor\'s render throws there, the HTML holds nothing of the first, and the browser renders those parts as the second', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mistaken = await startServer({ production: true, dist, render: mistakes.boundaries });
    const browser = newBrowser();
    try {
      const first = await (await fetch(`${mistaken.url}/`, { headers: { cookie: 'user=ada' } })).text();
      expect(first).toContain('<strong id="name">Ada</strong>');
      state.requests.length = 0;
      const page = browser.newPage();
      await page.goto(`${mistaken.url}/sign-in?name=grace`);
      await page.waitUntilComplete();
      await until(() => text(page, '#name') === 'Grace' && all(page, '.comments').length === 3, () => `${page.mainFrame.document.body.innerHTML} ${consoleOf(page)}`);
      // Reported for each boundary, with the fix.
      const said = errors.mock.calls.map(([error]) => String((error as Error)?.message ?? error)).filter((message) => message.includes('already served another request'));
      expect(said).toHaveLength(3);
      expect(said[0]).toContain('Make the api per request');
      // The server asked nothing for the second visitor; the browser asked each query once, as Grace.
      expect(asked('server')).toEqual([]);
      expect(asked('browser').sort()).toEqual(['App_Feed_feedPagesQuery', 'queries_latestQuery', 'queries_viewerQuery']);
      expect(state.requests.every((each) => each.user === 'grace')).toBe(true);
      const html = await (await fetch(`${mistaken.url}/`, { headers: { cookie: 'user=grace' } })).text();
      expect(html).not.toContain('Ada</strong>');
      expect(html).not.toContain('\\"Ada\\"');
    } finally {
      await browser.close();
      await mistaken.close();
    }
  });

});

describe('in development', () => {
  it('Vite renders the entry (ssrLoadModule): the same page and scripts', { timeout: compileLimit(4) }, async () => {
    const dev = await startServer();
    try {
      const page = stream(`${dev.url}/`, { cookie: 'user=grace' });
      await page.done;
      expect(page.text()).toContain('<strong id="name">Grace</strong>');
      expect(page.text()).toContain('tactiql.streamed');
      expect(page.text()).toContain('/src/entry-client.tsx');
      expect(asked('server')).toHaveLength(3);
    } finally {
      await dev.close();
    }
  });
});
