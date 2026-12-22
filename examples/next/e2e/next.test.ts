/**
 * The Next.js example, built and served, with Turbopack and with webpack. Heavy (a dozen
 * builds and dev servers): it runs with `pnpm test:e2e` in this directory, not in the
 * repository's `pnpm test`.
 *
 * The browser is happy-dom running the client bundle Next serves: hydration, clicks, and the
 * requests the tab makes (the GraphQL server's log, `GET /graphql`).
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Browser, type BrowserPage } from 'happy-dom';
import HistoryItemList from 'happy-dom/lib/history/HistoryItemList.js';
import { isCall, wroteAfterScheduling, type Traced, type TracedCall } from '@tactiql/next/loader';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit, lookUntil } from '../../../vitest.shared';
import { GENERATED } from './generated';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The server's credentials in this test (the example's api sends them in `fetchOptions.headers`):
 * a token searched for in every page the servers answer, which must never contain it.
 */
const MARKER = `tactiql-marker-${process.pid}-${Date.now()}`;
process.env.API_TOKEN = MARKER;
const nextBin = join(root, 'node_modules', 'next', 'dist', 'bin', 'next');
const tactiqlBin = join(root, 'node_modules', '@tactiql', 'cli', 'bin', 'tactiql.js');
/**
 * How long builds, servers and steps took, printed after the run and written as they come to
 * `.next-e2e-journal/timings.txt` (a test that times out keeps the steps it finished).
 */
const TIMINGS = join(root, '.next-e2e-journal', 'timings.txt');
mkdirSync(dirname(TIMINGS), { recursive: true });
writeFileSync(TIMINGS, '');
const timings = {
  lines: [] as string[],
  push(line: string) {
    this.lines.push(line);
    appendFileSync(TIMINGS, `${new Date().toISOString()} ${line}\n`);
  },
  join(separator: string) {
    return this.lines.join(separator);
  },
};
/** The test that runs now, for a line of `timings`. */
const testName = () => `[${expect.getState().currentTestName ?? 'hook'}] `;

/** Runs one step of a test: how long it took goes to `timings`, and an error names the step. */
async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  const started = Date.now();
  appendFileSync(TIMINGS, `${new Date().toISOString()} ${testName()}${name}: started\n`);
  try {
    return await run();
  } catch (error) {
    throw new Error(`${name}: ${(error as Error).message}`, { cause: error });
  } finally {
    timings.push(`${testName()}${name}: ${Date.now() - started}ms`);
  }
}

/*
 * What a run owns, and how a run puts back what an earlier one left: a run killed before its
 * `afterAll` (a sleep, a timeout, kill -9) leaves routes, edited modules, tsconfig.json entries,
 * Next.js's types of routes gone, and servers running, which made the next run fail. A run
 * starts by healing: it restores what the journal holds (the files it edited, as they were),
 * stops the servers it lists, and removes what it generates.
 */
/** The originals of the committed files a run changes, and the servers it started (gitignored, as `.next-e2e-*`). */
const JOURNAL = join(root, '.next-e2e-journal');
const journalOf = (file: string) => join(JOURNAL, 'files', file.replaceAll('/', '__'));
const pidsDir = join(JOURNAL, 'pids');

/** Keeps a committed file's text before the run changes it, once. */
function journal(file: string): void {
  const kept = journalOf(file);
  if (existsSync(kept)) return;
  mkdirSync(dirname(kept), { recursive: true });
  writeFileSync(kept, readFileSync(join(root, file), 'utf8'));
}

/** Puts a journaled file back as it was. */
function unjournal(file: string): void {
  const kept = journalOf(file);
  if (!existsSync(kept)) return;
  writeFileSync(join(root, file), readFileSync(kept, 'utf8'));
  unlinkSync(kept);
}

/** A process and everything it started, deepest first (Next.js's server and its workers run under `next`). */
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

/** The parent of a process, as `ps` says it; undefined once it ended. */
function parentOf(pid: number): number | undefined {
  try {
    return Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' }).trim()) || undefined;
  } catch {
    return undefined;
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

function killTree(pid: number): void {
  for (const each of treeOf(pid)) {
    try {
      process.kill(each, 'SIGKILL');
    } catch {}
  }
}

/**
 * Removes what a run generates, puts back the files the journal holds, and stops the servers it
 * lists: in that order, the files first (a run interrupted by Ctrl-C has a moment before Vitest
 * stops it, and its servers get the same signal).
 */
function release(): void {
  for (const path of GENERATED) rmSync(join(root, path), { recursive: true, force: true });
  const filesDir = join(JOURNAL, 'files');
  if (existsSync(filesDir)) for (const name of readdirSync(filesDir)) unjournal(name.replaceAll('__', '/'));
  // The servers a run started and left: only a `next` of this example, by its command.
  if (existsSync(pidsDir)) {
    for (const name of readdirSync(pidsDir)) {
      const pid = Number(name);
      let command = '';
      try {
        command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
      } catch {}
      if (command.includes(nextBin)) killTree(pid);
      rmSync(join(pidsDir, name), { force: true });
    }
  }
}

function heal(): void {
  release();
  // A run of before the journal: its entries in tsconfig.json.
  const config = JSON.parse(readFileSync(join(root, 'tsconfig.json'), 'utf8')) as { include: string[] };
  const kept = config.include.filter((entry) => !entry.startsWith('.next-e2e-'));
  if (kept.length !== config.include.length) writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ ...config, include: kept }, null, 2) + '\n');
  // Next.js's types of routes the last run generated and removed: a build type-checks them.
  for (const dir of readdirSync(root).filter((name) => name.startsWith('.next-e2e-') && name !== '.next-e2e-journal')) {
    rmSync(join(root, dir, 'types'), { recursive: true, force: true });
    rmSync(join(root, dir, 'dev', 'types'), { recursive: true, force: true });
  }
  removeOwnTsconfigs();
}
heal();
// A run that ends without its afterAll leaves nothing either where this process still runs code:
// Ctrl-C (the worker gets SIGINT too), Vitest stopping its workers (SIGTERM), an exit. A signal
// to Vitest's main process alone ends this one by SIGKILL (Vitest's watchdog), as kill -9 and a
// sleep do: the next run's heal() puts that back. A signal goes on as it would have once this is done.
process.once('exit', release);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.once(signal, () => {
    release();
    process.kill(process.pid, signal);
  });
}

/** What `git status` says of the files a run touches, before it touches them: the same after it. */
const TOUCHED = ['src', 'tsconfig.json', 'tactiql.operations.graphql'];
const status = () => execFileSync('git', ['status', '--porcelain', '--untracked-files=all', '--', ...TOUCHED], { cwd: root, encoding: 'utf8' });
const statusBefore = status();

// Next.js adds its build directory's types to the tsconfig it reads: each build directory of the
// tests reads one of its own, which next.config.ts writes (git ignores it), and tsconfig.json stays
// as committed (TOUCHED).

/** The tsconfigs next.config.ts wrote for build directories of their own; made again by the next build that needs one. */
function ownTsconfigs(): string[] {
  return readdirSync(root).filter((name) => /^tsconfig\.dist-.*\.json$/.test(name));
}
function removeOwnTsconfigs(): void {
  for (const name of ownTsconfigs()) rmSync(join(root, name), { force: true });
}

interface Logged {
  operation: string;
  variables: Record<string, unknown>;
  persisted: boolean;
  query?: string;
  documentId?: string;
  /** Sent with the server's credentials: by a server component's api (not the HTML pass, not the browser). */
  credentials: boolean;
  /** The member it was sent as, if any. */
  member?: string;
  /** When the server took it (`Date.now()`). */
  at: number;
  /** For an answer in parts (`@defer`): the payloads sent so far. */
  payloads?: number;
}

/**
 * Routes of the test only (not of the example), written before anything builds and removed
 * after: they show how hydration behaves (see `FIXTURES`).
 */
const FIXTURES_DIR = 'src/app/e2e';
const FIXTURES: Record<string, string> = {
  'Live.tsx': `'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { startQuery } from '../../graphql';
import { allTodos, todoById } from '../../queries';

/** Live data: a definition a server component may have fetched, under its <Hydrate>. */
export function LiveTodo({ id, name }: { id: string; name: string }) {
  return <span id={name}>{startQuery(todoById, id)?.status}</span>;
}

/** A definition without an argument. */
export function LiveCount({ name }: { name: string }) {
  return <span id={name}>{startQuery(allTodos).length}</span>;
}

export function Refresh({ next }: { next: string }) {
  const router = useRouter();
  return <><button id="refresh" onClick={() => router.refresh()}>Refresh</button><Link id="navigate" href={next} prefetch={false}>Next</Link></>;
}
`,
  // A boundary that streams later fetches the same definition and argument again, after it changed.
  'nested/page.tsx': `import { Suspense } from 'react';
import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../api';
import { todoById } from '../../../queries';
import { LiveTodo } from '../Live';

export const dynamic = 'force-dynamic';

async function Later() {
  await new Promise((resolve) => setTimeout(resolve, 300));
  const api = getApi();
  await api.mutation.toggleTodo({ id: 't3' });
  const todo = await api.fetch(todoById, 't3');
  return <Hydrate api={api} url="/graphql"><p id="second-server">{todo?.status}</p><LiveTodo id="t3" name="second-live" /></Hydrate>;
}

export default async function NestedPage() {
  const api = getApi();
  const todo = await api.fetch(todoById, 't3');
  return (
    <Hydrate api={api} url="/graphql">
      <p id="first-server">{todo?.status}</p><LiveTodo id="t3" name="first-live" />
      <Suspense fallback={<p>Later</p>}><Later /></Suspense>
    </Hydrate>
  );
}
`,
  // router.refresh() and a navigation render the server components again.
  'refresh/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../api';
import { todoById } from '../../../queries';
import { LiveTodo, Refresh } from '../Live';

export const dynamic = 'force-dynamic';

export default async function RefreshPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const { view = '1' } = await searchParams;
  const api = getApi();
  const todo = await api.fetch(todoById, 't4');
  return (
    <Hydrate api={api} url="/graphql">
      <p id="view">{view}</p><p id="server">{todo?.status}</p><LiveTodo id="t4" name="live" />
      <Refresh next={\`/e2e/refresh?view=\${Number(view) + 1}\`} />
    </Hydrate>
  );
}
`,
  // An api whose client asks the network first: what <Hydrate> sends is still what renders first.
  'policy/page.tsx': `import { cache } from 'react';
import { Hydrate } from '@tactiql/runtime/react';
import { connect, QueryBoundary } from '../../../graphql';
import { todoById } from '../../../queries';
import { LiveCount, LiveTodo } from '../Live';
import { allTodos } from '../../../queries';

export const dynamic = 'force-dynamic';

const getApi = cache((requestPolicy: 'network-only' | 'cache-and-network') =>
  connect({
    url: \`http://localhost:\${process.env.PORT ?? 3000}/graphql\`,
    preferGetMethod: false,
    requestPolicy,
    fetchOptions: { headers: { authorization: \`Bearer \${process.env.API_TOKEN ?? 'server-token'}\` } },
  }),
);

export default async function PolicyPage({ searchParams }: { searchParams: Promise<{ policy?: string }> }) {
  const { policy } = await searchParams;
  const api = getApi(policy === 'cache-and-network' ? 'cache-and-network' : 'network-only');
  const [todo, todos] = await Promise.all([api.fetch(todoById, 't5'), api.fetch(allTodos)]);
  return (
    <Hydrate api={api} url="/graphql">
      <p id="server">{todo?.status}</p><p id="server-count">{todos.length}</p><LiveCount name="live-count" />
      <LiveTodo id="t5" name="live" />
      <QueryBoundary fallback={<p>Failed</p>}><LiveTodo id="t5" name="bounded" /></QueryBoundary>
    </Hydrate>
  );
}
`,
  // A query only a client component runs: the server's HTML pass fetches it, the browser does not again.
  'client-only/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../api';
import { QueryBoundary } from '../../../graphql';
import { LiveTodo } from '../Live';

export const dynamic = 'force-dynamic';

export default function ClientOnlyPage() {
  return (
    <Hydrate api={getApi()} url="/graphql">
      <QueryBoundary pending={<p>Loading</p>} fallback={<p>Failed</p>}><LiveTodo id="t2" name="live" /></QueryBoundary>
    </Hydrate>
  );
}
`,
  // Data that depends on who asks: the api sends the request's user as its credentials.
  'private/viewer.ts': `import { defineQuery } from '../../../graphql';

export const me = defineQuery((query) => query.viewer);
`,
  'private/Me.tsx': `'use client';
import { startQuery } from '../../../graphql';
import { me } from './viewer';

export function Me() {
  return <p id="live">{startQuery(me).name}</p>;
}
`,
  'private/page.tsx': `import { cache } from 'react';
import { headers } from 'next/headers';
import { Hydrate } from '@tactiql/runtime/react';
import { connect } from '../../../graphql';
import { Me } from './Me';
import { me } from './viewer';

export const dynamic = 'force-dynamic';

const apiFor = cache((user: string) =>
  connect({
    url: \`http://localhost:\${process.env.PORT ?? 3000}/graphql\`,
    preferGetMethod: false,
    fetchOptions: { headers: { authorization: \`Bearer user:\${user}\` } },
  }),
);

export default async function PrivatePage() {
  const api = apiFor((await headers()).get('x-user') ?? 'nobody');
  const viewer = await api.fetch(me);
  return <Hydrate api={api} url="/graphql"><p id="server">{viewer.name}</p><Me /></Hydrate>;
}
`,
  // One api for every request, on purpose (its options are the same for everyone): what tells two
  // visitors apart is a variable, the todo each asks for (a visitor's token, in an app). Alice's
  // <Hydrate> renders after Bob's, which took what her request had fetched before it was fixed.
  'shared-variable/Todo.tsx': `'use client';
import { startQuery } from '../../../graphql';
import { todoById } from '../../../queries';

export function SharedTodo({ id }: { id: string }) {
  return <p id="live">{startQuery(todoById, id)?.text}</p>;
}
`,
  'shared-variable/page.tsx': `import { headers } from 'next/headers';
import { Hydrate } from '@tactiql/runtime/react';
import { connect } from '../../../graphql';
import { todoById } from '../../../queries';
import { SharedTodo } from './Todo';

export const dynamic = 'force-dynamic';

const shared = connect({ url: \`http://localhost:\${process.env.PORT ?? 3000}/graphql\`, preferGetMethod: false, shared: true });

export default async function SharedVariablePage() {
  const user = (await headers()).get('x-user');
  const id = user === 'alice' ? 't1' : 't2';
  const todo = await shared.fetch(todoById, id);
  if (user === 'alice') await new Promise((resolve) => setTimeout(resolve, 400));
  return <Hydrate api={shared} url="/graphql"><p id="server">{todo?.text}</p><SharedTodo id={id} /></Hydrate>;
}
`,
  // The same in a shared 'use cache' component (Cache Components builds), the variable its
  // argument: Alice and Carol ask for t1, anyone else for t2. Alice's entry renders after Bob's.
  'shared-cached/page.cc.tsx': `import { Suspense } from 'react';
import { cacheLife } from 'next/cache';
import { headers } from 'next/headers';
import { Hydrate } from '@tactiql/runtime/react';
import { connect } from '../../../graphql';
import { todoById } from '../../../queries';
import { SharedTodo } from '../shared-variable/Todo';

const shared = connect({ url: \`http://localhost:\${process.env.PORT ?? 3000}/graphql\`, preferGetMethod: false, shared: true });

async function Cached({ id }: { id: string }) {
  'use cache';
  cacheLife('hours');
  const todo = await shared.fetch(todoById, id);
  if (id === 't1') await new Promise((resolve) => setTimeout(resolve, 400));
  return <Hydrate api={shared} url="/graphql"><p id="server">{todo?.text}</p><SharedTodo id={id} /></Hydrate>;
}

async function Visitor() {
  const user = (await headers()).get('x-user');
  return <Cached id={user === 'alice' || user === 'carol' ? 't1' : 't2'} />;
}

export default function SharedCachedPage() {
  return <main><Suspense fallback={<p id="hole">Loading</p>}><Visitor /></Suspense></main>;
}
`,
  // A signed-in app: the api is the visitor's (their token from a cookie), and a client
  // component's query, which no server component fetched, is sent by the server's HTML pass.
  // With clientComponentsAsVisitor it goes out as the visitor; without, anonymously, and the
  // API refuses it.
  'member/api.ts': `import { cache } from 'react';
import { cookies } from 'next/headers';
import { connect } from '../../../graphql';

export const getMemberApi = cache(async (asVisitor: boolean) => {
  const member = (await cookies()).get('member')?.value;
  return connect({
    url: \`http://localhost:\${process.env.PORT ?? 3000}/graphql\`,
    preferGetMethod: false,
    fetchOptions: { headers: member ? { authorization: \`Bearer user:\${member}\` } : {} },
    clientComponentsAsVisitor: asVisitor,
  });
});
`,
  'member/Member.tsx': `'use client';
import { useSyncExternalStore } from 'react';
import { QueryBoundary, startQuery } from '../../../graphql';
import { me } from '../private/viewer';

export function Member() {
  return <p id="member">{startQuery(me).name}</p>;
}

const subscribe = () => () => {};

/** On a page that is the same for everyone: rendered by the browser only, which asks with its own cookie. */
export function MemberInBrowser() {
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  if (!hydrated) return <p id="member-browser" />;
  return <QueryBoundary pending={<p id="member-browser" />} fallback={<p id="member-browser">Not signed in</p>}><MemberName /></QueryBoundary>;
}

function MemberName() {
  return <p id="member-browser">{startQuery(me).name}</p>;
}
`,
  'member/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { QueryBoundary } from '../../../graphql';
import { Account } from './Account';
import { getMemberApi } from './api';
import { Member } from './Member';

export default async function MemberPage() {
  return (
    <Hydrate api={await getMemberApi(true)} url="/graphql">
      <QueryBoundary pending={<p id="pending">Loading</p>} fallback={<p id="anonymous">Not signed in</p>}><Member /></QueryBoundary>
      <Account />
    </Hydrate>
  );
}
`,
  // Server actions as the member: a mutation with the api of the action's request, and signing out.
  'member/actions.ts': `'use server';
import { cookies } from 'next/headers';
import { getMemberApi } from './api';

export async function addAsMember(text: string) {
  const api = await getMemberApi(false);
  const todo = await api.mutation.addTodo({ text });
  await api.mutation.deleteTodo({ id: todo.id });
  return todo.author.name;
}

export async function signOut() {
  (await cookies()).delete('member');
}
`,
  // Signing out: the cookie goes on the server, then a full page load (the tab's client starts empty).
  'member/Account.tsx': `'use client';
import { useState } from 'react';
import { addAsMember, signOut } from './actions';

export function Account() {
  const [author, setAuthor] = useState('');
  return (
    <>
      <button id="add" onClick={async () => setAuthor(await addAsMember('Member note'))}>{author || 'add'}</button>
      <button id="sign-out" onClick={async () => { await signOut(); window.location.assign('/e2e/member'); }}>Sign out</button>
    </>
  );
}
`,
  'member/anonymous/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { QueryBoundary } from '../../../../graphql';
import { getMemberApi } from '../api';
import { Member } from '../Member';

export default async function AnonymousPage() {
  return (
    <Hydrate api={await getMemberApi(false)} url="/graphql">
      <QueryBoundary pending={<p id="pending">Loading</p>} fallback={<p id="anonymous">Not signed in</p>}><Member /></QueryBoundary>
    </Hydrate>
  );
}
`,
  // A route Next prerenders (on its first request, then served from its cache to everyone)
  // under an api with the server's own token, wrongly flagged as the visitor's: refused.
  'member-static/[id]/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { connect, QueryBoundary } from '../../../../graphql';
import { todoById } from '../../../../queries';
import { Member, MemberInBrowser } from '../../member/Member';

export const revalidate = 60;
export const generateStaticParams = () => [];

const service = connect({
  url: \`http://localhost:\${process.env.PORT ?? 3000}/graphql\`,
  preferGetMethod: false,
  fetchOptions: { headers: { authorization: \`Bearer \${process.env.API_TOKEN ?? 'server-token'}\` } },
  clientComponentsAsVisitor: true,
});

export default async function MemberStaticPage({ params }: { params: Promise<{ id: string }> }) {
  const todo = await service.fetch(todoById, (await params).id);
  return (
    <Hydrate api={service} url="/graphql">
      <p id="server">{todo?.status}</p>
      <QueryBoundary pending={<p id="pending">Loading</p>} fallback={<p id="anonymous">Not signed in</p>}><Member /></QueryBoundary>
      <MemberInBrowser />
    </Hydrate>
  );
}
`,
  // Prerendered by next build, when no GraphQL server listens: the schema answers in this process.
  // One api for the build, made once on purpose (shared: true, no TACTIQL1186).
  'built/page.tsx': `import { connect } from '../../../graphql';
import { todoById } from '../../../queries';
import { execute } from '../../../server/todos';

const buildApi = connect({
  url: 'http://in-process.invalid/graphql',
  preferGetMethod: false,
  fetch: async (_url, init) => Response.json(await execute(JSON.parse(String(init?.body)), \`Bearer \${process.env.API_TOKEN ?? 'server-token'}\`)),
  shared: true,
});

export default async function BuiltPage() {
  const todo = await buildApi.fetch(todoById, 't5');
  return <p id="server">{todo?.text}</p>;
}
`,
  // How many visitors' options the process holds for an HTML pass: none once responses ended.
  // All three at once: the visitor's api per request with clientComponentsAsVisitor, client
  // components under <Hydrate>, and a browser session that switches accounts with
  // connect(signal) while the page is open (a Provider above <Hydrate>, in a client layout).
  'combo/session.ts': `'use client';
import { computed, signal } from '@preact/signals-core';
import { connect } from '@tactiql/runtime/signals';

const fromCookie = () => (typeof document === 'undefined' ? null : /(?:^|;\\s*)member=(\\w+)/.exec(document.cookie)?.[1] ?? null);

/** Who is signed in, in this tab. Set in the browser only: on a server a module's signal is every visitor's. */
export const member = signal<string | null>(fromCookie());
/** After a sign-out, until the next sign-in. */
export const signedOut = signal(false);
/** A client per member, made by connect(options) so that <Hydrate> can restore into it. */
export const session = computed(() =>
  member.value
    ? connect({ url: '/graphql', preferGetMethod: false, fetchOptions: { headers: { authorization: \`Bearer user:\${member.value}\` } } }).client
    : null,
);
export const api = connect(session);
`,
  'combo/SessionProvider.tsx': `'use client';
import { useSyncExternalStore, type ReactNode } from 'react';
import { Provider } from '@tactiql/runtime/react';
import { session, signedOut } from './session';
import { SignIn } from './Switch';

const subscribe = (changed: () => void) => {
  const stops = [session.subscribe(changed), signedOut.subscribe(changed)];
  return () => stops.forEach((stop) => stop());
};
const now = () => ({ client: session.value, out: signedOut.value });
let last = now();
const snapshot = () => {
  const next = now();
  if (next.client !== last.client || next.out !== last.out) last = next;
  return last;
};

/** The session's client above <Hydrate>, from the browser's first render (a Provider has no DOM: hydration matches). */
export function SessionProvider({ children }: { children: ReactNode }) {
  const { client, out } = useSyncExternalStore(subscribe, snapshot, snapshot);
  if (out) return <><p id="signed-out">Signed out</p><SignIn /></>;
  return client ? <Provider value={client}>{children}</Provider> : children;
}
`,
  'combo/layout.tsx': `import type { ReactNode } from 'react';
import { SessionProvider } from './SessionProvider';

export default function ComboLayout({ children }: { children: ReactNode }) {
  return <SessionProvider>{children}</SessionProvider>;
}
`,
  'combo/Switch.tsx': `'use client';
import { member, signedOut } from './session';

export function Switch() {
  return <button id="sign-out" onClick={() => { document.cookie = 'member=; path=/; max-age=0'; signedOut.value = true; member.value = null; }}>Sign out</button>;
}

export function SignIn() {
  return <button id="sign-in" onClick={() => { document.cookie = 'member=bob; path=/'; member.value = 'bob'; signedOut.value = false; }}>Sign in as bob</button>;
}
`,
  'combo/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { QueryBoundary } from '../../../graphql';
import { getMemberApi } from '../member/api';
import { Member } from '../member/Member';
import { Switch } from './Switch';

export default async function ComboPage() {
  return (
    <Hydrate api={await getMemberApi(true)} url="/graphql">
      <QueryBoundary pending={<p id="pending">Loading</p>} fallback={<p id="anonymous">Not signed in</p>}><Member /></QueryBoundary>
      <Switch />
    </Hydrate>
  );
}
`,
  // A session the API refused (401): every server fetch as the member goes through one helper, which sends the visitor to sign in.
  'expired/page.tsx': `import { redirect } from 'next/navigation';
import { getMemberApi } from '../member/api';
import { me } from '../private/viewer';

type MemberApi = Awaited<ReturnType<typeof getMemberApi>>;

/** Every server fetch as the member: a session the API refused (401) signs in again. */
async function asMember<T>(run: (api: MemberApi) => Promise<T>): Promise<T> {
  try {
    return await run(await getMemberApi(false));
  } catch (error) {
    if ((error as { response?: { status?: number } }).response?.status === 401) redirect('/e2e/member/anonymous');
    throw error;
  }
}

export default async function ExpiredPage() {
  const viewer = await asMember((api) => api.fetch(me));
  return <p id="member">{viewer.name}</p>;
}
`,
  // A server action as the member, then revalidatePath: the page's client components show what it added.
  'member-todos/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { allTodos } from '../../../queries';
import { getMemberApi } from '../member/api';
import { Todos } from './Todos';

export default async function MemberTodos() {
  const api = await getMemberApi(true);
  void api.preload(allTodos);
  return (
    <Hydrate api={api} url="/graphql">
      <Todos />
    </Hydrate>
  );
}
`,
  'member-todos/Todos.tsx': `'use client';
import { useState } from 'react';
import { startQuery } from '../../../graphql';
import { allTodos } from '../../../queries';
import { addKept } from './actions';

export function Todos() {
  const todos = startQuery(allTodos);
  const [added, setAdded] = useState('');
  return (
    <>
      <ul id="todos">{todos.map((todo) => <li key={todo.id}>{todo.text} by {todo.author.name}</li>)}</ul>
      <button id="add-kept" onClick={async () => setAdded(await addKept('Kept by the member'))}>{added || 'add'}</button>
    </>
  );
}
`,
  'member-todos/actions.ts': `'use server';
import { revalidatePath } from 'next/cache';
import { getMemberApi } from '../member/api';

export async function addKept(text: string) {
  const api = await getMemberApi(false);
  const todo = await api.mutation.addTodo({ text });
  revalidatePath('/e2e/member-todos');
  return todo.id;
}
`,
  // The visitor's api in a route handler and in generateMetadata: the same options as in a page.
  'member-route/route.ts': `import { getMemberApi } from '../member/api';
import { me } from '../private/viewer';

export async function GET() {
  const viewer = await (await getMemberApi(false)).fetch(me);
  return Response.json(viewer.name);
}
`,
  'member-meta/page.tsx': `import { getMemberApi } from '../member/api';
import { me } from '../private/viewer';

export async function generateMetadata() {
  const viewer = await (await getMemberApi(false)).fetch(me);
  return { title: \`member:\${viewer.name}\` };
}

export default function MemberMeta() {
  return <p id="meta">meta</p>;
}
`,
  // With Cache Components (the build directories named .next-e2e-cc-*, see \`env\`, where only
  // \`*.cc.tsx\` files are routes): the visitor's api in a dynamic hole of a prerendered shell.
  'member-hole/page.cc.tsx': `import { Suspense } from 'react';
import { Hydrate } from '@tactiql/runtime/react';
import { QueryBoundary } from '../../../graphql';
import { getMemberApi } from '../member/api';
import { Member } from '../member/Member';

async function Signed() {
  return (
    <Hydrate api={await getMemberApi(true)} url="/graphql">
      <QueryBoundary pending={<p id="pending">Loading</p>} fallback={<p id="anonymous">Not signed in</p>}><Member /></QueryBoundary>
    </Hydrate>
  );
}

export default function MemberHole() {
  return <main><h1 id="shell">Shell</h1><Suspense fallback={<p id="hole">Loading</p>}><Signed /></Suspense></main>;
}
`,
  // 'use cache: private' (Cache Components builds): kept for this visitor only, so a flagged
  // api renders there as the visitor.
  'member-private/page.cc.tsx': `import { Suspense } from 'react';
import { cacheLife } from 'next/cache';
import { Hydrate } from '@tactiql/runtime/react';
import { QueryBoundary } from '../../../graphql';
import { getMemberApi } from '../member/api';
import { Member } from '../member/Member';
import { me } from '../private/viewer';

async function Private() {
  'use cache: private';
  cacheLife({ stale: 60 });
  const api = await getMemberApi(true);
  const viewer = await api.fetch(me);
  return (
    <Hydrate api={api} url="/graphql">
      <p id="server">{viewer.name}</p>
      <QueryBoundary pending={<p id="pending">Loading</p>} fallback={<p id="anonymous">Not signed in</p>}><Member /></QueryBoundary>
    </Hydrate>
  );
}

export default function MemberPrivate() {
  return <main><Suspense fallback={<p id="hole">Loading</p>}><Private /></Suspense></main>;
}
`,
  // A shared 'use cache' around a fetch as the visitor (its token passed in): refused.
  'member-cached/page.cc.tsx': `import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { connect } from '../../../graphql';
import { me } from '../private/viewer';

async function Cached({ member }: { member: string }) {
  'use cache';
  const api = connect({
    url: \`http://localhost:\${process.env.PORT ?? 3000}/graphql\`,
    preferGetMethod: false,
    fetchOptions: { headers: { authorization: \`Bearer user:\${member}\` } },
    clientComponentsAsVisitor: true,
  });
  return <p id="cached">{(await api.fetch(me)).name}</p>;
}

async function Signed() {
  return <Cached member={(await cookies()).get('member')?.value ?? 'nobody'} />;
}

export default function MemberCached() {
  return <main><Suspense fallback={<p id="hole">Loading</p>}><Signed /></Suspense></main>;
}
`,
  // A runtime prefetch (Cache Components builds): a route of the visitor's flagged api that
  // opts into Partial Prefetching; a prefetch renders what cookies and private caches give.
  'member-prefetched/page.cc.tsx': `import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { cacheLife } from 'next/cache';
import { Hydrate } from '@tactiql/runtime/react';
import { QueryBoundary } from '../../../graphql';
import { kind } from '../kinds/kind';
import { getMemberApi } from '../member/api';
import { Member } from '../member/Member';
import { me } from '../private/viewer';

export const prefetch = 'partial';

/** What a runtime prefetch renders: 'use cache: private' (kept for this visitor, at least 30 s for a prefetch). */
async function Private() {
  'use cache: private';
  cacheLife({ stale: 60 });
  const api = await getMemberApi(true);
  const viewer = await api.fetch(me);
  return (
    <Hydrate api={api} url="/graphql">
      <p id="server">{viewer.name}</p>
      <p id="cached-kind">{kind()}</p>
      <QueryBoundary pending={<p id="pending">Loading</p>} fallback={<p id="anonymous">Not signed in</p>}><Member /></QueryBoundary>
    </Hydrate>
  );
}

async function Kind() {
  await cookies();
  return <p id="kind">{kind()}</p>;
}

export default function MemberPrefetched() {
  return <main><Suspense fallback={<p id="hole">Loading</p>}><Kind /><Private /></Suspense></main>;
}
`,
  // A client component's query in a runtime prefetch (Cache Components builds): the server only
  // preloads it, in 'use cache: private', and <Hydrate> sends its result with the payload.
  'member-client-prefetched/page.cc.tsx': `import { Suspense } from 'react';
import { cacheLife } from 'next/cache';
import { Hydrate } from '@tactiql/runtime/react';
import { QueryBoundary } from '../../../graphql';
import { getMemberApi } from '../member/api';
import { Member } from '../member/Member';
import { me } from '../private/viewer';

export const prefetch = 'partial';

async function Private() {
  'use cache: private';
  cacheLife({ stale: 60 });
  const api = await getMemberApi(true);
  void api.preload(me);
  return (
    <Hydrate api={api} url="/graphql">
      <QueryBoundary pending={<p id="pending">Loading</p>} fallback={<p id="anonymous">Not signed in</p>}><Member /></QueryBoundary>
    </Hydrate>
  );
}

export default function MemberClientPrefetched() {
  return <main><Suspense fallback={<p id="hole">Loading</p>}><Private /></Suspense></main>;
}
`,
  // The same without the preload: the client component asks in the browser.
  'member-client-unloaded/page.cc.tsx': `import { Suspense } from 'react';
import { cacheLife } from 'next/cache';
import { Hydrate } from '@tactiql/runtime/react';
import { QueryBoundary } from '../../../graphql';
import { getMemberApi } from '../member/api';
import { Member } from '../member/Member';

export const prefetch = 'partial';

async function Private() {
  'use cache: private';
  cacheLife({ stale: 60 });
  const api = await getMemberApi(true);
  return (
    <Hydrate api={api} url="/graphql">
      <QueryBoundary pending={<p id="pending">Loading</p>} fallback={<p id="anonymous">Not signed in</p>}><Member /></QueryBoundary>
    </Hydrate>
  );
}

export default function MemberClientUnloaded() {
  return <main><Suspense fallback={<p id="hole">Loading</p>}><Private /></Suspense></main>;
}
`,
  'member-client-start/page.cc.tsx': `import Link from 'next/link';

export default function MemberClientStart() {
  return (
    <main>
      <Link id="to-prefetched" href="/e2e/member-client-prefetched">prefetched</Link>
      <Link id="to-unloaded" href="/e2e/member-client-unloaded">unloaded</Link>
    </main>
  );
}
`,
  // Which render tactiql sees (what <Hydrate> refuses a visitor's api in, or files it for), on the installed Next.js.
  'kinds/kind.ts': `import { currentRender } from '@tactiql/runtime/request';

export const kind = (): string => currentRender()?.kind ?? 'none';
`,
  'kinds/static/page.tsx': `import { kind } from '../kind';

export default function StaticKind() {
  return <p id="kind">{kind()}</p>;
}
`,
  'kinds/params/[kind]/page.tsx': `import { kind } from '../../kind';

export const dynamicParams = false;
export const generateStaticParams = () => [{ kind: kind() }];

export default async function ParamsKind({ params }: { params: Promise<{ kind: string }> }) {
  return <p id="kind">{(await params).kind}</p>;
}
`,
  'kinds/cached/page.tsx': `import { cookies } from 'next/headers';
import { unstable_cache } from 'next/cache';
import { kind } from '../kind';

const cachedKind = unstable_cache(async () => kind(), ['tactiql-kind']);

export default async function CachedKind() {
  await cookies();
  return <p id="kind">{await cachedKind()}</p>;
}
`,
  'kinds/route/route.ts': `import { kind } from '../kind';

export const dynamic = 'force-dynamic';

export function GET() {
  return Response.json(kind());
}
`,
  'kinds/meta/page.tsx': `import { cookies } from 'next/headers';
import { kind } from '../kind';

export async function generateMetadata() {
  await cookies();
  return { title: \`kind:\${kind()}\` };
}

export default async function MetaKind() {
  await cookies();
  return <p id="kind">{kind()}</p>;
}
`,
  'kinds/action/actions.ts': `'use server';
import { kind } from '../kind';

export async function actionKind() {
  return kind();
}
`,
  'kinds/action/Ask.tsx': `'use client';
import { useState } from 'react';
import { actionKind } from './actions';

export function Ask() {
  const [said, setSaid] = useState('');
  return <button id="ask" onClick={async () => setSaid(await actionKind())}>{said || 'ask'}</button>;
}
`,
  'kinds/action/page.tsx': `import { Ask } from './Ask';

export default function ActionKind() {
  return <Ask />;
}
`,
  'visitors/route.ts': `export const dynamic = 'force-dynamic';

export function GET() {
  const registry = (globalThis as { [key: symbol]: Map<string, unknown> | undefined })[Symbol.for('tactiql.visitors')];
  return Response.json(registry?.size ?? 0);
}
`,
  // Rendered on its first request, then served from Next's cache to everyone, again after a second.
  'static/[id]/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../../api';
import { todoById } from '../../../../queries';
import { LiveTodo } from '../../Live';

export const revalidate = 1;
export const generateStaticParams = () => [];

export default async function StaticPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const api = getApi();
  const todo = await api.fetch(todoById, id);
  return <Hydrate api={api} url="/graphql"><p id="server">{todo?.status}</p><LiveTodo id={id} name="live" /></Hydrate>;
}
`,
  // Preloaded and not awaited: <Hydrate> waits for it, the client component reads it.
  'preload/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../api';
import { todoById } from '../../../queries';
import { LiveTodo } from '../Live';

export const dynamic = 'force-dynamic';

export default function PreloadPage() {
  const api = getApi();
  void api.preload(todoById, 't2');
  return <Hydrate api={api} url="/graphql"><LiveTodo id="t2" name="live" /></Hydrate>;
}
`,
  // A fetch that fails (the GraphQL server answers an error), under loading.tsx and error.tsx.
  'failing/page.tsx': `import { getApi } from '../../../api';
import { todoById } from '../../../queries';

export const dynamic = 'force-dynamic';

export default async function FailingPage() {
  const todo = await getApi().fetch(todoById, 'boom');
  return <p id="never">{todo?.text}</p>;
}
`,
  'failing/loading.tsx': `export default function Loading() {
  return <p id="loading">Loading</p>;
}
`,
  'failing/error.tsx': `'use client';

export default function Failed({ reset }: { error: Error; reset: () => void }) {
  return <button id="failed" onClick={() => reset()}>Could not load</button>;
}
`,
  // A todo that does not exist: notFound().
  'missing/page.tsx': `import { notFound } from 'next/navigation';
import { getApi } from '../../../api';
import { todoById } from '../../../queries';

export const dynamic = 'force-dynamic';

export default async function MissingPage() {
  const todo = await getApi().fetch(todoById, 'nope');
  if (!todo) notFound();
  return <p>{todo.text}</p>;
}
`,
  // A route handler: a client per request, made where the request is handled.
  'json/route.ts': `import { connect } from '../../../graphql';
import { todoById } from '../../../queries';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const api = connect({ url: \`http://localhost:\${process.env.PORT ?? 3000}/graphql\`, preferGetMethod: false });
  const todo = await api.fetch(todoById, new URL(request.url).searchParams.get('id') ?? 't1');
  return Response.json({ text: todo?.text ?? null, author: todo?.author.name ?? null });
}
`,
  // The edge runtime.
  'edge/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../api';
import { todoById } from '../../../queries';
import { LiveTodo } from '../Live';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

export default async function EdgePage() {
  const api = getApi();
  const todo = await api.fetch(todoById, 't1');
  return <Hydrate api={api} url="/graphql"><p id="server">{todo?.status}</p><LiveTodo id="t1" name="live" /></Hydrate>;
}
`,
  // A server action that fails: the client component that called it carries on.
  'action/actions.ts': `'use server';
import { getApi } from '../../../api';

export async function toggleMissing() {
  await getApi().mutation.toggleTodo({ id: 'nope' });
}
`,
  'action/Failing.tsx': `'use client';
import { useState } from 'react';
import { useAction } from '../../../graphql';
import { toggleMissing } from './actions';

export function Failing() {
  const [failed, setFailed] = useState(false);
  const [run, running] = useAction(async () => {
    try {
      await toggleMissing();
    } catch {
      setFailed(true);
    }
  });
  return <button id="action" disabled={running} onClick={() => run()}>{failed ? 'failed' : 'ready'}</button>;
}
`,
  'action/page.tsx': `import { Failing } from './Failing';

export default function ActionPage() {
  return <Failing />;
}
`,
  // One client component twice on one user with two sizes: the second reads under keys of its own, passed across the boundary.
  'faces/Face.tsx': `'use client';
import type { User } from '../../../graphql';

export function Face({ user, size }: { user: User; size: number }) {
  return <img src={user.avatar({ size })} width={size} alt={user.name} />;
}
`,
  'faces/page.tsx': `import { getApi } from '../../../api';
import { defineQuery } from '../../../graphql';
import { Face } from './Face';

export const dynamic = 'force-dynamic';

const lead = defineQuery((query) => query.todo({ id: 't1' }));

export default async function FacesPage() {
  const todo = await getApi().fetch(lead);
  return todo && <p id="faces"><Face user={todo.author} size={24} /><Face user={todo.author} size={96} /></p>;
}
`,
  // A promise a server component starts and does not await; a client component waits with use().
  'streamed/Reader.tsx': `'use client';
import { use } from 'react';
import type { Todo } from '../../../graphql';

export function StreamedReader({ todo }: { todo: Promise<Todo | null> }) {
  const value = use(todo);
  return <p id="streamed">{value?.text} by {value?.author.name}</p>;
}
`,
  'streamed/page.tsx': `import { Suspense } from 'react';
import { getApi } from '../../../api';
import { todoById } from '../../../queries';
import { StreamedReader } from './Reader';

export const dynamic = 'force-dynamic';

export default function StreamedPage() {
  const todo = getApi().fetch(todoById, 't2');
  return <Suspense fallback={<p>Loading</p>}><StreamedReader todo={todo} /></Suspense>;
}
`,
  // One module (no 'use client') with a helper the server calls and a component only a client component renders: no TACTIQL1185.
  'mixed/Shared.tsx': `import { startQuery } from '../../../graphql';
import { allTodos } from '../../../queries';

export const label = () => 'Server label';

export function ClientPanel() {
  return <p id="panel">{startQuery(allTodos).length} todos</p>;
}
`,
  'mixed/Island.tsx': `'use client';
import { ClientPanel } from './Shared';

export function Island() {
  return <ClientPanel />;
}
`,
  'mixed/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../api';
import { Island } from './Island';
import { label } from './Shared';

export const dynamic = 'force-dynamic';

export default function MixedPage() {
  return <Hydrate api={getApi()} url="/graphql"><h1 id="label">{label()}</h1><Island /></Hydrate>;
}
`,
  // startQuery(todo) in a row: a server component's list, each row (a client component) asking for more of its todo.
  'again/queries.ts': `import { defineQuery } from '../../../graphql';

/** A few todos, for rows that each ask for more of theirs (startQuery(todo)). */
export const againTodos = defineQuery((query) => query.todos({ limit: 3 }));
`,
  'again/Row.tsx': `'use client';
import { startQuery, type Todo } from '../../../graphql';

/** A row handed a todo: it asks for more of it, by its key, in a request of its own (the comments: the example server can hold them). */
export function Row({ todo }: { todo: Todo }) {
  const more = startQuery(todo);
  return <li id={\`row-\${todo.id}\`}>{todo.text} by {more.author.name}: {more.comments({ first: 1 }).map((comment) => comment.body).join()}</li>;
}
`,
  'again/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../api';
import { Row } from './Row';
import { againTodos } from './queries';

export const dynamic = 'force-dynamic';

export default async function AgainPage() {
  const api = getApi();
  const todos = await api.fetch(againTodos);
  return (
    <Hydrate api={api} url="/graphql">
      <ul id="rows">{todos.map((todo) => <Row key={todo.id} todo={todo} />)}</ul>
    </Hydrate>
  );
}
`,
  'again/start/page.tsx': `import Link from 'next/link';

export default function AgainStart() {
  return <main><Link id="to-again" href="/e2e/again" prefetch={false}>rows</Link></main>;
}
`,
  // A keyed helper (a module without operations): next dev's test adds a route that hands it a key whose field takes arguments.
  'keyed/field.ts': `import type { User } from '../../../graphql';

/** One field of a user, by its name: a module without operations of its own, which its callers' keys decide. */
export function field<K extends keyof User>(user: User, key: K): User[K] {
  return user[key];
}
`,
  'keyed/queries.ts': `import { defineQuery } from '../../../graphql';

export const keyedLead = defineQuery((query) => query.todo({ id: 't1' }));
`,
  'keyed/page.tsx': `import { getApi } from '../../../api';
import { field } from './field';
import { keyedLead } from './queries';

export const dynamic = 'force-dynamic';

export default async function KeyedPage() {
  const todo = await getApi().fetch(keyedLead);
  return todo && <p id="keyed">{field(todo.author, 'name')}</p>;
}
`,
  // <Later> (a response in parts, @defer): the example server holds the comments on PATCH /graphql?hold.
  'later/queries.ts': `import { defineQuery } from '../../../graphql';

/** One todo; what the page and its components read of it, the comments in a part (<Later>). */
export const laterTodo = defineQuery((query, id: string) => query.todo({ id }));

/** The same for a client component's page: a definition of its own, so the operations differ. */
export const laterLive = defineQuery((query, id: string) => query.todo({ id }));

/** The todo with its comments, awaited inside <Suspense>: a page that streams without <Later>. */
export const slowTodo = defineQuery((query, id: string) => query.todo({ id }));

/** The todo of the page with server actions: its part reads the status an action changes. */
export const laterActed = defineQuery((query, id: string) => query.todo({ id }));
`,
  'later/Comments.tsx': `import type { Todo } from '../../../graphql';

/** The slow part: the todo's comments (the example server holds them on PATCH /graphql?hold). */
export function Comments({ todo, name }: { todo: Todo; name: string }) {
  return <ul id={name}>{todo.comments({ first: 5 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}
`,
  'later/server/page.tsx': `import { getApi } from '../../../../api';
import { Later } from '../../../../graphql';
import { Comments } from '../Comments';
import { laterTodo } from '../queries';

export const dynamic = 'force-dynamic';

export default async function LaterServerPage() {
  const todo = await getApi().fetch(laterTodo, 't1');
  if (!todo) return null;
  return (
    <main>
      <h1 id="title">{todo.text}</h1>
      <Later pending={<p id="pending">Loading comments…</p>} fallback={<p id="failed">Could not load the comments.</p>}>
        <Comments todo={todo} name="comments" />
      </Later>
    </main>
  );
}
`,
  'later/Live.tsx': `'use client';
import { Later, startQuery } from '../../../graphql';
import { Comments } from './Comments';
import { laterLive } from './queries';

/** A client component's query whose comments come in a part. */
export function Live({ id, name }: { id: string; name: string }) {
  const todo = startQuery(laterLive, id);
  if (!todo) return null;
  return (
    <section>
      <h1 id={\`\${name}-title\`}>{todo.text}</h1>
      <Later pending={<p id={\`\${name}-pending\`}>Loading comments…</p>} fallback={<p id={\`\${name}-failed\`}>Could not load the comments.</p>}>
        <Comments todo={todo} name={\`\${name}-comments\`} />
      </Later>
    </section>
  );
}
`,
  // The server preloads the client component's query: <Hydrate> sends its result, in the HTML and in a navigation's payload.
  'later/client/page.tsx': `import { Suspense } from 'react';
import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../../api';
import { Live } from '../Live';
import { laterLive } from '../queries';

export const dynamic = 'force-dynamic';

export default function LaterClientPage() {
  const api = getApi();
  void api.preload(laterLive, 't1');
  return (
    <main>
      <p id="shell">Shell</p>
      <Suspense fallback={<p id="client-loading">Loading</p>}>
        <Hydrate api={api} url="/graphql"><Live id="t1" name="client" /></Hydrate>
      </Suspense>
    </main>
  );
}
`,
  // Without a preload: the HTML pass asks for the client component, and the browser on a navigation.
  'later/browser/page.tsx': `import { Suspense } from 'react';
import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../../api';
import { Live } from '../Live';

export const dynamic = 'force-dynamic';

export default function LaterBrowserPage() {
  return (
    <main>
      <p id="shell">Shell</p>
      <Suspense fallback={<p id="browser-loading">Loading</p>}>
        <Hydrate api={getApi()} url="/graphql"><Live id="t1" name="browser" /></Hydrate>
      </Suspense>
    </main>
  );
}
`,
  // A page that streams today (<Suspense> around a held fetch): the harness of the streamed <Later> tests (streamedLoad).
  'later/suspended/page.tsx': `import { Suspense } from 'react';
import { getApi } from '../../../../api';
import { Comments } from '../Comments';
import { slowTodo } from '../queries';

export const dynamic = 'force-dynamic';

async function Slow() {
  const todo = await getApi().fetch(slowTodo, 't1');
  return todo && <Comments todo={todo} name="slow-comments" />;
}

export default function LaterSuspended() {
  return <main><p id="shell">Shell</p><Suspense fallback={<p id="slow-loading">Loading</p>}><Slow /></Suspense></main>;
}
`,
  // QA13: the reader of a streamed <Later> gone and back, and router.refresh(), before its part came.
  'later/Window.tsx': `'use client';
import { Suspense, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Live } from './Live';

/** The reader of the query, which a button takes away and puts back; another refreshes the route. */
export function Window() {
  const [shown, setShown] = useState(true);
  const router = useRouter();
  return (
    <>
      <button id="toggle" onClick={() => setShown(!shown)}>toggle</button>
      <button id="refresh" onClick={() => router.refresh()}>refresh</button>
      {shown ? <Suspense fallback={<p id="window-loading">Loading</p>}><Live id="t1" name="window" /></Suspense> : <p id="hidden">hidden</p>}
    </>
  );
}
`,
  'later/window-client/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../../api';
import { Window } from '../Window';
import { laterLive } from '../queries';

export const dynamic = 'force-dynamic';

export default function LaterWindowClientPage() {
  const api = getApi();
  void api.preload(laterLive, 't1');
  return <main><p id="shell">Shell</p><Hydrate api={api} url="/graphql"><Window /></Hydrate></main>;
}
`,
  'later/window-browser/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../../api';
import { Window } from '../Window';

export const dynamic = 'force-dynamic';

export default function LaterWindowBrowserPage() {
  return <main><p id="shell">Shell</p><Hydrate api={getApi()} url="/graphql"><Window /></Hydrate></main>;
}
`,
  // The start of the <Later> pages' navigations: links without a prefetch, and full prefetches on click.
  // A server component that throws once the first part was sent; redirect() and notFound(); the edge runtime.
  'later/throws/page.tsx': `import { Suspense } from 'react';
import { getApi } from '../../../../api';
import { Later } from '../../../../graphql';
import { Comments } from '../Comments';
import { laterTodo, slowTodo } from '../queries';

export const dynamic = 'force-dynamic';

/** Throws once the comments came (the example server holds them): after the page's first part was sent. */
async function Throws() {
  const todo = await getApi().fetch(slowTodo, 't1');
  if (todo) throw new Error(\`\${todo.text}: the page broke after its first part\`);
  return null;
}

export default async function LaterThrowsPage() {
  const todo = await getApi().fetch(laterTodo, 't1');
  if (!todo) return null;
  return (
    <main>
      <h1 id="throws-title">{todo.text}</h1>
      <Later pending={<p id="throws-pending">Loading comments…</p>} fallback={<p id="throws-failed">Could not load the comments.</p>}>
        <Comments todo={todo} name="throws-comments" />
      </Later>
      <Suspense fallback={<p id="throws-loading">Loading</p>}><Throws /></Suspense>
    </main>
  );
}
`,
  'later/throws/error.tsx': `'use client';

export default function Broke() {
  return <p id="throws-error">The page broke</p>;
}
`,
  'later/gone/page.tsx': `import { notFound, redirect } from 'next/navigation';
import { getApi } from '../../../../api';
import { Later } from '../../../../graphql';
import { Comments } from '../Comments';
import { laterTodo } from '../queries';

export const dynamic = 'force-dynamic';

/** Leaves (redirect() or notFound(), from ?how) before its query or once its first part came (?when). */
export default async function LaterGonePage({ searchParams }: { searchParams: Promise<{ how?: string; when?: string }> }) {
  const { how, when } = await searchParams;
  const leave = () => (how === 'redirect' ? redirect('/e2e/later/start') : notFound());
  if (when === 'before') leave();
  const todo = await getApi().fetch(laterTodo, 't1');
  if (when === 'after') leave();
  if (!todo) return null;
  return (
    <main>
      <h1 id="gone-title">{todo.text}</h1>
      <Later pending={<p id="gone-pending">Loading comments…</p>} fallback={<p id="gone-failed">Could not load the comments.</p>}>
        <Comments todo={todo} name="gone-comments" />
      </Later>
    </main>
  );
}
`,
  'later/after/page.tsx': `import { after } from 'next/server';
import { getApi } from '../../../../api';
import { todoById } from '../../../../queries';

export const dynamic = 'force-dynamic';

/** In after(), once the response ended: reads the todo, then toggles it, which only the query's complete answer allows. */
async function toggleRead() {
  const todo = await getApi().fetch(todoById, 't2');
  if (todo) await getApi().mutation.toggleTodo({ id: todo.id });
}

export default function LaterAfterPage() {
  after(toggleRead);
  return <h1 id="after-title">after</h1>;
}
`,
  'later/edge/page.tsx': `import { getApi } from '../../../../api';
import { Later } from '../../../../graphql';
import { Comments } from '../Comments';
import { laterTodo } from '../queries';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

/** The server component's <Later> page on the edge runtime. */
export default async function LaterEdgePage() {
  const todo = await getApi().fetch(laterTodo, 't1');
  if (!todo) return null;
  return (
    <main>
      <h1 id="edge-title">{todo.text}</h1>
      <Later pending={<p id="edge-pending">Loading comments…</p>} fallback={<p id="edge-failed">Could not load the comments.</p>}>
        <Comments todo={todo} name="edge-comments" />
      </Later>
    </main>
  );
}
`,
  'later/start/page.tsx': `import Link from 'next/link';
import { Prefetch } from '../Prefetch';

export default function LaterStart() {
  return (
    <main>
      <Link id="to-later-server" href="/e2e/later/server" prefetch={false}>server</Link>
      <Link id="to-later-client" href="/e2e/later/client" prefetch={false}>client</Link>
      <Link id="to-later-browser" href="/e2e/later/browser" prefetch={false}>browser</Link>
      <Link id="to-later-loading" href="/e2e/later/loading" prefetch={false}>loading</Link>
      <Link id="to-later-action" href="/e2e/later/action" prefetch={false}>action</Link>
      <Link id="to-later-edge" href="/e2e/later/edge" prefetch={false}>edge</Link>
      <Prefetch id="prefetch-later-server" href="/e2e/later/server" />
      <Prefetch id="prefetch-later-client" href="/e2e/later/client" />
    </main>
  );
}
`,
  'later/Prefetch.tsx': `'use client';
import { useRouter } from 'next/navigation';

/** A full prefetch of a route on click (what <Link prefetch> does once the link is in view). */
export function Prefetch({ id, href }: { id: string; href: string }) {
  const router = useRouter();
  return <button id={id} onClick={() => router.prefetch(href, { kind: 'full' })}>Prefetch</button>;
}
`,
  'later/loading/loading.tsx': `export default function Loading() {
  return <p id="route-loading">Loading the route</p>;
}
`,
  'later/loading/page.tsx': `import { getApi } from '../../../../api';
import { Later } from '../../../../graphql';
import { Comments } from '../Comments';
import { laterTodo } from '../queries';

export const dynamic = 'force-dynamic';

/** A <Later> under the route's loading.tsx. */
export default async function LaterLoadingPage() {
  const todo = await getApi().fetch(laterTodo, 't1');
  if (!todo) return null;
  return (
    <main>
      <h1 id="loading-title">{todo.text}</h1>
      <Later pending={<p id="loading-pending">Loading comments…</p>} fallback={<p id="loading-failed">Could not load the comments.</p>}>
        <Comments todo={todo} name="loading-comments" />
      </Later>
    </main>
  );
}
`,
  'later/action/actions.ts': `'use server';
import { revalidatePath, revalidateTag, updateTag } from 'next/cache';
import { getApi } from '../../../../api';

/** The page renders again; nothing it reads changed. */
export async function refreshLater() {
  revalidatePath('/e2e/later/action');
}

/** What the page's part reads changes (the todo's status), then the page renders again. */
export async function toggleLater() {
  await getApi().mutation.toggleTodo({ id: 't1' });
  revalidatePath('/e2e/later/action');
}

/** A tag revalidated instead of the path: stale while it revalidates (a profile), which Next.js renders nothing again for. */
export async function retagLater() {
  revalidateTag('later-action', 'max');
}

/** A tag expired at once (an action's read-your-writes): the page renders again. */
export async function updateLater() {
  updateTag('later-action');
}
`,
  'later/action/Act.tsx': `'use client';
import { useState, useTransition } from 'react';
import { refreshLater, retagLater, toggleLater, updateLater } from './actions';

export function Act() {
  const [acting, start] = useTransition();
  // How many of the tag actions answered: one Next.js renders nothing again for shows no other change.
  const [tagged, setTagged] = useState(0);
  const tag = (action: () => Promise<void>) => start(async () => {
    await action();
    setTagged((count) => count + 1);
  });
  return (
    <p>
      <button id="refresh-action" onClick={() => start(() => refreshLater())}>Refresh</button>
      <button id="toggle-action" onClick={() => start(() => toggleLater())}>Toggle</button>
      <button id="retag-action" onClick={() => tag(retagLater)}>Revalidate the tag</button>
      <button id="update-action" onClick={() => tag(updateLater)}>Update the tag</button>
      <span id="tagged">{tagged}</span>
      <span id="acting">{acting ? 'acting' : 'idle'}</span>
    </p>
  );
}
`,
  'later/action/Acted.tsx': `import type { Todo } from '../../../../graphql';
import { Comments } from '../Comments';
import { toggleLater } from './actions';

/** The part: the todo's status (which an action changes), its comments, and a form whose action changes the status. */
export function Acted({ todo }: { todo: Todo }) {
  return (
    <>
      <p id="action-status">{todo.status}</p>
      <Comments todo={todo} name="action-comments" />
      <form action={toggleLater}><button id="part-toggle" type="submit">Toggle from the part</button></form>
    </>
  );
}
`,
  'later/action/page.tsx': `import { getApi } from '../../../../api';
import { Later } from '../../../../graphql';
import { laterActed } from '../queries';
import { Act } from './Act';
import { Acted } from './Acted';

export const dynamic = 'force-dynamic';

/** A <Later> whose part reads the todo's status, which a server action of the page changes. */
export default async function LaterActionPage() {
  const todo = await getApi().fetch(laterActed, 't1');
  if (!todo) return null;
  return (
    <main>
      <h1 id="action-title">{todo.text}</h1>
      <Act />
      <Later pending={<p id="action-pending">Loading comments…</p>} fallback={<p id="action-failed">Could not load the comments.</p>}>
        <Acted todo={todo} />
      </Later>
    </main>
  );
}
`,
  'later-cached/page.cc.tsx': `import { Suspense } from 'react';
import { cacheLife } from 'next/cache';
import { connection } from 'next/server';
import { getApi } from '../../../api';
import { Later } from '../../../graphql';
import { Comments } from '../later/Comments';
import { laterTodo } from '../later/queries';

async function Cached({ id }: { id: string }) {
  'use cache';
  cacheLife('hours');
  const todo = await getApi().fetch(laterTodo, id);
  if (!todo) return null;
  return (
    <>
      <h1 id="title">{todo.text}</h1>
      <Later pending={<p id="pending">Loading comments…</p>} fallback={<p id="failed">Could not load the comments.</p>}>
        <Comments todo={todo} name="comments" />
      </Later>
    </>
  );
}

/** After connection(): the cache fills at a request, not at the build (no GraphQL server listens then). */
async function Dynamic() {
  await connection();
  return <Cached id="t1" />;
}

export default function LaterCached() {
  return <main><Suspense fallback={<p id="hole">Loading</p>}><Dynamic /></Suspense></main>;
}
`,
  // <Later> under a shared 'use cache' that fills at the build (a prerender): no GraphQL server
  // listens then, so the api answers in the process, in parts as the example's server does. A
  // build with TACTIQL_E2E_LATER_PART_FAILS=1 has the comments fail (the part's field errors).
  'later-built/page.cc.tsx': `import { cacheLife } from 'next/cache';
import { connect, Later } from '../../../graphql';
import { execute, respond } from '../../../server/todos';
import { Comments } from '../later/Comments';
import { laterTodo } from '../later/queries';

const builtApi = connect({
  url: 'http://in-process.invalid/graphql',
  preferGetMethod: false,
  fetch: async (_url, init) =>
    respond(await execute(JSON.parse(String(init?.body)), process.env.TACTIQL_E2E_LATER_PART_FAILS === '1' ? 'Bearer comments-down' : \`Bearer \${process.env.API_TOKEN ?? 'server-token'}\`)),
  shared: true,
});

async function Cached({ id }: { id: string }) {
  'use cache';
  cacheLife('hours');
  const todo = await builtApi.fetch(laterTodo, id);
  if (!todo) return null;
  return (
    <>
      <h1 id="title">{todo.text}</h1>
      <Later pending={<p id="pending">Loading comments…</p>} fallback={<p id="failed">Could not load the comments.</p>}>
        <Comments todo={todo} name="comments" />
      </Later>
    </>
  );
}

export default function LaterBuilt() {
  return <main><Cached id="t4" /></main>;
}
`,
  // The same at a request (after connection()), on the example's server, whose comments a test
  // fails (PATCH /graphql?fail); an error boundary of the app's own.
  'later-cached-fails/page.cc.tsx': `import { Suspense } from 'react';
import { cacheLife } from 'next/cache';
import { connection } from 'next/server';
import { getApi } from '../../../api';
import { Later } from '../../../graphql';
import { Comments } from '../later/Comments';
import { laterTodo } from '../later/queries';

async function Cached({ id }: { id: string }) {
  'use cache';
  cacheLife('hours');
  const todo = await getApi().fetch(laterTodo, id);
  if (!todo) return null;
  return (
    <>
      <h1 id="title">{todo.text}</h1>
      <Later pending={<p id="pending">Loading comments…</p>} fallback={<p id="failed">Could not load the comments.</p>}>
        <Comments todo={todo} name="comments" />
      </Later>
    </>
  );
}

async function Dynamic() {
  await connection();
  return <Cached id="t3" />;
}

export default function LaterCachedFails() {
  return <main><Suspense fallback={<p id="hole">Loading</p>}><Dynamic /></Suspense></main>;
}
`,
  'later-cached-fails/error.cc.tsx': `'use client';

export default function LaterCachedFailsError({ reset }: { error: Error; reset: () => void }) {
  return <p id="cached-error">Something went wrong. <button id="cached-retry" onClick={reset}>Try again</button></p>;
}
`,
  'later-private/page.cc.tsx': `import { Suspense } from 'react';
import { cacheLife } from 'next/cache';
import { getApi } from '../../../api';
import { Later } from '../../../graphql';
import { Comments } from '../later/Comments';
import { laterTodo } from '../later/queries';

export const prefetch = 'partial';

async function Private() {
  'use cache: private';
  cacheLife({ stale: 60 });
  const todo = await getApi().fetch(laterTodo, 't1');
  if (!todo) return null;
  return (
    <>
      <h1 id="title">{todo.text}</h1>
      <Later pending={<p id="pending">Loading comments…</p>} fallback={<p id="failed">Could not load the comments.</p>}>
        <Comments todo={todo} name="comments" />
      </Later>
    </>
  );
}

export default function LaterPrivate() {
  return <main><Suspense fallback={<p id="hole">Loading</p>}><Private /></Suspense></main>;
}
`,
};
/**
 * The routes of the Cache Components builds besides the fixtures' (\`*.cc.tsx\`, see \`env\`):
 * the app's layout and API, re-exported. The rest of the app has route segment config
 * (\`dynamic\`, \`revalidate\`, \`runtime\`) that Cache Components refuse.
 */
const CACHE_COMPONENTS_ROUTES: Record<string, string> = {
  'src/app/layout.cc.tsx': "export { default, metadata } from './layout';\n",
  'src/app/graphql/route.cc.ts': "export { DELETE, GET, PATCH, POST } from './route';\n",
};

for (const path of [FIXTURES_DIR, ...Object.keys(CACHE_COMPONENTS_ROUTES)]) if (!GENERATED.includes(path)) throw new Error(`${path} is not in GENERATED`);

function writeFixtures(): void {
  for (const [file, text] of Object.entries(FIXTURES)) {
    mkdirSync(dirname(join(root, FIXTURES_DIR, file)), { recursive: true });
    writeFileSync(join(root, FIXTURES_DIR, file), text);
  }
  for (const [file, text] of Object.entries(CACHE_COMPONENTS_ROUTES)) writeFileSync(join(root, file), text);
}
// Before the first test (not as the file loads): a run whose -t matches nothing writes none.
beforeAll(writeFixtures);

/** GraphQL requests the browser (happy-dom) sent, by operation name. */
// happy-dom (20.14.6) drops the entries after the current one on replaceState, as on pushState;
// a browser keeps them. Next replaces the entry it restored on popstate, so a tab had nothing to go
// forward to after history.back(). Replaced in place, as a browser does.
HistoryItemList.prototype.replace = function (this: HistoryItemList, item: HistoryItemList['currentItem']) {
  const index = this.items.indexOf(this.currentItem);
  if (index === -1) throw new Error('Current history item not found');
  this.currentItem = item;
  this.items[index] = item;
};

const browserRequests: string[] = [];
/** The documents a tab is given instead of asking for them, by URL, once (see streamedLoad). */
const documents = new Map<string, string>();

function newBrowser(): Browser {
  return new Browser({
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
      fetch: {
        interceptor: {
          async beforeAsyncRequest({ request, window }) {
            // happy-dom (20.14.6) gives the tab Node's stream.Transform as TransformStream: a
            // response in parts (@defer), which the runtime reads through a TransformStream,
            // gets the web one, as a browser has it.
            if ((window.TransformStream as unknown) !== TransformStream) Object.assign(window, { TransformStream });
            // A document streamedLoad has the first of: what the server sent so far.
            const document = request.method === 'GET' ? documents.get(request.url) : undefined;
            if (document !== undefined) {
              documents.delete(request.url);
              return new window.Response(document, { headers: { 'content-type': 'text/html; charset=utf-8' } });
            }
            if (new URL(request.url).pathname !== '/graphql' || request.method !== 'POST') return;
            try {
              const body = (await request.clone().json()) as unknown as { operationName?: string; documentId?: string; query?: string };
              // A request by id alone names its operation through the manifest.
              const named = body.operationName ?? /^(?:query|mutation) (\w+)/.exec(body.query ?? manifestOf()[body.documentId ?? ''] ?? '')?.[1];
              browserRequests.push(named ?? JSON.stringify(body));
            } catch {}
          },
        },
      },
    },
  });
}

/** The operations of a page load: what server components asked (with the server's credentials), the server's HTML pass, the browser. */
interface Requests {
  server: string[];
  html: string[];
  browser: string[];
}

/** The persisted documents of the last build, by id. */
function manifestOf(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(join(root, 'persisted-operations.json'), 'utf8'));
  } catch {
    return {};
  }
}

async function requestsOf(server: Server): Promise<Requests> {
  const entries = await log(server);
  const browser = [...browserRequests];
  // The browser's requests reach the same log, without credentials: the rest is the HTML pass.
  const html = entries.filter((entry) => !entry.credentials).map((entry) => entry.operation);
  for (const operation of browser) html.splice(html.indexOf(operation), 1);
  return { server: entries.filter((entry) => entry.credentials).map((entry) => entry.operation), html, browser };
}

/** Loads a page in the browser, waits until it hydrated and anything it would ask for after, and returns what it asked for. */
async function load(server: Server, browser: Browser, path: string, ready: (page: BrowserPage) => boolean): Promise<{ page: BrowserPage; requests: Requests }> {
  await clear(server);
  browserRequests.length = 0;
  const page = await open(browser, server.url + path, ready);
  await new Promise((resolve) => setTimeout(resolve, 500));
  return { page, requests: await requestsOf(server) };
}

async function toggle(server: Server, id: string): Promise<void> {
  await fetch(`${server.url}/graphql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: `mutation e2e_toggle { toggleTodo(id: "${id}") { id status } }` }),
  });
}

/**
 * A port the system has free now (an ephemeral one, as \`listen(0)\` picks): not a fixed range,
 * which the e2e runs of other checkouts on the same machine use too. Taken between the check
 * and the server's start, \`serve\` starts again on another.
 */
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

/** A build directory named .next-e2e-cc-* is one of Cache Components, whose routes are the `*.cc.tsx` files (`next.config.ts`). */
/**
 * `TACTIQL_E2E`: the example's next.config.ts keeps the operations snapshot as it is (the
 * fixtures' operations must not reach it); `plain`, a server of the example as a developer runs it.
 */
function env(distDir: string, { plain = false, env: extra = {} }: { plain?: boolean; env?: Record<string, string> } = {}): NodeJS.ProcessEnv {
  const { NODE_ENV: _, TACTIQL_E2E: __, TACTIQL_NEXT_LOADER_TRACE: ___, ...rest } = process.env;
  const cacheComponents = distDir.startsWith('.next-e2e-cc-') ? { TACTIQL_E2E_CACHE_COMPONENTS: '1' } : {};
  // TACTIQL_E2E makes next dev's compiles poll (next.config.ts); WATCHPACK_POLLING its route
  // watcher, which takes no options from the config: on macOS's file events a route added while
  // it ran answered 404 for 30 s with other processes writing many files.
  const polling = plain ? {} : { TACTIQL_E2E: '1', WATCHPACK_POLLING: '500' };
  return { ...rest, ...cacheComponents, ...polling, ...extra, NEXT_DIST_DIR: distDir, NEXT_TELEMETRY_DISABLED: '1' } as unknown as NodeJS.ProcessEnv;
}

/** Runs `next build`, returning its output; rejects with the output when it fails. */
function build(bundler: Bundler, distDir: string, extra: Record<string, string> = {}): Promise<string> {
  const started = Date.now();
  // Next keeps `unstable_cache` and fetch entries in the build directory across builds: an
  // entry an earlier run stored would answer this one (a year's revalidate by default).
  rmSync(join(root, distDir, 'cache', 'fetch-cache'), { recursive: true, force: true });
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [nextBin, 'build', ...(bundler === 'webpack' ? ['--webpack'] : [])], { cwd: root, env: env(distDir, { env: extra }) });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('close', (code) => {
      timings.push(`${testName()}next build (${bundler}, ${distDir}): ${Date.now() - started}ms`);
      code === 0 ? resolve(output) : reject(new Error(`next build exited with ${code}:\n${output}`));
    });
  });
}

interface Server {
  url: string;
  manifest: string;
  output(): string;
  stop(): Promise<void>;
}

const running = new Set<Server>();
/** The `next dev` servers among them: one per test. */
const runningDev = new Set<Server>();

/** What `GET /graphql?state` says of the example server: the comments held or failing, and the todos. */
interface ServerState {
  held: boolean;
  failing: boolean;
  todos: string[];
  /** Answers in parts still open: neither ended nor cancelled by the caller. */
  open: number;
}

async function stateOf(server: Server): Promise<ServerState> {
  return (await fetch(`${server.url}/graphql?state`)).json();
}

/** Toggles each todo whose status differs from `before` back. */
async function toggleBack(server: Server, before: ServerState): Promise<void> {
  const status = (todos: string[]) => new Map(todos.map((todo) => [todo.split(' ')[0]!, todo.split(' ')[1]]));
  const was = status(before.todos);
  for (const [id, now] of status((await stateOf(server)).todos)) {
    if (!was.has(id) || was.get(id) === now) continue;
    await fetch(`${server.url}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: `mutation e2e_toggleBack { toggleTodo(id: "${id}") { id } }` }),
    });
  }
}

/**
 * Starts `next start` or `next dev` on a free port; stops only that process. Webpack's `next
 * dev` can miss a route directory created in the first seconds after it says it is ready (404
 * until a restart, with or without tactiql; more often on a loaded machine): a test writes the
 * routes it requests first before it starts the server, and changes them after.
 */
/**
 * A dev server's persistent cache (Turbopack's `<distDir>/dev/cache`), dropped when next.config.ts
 * or the built @tactiql/next changed since it was made, so that each test starts from what it
 * means to test. Turbopack runs cached loader tasks again with the options they were cached with
 * (e2e/upstream/turbopack-stale-loader-options); the loader no longer runs with those (see
 * `optionsVariable` in @tactiql/next), which the test of a change of withTactiql's options checks
 * over one cache (`keepCache`).
 */
function freshCacheOf(distDir: string): void {
  const hash = createHash('sha256');
  for (const file of [join(root, 'next.config.ts'), ...['index.js', 'loader.js', 'session-host.js'].map((name) => join(root, '..', '..', 'packages', 'next', 'dist', name))]) hash.update(readFileSync(file));
  const stamp = hash.digest('hex');
  // In the cache directory: next dev empties the rest of <distDir>/dev as it starts.
  const cache = join(root, distDir, 'dev', 'cache');
  const file = join(cache, 'tactiql-e2e-stamp');
  if (existsSync(file) && readFileSync(file, 'utf8') === stamp) return;
  rmSync(cache, { recursive: true, force: true });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, stamp);
}

async function serve(command: 'start' | 'dev', bundler: Bundler, distDir: string, options: { plain?: boolean; keepCache?: boolean; env?: Record<string, string>; shared?: boolean } = {}, attempt = 1): Promise<Server> {
  const port = await freePort();
  const started = Date.now();
  const args = [nextBin, command, '-p', String(port), ...(command === 'dev' && bundler === 'webpack' ? ['--webpack'] : [])];
  if (command === 'dev') {
    if (!options.keepCache) freshCacheOf(distDir);
  }
  const child: ChildProcess = spawn(process.execPath, args, { cwd: root, env: env(distDir, options) });
  // In the journal while it runs: a run killed before it stops this server stops it next time.
  mkdirSync(pidsDir, { recursive: true });
  const pidFile = join(pidsDir, String(child.pid));
  writeFileSync(pidFile, '');
  let output = '';
  child.stdout!.on('data', (chunk) => (output += chunk));
  child.stderr!.on('data', (chunk) => (output += chunk));
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  // What of the output journal has said: what came after it is said when the server stops.
  let said = 0;
  const server: Server = {
    url: `http://localhost:${port}`,
    manifest: join(root, distDir, 'tactiql', 'persisted-operations.json'),
    output: () => output,
    async stop() {
      if (running.has(server)) for (const line of nextSaid(output.slice(said))) timings.push(`${testName()}next ${command} (${bundler}) said: ${line}`);
      running.delete(server);
      runningDev.delete(server);
      // The whole tree: a webpack dev server's child outlived `next` for seconds, compiling
      // what the next test wrote (as a developer's server would, snapshot and all).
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
  running.add(server);
  // A group's shared server outlives each test: its describe stops it.
  if (command === 'dev' && !options.shared) runningDev.add(server);
  // Ready when this child answers: a server of another process on the same port is not it.
  // Not within a fixed time, which a loaded machine exceeds (webpack's next dev at load 20):
  // first Next.js's own line that it listens, then a first answer of /graphql, which compiles
  // that route first and may take as long as the server keeps making progress (its output).
  await until(() => child.exitCode !== null || /Ready in/.test(output), 120_000, () => `next ${command} printed no "Ready in":\n${output}`);
  const readyStatus = options.plain ? 405 : 200;
  await untilProgress(async () => child.exitCode !== null || (await fetch(`${server.url}/graphql`)).status === readyStatus, () => output, { quiet: 60_000, cap: 180_000 - (Date.now() - started) });
  if (child.exitCode !== null) {
    await server.stop();
    // Another process took the port between the check and the start: once more, on another.
    if (/EADDRINUSE/.test(output) && attempt < 3) return serve(command, bundler, distDir, options, attempt + 1);
    throw new Error(`next ${command} exited with ${child.exitCode}:\n${output}`);
  }
  timings.push(`${testName()}next ${command} (${bundler}) ready: ${Date.now() - started}ms`);
  for (const line of nextSaid(output)) timings.push(`${testName()}next ${command} (${bundler}) said: ${line}`);
  said = output.length;
  return server;
}

/** Next.js's own lines of how long it took: its start (Ready in) and its compiles. */
function nextSaid(output: string): string[] {
  return output
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /Ready in|Compiled|compile:/.test(line) && /\d(\.\d+)?m?s\b/.test(line));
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

/**
 * `until`, with a deadline that runs from the last change of `output` (`quiet`) rather than
 * from the start, within `cap`.
 */
async function untilProgress(check: () => Promise<boolean> | boolean, output: () => string, { quiet, cap }: { quiet: number; cap: number }): Promise<void> {
  const end = Date.now() + cap;
  let seen = output().length;
  let deadline = Date.now() + quiet;
  for (;;) {
    try {
      if (await check()) return;
    } catch {}
    if (output().length !== seen) {
      seen = output().length;
      deadline = Date.now() + quiet;
    }
    if (Date.now() > Math.min(deadline, end)) throw new Error(`Timed out (${Date.now() > end ? `${cap}ms in all` : `${quiet}ms without output`}). ${output()}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** What `wroteAfterScheduling` waits for, in words: which processes still owe a write of the snapshot, if any. */
function writesOwed(lines: Traced[]): string {
  const owed = new Map<number, boolean>();
  for (const line of lines) {
    if (isCall(line)) {
      if (line.scheduled) owed.set(line.pid, true);
    } else if (owed.has(line.pid)) owed.set(line.pid, false);
  }
  if (!owed.size) return 'no call scheduled a write of the snapshot yet';
  const open = [...owed].filter(([, open]) => open).map(([pid]) => pid);
  return open.length ? `a write of the snapshot owed by process ${open.join(', ')}` : 'the snapshot written';
}

/** The lines of a `TACTIQL_NEXT_LOADER_TRACE` file (see @tactiql/next's loader). */
function traced(file: string): Traced[] {
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Traced) : [];
}

async function log(server: Server): Promise<Logged[]> {
  return (await fetch(`${server.url}/graphql`)).json();
}

async function clear(server: Server): Promise<void> {
  await fetch(`${server.url}/graphql`, { method: 'DELETE' });
}

const names = (entries: Logged[]) => entries.map((entry) => entry.operation);
/** What the log says of each operation, without the text or id it came with. */
const calls = (entries: Logged[]) => entries.map(({ operation, variables, persisted }) => ({ operation, variables, persisted }));

/**
 * Requests a page of a dev server, which compiles it first: done once it answered, an error once
 * the server has printed nothing for a minute while it has not (a compile that stalled).
 */
async function compiled(server: Server, path: string): Promise<void> {
  let done = false;
  let failed: unknown;
  void fetch(server.url + path)
    .then((response) => response.text())
    .then(
      () => (done = true),
      (error: unknown) => ((failed = error), (done = true)),
    );
  await untilProgress(() => done, server.output, { quiet: 60_000, cap: 600_000 });
  if (failed) throw failed;
}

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
/** The text a visitor sees: the body's, without the scripts' (inline data a framework streams is not on screen). */
const visibleText = (page: BrowserPage) => {
  const body = page.mainFrame.document.body.cloneNode(true) as unknown as { querySelectorAll(selector: string): { remove(): void }[]; textContent: string | null };
  for (const element of body.querySelectorAll('script, style, template')) element.remove();
  return body.textContent ?? '';
};
const click = (page: BrowserPage, selector: string) => ($(page, selector) as unknown as { click(): void }).click();

/** Edits a module of the example for one test; `restore()` puts it back. */
function edit(file: string, from: string, to: string): { restore(): void } {
  const path = join(root, file);
  const before = readFileSync(path, 'utf8');
  if (!before.includes(from)) throw new Error(`${file} lacks ${from}`);
  journal(file);
  writeFileSync(path, before.replace(from, to));
  return { restore: () => unjournal(file) };
}

/** Author.tsx, a client component given a snapshot by a server component, reads one more field. */
const AUTHOR = 'src/app/todos/[id]/Author.tsx';
const BIGGER = ['by {todo.author.name}', 'by {todo.author.name} <img id="big" src={todo.author.avatar({ size: 64 })} alt="" />'] as const;

type Bundler = 'turbopack' | 'webpack';

/**
 * A route added while the server runs (or between two builds): a server component fetches
 * an existing definition and a new client component reads one more field of its data.
 */
const ADDED = 'src/app/added';
function addRoute(): { remove(): void } {
  mkdirSync(join(root, ADDED), { recursive: true });
  writeFileSync(
    join(root, ADDED, 'Reader.tsx'),
    `'use client';
import type { Todo } from '../../graphql';

export function Reader({ todo }: { todo: Todo }) {
  return <p id="added">{todo.author.avatar({ size: 48 })}</p>;
}
`,
  );
  writeFileSync(
    join(root, ADDED, 'page.tsx'),
    `import { getApi } from '../../api';
import { todoById } from '../../queries';
import { Reader } from './Reader';

export const dynamic = 'force-dynamic';

export default async function Added() {
  const todo = await getApi().fetch(todoById, 't1');
  return todo ? <Reader todo={todo} /> : null;
}
`,
  );
  return { remove: () => rmSync(join(root, ADDED), { recursive: true, force: true }) };
}
const AVATAR_48 = 'avatar(size: 48)';

/**
 * Routes whose client components read a field through code the compiler cannot follow (a
 * JavaScript module outside the TypeScript project): the development check must name it,
 * however the data reached the component.
 */
/** A module with a hook that only a client component imports; then a server component imports it too. */
const ISLAND = 'src/app/island';
function addIsland(): { serverImports(): void; remove(): void } {
  const dir = join(root, ISLAND);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'Island.tsx'),
    `import { startQuery } from '../../graphql';
import { allTodos } from '../../queries';

export function Island() {
  return <p id="island">{startQuery(allTodos).length}</p>;
}
`,
  );
  writeFileSync(join(dir, 'Client.tsx'), `'use client';\nimport { Island } from './Island';\n\nexport function Client() {\n  return <Island />;\n}\n`);
  const page = (direct: boolean) =>
    `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../api';
import { QueryBoundary } from '../../graphql';
${direct ? "import { Island } from './Island';" : "import { Client } from './Client';"}

export const dynamic = 'force-dynamic';

export default function IslandPage() {
  return <Hydrate api={getApi()} url="/graphql"><QueryBoundary fallback={<p>Failed</p>}>${direct ? '<Island />' : '<Client />'}</QueryBoundary></Hydrate>;
}
`;
  writeFileSync(join(dir, 'page.tsx'), page(false));
  return {
    serverImports: () => writeFileSync(join(dir, 'page.tsx'), page(true)),
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/**
 * A module with a hook that a page hands to a shell, a server component that does not import it:
 * one edit makes the shell render it and another re-exports it from a new route.
 */
const SHELLED = 'src/app/shelled';
function addShelled(): { render(on: boolean): void; reexport(): void; remove(): void } {
  const dir = join(root, SHELLED);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'Island.tsx'),
    `import { startQuery } from '../../graphql';
import { allTodos } from '../../queries';

export function Island() {
  return <p id="island">{startQuery(allTodos).length}</p>;
}
`,
  );
  const shell = (on: boolean) => `import type { ComponentType } from 'react';

export function Shell({ Body }: { Body: ComponentType }) {
  return <div id="shell">${on ? '<Body />' : 'empty'}</div>;
}
`;
  writeFileSync(join(dir, 'Shell.tsx'), shell(false));
  writeFileSync(
    join(dir, 'page.tsx'),
    `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../api';
import { Island } from './Island';
import { Shell } from './Shell';

export const dynamic = 'force-dynamic';

export default function ShelledPage() {
  return <Hydrate api={getApi()} url="/graphql"><Shell Body={Island} /></Hydrate>;
}
`,
  );
  return {
    render: (on) => writeFileSync(join(dir, 'Shell.tsx'), shell(on)),
    reexport: () => {
      mkdirSync(join(dir, 'again'), { recursive: true });
      writeFileSync(join(dir, 'again', 'page.tsx'), "export { Island as default } from '../Island';\n");
    },
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const UNCHECKED = 'src/app/unchecked';
for (const path of [ADDED, ISLAND, UNCHECKED]) if (!GENERATED.includes(path)) throw new Error(`${path} is not in GENERATED`);
const UNCHECKED_WAYS = ['props', 'list', 'context', 'promise'] as const;
function addUnchecked(): { remove(): void } {
  const dir = join(root, UNCHECKED);
  mkdirSync(dir, { recursive: true });
  // Types that say less than the code reads: the compiler selects text by the declaration's
  // shape, and the JavaScript reads a field the document lacks, which only the guard can catch.
  writeFileSync(join(dir, 'secret.js'), 'export const secret = (value) => value.secret;\n');
  writeFileSync(join(dir, 'secret.d.ts'), 'export declare function secret(value: { text: string }): string;\n');
  // A parameter typed object says it may read anything: refused when it compiles (TACTIQL1352).
  writeFileSync(join(dir, 'opaque.js'), 'export const opaque = (value) => value.secret;\n');
  writeFileSync(join(dir, 'opaque.d.ts'), 'export declare function opaque(value: object): string;\n');
  writeFileSync(
    join(dir, 'Refused.tsx'),
    `'use client';
import type { Todo } from '../../graphql';
import { opaque } from './opaque.js';

export function Refused({ todo }: { todo: Todo }) {
  return <p>{todo.text}{opaque(todo)}</p>;
}
`,
  );
  mkdirSync(join(dir, 'refused'), { recursive: true });
  writeFileSync(
    join(dir, 'refused', 'page.tsx'),
    `import { getApi } from '../../../api';
import { todoById } from '../../../queries';
import { Refused } from '../Refused';

export const dynamic = 'force-dynamic';

export default async function RefusedPage() {
  const todo = await getApi().fetch(todoById, 't1');
  return todo && <Refused todo={todo} />;
}
`,
  );
  writeFileSync(
    join(dir, 'Readers.tsx'),
    `'use client';
import { createContext, use, useContext } from 'react';
import type { Todo } from '../../graphql';
import { secret } from './secret.js';

export function Promised({ todo }: { todo: Promise<Todo | null> }) {
  const value = use(todo);
  return <p>{value?.text}{value && secret(value)}</p>;
}

export function Props({ todo }: { todo: Todo }) {
  return <p>{todo.text}{secret(todo)}</p>;
}

export function List({ todos }: { todos: readonly Todo[] }) {
  return <p>{todos.map((todo) => todo.text)}{secret(todos[0]!)}</p>;
}

const Current = createContext<Todo | null>(null);

function Child() {
  const todo = useContext(Current);
  return <p>{todo && secret(todo)}</p>;
}

export function Context({ todo }: { todo: Todo }) {
  return <Current.Provider value={todo}><p>{todo.text}</p><Child /></Current.Provider>;
}
`,
  );
  for (const way of UNCHECKED_WAYS) {
    mkdirSync(join(dir, way), { recursive: true });
    const element = { list: '<List todos={todos} />', props: '<Props todo={todo} />', context: '<Context todo={todo} />', promise: '<Suspense><Promised todo={promise} /></Suspense>' }[way];
    writeFileSync(
      join(dir, way, 'page.tsx'),
      `import { getApi } from '../../../api';
import { allTodos, todoById } from '../../../queries';
import { Suspense } from 'react';
import { Context, List, Promised, Props } from '../Readers';

export const dynamic = 'force-dynamic';

export default async function ${way[0]!.toUpperCase() + way.slice(1)}Page() {
  const api = getApi();
  // Started, not awaited: a client component waits for it with use().
  const promise = api.fetch(todoById, 't1');
  const [todo, todos] = await Promise.all([api.fetch(todoById, 't1'), api.fetch(allTodos)]);
  if (!todo) return null;
  void Context; void List; void Promised; void Props; void Suspense; void promise; void todos;
  return ${element};
}
`,
    );
  }
  return { remove: () => rmSync(dir, { recursive: true, force: true }) };
}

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

/** The document the server received for todoById on a request of a page, and what the page answered. */
async function visit(server: Server, path: string): Promise<{ status: number; html: string; document: string | undefined }> {
  await clear(server);
  const response = await fetch(server.url + path);
  const html = await response.text();
  const entry = (await log(server)).find((entry) => entry.operation === 'queries_todoByIdQuery');
  // next dev sends the document itself. A request by id belongs to this server's build, even
  // on a fresh checkout where no production build has written a manifest at the project root.
  const document = entry?.query ?? (entry?.documentId ? JSON.parse(readFileSync(server.manifest, 'utf8'))[entry.documentId] : undefined);
  return { status: response.status, html, document };
}

/** The example server holds the todos' comments (what a `<Later>` of the fixtures defers) until `releaseParts`. */
const holdParts = (server: Server) => fetch(`${server.url}/graphql?hold`, { method: 'PATCH' });
const releaseParts = (server: Server) => fetch(`${server.url}/graphql?release`, { method: 'PATCH' });

/** A response's text as it streams in: `text()` so far, `done` with all of it. */
function streaming(url: string, init?: RequestInit): { text(): string; done: Promise<string> } {
  let text = '';
  const done = (async () => {
    const response = await fetch(url, init);
    const decoder = new TextDecoder();
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) text += decoder.decode(chunk, { stream: true });
    return text;
  })();
  // A test that failed before it awaited the rest leaves it: the server's stop cuts it.
  done.catch(() => {});
  return { text: () => text, done };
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

/** How long a page takes once its data is in (compiled, warm): ten times it bounds the wait for a first part. */
async function quietOf(url: string, init?: RequestInit): Promise<number> {
  await (await fetch(url, init)).text();
  const started = Date.now();
  await (await fetch(url, init)).text();
  return Math.max(10 * (Date.now() - started), 2_000);
}

/** Appends HTML a server streamed after the document to a tab's body, running its scripts as a parser does. */
function appendStreamed(page: BrowserPage, html: string): void {
  type Node = { nodeName: string; textContent: string | null; attributes: Iterable<{ name: string; value: string }> };
  const document = page.mainFrame.document as unknown as {
    createElement(name: string): Node & { innerHTML: string; content: { childNodes: Iterable<Node> }; setAttribute(name: string, value: string): void };
    body: { appendChild(node: unknown): void };
  };
  const template = document.createElement('template');
  template.innerHTML = html;
  for (const node of [...template.content.childNodes]) {
    if (node.nodeName !== 'SCRIPT') {
      document.body.appendChild(node);
      continue;
    }
    const script = document.createElement('script');
    for (const { name, value } of node.attributes) script.setAttribute(name, value);
    script.textContent = node.textContent;
    document.body.appendChild(script);
  }
}

/**
 * Run first in a document streamedLoad gives a tab: the document stays `loading`, and its
 * DOMContentLoaded waits for `__e2eLoaded()`, as a browser's waits for the end of a streamed
 * document (Next closes the page's initial payload on it).
 */
const LOADING = `<script>(function () {
  var document = window.document, loaded = false, waiting = [], add = document.addEventListener.bind(document);
  Object.defineProperty(document, 'readyState', { configurable: true, get: function () { return loaded ? 'complete' : 'loading'; } });
  document.addEventListener = function (type, listener, options) {
    if (type === 'DOMContentLoaded' && !loaded) return void waiting.push(listener);
    return add(type, listener, options);
  };
  window.__e2eLoaded = function () {
    loaded = true;
    waiting.splice(0).forEach(function (listener) { listener.call(document, new Event('DOMContentLoaded')); });
  };
})();</script>`;

/**
 * The root row (`0:`) of the RSC payload Next streams with a page, React hydrates the shell from
 * it: first in a script (`self.__next_f.push([1,"0:…`) or after other rows in it (`…\\n0:{…`).
 */
const ROOT_ROW = /self\.__next_f\.push\(\[1,"0:|\\n0:\{/g;

/** Where the payload's root row starts in `html` from `from` on; -1 when it is not in it. */
function rootRowAt(html: string, from = 0): number {
  ROOT_ROW.lastIndex = from;
  return ROOT_ROW.exec(html)?.index ?? -1;
}

/**
 * Where the first part of a streamed document ends: once the shell's HTML (`shell`, its pending
 * element's `id="…"`) and the payload's root row are both in, at the end of the last script
 * closed after them. Next writes a boundary's HTML and its payload rows apart, so the shell can
 * come a chunk before the row it hydrates from (or after it, when the pending element is in a
 * boundary React streams later: a part the HTML pass asks); and a cut inside a tag leaves that
 * script unrun. Undefined until then.
 */
function firstPartEnd(html: string, shell: string): number | undefined {
  const at = html.indexOf(shell);
  const row = rootRowAt(html);
  const end = html.lastIndexOf('</script>');
  return at >= 0 && row >= 0 && end > Math.max(at, row) ? end + '</script>'.length : undefined;
}

/**
 * Loads a page in happy-dom as a browser does when the server streams it: what the server sent
 * until the shell `shell` names and the payload's root row is the document (see
 * `firstPartEnd`), which hydrates first (happy-dom parses a document only once it is whole, and
 * fires DOMContentLoaded then: LOADING holds it back), with what the server sends meanwhile
 * appended as it comes (the caller holds the part on the server); `rest` appends what the server
 * sends after, as it ends, running its scripts (React's that complete a boundary, Next's that
 * feed the payload), then the document is loaded.
 */
async function streamedLoad(browser: Browser, url: string, { shell, hydrated, timeout }: { shell: string; hydrated: (page: BrowserPage) => boolean; timeout: number }): Promise<{ page: BrowserPage; rest: Promise<void> }> {
  const response = streaming(url);
  await until(() => firstPartEnd(response.text(), shell) !== undefined, timeout, () =>
    `${url}: no shell ${timeout}ms on (${shell} ${response.text().includes(shell) ? 'in' : 'not in'} the HTML, the payload's root row ${rootRowAt(response.text()) >= 0 ? `at ${rootRowAt(response.text())}` : 'not in it'}); the HTML so far ends with: ${response.text().slice(-500)}`);
  const first = response.text().slice(0, firstPartEnd(response.text(), shell));
  if (!first.includes('<head>')) throw new Error(`${url}: no <head> in ${first.slice(0, 300)}`);
  documents.set(url, first.replace('<head>', `<head>${LOADING}`));
  const page = browser.newPage();
  await page.goto(url);
  // What the server sends while the shell hydrates, as it comes: the first part can end inside a payload row, or
  // before a row the shell needs (a loaded server flushes in smaller pieces), and the shell hydrates only once those
  // came. The part is held on the server, so none of this is the part.
  let appended = first.length;
  const more = () => {
    const text = response.text();
    const end = text.lastIndexOf('</script>') + '</script>'.length;
    if (end <= appended) return;
    appendStreamed(page, text.slice(appended, end));
    appended = end;
  };
  await until(() => {
    more();
    return hydrated(page);
  }, 20_000, () =>
    `${url}: not hydrated. The first part ${rootRowAt(first) >= 0 ? 'held' : 'did not hold'} the payload's root row, and ended with: ${first.slice(-200)}; ${appended - first.length} characters came after it. Console: ${page.virtualConsolePrinter.readAsString()}`);
  const rest = response.done.then((html) => {
    appendStreamed(page, html.slice(appended));
    (page.mainFrame.window as unknown as { __e2eLoaded(): void }).__e2eLoaded();
  });
  return { page, rest };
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

/** The window of a tab, for what happy-dom's page does not expose typed. */
const windowOf = (page: BrowserPage) => page.mainFrame.window as unknown as { history: { back(): void; forward(): void } };

/**
 * Which of these ids show in a tab now, joined: what a visitor sees of a `<Later>` page. Not one
 * inside a hidden element: React streams a boundary's content into `<div hidden>` until its script
 * moves it into place, and it stays there when the boundary is gone by then.
 */
const shows = (page: BrowserPage, ids: string[]) => ids.filter((id) => $(page, `#${id}`) !== null && $(page, `[hidden] #${id}`) === null).join(',') || 'none of them';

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

/** The example server fails the todos' comments (a part) until `releaseParts`. */
const failParts = (server: Server) => fetch(`${server.url}/graphql?fail`, { method: 'PATCH' });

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

/** A temporary directory of a test's own, short enough for a socket in a directory in it: given to Next.js as TMPDIR. */
function temporaryDir(): string {
  return mkdtempSync(join(tmpdir(), 'tq-e2e-'));
}

/**
 * What of TactiQL a build left in a temporary directory: withTactiql's directory (tactiql-XXXXXX), this user's (tactiql-<uid>),
 * each with what it holds (a file with its size), so that a failure says what was left.
 */
function leftoversIn(temporary: string): string[] {
  return readdirSync(temporary)
    .filter((name) => name.startsWith('tactiql-'))
    .map((name) => {
      let inside: string[] = [];
      try {
        inside = readdirSync(join(temporary, name)).map((entry) => {
          const stat = statSync(join(temporary, name, entry), { throwIfNoEntry: false });
          return stat?.isFile() ? `${entry} (${stat.size} bytes)` : stat?.isSocket() ? `${entry} (a socket)` : entry;
        });
      } catch {}
      return `${name}: ${inside.length ? inside.join(', ') : 'empty'}`;
    });
}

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

/** A wait on a dev server's compile: as long as it keeps writing output (see `untilProgress`). */
const COMPILING = { quiet: 60_000, cap: 180_000 };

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
