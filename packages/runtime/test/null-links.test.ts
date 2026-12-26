/**
 * A null link or an empty list that `addItemToOrder` fills (the fixture `null-links`): asked once,
 * in the document cache's words, on urql's document cache and on Graphcache, with and without
 * `afterCacheExchange()`. Also where the query holds an order elsewhere (a list of past orders,
 * the last order), a link read with two arguments, a link under a list's items and under an
 * interface's member. On Graphcache, a query that holds an order elsewhere is asked by the cache
 * itself when the order is new to it (it lets go of the others of the type): tactiql, which sees the
 * cache send it (`afterCacheExchange()`), asks it no more. One the cache does not ask (the order is
 * one it holds, also for a query no longer mounted; an app's updater on the field) tactiql asks for
 * the place that shows no order, in print's words. Without `afterCacheExchange()` tactiql cannot see
 * the cache's ask and asks too, and the request log says the cache may ask it as well.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cacheExchange, Client, fetchExchange, type Exchange } from '@urql/core';
import { cacheExchange as ownGraphcache } from '@urql/exchange-graphcache';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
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
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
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
type Reader = 'Header' | 'Account' | 'History' | 'Placed' | 'Last' | 'ByCode' | 'Team' | 'Member';
type Calls = () => Record<string, () => Promise<unknown>>;
type Options = NonNullable<Parameters<typeof ownGraphcache>[0]>;

/** The fixture compiled as a project on the cache, its modules written as an app's build would. */
async function compile(cache: Cache) {
  const root = join(scratch, cache);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  const files = readdirSync(join(fixture, 'src')).filter((file) => !file.startsWith('graphql.'));
  writeFileSync(join(root, 'schema.graphql'), sdl);
  writeFileSync(join(root, 'tsconfig.json'), readFileSync(join(fixture, 'tsconfig.json'), 'utf8'));
  for (const file of files) writeFileSync(join(root, 'src', file), readFileSync(join(fixture, 'src', file), 'utf8'));
  const config = resolveConfig({
    root,
    schema: 'schema.graphql',
    backend: 'typescript',
    graphcache: cache === 'Graphcache',
    mutationResults: 'shared',
  });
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
      const code =
        (file.startsWith('graphql.') ? undefined : compiler.transform(path, undefined, { verify: true })?.code) ??
        readFileSync(path, 'utf8');
      const resolved = code.replace(
        /(["'])@tactiql\/runtime(?:\/(\w+))?\1/g,
        (_match, quote: string, entry: string | undefined) =>
          `${quote}${join(sources, `${entry ?? 'index'}.ts`)}${quote}`,
      );
      writeFileSync(join(out, file.replace(/\.tsx$/, '.ts')), resolved);
    }
    const load = async <T>(file: string) => (await import(pathToFileURL(join(out, file)).href)) as T;
    const components = {} as Record<Reader, Component>;
    for (const name of ['Header', 'Account', 'History', 'Placed', 'Last', 'ByCode', 'Team', 'Member'] as const)
      components[name] = (await load<Record<string, Component>>(`${name}.ts`))[name]!;
    const { Calls } = await load<{ Calls: Calls }>('calls.ts');
    const options =
      cache === 'Graphcache' ? (await load<{ graphcache: Options }>('graphql.cache.ts')).graphcache : undefined;
    // What `tactiql print` says of each query after the call, its rules' words.
    const add = result.operations.find((operation) => operation.name === 'calls_add_addItemToOrderMutation')!;
    const printed = new Map(
      compiler
        .afterMutation(
          add,
          result.operations.filter((operation) => operation.kind === 'query'),
        )
        .rows.map((row) => [row.query, row.why.map((why) => why.rule)]),
    );
    return { diagnostics: result.diagnostics, components, Calls, options, printed };
  } finally {
    compiler.close();
  }
}

/**
 * A guest's shop on a server of the fixture's schema: no order until an item goes in; `requests`
 * names each operation it answered. `placed`: the customer has placed an order before (P0), in
 * its orders and as its last; Bo, the other customer of the team, has an active order (B2).
 */
function server(placed = false) {
  /** Makes the order on the server alone (another tab, another device): the next request shows it. */
  const open = () => void (order ??= { __typename: 'Order', id: 'O1', code: 'A1', totalQuantity: 1 });
  const schema = buildSchema(sdl);
  type Order = { __typename: 'Order'; id: string; code: string; totalQuantity: number };
  let order: Order | null = null;
  const past: Order = { __typename: 'Order', id: 'P0', code: 'P0', totalQuantity: 3 };
  const other: Order = { __typename: 'Order', id: 'O2', code: 'B2', totalQuantity: 1 };
  const customer = () => ({
    __typename: 'Customer',
    id: 'u1',
    name: 'Ada',
    activeOrder: order,
    orders: [...(placed ? [past] : []), ...(order ? [order] : [])],
    lastOrder: placed ? past : null,
    orderByCode: ({ code }: { code: string }) => (order?.code === code ? order : null),
  });
  const root = {
    activeOrder: () => order,
    activeCustomer: customer,
    me: customer,
    team: () => [
      customer(),
      {
        __typename: 'Customer',
        id: 'u2',
        name: 'Bo',
        activeOrder: other,
        orders: [other],
        lastOrder: other,
        orderByCode: () => null,
      },
    ],
    cancelOrder: () => ({ ...other }),
    addItemToOrder: ({ quantity }: { quantity: number }) => {
      order ??= { __typename: 'Order', id: 'O1', code: 'A1', totalQuantity: 0 };
      order.totalQuantity += quantity;
      return { ...order };
    },
  };
  const requests: string[] = [];
  const fetch = async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body)) as {
      query: string;
      variables?: Record<string, unknown>;
      operationName?: string;
    };
    requests.push(body.operationName ?? /(?:query|mutation)\s+(\w+)/.exec(body.query)![1]!);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const result = await graphql({ schema, source: body.query, variableValues: body.variables, rootValue: root });
    return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
  };
  return { fetch, requests, open };
}

const apps = { document: await compile('document'), Graphcache: await compile('Graphcache') };

/** The client set-ups: urql's document cache, and Graphcache with its generated options, through `normalizedCache()` and on its own without `afterCacheExchange()`. */
const setups: { name: string; cache: Cache; exchanges: (options?: Options) => Exchange[]; sees: boolean }[] = [
  {
    name: "urql's document cache",
    cache: 'document',
    exchanges: () => [cacheExchange, afterCacheExchange()],
    sees: true,
  },
  {
    name: 'Graphcache',
    cache: 'Graphcache',
    exchanges: (options = apps.Graphcache.options) => [graphcache(options), afterCacheExchange()],
    sees: true,
  },
  {
    name: "Graphcache's own cacheExchange(), without afterCacheExchange()",
    cache: 'Graphcache',
    exchanges: (options = apps.Graphcache.options) => [ownGraphcache(options)],
    sees: false,
  },
];

/** The generated options with an app's own updater on `addItemToOrder`, which does nothing: Graphcache then lets go of no order. */
const withUpdater = (): Options => {
  const options = apps.Graphcache.options!;
  return {
    ...options,
    updates: {
      ...options.updates,
      Mutation: { ...(options.updates?.Mutation as object | undefined), addItemToOrder: () => {} },
    },
  };
};

/** The words of the request log's detail for tactiql's ask where it cannot see the cache's. */
const mayAskToo = 'the cache may ask it too';

/**
 * Each reader: what it shows before the call and after one and two, its query, the words of the
 * request the first call makes (`graphcache`: on Graphcache, where they differ; `it can hold
 * Order`: the cache's own, for a query that holds another order when the call makes a new one), and
 * on Graphcache how often the second call asks it: none once it shows the order everywhere; `B1`
 * stays null for `ByCode`, and an order returned can be what it links to now, so it is asked again.
 */
const readers: readonly {
  component: Reader;
  query: string;
  shows: readonly [string, string, string];
  rule: string;
  graphcache?: string;
  placed?: boolean;
  again?: number;
}[] = [
  {
    component: 'Header',
    query: 'HeaderQuery',
    shows: ['Cart (0)', 'Cart (1)', 'Cart (2)'],
    rule: 'link to Order from Query',
  },
  {
    component: 'Account',
    query: 'AccountQuery',
    shows: ['Ada: no order', 'Ada: A1 (1)', 'Ada: A1 (2)'],
    rule: 'link to Order from Customer',
  },
  {
    component: 'History',
    query: 'HistoryQuery',
    shows: ['orders: none', 'orders: A1', 'orders: A1'],
    rule: 'list of Order',
  },
  // An order elsewhere (in the list, the last, Bo's): the call's order is new, Graphcache asks it.
  {
    component: 'Placed',
    query: 'PlacedQuery',
    shows: ['no order; orders P0', 'A1 (1); orders P0,A1', 'A1 (2); orders P0,A1'],
    rule: 'list of Order',
    graphcache: 'it can hold Order',
    placed: true,
  },
  {
    component: 'Last',
    query: 'LastQuery',
    shows: ['no order; last P0', 'A1 (1); last P0', 'A1 (2); last P0'],
    rule: 'link to Order from Customer',
    graphcache: 'it can hold Order',
    placed: true,
  },
  {
    component: 'ByCode',
    query: 'ByCodeQuery',
    shows: ['A1: none, B1: none', 'A1: A1 (1), B1: none', 'A1: A1 (2), B1: none'],
    rule: 'link to Order from Customer',
    again: 1,
  },
  {
    component: 'Team',
    query: 'TeamQuery',
    shows: ['Ada: none, Bo: B2', 'Ada: A1, Bo: B2', 'Ada: A1, Bo: B2'],
    rule: 'link to Order from Customer',
    graphcache: 'it can hold Order',
  },
  {
    component: 'Member',
    query: 'MemberQuery',
    shows: ['Ada: no order', 'Ada: A1 (1)', 'Ada: A1 (2)'],
    rule: 'link to Order from Customer',
  },
];

describe(
  'a null link or an empty list, filled by the call',
  () => {
    it('compiles on both caches', () => {
      expect(apps.document.diagnostics).toEqual([]);
      expect(apps.Graphcache.diagnostics).toEqual([]);
    });

    for (const setup of setups) {
      for (const reader of readers) {
        it(`[${setup.name}] ${reader.component}: asked once for the order the call made, in the words of its place and of print; once it shows the order, ${setup.cache === 'Graphcache' ? 'the cache writes it' : 'asked again'}`, async () => {
          const app = apps[setup.cache];
          const { asked, rules, details } = await run(
            setup.exchanges(),
            app.components[reader.component],
            app.Calls,
            reader.query,
            [
              { call: 'add', shows: reader.shows[1] },
              { call: 'add', shows: reader.shows[2] },
            ],
            reader.shows[0],
            reader.placed,
          );
          // Graphcache reads what the second result writes of the order the query now holds; urql's document cache asks by the result's types.
          const rule = (setup.cache === 'Graphcache' ? reader.graphcache : undefined) ?? reader.rule;
          // Without `afterCacheExchange()` tactiql does not see the cache's own ask: it asks for the place too, and says the cache may.
          const twice = rule === 'it can hold Order' && !setup.sees;
          expect(asked).toEqual([twice ? 2 : 1, setup.cache === 'Graphcache' ? (reader.again ?? 0) : 1]);
          if (twice) {
            // Two requests go out (counted above); tactiql's is the one with its words, as the place that
            // shows no order is the active order in each (Placed's orders hold P0).
            const own = rules.indexOf('link to Order from Customer');
            expect(own).toBeGreaterThanOrEqual(0);
            expect(details[own]).toContain(mayAskToo);
            expect(app.printed.get(reader.query)).toContain(rules[own]);
          } else expect(rules[0]).toBe(rule);
          // `tactiql print addItemToOrder` names the rule the request was made by (the cache's own it does not).
          expect(app.printed.get(reader.query)).toContain(reader.rule);
        });
      }

      // The order is on the server already, and the header shows it: the cache has it. The call
      // returns it, so Graphcache lets go of no other order: the null active order beside the last
      // one is tactiql's to ask.
      it(`[${setup.name}] Last: an order the cache has seen, a null link beside another order: asked once for the link, in print's words`, async () => {
        const app = apps[setup.cache];
        const { asked, rules } = await run(
          setup.exchanges(),
          app.components.Last,
          app.Calls,
          'LastQuery',
          [{ call: 'add', shows: 'A1 (2); last P0' }],
          'no order; last P0',
          true,
          { component: app.components.Header, shows: 'Cart (1)' },
        );
        expect({ asked, rule: rules[0] }).toEqual({ asked: [1], rule: 'link to Order from Customer' });
        expect(app.printed.get('LastQuery')).toContain('link to Order from Customer');
      });

      // As above, but the header that showed the order is gone before the call: the cache holds the
      // order still (for a query no longer mounted), so it is not new to it and the cache asks nothing.
      it(`[${setup.name}] Last: an order the cache holds only for a query no longer mounted: asked once for the link, in print's words`, async () => {
        const app = apps[setup.cache];
        const { asked, rules } = await run(
          setup.exchanges(),
          app.components.Last,
          app.Calls,
          'LastQuery',
          [{ call: 'add', shows: 'A1 (2); last P0' }],
          'no order; last P0',
          true,
          { component: app.components.Header, shows: 'Cart (1)', leaves: true },
        );
        expect({ asked, rule: rules[0] }).toEqual({ asked: [1], rule: 'link to Order from Customer' });
      });

      // An app's own updater on the field turns the cache's ask off, also for an order new to it.
      if (setup.cache === 'Graphcache') {
        it(`[${setup.name}] Last, with an app's updater on addItemToOrder: asked once for the link, in print's words`, async () => {
          const app = apps.Graphcache;
          const { asked, rules } = await run(
            setup.exchanges(withUpdater()),
            app.components.Last,
            app.Calls,
            'LastQuery',
            [{ call: 'add', shows: 'A1 (1); last P0' }],
            'no order; last P0',
            true,
          );
          expect({ asked, rule: rules[0] }).toEqual({ asked: [1], rule: 'link to Order from Customer' });
        });
      }

      // An order the call removes belongs in no list: the empty list of orders is not asked for it.
      // Said nothing of, the cancelled order could be where the list is empty: asked once.
      if (setup.cache === 'Graphcache') {
        it(`[${setup.name}] History: an empty list, beside an order the call removes: nothing asked; the same call without remove: asked once`, async () => {
          const app = apps.Graphcache;
          const removed = await run(
            setup.exchanges(),
            app.components.History,
            app.Calls,
            'HistoryQuery',
            [{ call: 'cancel', shows: 'orders: none' }],
            'orders: none',
          );
          expect(removed.asked).toEqual([0]);
          const said = await run(
            setup.exchanges(),
            app.components.History,
            app.Calls,
            'HistoryQuery',
            [{ call: 'cancelSaying', shows: 'orders: none' }],
            'orders: none',
          );
          expect({ asked: said.asked, rule: said.rules[0] }).toEqual({ asked: [1], rule: 'list of Order' });
        });
      }

      it(`[${setup.name}] refetch: false: the header shows what it showed, and nothing is asked`, async () => {
        const app = apps[setup.cache];
        const { asked } = await run(
          setup.exchanges(),
          app.components.Header,
          app.Calls,
          'HeaderQuery',
          [{ call: 'addQuietly', shows: 'Cart (0)' }],
          'Cart (0)',
        );
        expect(asked).toEqual([0]);
      });
    }
  },
  compileLimit(5),
);

/**
 * Renders `show` with the calls, makes each call in turn, waits until the screen shows what it
 * says, and counts the requests of `query` each call made; `rules`: the words of those requests.
 * `seen`: once `show` shows what it shows before, the order is made on the server alone and this
 * reader mounts beside it, so the cache has the order before the first call (`leaves`: and unmounts
 * before it). `details`: the request log's detail of each of those requests.
 */
async function run(
  exchanges: Exchange[],
  show: Component,
  Calls: Calls,
  query: string,
  steps: readonly { call: string; shows: string }[],
  before: string,
  placed?: boolean,
  seen?: { component: Component; shows: string; leaves?: boolean },
) {
  const { fetch, requests, open } = server(placed);
  const client = new Client({
    url: 'http://127.0.0.1:9/graphql',
    exchanges: [...exchanges, fetchExchange],
    fetch: fetch as never,
    preferGetMethod: false,
  });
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
  const other = window.document.createElement('div') as unknown as HTMLElement;
  let second: ReturnType<typeof createRoot> | undefined;
  try {
    root.render(
      h(Provider, { value: client } as never, h(Suspense, { fallback: h('p', null, 'Loading') }, h(Page), h(Host))),
    );
    await until(() => expect(container.textContent).toBe(before));
    if (seen) {
      open();
      second = createRoot(other);
      second.render(
        h(
          Provider,
          { value: client } as never,
          h(
            Suspense,
            { fallback: h('p', null, 'Loading') },
            h(() => h('p', null, seen.component())),
          ),
        ),
      );
      await until(() => expect(other.textContent).toBe(seen.shows));
      expect(container.textContent).toBe(before);
      if (seen.leaves) {
        second.unmount();
        second = undefined;
        // urql lets go of the header's query; the cache keeps what it wrote.
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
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
    const entries = log.filter(
      (entry) => entry.operation === query && entry.outcome === 'network' && entry.cause?.rule !== undefined,
    );
    return {
      asked,
      rules: entries.map((entry) => entry.cause!.rule),
      details: entries.map((entry) => entry.detail ?? ''),
    };
  } finally {
    log.stop();
    root.unmount();
    second?.unmount();
  }
}
