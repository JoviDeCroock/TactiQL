/**
 * The project of the operation-directives tests: a schema with `@inContext`, modules that ask it
 * every way, and an in-process server that prices by the country it receives.
 */
import { buildSchema, graphql, parse, getOperationAST, valueFromAST, type GraphQLDirective } from 'graphql';

export const SDL = `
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

export const FILES: Record<string, string> = {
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
export function server() {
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

/** The compiler's config of the project. */
export const CONFIG = { operationDirectives: { inContext: ['country', 'language'] } };

export type Exports = {
  connect: (options: object, given?: { directives?: object }) => any;
  product: unknown;
  products: unknown;
  rename: (api: unknown, id: string, title: string) => Promise<unknown>;
};

