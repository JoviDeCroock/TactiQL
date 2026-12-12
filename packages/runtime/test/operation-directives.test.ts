/**
 * The config's operation directives at run time (`operationDirectives: { inContext: ['country',
 * 'language'] }`): a project compiled by the tactiql compiler, its api made with
 * `connect({ url, directives })`, against an in-process server that prices by the `@inContext`
 * country it receives. Each way of asking sends the client's values as the operation's directive
 * variables; a value not given is not sent; two apis with other values never share a result.
 */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cacheExchange, Client, fetchExchange } from '@urql/core';
import { Window } from 'happy-dom';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { fingerprintsOf, type DirectiveValues } from '../src/directives.ts';
import { HydrateNow } from '../src/hydrate.ts';
import { HydrateClient } from '../src/hydrate-client.ts';
import { compileLimit } from '../../../vitest.shared.ts';
import { SchemaModel, schemaTable } from '../../compiler/src/index.ts';
import { mockClientOf, requestLog } from '../src/testing.ts';
import { build, viewOf } from './compiled-project.ts';
import { CONFIG, FILES, SDL, server, type Exports } from './operation-directives.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
}
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('operation directives: the client\'s values are sent with every operation', () => {
  let exports: Exports;
  let shop: { Shop: unknown };
  beforeAll(async () => {
    const built = await build('operation-directives', 'react', SDL, FILES, 'queries.ts', CONFIG);
    exports = built.exports as Exports;
    shop = (await import(pathToFileURL(join(built.out, 'Shop.tsx')).href)) as { Shop: unknown };
  }, compileLimit(5));

  const api = (fetch: typeof globalThis.fetch, directives?: Record<string, unknown>) =>
    exports.connect({ url: 'http://127.0.0.1:9/graphql', fetch, preferGetMethod: false, ...(directives ? { directives } : {}) });

  it('api.fetch sends the values given at connect; a value not given is not sent', async () => {
    const { sent, fetch } = server();
    const canada = api(fetch, { inContext: { country: 'CA' } });
    expect(await canada.fetch(exports.product, 'p1')).toMatchObject({ title: 'Kettle', price: 'CA 10' });
    expect(sent).toEqual([{ operation: 'queries_productQuery', variables: { id: 'p1', inContext_country: 'CA' }, country: 'CA' }]);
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
    view.render(view.h(Provider, { value: canada.client }, view.h(QueryBoundary, { pending: 'loading', fallback: (error: Error) => `failed: ${error.message}` }, view.h(shop.Shop, { id: 'p1' }))));
    try {
      await until(() => expect(view.text()).toBe('Kettle CA 10; CA 20CA 10more'));
      view.click('more');
      await until(() => expect(view.text()).toBe('Kettle CA 10; CA 20CA 10CA 20'));
      // In any order: the three queries of the render, then the feed's second page.
      const asked = sent.map((each) => [each.operation, each.variables]);
      expect(asked).toHaveLength(4);
      expect(asked).toEqual(expect.arrayContaining([
        // Written inline with a literal: its only variables are the directive's.
        ['ShopQuery', { inContext_country: 'CA' }],
        ['queries_productQuery', { id: 'p1', inContext_country: 'CA' }],
        ['queries_productsPagesQuery', { after: null, inContext_country: 'CA' }],
        ['queries_productsPagesQuery', { after: 'p1', inContext_country: 'CA' }],
      ]));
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

  it('development, in the browser: a boundary whose client sends other values than the server\'s api says which, never a value', async () => {
    const view = await viewOf('react', window as never);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // What a server whose api was made with CA and FR sent, the boundary's own values given.
    const payload = (directives: DirectiveValues | false) => ({
      results: {}, sentAt: Date.now(), config: { url: 'http://127.0.0.1:9/graphql', preferGetMethod: false, directives },
      directives: fingerprintsOf({ inContext: { country: 'CA', language: 'FR' } }),
    });
    try {
      view.render(view.h(HydrateClient, payload({ inContext: { country: 'US', language: 'FR' } }), 'us'));
      await until(() => expect(view.text()).toBe('us'));
      view.render(view.h(HydrateClient, payload({ inContext: { country: 'CA', language: 'FR' } }), 'ca'));
      await until(() => expect(view.text()).toBe('ca'));
      view.render(view.h(HydrateClient, payload(false), 'none'));
      await until(() => expect(view.text()).toBe('none'));
      const said = warn.mock.calls.map(([message]) => String(message)).filter((message) => message.includes('operation directives'));
      expect(said.map((message) => /sent (.*?) of the config's/.exec(message)?.[1])).toEqual(['inContext.country', 'inContext.country, inContext.language']);
      for (const message of said) expect(message).not.toMatch(/\b(CA|US|FR)\b/);
    } finally {
      warn.mockRestore();
      view.unmount();
    }
  });

  it('a client the app made itself: connect(client, { directives }) gives it the values, once', async () => {
    const { sent, fetch } = server();
    const own = new Client({ url: 'http://127.0.0.1:9/graphql', fetch, preferGetMethod: false, exchanges: [cacheExchange, fetchExchange] });
    const api = exports.connect(own, { directives: { inContext: { country: 'US' } } });
    expect(await api.fetch(exports.product, 'p1')).toEqual({ title: 'Kettle', price: 'US 10' });
    // The same client: the same api, the same values (again, or not said).
    expect(exports.connect(own, { directives: { inContext: { country: 'US' } } })).toBe(api);
    expect(exports.connect(own)).toBe(api);
    expect(() => exports.connect(own, { directives: { inContext: { country: 'CA' } } })).toThrow(
      'tactiql: connect(client, { directives }) gives a client other values of the config\'s operation directives than it sends already: ' +
        'its cache holds results of those. Make a client for the other values (connect({ url, directives })).');
    expect(sent.map((each) => each.variables)).toEqual([{ id: 'p1', inContext_country: 'US' }]);
  });

  it('a mutation is sent with them', async () => {
    const { sent, fetch } = server();
    const us = api(fetch, { inContext: { country: 'US', language: 'EN' } });
    expect(await exports.rename(us, 'p1', 'Kettle 2')).toEqual({ title: 'Kettle 2', price: 'US 10' });
    expect(sent.map((each) => [each.operation, each.variables])).toEqual([
      ['queries_rename_renameMutation', { id: 'p1', title: 'Kettle 2', inContext_country: 'US', inContext_language: 'EN' }],
    ]);
  });
});

// The types: `<Hydrate api>` of an api whose type has the config's operation directives (the
// generated `Api`'s `'~directives'`) requires `directives`, of their types, or `false`.
type ShopApi = { readonly client: Client; readonly '~directives'?: { readonly inContext?: { readonly country?: 'CA' | 'US' | null } } };
export const typed = (shopApi: ShopApi, plainApi: { readonly client: Client }) => [
  // @ts-expect-error `directives` is required: what the browser's client sends
  HydrateNow({ api: shopApi }),
  HydrateNow({ api: shopApi, directives: { inContext: { country: 'CA' } } }),
  HydrateNow({ api: shopApi, directives: false }),
  // @ts-expect-error a value the schema does not have
  HydrateNow({ api: shopApi, directives: { inContext: { country: 'FR' } } }),
  HydrateNow({ api: plainApi }),
];
