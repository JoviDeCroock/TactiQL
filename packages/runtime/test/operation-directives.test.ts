/**
 * The config's operation directives at run time (`operationDirectives: { inContext: ['country',
 * 'language'] }`): a project compiled by the tactiql compiler, its api made with
 * `connect({ url, directives })`, against an in-process server that prices by the `@inContext`
 * country it receives. Each way of asking sends the client's values as the operation's directive
 * variables; a value not given is not sent; two apis with other values never share a result.
 */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cacheExchange, Client, fetchExchange, subscriptionExchange } from '@urql/core';
import { Window } from 'happy-dom';
import { createElement as h } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { fingerprintsOf, type DirectiveValues } from '../src/directives.ts';
import { HydrateNow } from '../src/hydrate.ts';
import { fetchQuery, type OperationArtifact } from '../src/index.ts';
import { HydrateClient } from '../src/hydrate-client.ts';
import { compileLimit } from '../../../vitest.shared.ts';
import { SchemaModel, schemaTable } from '../../compiler/src/index.ts';
import { mockClientOf, requestLog } from '../src/testing.ts';
import { build, viewOf } from './compiled-project.ts';
import { CONFIG, FILES, LIVE_FILES, SDL, server, subscriptions, type Exports } from './operation-directives.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("operation directives: the client's values are sent with every operation", () => {
  let exports: Exports;
  let shop: { Shop: unknown };
  let more: { ProductPage: unknown; Row: unknown; Watch: unknown };
  beforeAll(async () => {
    const built = await build('operation-directives', 'react', SDL, FILES, 'queries.ts', CONFIG);
    exports = built.exports as Exports;
    shop = (await import(pathToFileURL(join(built.out, 'Shop.tsx')).href)) as { Shop: unknown };
    more = (await import(pathToFileURL(join(built.out, 'More.tsx')).href)) as typeof more;
  }, compileLimit(5));

  const api = (fetch: typeof globalThis.fetch, directives?: Record<string, unknown>) =>
    exports.connect({
      url: 'http://127.0.0.1:9/graphql',
      fetch,
      preferGetMethod: false,
      ...(directives ? { directives } : {}),
    });

  it('api.fetch sends the values given at connect; a value not given is not sent', async () => {
    const { sent, fetch } = server();
    const canada = api(fetch, { inContext: { country: 'CA' } });
    expect(await canada.fetch(exports.product, 'p1')).toMatchObject({ title: 'Kettle', price: 'CA 10' });
    expect(sent).toEqual([
      { operation: 'queries_productQuery', variables: { id: 'p1', inContext_country: 'CA' }, country: 'CA' },
    ]);
  });

  it('without values nothing is sent for them: the directive is in the document, its arguments absent', async () => {
    const { sent, fetch } = server();
    expect(await api(fetch).fetch(exports.product, 'p1')).toMatchObject({ price: 'default 10' });
    expect(sent.map((each) => each.variables)).toEqual([{ id: 'p1' }]);
  });

  it('two apis with other values each get their own result; a preload is sent with them', async () => {
    const { sent, fetch } = server();
    const canada = api(fetch, { inContext: { country: 'CA', language: 'FR' } });
    const us = api(fetch, { inContext: { country: 'US' } });
    await canada.preload(exports.product, 'p2');
    expect(await us.fetch(exports.product, 'p2')).toMatchObject({ price: 'US 20' });
    expect(await canada.fetch(exports.product, 'p2')).toMatchObject({ price: 'CA 20' });
    expect(sent.map((each) => [each.variables, each.country])).toEqual([
      [{ id: 'p2', inContext_country: 'CA', inContext_language: 'FR' }, 'CA'],
      [{ id: 'p2', inContext_country: 'US' }, 'US'],
      [{ id: 'p2', inContext_country: 'CA', inContext_language: 'FR' }, 'CA'],
    ]);
  });

  it('every page of a feed is asked with them', async () => {
    const { sent, fetch } = server();
    const canada = api(fetch, { inContext: { country: 'CA' } });
    const prices: string[] = [];
    for await (const page of canada.pages(exports.products)) prices.push(...(page as { prices: string[] }).prices);
    expect(prices).toEqual(['CA 10', 'CA 20']);
    expect(sent.map((each) => each.variables)).toEqual([
      { after: null, inContext_country: 'CA' },
      { after: 'p1', inContext_country: 'CA' },
    ]);
  });

  it('in components: startQuery of a definition and inline, and each page of startPages', async () => {
    const { sent, fetch } = server();
    const canada = api(fetch, { inContext: { country: 'CA' } });
    const view = await viewOf('react', window as never);
    const { Provider, QueryBoundary } = view.bindings;
    view.render(
      view.h(
        Provider,
        { value: canada.client },
        view.h(
          QueryBoundary,
          { pending: 'loading', fallback: (error: Error) => `failed: ${error.message}` },
          view.h(shop.Shop, { id: 'p1' }),
        ),
      ),
    );
    try {
      await until(() => expect(view.text()).toBe('Kettle CA 10; CA 20CA 10more'));
      view.click('more');
      await until(() => expect(view.text()).toBe('Kettle CA 10; CA 20CA 10CA 20'));
      // In any order: the three queries of the render, then the feed's second page.
      const asked = sent.map((each) => [each.operation, each.variables]);
      expect(asked).toHaveLength(4);
      expect(asked).toEqual(
        expect.arrayContaining([
          // Written inline with a literal: its only variables are the directive's.
          ['ShopQuery', { inContext_country: 'CA' }],
          ['queries_productQuery', { id: 'p1', inContext_country: 'CA' }],
          ['queries_productsPagesQuery', { after: null, inContext_country: 'CA' }],
          ['queries_productsPagesQuery', { after: 'p1', inContext_country: 'CA' }],
        ]),
      );
    } finally {
      view.unmount();
    }
  });

  it('mockClient(fixture, { directives }) sends them, and the request log shows them; none by default', async () => {
    const table = schemaTable(SchemaModel.fromSDL(SDL));
    const fixture = { query: { product: ({ id }: { id: string }) => ({ id, title: 'Kettle', price: 'fixture' }) } };
    const ask = async (options: Record<string, unknown>) => {
      const client = mockClientOf(table, fixture, options);
      const log = requestLog(client);
      expect(await exports.connect(client).fetch(exports.product, 'p1')).toEqual({ title: 'Kettle', price: 'fixture' });
      return log.map((entry) => [entry.operation, entry.variables]);
    };
    expect(await ask({ directives: { inContext: { country: 'CA', language: 'FR' } } })).toEqual([
      ['queries_productQuery', { id: 'p1', inContext_country: 'CA', inContext_language: 'FR' }],
    ]);
    expect(await ask({})).toEqual([['queries_productQuery', { id: 'p1' }]]);
  });

  it("development, in the browser: a boundary whose client sends other values than the server's api says which, never a value", async () => {
    const view = await viewOf('react', window as never);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // What a server whose api was made with CA and FR sent, the boundary's own values given.
    const payload = (directives: DirectiveValues | false) => ({
      results: {},
      sentAt: Date.now(),
      config: { url: 'http://127.0.0.1:9/graphql', preferGetMethod: false, directives },
      directives: fingerprintsOf({ inContext: { country: 'CA', language: 'FR' } }),
    });
    try {
      view.render(view.h(HydrateClient, payload({ inContext: { country: 'US', language: 'FR' } }), 'us'));
      await until(() => expect(view.text()).toBe('us'));
      view.render(view.h(HydrateClient, payload({ inContext: { country: 'CA', language: 'FR' } }), 'ca'));
      await until(() => expect(view.text()).toBe('ca'));
      view.render(view.h(HydrateClient, payload(false), 'none'));
      await until(() => expect(view.text()).toBe('none'));
      const said = warn.mock.calls
        .map(([message]) => String(message))
        .filter((message) => message.includes('operation directives'));
      expect(said.map((message) => /sent (.*?) of the config's/.exec(message)?.[1])).toEqual([
        'inContext.country',
        'inContext.country, inContext.language',
      ]);
      for (const message of said) expect(message).not.toMatch(/\b(CA|US|FR)\b/);
    } finally {
      warn.mockRestore();
      view.unmount();
    }
  });

  it('a client the app made itself: connect(client, { directives }) gives it the values, once', async () => {
    const { sent, fetch } = server();
    const own = new Client({
      url: 'http://127.0.0.1:9/graphql',
      fetch,
      preferGetMethod: false,
      exchanges: [cacheExchange, fetchExchange],
    });
    const api = exports.connect(own, { directives: { inContext: { country: 'US' } } });
    expect(await api.fetch(exports.product, 'p1')).toEqual({ title: 'Kettle', price: 'US 10' });
    // The same client: the same api, the same values (again, or not said).
    expect(exports.connect(own, { directives: { inContext: { country: 'US' } } })).toBe(api);
    expect(exports.connect(own)).toBe(api);
    expect(() => exports.connect(own, { directives: { inContext: { country: 'CA' } } })).toThrow(
      "tactiql: connect(client, { directives }) gives a client other values of the config's operation directives than it sends already. " +
        'Change them with api.setDirectives(values): the queries on screen ask again with them.',
    );
    expect(sent.map((each) => each.variables)).toEqual([{ id: 'p1', inContext_country: 'US' }]);
  });

  it("a client the app made itself refuses other values (a call's own, api.setDirectives()); connect(options) with its exchanges takes them", async () => {
    const { sent, fetch } = server();
    const exchanges = [cacheExchange, fetchExchange];
    const own = new Client({ url: 'http://127.0.0.1:9/graphql', fetch, preferGetMethod: false, exchanges });
    const api = exports.connect(own, { directives: { inContext: { country: 'US' } } });
    const fetchIn = (on: typeof api, country: string) =>
      (on.fetch as (definition: unknown, arg: string, options: object) => Promise<unknown>)(exports.product, 'p1', {
        directives: { inContext: { country } },
      });
    const fix =
      "Let connect make the client from options instead, with the app's own exchanges: " +
      "connect({ url, exchanges: [/* the app's */], directives: { /* the values */ } }).";
    // In production too: what a normalized cache would answer is no development warning.
    await expect(fetchIn(api, 'CA')).rejects.toThrow(
      "tactiql: The directives option of a call of queries_productQuery gives other values of the config's operation directives than its " +
        "client's, and the client is one the app made (connect(client) of a urql Client): TactiQL keeps results in other values apart only " +
        'in a client it makes, and a normalized cache (Graphcache) in this one would answer the readers of one set of values with the ' +
        `other's data. ${fix}`,
    );
    expect(() => api.setDirectives({ inContext: { country: 'CA' } })).toThrow(
      `tactiql: api.setDirectives() gives other values of the config's operation directives than its client's, and the client is one the app made`,
    );
    expect(() => api.setDirectives({ inContext: { country: 'CA' } })).toThrow(fix);
    // Its own values again: nothing other, nothing refused.
    expect(await fetchIn(api, 'US')).toEqual({ title: 'Kettle', price: 'US 10' });
    api.setDirectives({ inContext: { country: 'US' } });
    // The same exchanges given to connect: a client TactiQL makes, which keeps other values apart.
    const made = exports.connect({
      url: 'http://127.0.0.1:9/graphql',
      fetch,
      preferGetMethod: false,
      exchanges,
      directives: { inContext: { country: 'US' } },
    });
    expect(await fetchIn(made, 'CA')).toEqual({ title: 'Kettle', price: 'CA 10' });
    made.setDirectives({ inContext: { country: 'CA' } });
    expect(await made.fetch(exports.product, 'p2')).toEqual({ title: 'Teapot', price: 'CA 20' });
    expect(sent.map((each) => each.country)).toEqual(['US', 'CA', 'CA']);
  });

  /** Renders `children` under the client's Provider and a boundary; `stop` unmounts. */
  const mount = async (client: Client, ...children: unknown[]) => {
    const view = await viewOf('react', window as never);
    const { Provider, QueryBoundary } = view.bindings;
    view.render(
      view.h(
        Provider,
        { value: client },
        view.h(
          QueryBoundary,
          { pending: 'loading', fallback: (error: Error) => `failed: ${error.message}` },
          ...children,
        ),
      ),
    );
    return view;
  };

  it('a <Later> retry is sent with the values its query was sent with', async () => {
    const { sent, fetch } = server({ failReviews: (request) => request === 0 });
    const canada = api(fetch, { inContext: { country: 'CA' } });
    const view = await mount(canada.client, h(more.ProductPage as never, { id: 'p1' }));
    try {
      await until(() => expect(view.text()).toBe('Kettle CA 10Again'));
      view.click('Again');
      await until(() => expect(view.text()).toBe('Kettle CA 10great in CA'));
      expect(sent.map((each) => [each.operation, each.variables, each.country])).toEqual([
        ['More_ProductPageQuery', { id: 'p1', inContext_country: 'CA' }, 'CA'],
        ['More_ProductPage_Reviews_retry', { key: 'p1', inContext_country: 'CA' }, 'CA'],
      ]);
    } finally {
      view.unmount();
    }
  });

  it('a Provider of a client the app made, given values with connect(client, { directives }): its queries, an object read again by its key, its subscriptions', async () => {
    const { sent, fetch } = server();
    const streams = subscriptions();
    const own = new Client({
      url: 'http://127.0.0.1:9/graphql',
      fetch,
      preferGetMethod: false,
      exchanges: [
        cacheExchange,
        subscriptionExchange({ forwardSubscription: streams.forwardSubscription as never }),
        fetchExchange,
      ],
    });
    const us = exports.connect(own, { directives: { inContext: { country: 'US' } } });
    const view = await mount(own, h(more.Row as never, {}), h(more.Watch as never, { id: 'p2' }));
    try {
      await until(() => expect(view.text()).toBe('Kettle US 10US 20'));
      expect(sent.map((each) => [each.operation, each.variables, each.country])).toEqual([
        ['More_RowQuery', { inContext_country: 'US' }, 'US'],
        // node(id:), under `@include(if: $keyed)`.
        ['More_PriceQuery', { id: 'p1', keyed: true, inContext_country: 'US' }, 'US'],
      ]);
      // The component's subscription, and one the code starts (api.subscription).
      expect(await exports.firstPrice(us, 'p1')).toBe('US 10');
      expect(streams.sent.map((each) => [each.operation, each.variables, each.country])).toEqual([
        ['More_Watch_priceChangedSubscription', { id: 'p2', inContext_country: 'US' }, 'US'],
        ['queries_firstPrice_priceChangedSubscription', { id: 'p1', inContext_country: 'US' }, 'US'],
      ]);
    } finally {
      view.unmount();
    }
  });

  it('api.watch, for each argument, and fetchQuery', async () => {
    const { sent, fetch } = server();
    const canada = api(fetch, { inContext: { country: 'CA' } });
    const prices: unknown[] = [];
    const watching = canada.watch(exports.product, 'p1', (state: { data?: { price: string } }) =>
      prices.push(state.data?.price),
    );
    try {
      await until(() => expect(prices.at(-1)).toBe('CA 10'));
      watching.update('p2');
      await until(() => expect(prices.at(-1)).toBe('CA 20'));
    } finally {
      watching();
    }
    const definition = exports.product as { artifact: OperationArtifact };
    // The raw data: the root field under its alias.
    expect(
      Object.values(
        await fetchQuery<object>(canada.client, definition.artifact, { id: 'p1' }, { requestPolicy: 'network-only' }),
      ),
    ).toEqual([expect.objectContaining({ price: 'CA 10' })]);
    expect(sent.map((each) => each.variables)).toEqual([
      { id: 'p1', inContext_country: 'CA' },
      { id: 'p2', inContext_country: 'CA' },
      { id: 'p1', inContext_country: 'CA' },
    ]);
  });

  it('a mutation is sent with them', async () => {
    const { sent, fetch } = server();
    const us = api(fetch, { inContext: { country: 'US', language: 'EN' } });
    expect(await exports.rename(us, 'p1', 'Kettle 2')).toEqual({ title: 'Kettle 2', price: 'US 10' });
    expect(sent.map((each) => [each.operation, each.variables])).toEqual([
      [
        'queries_rename_renameMutation',
        { id: 'p1', title: 'Kettle 2', inContext_country: 'US', inContext_language: 'EN' },
      ],
    ]);
  });
});

describe('operation directives with signals (Preact): api.live', () => {
  it(
    'a live query is sent with them, for each value of its signal',
    async () => {
      const built = await build('operation-directives-live', 'preact', SDL, LIVE_FILES, 'live.ts', {
        ...CONFIG,
        signals: true,
      });
      const live = built.exports as { connect: Exports['connect']; product: unknown; selected: { value: string } };
      const { effect } = await import('@preact/signals-core');
      const { sent, fetch } = server();
      const canada = live.connect({
        url: 'http://127.0.0.1:9/graphql',
        fetch,
        preferGetMethod: false,
        directives: { inContext: { country: 'CA' } },
      });
      const query = canada.live(live.product, live.selected) as {
        data: { value: { price: string } | undefined };
        dispose(): void;
      };
      const stop = effect(() => void query.data.value);
      try {
        await until(() => expect(query.data.value?.price).toBe('CA 10'));
        live.selected.value = 'p2';
        await until(() => expect(query.data.value?.price).toBe('CA 20'));
        expect(sent.map((each) => [each.variables, each.country])).toEqual([
          [{ id: 'p1', inContext_country: 'CA' }, 'CA'],
          [{ id: 'p2', inContext_country: 'CA' }, 'CA'],
        ]);
      } finally {
        stop();
        query.dispose();
      }
    },
    compileLimit(5),
  );
});

// The types: `<Hydrate api>` of an api whose type has the config's operation directives (the
// generated `Api`'s `'~directives'`) requires `directives`, of their types, or `false`.
type ShopApi = {
  readonly client: Client;
  readonly '~directives'?: { readonly inContext?: { readonly country?: 'CA' | 'US' | null } };
};
export const typed = (shopApi: ShopApi, plainApi: { readonly client: Client }) => [
  // @ts-expect-error `directives` is required: what the browser's client sends
  HydrateNow({ api: shopApi }),
  HydrateNow({ api: shopApi, directives: { inContext: { country: 'CA' } } }),
  HydrateNow({ api: shopApi, directives: false }),
  // @ts-expect-error a value the schema does not have
  HydrateNow({ api: shopApi, directives: { inContext: { country: 'FR' } } }),
  HydrateNow({ api: plainApi }),
];
