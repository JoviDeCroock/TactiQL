/**
 * The Next.js example, built and served, with Turbopack and with webpack. Heavy (a dozen
 * builds and dev servers): it runs with `pnpm test:e2e` in this directory, not in the
 * repository's `pnpm test`.
 *
 * The browser is happy-dom running the client bundle Next serves: hydration, clicks, and the
 * requests the tab makes (the GraphQL server's log, `GET /graphql`).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Browser, type BrowserPage } from 'happy-dom';
import { afterAll, describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const nextBin = join(root, 'node_modules', 'next', 'dist', 'bin', 'next');
const timings: string[] = [];
// Next adds its build directory's types to tsconfig.json; the test's builds leave it as it was.
const tsconfig = readFileSync(join(root, 'tsconfig.json'), 'utf8');
const restoreTsconfig = () => writeFileSync(join(root, 'tsconfig.json'), tsconfig);

interface Logged {
  operation: string;
  variables: Record<string, unknown>;
  persisted: boolean;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

function env(distDir: string): NodeJS.ProcessEnv {
  const { NODE_ENV: _, ...rest } = process.env;
  return { ...rest, NEXT_DIST_DIR: distDir, NEXT_TELEMETRY_DISABLED: '1' } as unknown as NodeJS.ProcessEnv;
}

/** Runs `next build`, returning its output; rejects with the output when it fails. */
function build(bundler: Bundler, distDir: string): Promise<string> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [nextBin, 'build', ...(bundler === 'webpack' ? ['--webpack'] : [])], { cwd: root, env: env(distDir) });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('close', (code) => {
      restoreTsconfig();
      timings.push(`next build (${bundler}, ${distDir}): ${Date.now() - started}ms`);
      code === 0 ? resolve(output) : reject(new Error(`next build exited with ${code}:\n${output}`));
    });
  });
}

interface Server {
  url: string;
  output(): string;
  stop(): Promise<void>;
}

const running = new Set<Server>();

/** Starts `next start` or `next dev` on a free port; stops only that process. */
async function serve(command: 'start' | 'dev', bundler: Bundler, distDir: string): Promise<Server> {
  const port = await freePort();
  const started = Date.now();
  const args = [nextBin, command, '-p', String(port), ...(command === 'dev' && bundler === 'webpack' ? ['--webpack'] : [])];
  const child: ChildProcess = spawn(process.execPath, args, { cwd: root, env: env(distDir) });
  let output = '';
  child.stdout!.on('data', (chunk) => (output += chunk));
  child.stderr!.on('data', (chunk) => (output += chunk));
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const server: Server = {
    url: `http://localhost:${port}`,
    output: () => output,
    async stop() {
      running.delete(server);
      if (child.exitCode === null) child.kill('SIGTERM');
      await exited;
    },
  };
  running.add(server);
  await until(async () => (await fetch(`${server.url}/graphql`)).ok, 60_000, () => output);
  timings.push(`next ${command} (${bundler}) ready: ${Date.now() - started}ms`);
  return server;
}

async function until(check: () => Promise<boolean> | boolean, timeout: number, describe: () => string = () => ''): Promise<void> {
  const deadline = Date.now() + timeout;
  for (;;) {
    try {
      if (await check()) return;
    } catch {}
    if (Date.now() > deadline) throw new Error(`Timed out. ${describe()}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function log(server: Server): Promise<Logged[]> {
  return (await fetch(`${server.url}/graphql`)).json();
}

async function clear(server: Server): Promise<void> {
  await fetch(`${server.url}/graphql`, { method: 'DELETE' });
}

const names = (entries: Logged[]) => entries.map((entry) => entry.operation);

/** Opens a page in happy-dom, running its scripts, and waits until React has hydrated it. */
async function open(browser: Browser, url: string, hydrated: (page: BrowserPage) => boolean): Promise<BrowserPage> {
  const page = browser.newPage();
  await page.goto(url);
  await page.waitUntilComplete();
  await until(() => hydrated(page), 20_000, () => page.virtualConsolePrinter.readAsString());
  return page;
}

/** React attaches its fiber to elements it hydrated. */
function isHydrated(element: object | null): boolean {
  return !!element && Object.keys(element).some((key) => key.startsWith('__reactFiber'));
}

const $ = (page: BrowserPage, selector: string) => page.mainFrame.document.querySelector(selector);
const text = (page: BrowserPage, selector: string) => $(page, selector)?.textContent ?? null;
const click = (page: BrowserPage, selector: string) => ($(page, selector) as unknown as { click(): void }).click();

/** Edits a module of the example for one test; `restore()` puts it back. */
function edit(file: string, from: string, to: string): { restore(): void } {
  const path = join(root, file);
  const before = readFileSync(path, 'utf8');
  if (!before.includes(from)) throw new Error(`${file} lacks ${from}`);
  writeFileSync(path, before.replace(from, to));
  return { restore: () => writeFileSync(path, before) };
}

/** Author.tsx, a client component given a snapshot by a server component, reads one more field. */
const AUTHOR = 'src/app/todos/[id]/Author.tsx';
const BIGGER = ['by {todo.author.name}', 'by {todo.author.name} <img id="big" src={todo.author.avatar({ size: 64 })} alt="" />'] as const;

type Bundler = 'turbopack' | 'webpack';

afterAll(async () => {
  for (const server of [...running]) await server.stop();
  restoreTsconfig();
  console.log(timings.join('\n'));
});

describe.each(['turbopack', 'webpack'] as const)('next build and next start (%s)', (bundler) => {
  const distDir = `.next-e2e-${bundler}`;
  let server: Server;
  let browser: Browser;

  it('builds, with the operations of server and client components in the manifest', async () => {
    await build(bundler, distDir);
    const manifest: Record<string, string> = JSON.parse(readFileSync(join(root, 'persisted-operations.json'), 'utf8'));
    const operations = Object.values(manifest).map((document) => /^(?:query|mutation) (\w+)/.exec(document)?.[1]);
    expect(operations.sort()).toEqual([
      'Feed_feedPagesQuery',
      'LiveStatus_toggleTodoMutation',
      'actions_toggleOnServer_toggleTodoMutation',
      'queries_allTodosQuery',
      'queries_commentsOfQuery',
      'queries_slowOpenTodosQuery',
      'queries_todoByIdQuery',
    ]);
    // What the client component Author reads of the server's snapshot is in the server's query.
    expect(Object.values(manifest).find((document) => document.includes('queries_todoByIdQuery'))).toMatch(/avatar_\w+: avatar\(size: 32\)/);
    server = await serve('start', bundler, distDir);
    browser = new Browser({ settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true } });
  });

  it('renders server components with the data of the operations it sends, by id', async () => {
    await clear(server);
    const html = await (await fetch(`${server.url}/todos/t1`)).text();
    // Server component, then a client component given a snapshot, then live readers, then the streamed boundary.
    expect(html).toContain('<h1 id="title">Write the compiler</h1>');
    expect(html).toMatch(/<p id="author"><img src="https:\/\/i.pravatar.cc\/32\?u=ada"[^>]*\/> by <!-- -->Ada<\/p>/);
    expect(html).toContain('<span id="status">OPEN</span>');
    expect(html).toContain('<li>Looks good<!-- --> (<!-- -->Grace<!-- -->)</li>');
    expect(html).toMatch(/<p id="open-loading">.*<ul id="open"><li>Write the compiler<\/li>/s);
    expect(await log(server)).toEqual([
      { operation: 'queries_todoByIdQuery', variables: { id: 't1' }, persisted: true },
      { operation: 'queries_commentsOfQuery', variables: { id: 't1' }, persisted: true },
      { operation: 'queries_slowOpenTodosQuery', variables: {}, persisted: true },
    ]);
  });

  it('hydrates in the browser without a request, and mutations update the live readers', async () => {
    await clear(server);
    const page = await open(browser, `${server.url}/todos/t1`, (page) => isHydrated($(page, '#toggle')) && isHydrated($(page, '#open')));
    expect(names(await log(server))).toEqual(['queries_todoByIdQuery', 'queries_commentsOfQuery', 'queries_slowOpenTodosQuery']);
    expect(text(page, '#status')).toBe('OPEN');
    expect(text(page, '#comments')).toBe('Looks good (Grace)Ship it (Ada)');

    await clear(server);
    click(page, '#toggle');
    await until(() => text(page, '#status') === 'DONE', 10_000);
    await until(async () => names(await log(server)).includes('queries_todoByIdQuery'), 10_000);
    // The mutation from the tab, then the queries that can hold a Todo, refetched by the tab's client.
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
    expect(names(await log(server)).filter((name) => name === 'Feed_feedPagesQuery').length).toBeGreaterThanOrEqual(2);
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
});

describe.each(['turbopack', 'webpack'] as const)('next dev (%s)', (bundler) => {
  it('compiles the server query again when a client component it renders reads more', async () => {
    const server = await serve('dev', bundler, `.next-e2e-dev-${bundler}`);
    const page = () => fetch(`${server.url}/todos/t1`).then((response) => response.text());
    try {
      expect(await page()).toContain('by <!-- -->Ada');
      expect(await page()).not.toContain('id="big"');
      const change = edit(AUTHOR, ...BIGGER);
      try {
        await until(async () => (await page()).includes('<img id="big" src="https://i.pravatar.cc/64?u=ada"'), 30_000, () => server.output());
      } finally {
        change.restore();
      }
      await until(async () => !(await page()).includes('id="big"'), 30_000, () => server.output());
      expect(server.output()).not.toMatch(/NOGQL\d+/);
    } finally {
      await server.stop();
    }
  });
});
