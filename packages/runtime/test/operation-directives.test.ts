/**
 * The config's operation directives at run time (`operationDirectives: { inContext: ['country',
 * 'language'] }`): a project compiled by the tactiql compiler, its api made with
 * `connect({ url, directives })`, against an in-process server that prices by the `@inContext`
 * country it receives. Each way of asking sends the client's values as the operation's directive
 * variables; a value not given is not sent; two apis with other values never share a result.
 */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildSchema, graphql, parse, getOperationAST, valueFromAST, type GraphQLDirective } from 'graphql';
import { Window } from 'happy-dom';
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { SchemaModel, schemaTable } from '../../compiler/src/index.ts';
import { mockClientOf, requestLog } from '../src/testing.ts';
import { build, viewOf } from './compiled-project.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
}
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SDL = `
enum CountryCode { CA US }
enum LanguageCode { EN FR }
directive @inContext(country: CountryCode, language: LanguageCode) on QUERY | MUTATION
type Query {
  product(id: ID!): Product
  products(first: Int!, after: String): ProductConnection!
}
type Product { id: ID! title: String! price: String! }
type ProductConnection { edges: [ProductEdge!]! pageInfo: PageInfo! }
type ProductEdge { cursor: String! node: Product! }
type PageInfo { hasNextPage: Boolean! endCursor: String }
type Mutation { rename(id: ID!, title: String!): Product }
type Subscription { priceChanged(id: ID!): Product }
`;
const schema = buildSchema(SDL);

const FILES: Record<string, string> = {
  'queries.ts': `import { connect, defineQuery, definePages, type Api } from './graphql';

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

export async function rename(api: Api, id: string, title: string) {
  const renamed = await api.mutation.rename({ id, title });
  return renamed && { title: renamed.title, price: renamed.price };
}
`,
  // In components: a definition, a query written inline, and a feed whose next page is asked by a click.
  'Shop.tsx': `import { startPages, startQuery } from './graphql';
import { product, products } from './queries';

export function Shop({ id }: { id: string }) {
  const defined = startQuery(product, id);
  const inline = startQuery().product({ id: 'p2' });
  const feed = startPages(products);
  return (
    <div>
      <p>{defined?.title} {defined?.price}; {inline?.price}</p>
      <ul>{feed.pages.flatMap((page) => page.prices).map((price) => <li key={price}>{price}</li>)}</ul>
      {feed.hasMore && <button onClick={() => feed.loadMore()}>more</button>}
    </div>
  );
}
`,
};

const titles: Record<string, string> = { p1: 'Kettle', p2: 'Teapot' };
/** Prices by country: what the server answers depends on the @inContext it was sent. */
const price = (country: string | undefined, id: string) => `${country ?? 'default'} ${id === 'p1' ? 10 : 20}`;

interface Sent { operation: string; variables: Record<string, unknown>; country: string | undefined }

/** An in-process server: each request's operation, variables and the @inContext country it read. */
function server() {
  const sent: Sent[] = [];
  const inContext = schema.getDirective('inContext') as GraphQLDirective;
  const fetch = async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { query: string; variables?: Record<string, unknown>; operationName?: string };
    const document = parse(body.query);
    const operation = getOperationAST(document, body.operationName);
    const node = operation?.directives?.find((directive) => directive.name.value === 'inContext');
    const argument = node?.arguments?.find((each) => each.name.value === 'country');
    const country = argument ? (valueFromAST(argument.value, inContext.args.find((arg) => arg.name === 'country')!.type, body.variables) as string | undefined) : undefined;
    sent.push({ operation: operation?.name?.value ?? '', variables: body.variables ?? {}, country });
    const product = (id: string) => (titles[id] ? { id, title: titles[id], price: price(country, id) } : null);
    const ids = Object.keys(titles);
    const rootValue = {
      product: ({ id }: { id: string }) => product(id),
      products: ({ first, after }: { first: number; after?: string | null }) => {
        const start = after ? ids.indexOf(after) + 1 : 0;
        const slice = ids.slice(start, start + first);
        return { edges: slice.map((id) => ({ cursor: id, node: product(id) })), pageInfo: { hasNextPage: start + first < ids.length, endCursor: slice.at(-1) ?? null } };
      },
      rename: ({ id, title }: { id: string; title: string }) => ({ ...product(id), title }),
    };
    const result = await graphql({ schema, source: body.query, variableValues: body.variables, rootValue });
    return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
  };
  return { sent, fetch: fetch as typeof globalThis.fetch };
}

type Exports = {
  connect: (options: object) => any;
  product: unknown;
  products: unknown;
  rename: (api: unknown, id: string, title: string) => Promise<unknown>;
};

describe('operation directives: the client\'s values are sent with every operation', () => {
  let exports: Exports;
  let shop: { Shop: unknown };
  beforeAll(async () => {
    const built = await build('operation-directives', 'react', SDL, FILES, 'queries.ts', { operationDirectives: { inContext: ['country', 'language'] } });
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

  it('a mutation is sent with them', async () => {
    const { sent, fetch } = server();
    const us = api(fetch, { inContext: { country: 'US', language: 'EN' } });
    expect(await exports.rename(us, 'p1', 'Kettle 2')).toEqual({ title: 'Kettle 2', price: 'US 10' });
    expect(sent.map((each) => [each.operation, each.variables])).toEqual([
      ['queries_rename_renameMutation', { id: 'p1', title: 'Kettle 2', inContext_country: 'US', inContext_language: 'EN' }],
    ]);
  });
});
