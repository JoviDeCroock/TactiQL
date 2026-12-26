/**
 * The config's operation directives when one client asks in more than one set of values: a call's
 * own `directives` option (`startQuery(definition, arg, { directives })`) and `api.setDirectives()`.
 *
 * - Isolation (the matrix): a keyed object a mutation's result, its optimistic value, a
 *   subscription's event or `api.accept()` brings in one country is written only into the results
 *   asked in that country; a result asked in another shows its own until it is asked again.
 * - `api.setDirectives()`: every query, feed and watch on screen asks again with the new values
 *   (`directives` in the request log); a call with its own values keeps them; a loop of
 *   `api.pages` and a feed's later pages stay in the values they started with.
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cacheExchange, Client, fetchExchange, subscriptionExchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { Window } from 'happy-dom';
import { createElement as h, useLayoutEffect } from 'react';
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit, tscDiagnostics } from '../../../vitest.shared.ts';
import { requestLog } from '../src/testing.ts';
import { build, viewOf } from './compiled-project.ts';
import { CONFIG, LIVE_FILES, SDL, server, subscriptions } from './operation-directives.ts';
import { gate, until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FILES: Record<string, string> = {
  'change.ts': `import { connect, defineQuery, definePages, type Api } from './graphql';

export { connect };

export const product = defineQuery((query, id: string) => {
  const found = query.product({ id });
  return found && { title: found.title, price: found.price };
});

export const products = definePages(
  (query, after: string | null = null) => {
    const page = query.products({ first: 1, after });
    return { prices: page.edges.map((edge) => edge.node.price), more: page.pageInfo.hasNextPage, end: page.pageInfo.endCursor };
  },
  (page) => (page.more ? page.end : null),
);

/** Renamed in the api's values. */
export async function rename(api: Api, id: string, title: string) {
  const renamed = await api.mutation.rename({ id, title });
  return renamed && \`\${renamed.title} \${renamed.price}\`;
}

/** Renamed in the US, whatever the api's values. */
export async function renameInUS(api: Api, id: string, title: string) {
  const renamed = await api.mutation.rename({ id, title }, { directives: { inContext: { country: 'US' } } });
  return renamed && \`\${renamed.title} \${renamed.price}\`;
}

/** Renamed, a title and price shown while the mutation runs. */
export async function renameHoping(api: Api, id: string, title: string, price: string) {
  const renamed = await api.mutation.rename({ id, title }, { optimistic: { id, title, price } });
  return renamed && \`\${renamed.title} \${renamed.price}\`;
}

export async function renameHopingInUS(api: Api, id: string, title: string, price: string) {
  const renamed = await api.mutation.rename({ id, title }, {
    directives: { inContext: { country: 'US' } },
    optimistic: { id, title, price },
  });
  return renamed && \`\${renamed.title} \${renamed.price}\`;
}
`,
  'Prices.tsx': `import { startPages, startQuery, startSubscription } from './graphql';
import { product, products } from './change';

export function Price() {
  const found = startQuery(product, 'p1');
  return <p>{found?.title} {found?.price};</p>;
}

/** The same product in the US, whatever the api's values. */
export function PriceInUS() {
  const found = startQuery(product, 'p1', { directives: { inContext: { country: 'US' } } });
  return <p>{found?.title} {found?.price};</p>;
}

/** Written inline, in the US. */
export function Inline() {
  const found = startQuery({ directives: { inContext: { country: 'US' } } }).product({ id: 'p2' });
  return <p>{found?.price};</p>;
}

export function Feed() {
  const feed = startPages(products);
  return (
    <ul>
      {feed.pages.flatMap((page) => page.prices).map((price) => <li key={price}>{price};</li>)}
      {feed.hasMore && <button onClick={() => feed.loadMore()}>more</button>}
    </ul>
  );
}

export function Watch() {
  const latest = startSubscription().priceChanged({ id: 'p1' });
  return <p>{latest ? \`event \${latest.price}\` : 'waiting'};</p>;
}
`,
};

type Api = {
  client: Client;
  setDirectives(values: object): void;
  accept(result: unknown): void;
  watch(...args: unknown[]): (() => void) & { update(arg: unknown): void };
  pages(...args: unknown[]): AsyncIterable<{ prices: string[] }>;
};
type Change = {
  connect(options: object, given?: object): Api;
  product: unknown;
  products: unknown;
  rename(api: Api, id: string, title: string): Promise<string>;
  renameInUS(api: Api, id: string, title: string): Promise<string>;
  renameHoping(api: Api, id: string, title: string, price: string): Promise<string>;
  renameHopingInUS(api: Api, id: string, title: string, price: string): Promise<string>;
};
type Prices = Record<'Price' | 'PriceInUS' | 'Inline' | 'Feed' | 'Watch', unknown>;

let change: Change;
let prices: Prices;
/** The project's directory: its sources and the generated module, as the app's type checker sees them. */
let project: string;
beforeAll(async () => {
  const built = await build(
    'operation-directives-change',
    'react',
    SDL,
    FILES,
    'change.ts',
    CONFIG,
    [],
    (_compiler, root) => void (project = root),
  );
  change = built.exports as Change;
  prices = (await import(pathToFileURL(join(built.out, 'Prices.tsx')).href)) as Prices;
}, compileLimit(5));

const CANADA = { inContext: { country: 'CA' } };
const canadaApi = (fetch: typeof globalThis.fetch) =>
  change.connect({ url: 'http://127.0.0.1:9/graphql', fetch, preferGetMethod: false, directives: CANADA });

/** Renders the components under the client's Provider and a boundary. */
const mount = async (client: Client, ...components: unknown[]) => {
  const view = await viewOf('react', window as never);
  const { Provider, QueryBoundary } = view.bindings;
  view.render(
    h(
      Provider,
      { value: client },
      h(
        QueryBoundary,
        { pending: 'loading', fallback: (error: Error) => `failed: ${error.message}` },
        ...components.map((component) => h(component as never)),
      ),
    ),
  );
  return view;
};

/**
 * Every text the view showed while `check` was polled, split at `;`: what a part showed in between
 * (an overlay written into the other country's result) is seen, not only where it ended.
 */
const watching = (view: { text(): string }) => {
  const seen: string[][] = [];
  const until_ = (check: (parts: string[]) => void) =>
    until(() => {
      const parts = view.text().split(';');
      seen.push(parts);
      check(parts);
    });
  return { seen, until: until_ };
};

describe('isolation: an update in one set of values is written only into results asked in the same', () => {
  it("a mutation's result, sent in the api's values: the result in the US is not written, it is asked again", async () => {
    const { sent, fetch } = server();
    const api = canadaApi(fetch);
    const view = await mount(api.client, prices.Price, prices.PriceInUS);
    const shown = watching(view);
    try {
      await shown.until(([canada, us]) => expect([canada, us]).toEqual(['Kettle CA 10', 'Kettle US 10']));
      sent.length = 0;
      expect(await change.rename(api, 'p1', 'Kettle 2')).toBe('Kettle 2 CA 10');
      await shown.until(([canada, us]) => expect([canada, us]).toEqual(['Kettle 2 CA 10', 'Kettle 2 US 10']));
      // Never the Canadian price under the US one's.
      for (const [, us = ''] of shown.seen) expect(us).not.toMatch(/CA/);
      expect(sent.map((each) => [each.operation, each.country])).toEqual([
        ['change_rename_renameMutation', 'CA'],
        ['change_productQuery', 'US'],
      ]);
    } finally {
      view.unmount();
    }
  });

  it('a mutation sent with its own values (the US): written into the US result only, the Canadian one asked again', async () => {
    const { sent, fetch } = server();
    const api = canadaApi(fetch);
    const view = await mount(api.client, prices.Price, prices.PriceInUS);
    const shown = watching(view);
    try {
      await shown.until(([canada, us]) => expect([canada, us]).toEqual(['Kettle CA 10', 'Kettle US 10']));
      sent.length = 0;
      expect(await change.renameInUS(api, 'p1', 'Kettle 3')).toBe('Kettle 3 US 10');
      await shown.until(([canada, us]) => expect([canada, us]).toEqual(['Kettle 3 CA 10', 'Kettle 3 US 10']));
      for (const [canada = ''] of shown.seen) expect(canada).not.toMatch(/US/);
      expect(sent.map((each) => [each.operation, each.variables, each.country])).toEqual([
        ['change_renameInUS_renameMutation', { id: 'p1', title: 'Kettle 3', inContext_country: 'US' }, 'US'],
        ['change_productQuery', { id: 'p1', inContext_country: 'CA' }, 'CA'],
      ]);
    } finally {
      view.unmount();
    }
  });

  it("an optimistic value: shown in the results of the mutation's values only while it runs", async () => {
    const held = gate();
    const { fetch } = server({
      hold: (_request, operation) => (operation.includes('rename') ? held.promise : undefined),
    });
    const api = canadaApi(fetch);
    const view = await mount(api.client, prices.Price, prices.PriceInUS);
    const shown = watching(view);
    try {
      await shown.until(([canada, us]) => expect([canada, us]).toEqual(['Kettle CA 10', 'Kettle US 10']));
      const renamed = change.renameHoping(api, 'p1', 'Soon', 'CA soon');
      await shown.until(([canada, us]) => expect([canada, us]).toEqual(['Soon CA soon', 'Kettle US 10']));
      held.release();
      expect(await renamed).toBe('Soon CA 10');
      await shown.until(([canada, us]) => expect([canada, us]).toEqual(['Soon CA 10', 'Soon US 10']));
      for (const [, us = ''] of shown.seen) expect(us).not.toMatch(/CA/);
    } finally {
      view.unmount();
    }
  });

  it(
    'under Graphcache, a US mutation (past the normalized cache) makes the Canadian result of its types older: mounted again, it asks once',
    async () => {
      const { fetch, sent } = server();
      const api = change.connect({
        url: 'http://127.0.0.1:9/graphql',
        fetch,
        preferGetMethod: false,
        directives: CANADA,
        exchanges: [graphcache(), fetchExchange],
      });
      const first = await mount(api.client, prices.Price);
      try {
        await until(() => expect(first.text()).toBe('Kettle CA 10;'));
      } finally {
        first.unmount();
      }
      expect(await change.renameInUS(api, 'p1', 'Kettle 2')).toBe('Kettle 2 US 10');
      const again = await mount(api.client, prices.Price);
      try {
        await until(() => expect(again.text()).toBe('Kettle 2 CA 10;'));
        await new Promise((settle) => setTimeout(settle, 50));
        expect({ text: again.text(), sent: sent.map(({ operation, country }) => `${operation} ${country}`) }).toEqual({
          text: 'Kettle 2 CA 10;',
          sent: ['change_productQuery CA', 'change_renameInUS_renameMutation US', 'change_productQuery CA'],
        });
      } finally {
        again.unmount();
      }
    },
    compileLimit(1),
  );

  it(
    'an explicit US mutation overlays only the US reader and refetches only the Canadian reader',
    async () => {
      const held = gate();
      const { fetch, sent } = server({
        hold: (_request, operation) => (operation.includes('rename') ? held.promise : undefined),
      });
      const api = canadaApi(fetch);
      const view = await mount(api.client, prices.Price, prices.PriceInUS);
      try {
        await until(() => expect(view.text()).toBe('Kettle CA 10;Kettle US 10;'));
        sent.length = 0;
        const renamed = change.renameHopingInUS(api, 'p1', 'Soon', 'US soon');
        await until(() => expect(view.text()).toBe('Kettle CA 10;Soon US soon;'));
        expect(sent.map((each) => each.country)).toEqual(['US']);
        held.release();
        expect(await renamed).toBe('Soon US 10');
        await until(() => expect(view.text()).toBe('Soon CA 10;Soon US 10;'));
        expect(sent.map((each) => each.country)).toEqual(['US', 'CA']);
      } finally {
        held.release();
        view.unmount();
      }
    },
    compileLimit(1),
  );

  it("a subscription's event, in the api's values: written into the Canadian result, not the US one", async () => {
    const { fetch } = server();
    const streams = subscriptions({ priced: (country, id) => `${country ?? 'default'} ${id === 'p1' ? 11 : 21}` });
    // The app's exchanges given to connect: the US reader's own values are kept apart in a client TactiQL makes.
    const { client } = change.connect({
      url: 'http://127.0.0.1:9/graphql',
      fetch,
      preferGetMethod: false,
      directives: CANADA,
      exchanges: [
        cacheExchange,
        subscriptionExchange({ forwardSubscription: streams.forwardSubscription as never }),
        fetchExchange,
      ],
    });
    const view = await mount(client, prices.Price, prices.PriceInUS, prices.Watch);
    const shown = watching(view);
    try {
      await shown.until(([canada, us, event]) =>
        expect([canada, us, event]).toEqual(['Kettle CA 11', 'Kettle US 10', 'event CA 11']),
      );
      for (const [, us = ''] of shown.seen) expect(us).not.toMatch(/CA/);
      expect(streams.sent.map((each) => each.country)).toEqual(['CA']);
    } finally {
      view.unmount();
    }
  });

  it("api.accept() of a server action's result: taken to be in the api's values", async () => {
    const { fetch } = server();
    const api = canadaApi(fetch);
    const view = await mount(api.client, prices.Price, prices.PriceInUS);
    const shown = watching(view);
    try {
      await shown.until(([canada, us]) => expect([canada, us]).toEqual(['Kettle CA 10', 'Kettle US 10']));
      api.accept({ __typename: 'Product', id: 'p1', title: 'Accepted', price: 'CA 12' });
      await shown.until(([canada, us]) => expect([canada, us]).toEqual(['Accepted CA 12', 'Kettle US 10']));
    } finally {
      view.unmount();
    }
  });
});

describe('api.setDirectives(): what is on screen asks again with the new values', () => {
  it('queries and feeds ask again (`directives` in the request log); a call with its own values keeps them; equal values ask nothing', async () => {
    const { sent, fetch } = server();
    const api = canadaApi(fetch);
    const log = requestLog(api.client);
    const view = await mount(api.client, prices.Price, prices.Inline, prices.Feed);
    try {
      await until(() => expect(view.text()).toBe('Kettle CA 10;US 20;CA 10;more'));
      // The mount's effects (each call site's subscription, read from the cache) run after the commit shown.
      await new Promise((resolve) => setTimeout(resolve, 50));
      sent.length = 0;
      log.clear();
      api.setDirectives({ inContext: { country: 'US' } });
      await until(() => expect(view.text()).toBe('Kettle US 10;US 20;US 10;more'));
      // The effects of that commit too (the new feed's subscription of page one).
      await new Promise((resolve) => setTimeout(resolve, 50));
      // The query and the feed's first page, in the US; the call with its own values asks nothing.
      expect(sent.map((each) => [each.operation, each.variables]).sort()).toEqual([
        ['change_productQuery', { id: 'p1', inContext_country: 'US' }],
        ['change_productsPagesQuery', { after: null, inContext_country: 'US' }],
      ]);
      // The request log says why each was sent: the values of the operation directives changed.
      expect(log.lines.filter((line) => !line.endsWith('[cache]')).sort()).toEqual([
        'page change_productsPagesQuery (directives)',
        'query change_productQuery (directives)',
      ]);
      // Its reads of the cache too: the new feed's page one is subscribed to for the same reason, not as a mount.
      expect(log.lines.filter((line) => !line.includes('(directives)'))).toEqual([]);
      view.click('more');
      await until(() => expect(view.text()).toBe('Kettle US 10;US 20;US 10;US 20;'));
      sent.length = 0;
      api.setDirectives({ inContext: { country: 'US' } });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(sent).toEqual([]);
    } finally {
      log.stop();
      view.unmount();
    }
  });

  it("a change made in the commit that shows a query, before the query's effects run (a layout effect beside it): the query hears it", async () => {
    const { sent, fetch } = server();
    const api = canadaApi(fetch);
    // In Price's boundary: committed with Price's result, it changes the values before Price's effects subscribe.
    const SetsOnCommit = () => {
      useLayoutEffect(() => {
        api.setDirectives({ inContext: { country: 'US' } });
      }, []);
      return null;
    };
    const view = await mount(api.client, prices.Price, SetsOnCommit);
    try {
      await until(() => expect(view.text()).toBe('Kettle US 10;'));
      expect(sent.map((each) => each.country)).toEqual(['CA', 'US']);
    } finally {
      view.unmount();
    }
  });

  it('api.watch asks again; a loop of api.pages stays in the values it started with; a mutation after is sent with the new ones', async () => {
    const { sent, fetch } = server();
    const api = canadaApi(fetch);
    const shown: unknown[] = [];
    const log = requestLog(api.client);
    const stop = api.watch(change.product, 'p1', (state: { data?: { price: string } }) =>
      shown.push(state.data?.price),
    );
    try {
      await until(() => expect(shown.at(-1)).toBe('CA 10'));
      log.clear();
      api.setDirectives({ inContext: { country: 'US' } });
      await until(() => expect(shown.at(-1)).toBe('US 10'));
      expect(log.lines).toEqual(['query change_productQuery (directives)']);
    } finally {
      stop();
      log.stop();
    }
    api.setDirectives(CANADA);
    sent.length = 0;
    const pages: string[] = [];
    for await (const page of api.pages(change.products)) {
      pages.push(...page.prices);
      api.setDirectives({ inContext: { country: 'US' } });
    }
    expect(pages).toEqual(['CA 10', 'CA 20']);
    expect(await change.rename(api, 'p1', 'Kettle 4')).toBe('Kettle 4 US 10');
    expect(sent.map((each) => each.country)).toEqual(['CA', 'CA', 'US']);
  });

  it('a shared api refuses it; connect(client, { directives }) with other values says to use it', () => {
    const { fetch } = server();
    const shared = change.connect({
      url: 'http://127.0.0.1:9/shared',
      fetch,
      preferGetMethod: false,
      shared: true,
      directives: CANADA,
    });
    expect(() => shared.setDirectives({ inContext: { country: 'US' } })).toThrow(
      "tactiql: api.setDirectives() of a shared api (connect({ shared: true })) would change what every visitor's requests are sent with. " +
        'Its values are fixed at connect; give one call others with its directives option: startQuery({ directives: { inContext: { country } } }).',
    );
    const own = new Client({ url: 'http://127.0.0.1:9/graphql', fetch, exchanges: [cacheExchange, fetchExchange] });
    change.connect(own, { directives: CANADA });
    expect(() => change.connect(own, { directives: { inContext: { country: 'US' } } })).toThrow(
      "tactiql: connect(client, { directives }) gives a client other values of the config's operation directives than it sends already. " +
        'Change them with api.setDirectives(values): the queries on screen ask again with them.',
    );
  });
});

describe('api.setDirectives() with signals (Preact): a live query asks again', () => {
  it(
    'in the new values, for the same argument',
    async () => {
      const built = await build('operation-directives-change-live', 'preact', SDL, LIVE_FILES, 'live.ts', {
        ...CONFIG,
        signals: true,
      });
      const live = built.exports as { connect: Change['connect']; product: unknown; selected: { value: string } };
      const { effect } = await import('@preact/signals-core');
      const { sent, fetch } = server();
      const api = live.connect({
        url: 'http://127.0.0.1:9/graphql',
        fetch,
        preferGetMethod: false,
        directives: CANADA,
      }) as Api & { live(...args: unknown[]): { data: { value: { price: string } | undefined }; dispose(): void } };
      const log = requestLog(api.client);
      const query = api.live(live.product, live.selected);
      const stop = effect(() => void query.data.value);
      try {
        await until(() => expect(query.data.value?.price).toBe('CA 10'));
        log.clear();
        api.setDirectives({ inContext: { country: 'US' } });
        await until(() => expect(query.data.value?.price).toBe('US 10'));
        expect(sent.map((each) => each.country)).toEqual(['CA', 'US']);
        expect(log.lines).toEqual(['query live_productQuery (directives)']);
      } finally {
        log.stop();
        stop();
        query.dispose();
      }
    },
    compileLimit(5),
  );
});

describe("the types of a call's own values and of api.setDirectives()", () => {
  it(
    "take the config's directives with the schema's values, each argument optional; another directive or value does not compile",
    () => {
      const here = dirname(fileURLToPath(import.meta.url));
      const runtime = join(here, '..', 'src');
      const reactTypes = join(here, '..', 'node_modules', '@types', 'react');
      writeFileSync(
        join(project, 'src', 'Typed.ts'),
        `import { startQuery, type Api } from './graphql';
import { product } from './change';

export function typed(api: Api) {
  startQuery(product, 'p1', { directives: { inContext: { country: 'US' } } });
  startQuery(product, 'p1', { directives: { inContext: { language: 'FR' } } });
  // @ts-expect-error a value the schema does not have
  startQuery(product, 'p1', { directives: { inContext: { country: 'DE' } } });
  // @ts-expect-error a directive the config does not name
  startQuery(product, 'p1', { directives: { shop: { id: 's1' } } });
  api.setDirectives({ inContext: { country: 'US' } });
  // @ts-expect-error a value the schema does not have
  api.setDirectives({ inContext: { country: 'DE' } });
}
`,
      );
      writeFileSync(
        join(project, 'tsconfig.typed.json'),
        JSON.stringify({
          compilerOptions: {
            target: 'es2023',
            lib: ['es2023', 'dom'],
            module: 'esnext',
            jsx: 'react-jsx',
            moduleResolution: 'bundler',
            strict: true,
            noEmit: true,
            allowImportingTsExtensions: true,
            skipLibCheck: true,
            types: [],
            paths: {
              '@tactiql/runtime': [join(runtime, 'index.ts')],
              '@tactiql/runtime/*': [join(runtime, '*.ts')],
              react: [join(reactTypes, 'index.d.ts')],
              'react/*': [join(reactTypes, '*')],
            },
          },
          include: ['src'],
        }),
      );
      const output = tscDiagnostics(project, ['-p', join(project, 'tsconfig.typed.json')]);
      // The project's own modules (the mutation with its own values in change.ts too), not the runtime's sources it is mapped to.
      expect(output.split('\n').filter((line) => /^src\/.*error TS\d+/.test(line))).toEqual([]);
    },
    compileLimit(12),
  );
});
