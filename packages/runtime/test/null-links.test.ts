/**
 * A null link or an empty list that `addItemToOrder` fills (the fixture `null-links`): asked once,
 * in the document cache's words, on urql's document cache and on Graphcache, with and without
 * `afterCacheExchange()`.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cacheExchange, Client, fetchExchange, type Exchange } from '@urql/core';
import { cacheExchange as graphcache } from '@urql/exchange-graphcache';
import { buildSchema, graphql } from 'graphql';
import { Window } from 'happy-dom';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig } from '../../compiler/src/index.ts';
import { afterCacheExchange } from '../src/reasons.ts';
import { requestLog } from '../src/testing.ts';
import { until } from './scenarios.ts';

// react-dom decides whether it can use the DOM when it loads, so the window comes first.
const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
}
const { Suspense, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Provider } = await import('../src/react.ts');

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '../../compiler/test/fixtures/null-links');
const sources = join(here, '..', 'src');
const scratch = join(here, '.scratch', `null-links-${process.pid}`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const sdl = readFileSync(join(fixture, 'schema.graphql'), 'utf8');

type Cache = 'document' | 'Graphcache';
type Component = () => string;
type Calls = () => Record<string, () => Promise<unknown>>;

/** The fixture compiled as a project on the cache, its modules written as an app's build would. */
async function compile(cache: Cache) {
  const root = join(scratch, cache);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  const files = readdirSync(join(fixture, 'src')).filter((file) => !file.startsWith('graphql.'));
  writeFileSync(join(root, 'schema.graphql'), sdl);
  writeFileSync(join(root, 'tsconfig.json'), readFileSync(join(fixture, 'tsconfig.json'), 'utf8'));
  for (const file of files) writeFileSync(join(root, 'src', file), readFileSync(join(fixture, 'src', file), 'utf8'));
  const config = resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript', graphcache: cache === 'Graphcache' });
  const compiler = await Compiler.create(config);
  try {
    compiler.writeSchemaModule();
    compiler.update({ created: [config.output] });
    const result = compiler.check();
    const out = join(root, 'out', 'src');
    mkdirSync(out, { recursive: true });
    const generated = ['graphql.ts', ...(cache === 'Graphcache' ? ['graphql.cache.ts'] : [])];
    for (const file of [...generated, ...files.filter((file) => file.endsWith('.tsx'))]) {
      const path = join(root, 'src', file);
      const code = (file.startsWith('graphql.') ? undefined : compiler.transform(path, undefined, { verify: true })?.code) ?? readFileSync(path, 'utf8');
      const resolved = code.replace(/(["'])@tactiql\/runtime(?:\/(\w+))?\1/g, (_match, quote: string, entry: string | undefined) => `${quote}${join(sources, `${entry ?? 'index'}.ts`)}${quote}`);
      writeFileSync(join(out, file.replace(/\.tsx$/, '.ts')), resolved);
    }
    const load = async <T,>(file: string) => (await import(pathToFileURL(join(out, file)).href)) as T;
    const { Header } = await load<{ Header: Component }>('Header.ts');
    const { Account } = await load<{ Account: Component }>('Account.ts');
    const { History } = await load<{ History: Component }>('History.ts');
    const { Calls } = await load<{ Calls: Calls }>('calls.ts');
    const options = cache === 'Graphcache' ? (await load<{ graphcache: object }>('graphql.cache.ts')).graphcache : undefined;
    return { diagnostics: result.diagnostics, components: { Header, Account, History }, Calls, options };
  } finally {
    compiler.close();
  }
}

/** A guest's shop on a server of the fixture's schema: no order until an item goes in; `requests` names each operation it answered. */
function server() {
  const schema = buildSchema(sdl);
  let order: { __typename: 'Order'; id: string; code: string; totalQuantity: number } | null = null;
  const root = {
    activeOrder: () => order,
    activeCustomer: () => ({ __typename: 'Customer', id: 'u1', name: 'Ada', activeOrder: order, orders: order ? [order] : [] }),
    addItemToOrder: ({ quantity }: { quantity: number }) => {
      order ??= { __typename: 'Order', id: 'O1', code: 'A1', totalQuantity: 0 };
      order.totalQuantity += quantity;
      return { ...order };
    },
  };
  const requests: string[] = [];
  const fetch = async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body)) as { query: string; variables?: Record<string, unknown>; operationName?: string };
    requests.push(body.operationName ?? /(?:query|mutation)\s+(\w+)/.exec(body.query)![1]!);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const result = await graphql({ schema, source: body.query, variableValues: body.variables, rootValue: root });
    return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
  };
  return { fetch, requests };
}

const apps = { document: await compile('document'), Graphcache: await compile('Graphcache') };

/** The client set-ups: urql's document cache, and Graphcache with its generated options, with and without `afterCacheExchange()`. */
const setups: { name: string; cache: Cache; exchanges: () => Exchange[] }[] = [
  { name: "urql's document cache", cache: 'document', exchanges: () => [cacheExchange, afterCacheExchange()] },
  { name: 'Graphcache', cache: 'Graphcache', exchanges: () => [graphcache(apps.Graphcache.options), afterCacheExchange()] },
  { name: 'Graphcache, without afterCacheExchange()', cache: 'Graphcache', exchanges: () => [graphcache(apps.Graphcache.options)] },
];

/** Each reader: what it shows before the call and after one and two, its query, and the words of the request the first call makes. */
const readers = [
  { component: 'Header', query: 'HeaderQuery', shows: ['Cart (0)', 'Cart (1)', 'Cart (2)'], rule: 'link to Order from Query' },
  { component: 'Account', query: 'AccountQuery', shows: ['Ada: no order', 'Ada: A1 (1)', 'Ada: A1 (2)'], rule: 'link to Order from Customer' },
  { component: 'History', query: 'HistoryQuery', shows: ['orders: none', 'orders: A1', 'orders: A1'], rule: 'list of Order' },
] as const;

describe('a null link or an empty list, filled by the call', () => {
  it('compiles on both caches', () => {
    expect(apps.document.diagnostics).toEqual([]);
    expect(apps.Graphcache.diagnostics).toEqual([]);
  });

  for (const setup of setups) {
    for (const reader of readers) {
      it(`[${setup.name}] ${reader.component}: asked once for the order the call made, in the words of its place; once it shows the order, ${setup.cache === 'Graphcache' ? 'the cache writes it' : 'asked again'}`, async () => {
        const app = apps[setup.cache];
        const { asked, rules } = await run(setup.exchanges(), app.components[reader.component], app.Calls, reader.query, [
          { call: 'add', shows: reader.shows[1] },
          { call: 'add', shows: reader.shows[2] },
        ], reader.shows[0]);
        // Graphcache reads what the second result writes of the order the query now holds; urql's document cache asks by the result's types.
        expect({ asked, rule: rules[0] }).toEqual({ asked: [1, setup.cache === 'Graphcache' ? 0 : 1], rule: reader.rule });
      });
    }

    it(`[${setup.name}] refetch: false: the header shows what it showed, and nothing is asked`, async () => {
      const app = apps[setup.cache];
      const { asked } = await run(setup.exchanges(), app.components.Header, app.Calls, 'HeaderQuery', [{ call: 'addQuietly', shows: 'Cart (0)' }], 'Cart (0)');
      expect(asked).toEqual([0]);
    });
  }
}, compileLimit(5));

/**
 * Renders `show` with the calls, makes each call in turn, waits until the screen shows what it
 * says, and counts the requests of `query` each call made; `rules`: the words of those requests.
 */
async function run(exchanges: Exchange[], show: Component, Calls: Calls, query: string, steps: readonly { call: string; shows: string }[], before: string) {
  const { fetch, requests } = server();
  const client = new Client({ url: 'http://127.0.0.1:9/graphql', exchanges: [...exchanges, fetchExchange], fetch: fetch as never, preferGetMethod: false });
  const held: { calls?: Record<string, () => Promise<unknown>> } = {};
  function Page() {
    return h('p', null, show());
  }
  function Host() {
    held.calls = Calls();
    return null;
  }
  const container = window.document.createElement('div') as unknown as HTMLElement;
  const root = createRoot(container);
  const log = requestLog(client);
  try {
    root.render(h(Provider, { value: client } as never, h(Suspense, { fallback: h('p', null, 'Loading') }, h(Page), h(Host))));
    await until(() => expect(container.textContent).toBe(before));
    const asked: number[] = [];
    for (const step of steps) {
      const sent = requests.length;
      await held.calls![step.call]!();
      await until(() => expect(container.textContent).toBe(step.shows));
      // Anything more the call would ask has had its time.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(container.textContent).toBe(step.shows);
      asked.push(requests.slice(sent).filter((name) => name === query).length);
    }
    const rules = log.filter((entry) => entry.operation === query && entry.outcome === 'network' && entry.cause?.rule !== undefined).map((entry) => entry.cause!.rule);
    return { asked, rules };
  } finally {
    log.stop();
    root.unmount();
  }
}
