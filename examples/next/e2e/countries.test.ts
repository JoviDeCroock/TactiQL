/**
 * The config's operation directives across Next.js's server and client, built and served with
 * Turbopack and with webpack: the app in `e2e/countries` (a schema of its own, prices by the
 * country `@inContext` names, sent as `$inContext_country`).
 *
 * Whose values a module instance holds is what a bundler decides: one copy of the runtime or two
 * across the server/client boundary. Two visitors in other countries at once on one server each
 * get their own country, in their page's HTML and in their browser's later requests; a call with
 * its own values (the US price) does not change the client's; `api.setDirectives()` in one
 * browser changes that browser's requests only.
 *
 * The country from a cookie (`/shop/[id]`, the guide's recipe): two visitors with two cookies at
 * once each get their own, in the HTML and after hydration; the picker asks once in the new
 * country without a reload, and the next server navigation renders in the cookie's.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Browser, type BrowserPage } from 'happy-dom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit, lookUntil } from '../../../vitest.shared';

const example = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(example, 'e2e', 'countries');
const nextBin = join(example, 'node_modules', 'next', 'dist', 'bin', 'next');

/** The servers a run started (gitignored, as `.next-e2e-*`): a run killed before its `afterAll` stops them next time. */
const pidsDir = join(root, '.next-e2e-journal', 'pids');

function treeOf(pid: number): number[] {
  const children = new Map<number, number[]>();
  for (const line of execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n')) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    children.set(parent!, [...(children.get(parent!) ?? []), child!]);
  }
  const all = [pid];
  for (let index = 0; index < all.length; index++) all.push(...(children.get(all[index]!) ?? []));
  return all.reverse();
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// The servers an earlier run left: only a `next` started by this test, by its pid file and its command.
if (existsSync(pidsDir)) {
  for (const name of readdirSync(pidsDir)) {
    let command = '';
    try {
      command = execFileSync('ps', ['-o', 'command=', '-p', name], { encoding: 'utf8' });
    } catch {}
    if (command.includes(nextBin)) {
      for (const pid of treeOf(Number(name))) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
      }
    }
    rmSync(join(pidsDir, name), { force: true });
  }
}

/** What `git status` says of the app before the run: the same after it (builds write only ignored files). */
const status = () => execFileSync('git', ['status', '--porcelain', '--untracked-files=all', '--', '.'], { cwd: root, encoding: 'utf8' });
const statusBefore = status();
// Next.js may rewrite tsconfig.json as it builds; the run leaves it as it was.
const tsconfig = readFileSync(join(root, 'tsconfig.json'), 'utf8');
const restoreTsconfig = () => writeFileSync(join(root, 'tsconfig.json'), tsconfig);

function env(distDir: string): NodeJS.ProcessEnv {
  const { NODE_ENV: _, ...rest } = process.env;
  return { ...rest, NEXT_DIST_DIR: distDir, NEXT_TELEMETRY_DISABLED: '1' } as unknown as NodeJS.ProcessEnv;
}

function build(bundler: Bundler, distDir: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [nextBin, 'build', ...(bundler === 'webpack' ? ['--webpack'] : [])], { cwd: root, env: env(distDir) });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('close', (code) => {
      restoreTsconfig();
      if (code === 0) resolve(output);
      else reject(new Error(`next build exited with ${code}:\n${output}`));
    });
  });
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

/**
 * Waits for a check of what this process holds (the page happy-dom runs here, a child's output or
 * exit, a file): `lookUntil`'s rule, a look every 100 ms, given up only after `timeout` ms and
 * `timeout / 100` looks, so a stall of this process does not use up the wait of the page's work.
 */
async function until(check: () => boolean, timeout: number, describe: () => string = () => ''): Promise<void> {
  const passed = (): boolean => {
    try {
      return check();
    } catch {
      return false;
    }
  };
  if (!(await lookUntil(passed, (seen) => seen, { timeout, every: 100 }))) throw new Error(`Timed out. ${describe()}`);
}

/**
 * Waits for an answer of the server, on the clock: each look is a request the server answers, which
 * can take seconds while it compiles, so a count of looks would stretch the wait as much; and the
 * work waited for is the server's, in its own process, while a look still comes after any stall of
 * this one before the wait ends.
 */
async function untilAnswered(check: () => Promise<boolean>, timeout: number, describe: () => string = () => ''): Promise<void> {
  const deadline = Date.now() + timeout;
  for (;;) {
    try {
      if (await check()) return;
    } catch {}
    if (Date.now() > deadline) throw new Error(`Timed out. ${describe()}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

interface Server {
  url: string;
  stop(): Promise<void>;
}

/** `next start` on a free port; stops only that process and its children. */
async function serve(distDir: string): Promise<Server> {
  const port = await freePort();
  const child: ChildProcess = spawn(process.execPath, [nextBin, 'start', '-p', String(port)], { cwd: root, env: env(distDir) });
  mkdirSync(pidsDir, { recursive: true });
  const pidFile = join(pidsDir, String(child.pid));
  writeFileSync(pidFile, '');
  let output = '';
  child.stdout!.on('data', (chunk) => (output += chunk));
  child.stderr!.on('data', (chunk) => (output += chunk));
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const server: Server = {
    url: `http://localhost:${port}`,
    async stop() {
      const tree = child.exitCode === null ? treeOf(child.pid!) : [];
      if (child.exitCode === null) child.kill('SIGTERM');
      await exited;
      const deadline = Date.now() + 5_000;
      while (tree.some(alive) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
      for (const pid of tree.filter(alive)) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
      }
      rmSync(pidFile, { force: true });
    },
  };
  await untilAnswered(async () => child.exitCode !== null || (await fetch(`${server.url}/graphql`)).ok, 60_000, () => output);
  if (child.exitCode !== null) throw new Error(`next start exited with ${child.exitCode}:\n${output}`);
  return server;
}

/** A browser request to `/graphql`: its variables (the operation is the one query of the app). */
type Sent = Record<string, unknown>;

/** A visitor's browser, with the requests its tab sends to `/graphql`; with a `country` cookie for `url`, if given. */
function visitor(cookie?: { url: string; country: string }): { browser: Browser; sent: Sent[] } {
  const sent: Sent[] = [];
  const browser = new Browser({
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
      fetch: {
        interceptor: {
          async beforeAsyncRequest({ request }) {
            if (new URL(request.url).pathname !== '/graphql' || request.method !== 'POST') return;
            try {
              sent.push(((await request.clone().json()) as { variables?: Sent }).variables ?? {});
            } catch {}
          },
        },
      },
    },
  });
  if (cookie) browser.defaultContext.cookieContainer.addCookies([{ key: 'country', value: cookie.country, originURL: new URL(cookie.url), path: '/' }]);
  return { browser, sent };
}

const $ = (page: BrowserPage, selector: string) => page.mainFrame.document.querySelector(selector);
const text = (page: BrowserPage, selector: string) => $(page, selector)?.textContent ?? null;
const click = (page: BrowserPage, selector: string) => ($(page, selector) as unknown as { click(): void }).click();
/** React attaches its fiber to elements it hydrated. */
const isHydrated = (element: object | null) => !!element && Object.keys(element).some((key) => key.startsWith('__reactFiber'));

async function open(browser: Browser, url: string, hydrated = '#next'): Promise<BrowserPage> {
  const page = browser.newPage();
  await page.goto(url);
  await page.waitUntilComplete();
  await until(() => isHydrated($(page, hydrated)), 20_000, () => page.virtualConsolePrinter.readAsString());
  return page;
}

/** What a page's HTML shows: the server component's price, the client component's, and the US price. */
const shownIn = (html: string) => ['server', 'price', 'us'].map((id) => new RegExp(`id="${id}">([^<]*)<`).exec(html)?.[1]);

type Bundler = 'turbopack' | 'webpack';

afterAll(() => {
  restoreTsconfig();
  expect(status()).toBe(statusBefore);
});

describe.each<Bundler>(['turbopack', 'webpack'])('two countries, next build and next start (%s)', (bundler) => {
  const distDir = `.next-e2e-${bundler}`;
  let server: Server | undefined;
  const browsers: Browser[] = [];

  beforeAll(async () => {
    await build(bundler, distDir);
    server = await serve(distDir);
  }, compileLimit(60));

  afterAll(async () => {
    for (const browser of browsers) await browser.close();
    await server?.stop();
  });

  it('two visitors at once: each page\'s HTML in its own country, the US price in the US', async () => {
    // Several pairs at once: the requests of the server components and of the HTML pass overlap.
    const pages = await Promise.all(Array.from({ length: 4 }, () => ['CA', 'US']).flat().map(async (country) => [country, await (await fetch(`${server!.url}/?country=${country}`)).text()] as const));
    for (const [country, html] of pages) {
      expect(shownIn(html), country).toEqual([`${country} 10`, `${country} 10`, 'US 10']);
      if (country === 'US') expect(html).not.toContain('CA 10');
      expect(html).not.toContain('nowhere');
    }
    // What the server was asked, in the countries the requests named.
    const log = (await (await fetch(`${server!.url}/graphql`)).json()) as { variables: Record<string, unknown>; country: string }[];
    for (const entry of log) expect(entry.country).toBe(entry.variables.inContext_country);
  }, compileLimit(6));

  it('in the browser: each sends its own country; the US price leaves the client\'s values as they are; api.setDirectives() changes one browser\'s only', async () => {
    const canada = visitor();
    const us = visitor();
    browsers.push(canada.browser, us.browser);
    const [a, b] = await Promise.all([open(canada.browser, `${server!.url}/?country=CA`), open(us.browser, `${server!.url}/?country=US`)]);
    // Hydrated from what <Hydrate> sent: nothing asked.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect([canada.sent, us.sent]).toEqual([[], []]);
    expect([text(a, '#price'), text(a, '#us'), text(b, '#price'), text(b, '#us')]).toEqual(['CA 10', 'US 10', 'US 10', 'US 10']);

    // The next product, in each browser at once: in its own country (the US price did not change Canada's).
    click(a, '#next');
    click(b, '#next');
    await until(() => text(a, '#price') === 'CA 20' && text(b, '#price') === 'US 20', 20_000, () => `${text(a, '#price')} ${text(b, '#price')}`);
    expect(canada.sent).toEqual([{ id: 'p2', inContext_country: 'CA' }]);
    expect(us.sent).toEqual([{ id: 'p2', inContext_country: 'US' }]);

    // Mexico in the Canadian's browser: what it shows asks again there; the US price is a call's own.
    canada.sent.length = 0;
    us.sent.length = 0;
    click(a, '#mx');
    await until(() => text(a, '#price') === 'MX 20', 20_000, () => String(text(a, '#price')));
    expect(canada.sent).toEqual([{ id: 'p2', inContext_country: 'MX' }]);
    expect(text(a, '#us')).toBe('US 10');

    // The other browser still sends its own country, and Mexico stays the first one's.
    click(b, '#next');
    click(a, '#next');
    await until(() => text(b, '#price') === 'US 30' && text(a, '#price') === 'MX 30', 20_000, () => `${text(a, '#price')} ${text(b, '#price')}`);
    expect(us.sent).toEqual([{ id: 'p3', inContext_country: 'US' }]);
    expect(canada.sent).toEqual([{ id: 'p2', inContext_country: 'MX' }, { id: 'p3', inContext_country: 'MX' }]);
    expect([text(a, '#us'), text(b, '#us')]).toEqual(['US 10', 'US 10']);
  }, compileLimit(6));

  it('the country from a cookie: two visitors at once, each one\'s in the HTML and after hydration, nothing asked', async () => {
    const url = server!.url;
    const pages = await Promise.all(Array.from({ length: 4 }, () => ['CA', 'US']).flat().map(async (country) =>
      [country, await (await fetch(`${url}/shop/p1`, { headers: { cookie: `country=${country}` } })).text()] as const));
    for (const [country, html] of pages) {
      expect(/id="shop-price">([^<]*)</.exec(html)?.[1], country).toBe(`${country} 10`);
      expect(html, country).not.toContain(country === 'US' ? 'CA 10' : 'US 10');
    }
    const canada = visitor({ url, country: 'CA' });
    const us = visitor({ url, country: 'US' });
    browsers.push(canada.browser, us.browser);
    const [a, b] = await Promise.all([open(canada.browser, `${url}/shop/p1`, '#shop-next'), open(us.browser, `${url}/shop/p1`, '#shop-next')]);
    // Hydrated from what <Hydrate> sent, in the cookie's country: nothing asked.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect([canada.sent, us.sent]).toEqual([[], []]);
    expect([text(a, '#shop-price'), text(b, '#shop-price')]).toEqual(['CA 10', 'US 10']);
  }, compileLimit(6));

  it('the country from a cookie: the picker asks once in the new one without a reload, and the next server navigation follows the cookie', async () => {
    const url = server!.url;
    const canada = visitor({ url, country: 'CA' });
    const us = visitor({ url, country: 'US' });
    browsers.push(canada.browser, us.browser);
    const [a, b] = await Promise.all([open(canada.browser, `${url}/shop/p1`, '#shop-next'), open(us.browser, `${url}/shop/p1`, '#shop-next')]);
    // A reload would start a new window, without this.
    const window = a.mainFrame.window as unknown as { stillHere?: boolean };
    window.stillHere = true;

    click(a, '#pick-MX');
    await until(() => text(a, '#shop-price') === 'MX 10', 20_000, () => String(text(a, '#shop-price')));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(canada.sent).toEqual([{ id: 'p1', inContext_country: 'MX' }]);
    expect(a.mainFrame.document.cookie).toContain('country=MX');
    expect(window.stillHere).toBe(true);

    // The next product: the server renders it in the cookie's country, and the browser asks nothing.
    canada.sent.length = 0;
    await fetch(`${url}/graphql`, { method: 'DELETE' });
    click(a, '#shop-next');
    await until(() => text(a, '#shop-price') === 'MX 20', 20_000, () => String(text(a, '#shop-price')));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(canada.sent).toEqual([]);
    expect(window.stillHere).toBe(true);
    const log = (await (await fetch(`${url}/graphql`)).json()) as { variables: Record<string, unknown> }[];
    expect(log.map((entry) => entry.variables)).toEqual([{ id: 'p2', inContext_country: 'MX' }]);

    // The other visitor's cookie and requests are its own.
    click(b, '#shop-next');
    await until(() => text(b, '#shop-price') === 'US 20', 20_000, () => String(text(b, '#shop-price')));
    expect(us.sent).toEqual([]);
  }, compileLimit(6));
});
