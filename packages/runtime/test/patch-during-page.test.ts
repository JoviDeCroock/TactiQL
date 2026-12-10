/**
 * A `patch` while a feed's later page is on its way (QA9's untried list): the compiler's
 * fixture `print-scenarios` as an app writes it (`Feed.tsx`: two todos a page, `archive`
 * patching `done` of t3, which page 2 shows, or of t1, which page 1 shows), compiled with
 * tsrs and run with React against the server of `optimistic.ts`, on urql's document cache
 * and on Graphcache, each with and without `afterCacheExchange()`. `archive` answers
 * `Boolean!`: the patch alone says what changed.
 *
 * Page 2 is asked, and held at the server with the answer it had when it arrived (from
 * before the mutation); then the call. Whichever answers first, the page shows the patched
 * value from the moment it shows at all, and keeps it once the mutation succeeds; a failed
 * mutation takes it back. Every text the feed shows is recorded (a MutationObserver): a
 * value from before the patch that flashes counts.
 *
 * Each case twice: as `Feed.tsx` writes it, and as a `{ previous }` feed over the list's
 * mirror (`History`, written here beside it: `todoHistory`, the todos reversed, read from
 * its end, two a page), read back the forward way. Its page 2 is the mirror's earlier page,
 * the one before `t2`: the same todos 3 and 4, so the same screens.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cacheExchange, type Exchange } from '@urql/core';
import { cacheExchange as graphcache } from '@urql/exchange-graphcache';
import { Window } from 'happy-dom';
import { afterAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig } from '../../compiler/src/index.ts';
import { afterCacheExchange } from '../src/reasons.ts';
import { createServer } from './optimistic.ts';
import { quiet, until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
}
const { Suspense, createElement: h, act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Provider } = await import('../src/react.ts');
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '../../compiler/test/fixtures/print-scenarios');
const sources = join(here, '..', 'src');
const scratch = join(here, '.scratch', `patch-during-page-${process.pid}`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/**
 * `Feed.tsx` as a `{ previous }` feed over the mirror: the list read from its end, its pages
 * and their edges read the other way round, so it shows what `Feed` shows.
 */
const HISTORY = `import { startMutation, startPages, type Todo } from './graphql';

export function History({ out }: { out: Record<string, unknown> }) {
  const feed = startPages(
    (query, before: string | null = null) => query.todoHistory({ last: 2, before }),
    { previous: (page) => (page.pageInfo.hasPreviousPage ? page.pageInfo.startCursor : undefined) },
  );
  const mutation = startMutation();
  const todos: Todo[] = [...feed.pages].reverse().flatMap((page) => [...page.edges].reverse().map((edge) => edge.node));
  out.more = () => feed.loadPrevious();
  out.archiveLater = () => mutation.archive({ id: 't3' }, { patch: { __typename: 'Todo', id: 't3', done: true } });
  out.archiveFirst = () => mutation.archive({ id: 't1' }, { patch: { __typename: 'Todo', id: 't1', done: true } });
  return todos.map((todo) => \`\${todo.text}:\${todo.done ? 'x' : 'o'}\`).join(' ');
}
`;

/** The fixture compiled by tsrs, its modules written as an app's build would; `History` beside `Feed`. */
async function compile(out: string) {
  const root = join(scratch, 'tsrs');
  mkdirSync(root, { recursive: true });
  cpSync(fixture, root, { recursive: true });
  // The mirror the server of `optimistic.ts` serves, and the page info a `{ previous }` feed reads.
  const sdl = readFileSync(join(root, 'schema.graphql'), 'utf8')
    .replace('  todoPages(first: Int!, after: String): TodoConnection!\n', (line) => `${line}  todoHistory(last: Int!, before: String): TodoConnection!\n`)
    .replace('type PageInfo { hasNextPage: Boolean! endCursor: String }', 'type PageInfo { hasNextPage: Boolean! endCursor: String hasPreviousPage: Boolean! startCursor: String }');
  writeFileSync(join(root, 'schema.graphql'), sdl);
  writeFileSync(join(root, 'src', 'History.tsx'), HISTORY);
  const config = resolveConfig({ root, schema: 'schema.graphql', backend: 'tsrs', signals: true });
  const compiler = await Compiler.create(config);
  try {
    compiler.writeSchemaModule();
    compiler.update({ created: [config.output] });
    const { diagnostics } = compiler.check();
    mkdirSync(out, { recursive: true });
    for (const file of ['graphql.ts', 'Feed.tsx', 'History.tsx']) {
      const path = join(root, 'src', file);
      const code = (file === 'graphql.ts' ? undefined : compiler.transform(path, undefined, { verify: true })?.code) ?? readFileSync(path, 'utf8');
      const resolved = code.replace(/(["'])@nogql\/runtime(?:\/(\w+))?\1/g, (_match, quote: string, entry: string | undefined) => `${quote}${join(sources, `${entry ?? 'index'}.ts`)}${quote}`);
      writeFileSync(join(out, file.replace(/\.tsx$/, '.ts')), resolved);
    }
    return diagnostics;
  } finally {
    compiler.close();
  }
}

const out = join(scratch, 'app');
const diagnostics = await compile(out);
const { Feed } = (await import(pathToFileURL(join(out, 'Feed.ts')).href)) as { Feed: unknown };
const { History } = (await import(pathToFileURL(join(out, 'History.ts')).href)) as { History: unknown };

/** The feed as written, and as a `{ previous }` feed: its page operation, and the variable its page 2 sends `t2` in. */
const feeds = [
  { label: '', component: Feed, operation: 'Feed_feedPagesQuery', cursor: 'after' },
  { label: ' (a { previous } feed)', component: History, operation: 'History_feedPagesQuery', cursor: 'before' },
] as const;
type FeedUnderTest = (typeof feeds)[number];

const caches: [string, () => Exchange[]][] = [
  ['document cache', () => [cacheExchange]],
  ['document cache, afterCacheExchange()', () => [cacheExchange, afterCacheExchange()]],
  ['Graphcache', () => [graphcache()]],
  ['Graphcache, afterCacheExchange()', () => [graphcache(), afterCacheExchange()]],
];

/** Which answers first once both are on their way, and how the mutation ends. */
const orders = [
  { name: 'the page answers first', first: 'page', fails: false },
  { name: 'the mutation answers first', first: 'mutation', fails: false },
  { name: 'the mutation fails, the page answers first', first: 'page', fails: true },
  { name: 'the mutation fails, it answers first', first: 'mutation', fails: true },
] as const;

/** An answer the server holds until the test releases it; once released, later requests of it are not held. */
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  const held = { promise, released: false, release: () => ((held.released = true), release()) };
  return held;
}

/**
 * Mounts the feed with its first page, asks page 2 and holds its answer, makes the call (its
 * answer held too), then lets them answer in `first`'s order. Returns every text the feed
 * showed from the moment page 2 did, and what it shows at the end.
 */
async function run(feed: FeedUnderTest, exchanges: Exchange[], call: 'archiveLater' | 'archiveFirst', first: 'page' | 'mutation', fails: boolean) {
  const server = createServer();
  const page = gate();
  const mutation = gate();
  let flight = 0;
  const pageTwo = (request: { operation: string; variables: Record<string, unknown> }) => request.operation === feed.operation && request.variables[feed.cursor] === 't2';
  server.hold = (request) => {
    flight++;
    const held = pageTwo(request) && !page.released
      ? page.promise
      : request.operation.endsWith('archiveMutation') && !mutation.released ? mutation.promise : undefined;
    return (held ?? Promise.resolve()).then(() => void flight--);
  };
  if (fails) server.fail = (request) => request.operation.endsWith('archiveMutation');
  const client = server.client(...(exchanges as [Exchange, ...Exchange[]]));
  const calls: Record<string, unknown> = {};
  const container = window.document.createElement('div') as unknown as HTMLElement;
  window.document.body.appendChild(container as never);
  const screen = createRoot(container);
  const text = () => container.textContent ?? '';
  const seen: string[] = [];
  const observer = new (globalThis.window as unknown as { MutationObserver: typeof MutationObserver }).MutationObserver(() => {
    if (text().includes('todo 3')) seen.push(text());
  });
  try {
    await act(async () => screen.render(h(Provider, { value: client } as never, h(Suspense, { fallback: 'Loading' }, h(feed.component as never, { out: calls })))));
    await until(() => expect(text()).toBe('todo 1:o todo 2:o'));
    observer.observe(container as never, { childList: true, subtree: true, characterData: true });
    let more!: Promise<unknown>;
    await act(async () => void (more = (calls.more as () => Promise<unknown>)()));
    await until(() => expect(server.requests.some(pageTwo)).toBe(true));
    let done!: Promise<unknown>;
    await act(async () => void (done = (calls[call] as () => Promise<unknown>)().catch(() => 'failed')));
    await until(() => expect(server.requests.some((request) => request.operation.endsWith('archiveMutation'))).toBe(true));
    for (const each of first === 'page' ? [page, mutation] : [mutation, page]) {
      each.release();
      await act(async () => void (await (each === page ? more : done)));
    }
    // Every request asked after (a re-ask, the feed's consistency) answered, and its answer delivered.
    await until(() => expect(flight).toBe(0));
    await act(() => quiet(30));
    return { seen, now: text() };
  } finally {
    observer.disconnect();
    await act(async () => screen.unmount());
    container.remove();
  }
}

describe('a patch while a feed\'s later page is on its way', () => {
  it('compiles', () => {
    expect(diagnostics).toEqual([]);
  });

  for (const feed of feeds) for (const [cacheName, exchanges] of caches) {
    for (const order of orders) {
      it(`${cacheName}: a patch of a todo page 2 shows, ${order.name}${feed.label}`, async () => {
        const { seen, now } = await run(feed, exchanges(), 'archiveLater', order.first, order.fails);
        const done = order.fails ? 'o' : 'x';
        expect(now).toBe(`todo 1:o todo 2:o todo 3:${done} todo 4:o`);
        if (!order.fails) {
          // From the moment page 2 shows, t3 is done: the page from before the mutation shows the patch.
          expect(seen.filter((shown) => shown.includes('todo 3:o'))).toEqual([]);
        } else if (order.first === 'page') {
          // Patched while the mutation is on its way, then taken back: never back to done once taken back.
          const back = seen.findIndex((shown) => shown.includes('todo 3:o'));
          expect(seen[0]).toContain('todo 3:x');
          expect(seen.slice(back).filter((shown) => shown.includes('todo 3:x'))).toEqual([]);
        } else {
          // Failed before page 2 shows: it never shows the patch.
          expect(seen.filter((shown) => shown.includes('todo 3:x'))).toEqual([]);
        }
      });
    }

    it(`${cacheName}: a patch of a todo page 1 shows stays while page 2 answers${feed.label}`, async () => {
      const { seen, now } = await run(feed, exchanges(), 'archiveFirst', 'page', false);
      expect(now).toBe('todo 1:x todo 2:o todo 3:o todo 4:o');
      expect(seen.filter((shown) => shown.startsWith('todo 1:o'))).toEqual([]);
    });
  }
});
