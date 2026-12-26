/**
 * The project of the operation-directives tests: a schema with `@inContext`, modules that ask it
 * every way, and an in-process server that prices by the country it receives: it answers `@defer`
 * in parts (`multipart/mixed`) and runs subscriptions (`forwardSubscription`).
 */
import {
  buildSchema,
  experimentalExecuteIncrementally,
  getOperationAST,
  parse,
  subscribe,
  valueFromAST,
  type ExecutionResult,
  type GraphQLDirective,
  type OperationDefinitionNode,
} from 'graphql';

export const SDL = `
directive @defer(label: String, if: Boolean! = true) on FRAGMENT_SPREAD | INLINE_FRAGMENT
enum CountryCode { CA US }
enum LanguageCode { EN FR }
directive @inContext(country: CountryCode, language: LanguageCode) on QUERY | MUTATION | SUBSCRIPTION
interface Node { id: ID! }
type Query {
  node(id: ID!): Node
  product(id: ID!): Product
  products(first: Int!, after: String): ProductConnection!
  shop: Shop
}
type Shop { name: String! }
type Product implements Node { id: ID! title: String! price: String! reviews(first: Int!, offset: Int): [Review!]! }
type Review { id: ID! body: String! }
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

/** The first price a subscription tells of. */
export async function firstPrice(api: Api, id: string) {
  for await (const changed of api.subscription.priceChanged({ id })) return changed?.price;
  return undefined;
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
  // A part that may come later (its retry), an object read again by its key, a subscription.
  'More.tsx': `import { Later, startQuery, startSubscription, type Product } from './graphql';

function Reviews({ product }: { product: Product }) {
  return <ul>{product.reviews({ first: 5 }).map((review) => <li key={review.id}>{review.body}</li>)}</ul>;
}

export function ProductPage({ id }: { id: string }) {
  const product = startQuery().product({ id });
  if (!product) return <p>Not found</p>;
  return (
    <article>
      <h1>{product.title} {product.price}</h1>
      <Later pending="…" fallback={(_error, retry) => <button onClick={retry}>Again</button>}>
        <Reviews product={product} />
      </Later>
    </article>
  );
}

function Price({ product }: { product: Product }) {
  const again = startQuery(product);
  return <span>{again.price}</span>;
}

export function Row() {
  const product = startQuery().product({ id: 'p1' });
  return product && <p>{product.title} <Price product={product} /></p>;
}

export function Watch({ id }: { id: string }) {
  const latest = startSubscription().priceChanged({ id });
  return <p>{latest ? latest.price : 'waiting'}</p>;
}
`,
};

/** The same definition in a project with signals (Preact): \`api.live\`. */
export const LIVE_FILES: Record<string, string> = {
  'live.ts': `import { signal } from '@preact/signals';
import { connect, defineQuery } from './graphql';

export { connect };

export const product = defineQuery((query, id: string) => {
  const found = query.product({ id });
  return found && { title: found.title, price: found.price };
});

export const selected = signal('p1');
`,
};

const titles: Record<string, string> = { p1: 'Kettle', p2: 'Teapot' };
/** Prices by country: what the server answers depends on the @inContext it was sent. */
const price = (country: string | undefined, id: string) => `${country ?? 'default'} ${id === 'p1' ? 10 : 20}`;

export interface Sent {
  operation: string;
  variables: Record<string, unknown>;
  country: string | undefined;
}

const inContext = schema.getDirective('inContext') as GraphQLDirective;
/** The country an operation's @inContext reads, with these variables. */
function countryOf(
  operation: OperationDefinitionNode | null | undefined,
  variables: Record<string, unknown> | undefined,
): string | undefined {
  const node = operation?.directives?.find((directive) => directive.name.value === 'inContext');
  const argument = node?.arguments?.find((each) => each.name.value === 'country');
  return argument
    ? (valueFromAST(argument.value, inContext.args.find((arg) => arg.name === 'country')!.type, variables) as
        | string
        | undefined)
    : undefined;
}

/** A product as the server answers it in a country; its reviews fail when `fails()` says so. */
function productIn(
  country: string | undefined,
  id: string,
  fails: () => boolean = () => false,
  names: Record<string, string> = titles,
  priced = price,
) {
  if (!names[id]) return null;
  const reviews = ({ offset }: { offset?: number }) => {
    if (fails()) throw new Error(`the reviews of ${id} failed`);
    if (offset !== undefined) {
      return offset < 2 ? [{ id: `r-${id}-${offset}`, body: `review ${offset + 1} in ${country ?? 'default'}` }] : [];
    }
    return [{ id: `r-${id}`, body: `great in ${country ?? 'default'}` }];
  };
  return { __typename: 'Product', id, title: names[id], price: priced(country, id), reviews };
}

/**
 * An in-process server: each request's operation, variables and the @inContext country it read.
 * A query with `@defer` is answered in parts; `failReviews(request)` fails a product's reviews (a
 * `<Later>`'s part) in the request of that number (from 0). A rename is kept (`names`); `hold(request)`
 * keeps the response of that request until the promise it returns settles.
 */
export function server(
  options: {
    failReviews?: (request: number) => boolean;
    hold?: (request: number, operation: string) => Promise<void> | undefined;
  } = {},
) {
  const sent: Sent[] = [];
  const names = { ...titles };
  const fetch = async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as {
      query: string;
      variables?: Record<string, unknown>;
      operationName?: string;
    };
    const document = parse(body.query);
    const operation = getOperationAST(document, body.operationName);
    const country = countryOf(operation, body.variables);
    const number = sent.push({ operation: operation?.name?.value ?? '', variables: body.variables ?? {}, country }) - 1;
    await options.hold?.(number, operation?.name?.value ?? '');
    const product = (id: string) => productIn(country, id, () => !!options.failReviews?.(number), names);
    const ids = Object.keys(names);
    const rootValue = {
      node: ({ id }: { id: string }) => product(id),
      product: ({ id }: { id: string }) => product(id),
      shop: () => ({ name: `Shop ${country ?? 'default'}` }),
      products: ({ first, after }: { first: number; after?: string | null }) => {
        const start = after ? ids.indexOf(after) + 1 : 0;
        const slice = ids.slice(start, start + first);
        return {
          edges: slice.map((id) => ({ cursor: id, node: product(id) })),
          pageInfo: { hasNextPage: start + first < ids.length, endCursor: slice.at(-1) ?? null },
        };
      },
      rename: ({ id, title }: { id: string; title: string }) => {
        if (names[id]) names[id] = title;
        return product(id);
      },
    };
    const result = await experimentalExecuteIncrementally({
      schema,
      document,
      rootValue,
      variableValues: body.variables,
      operationName: body.operationName,
    });
    if (!('initialResult' in result)) return Response.json(result);
    // In parts, as servers write them: each payload followed by the boundary.
    const encoder = new TextEncoder();
    let count = 0;
    const part = (payload: unknown) =>
      encoder.encode(
        `${count++ === 0 ? '---' : ''}\r\nContent-Type: application/json; charset=utf-8\r\n\r\n${JSON.stringify(payload)}\r\n---`,
      );
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        void (async () => {
          controller.enqueue(part(result.initialResult));
          for await (const payload of result.subsequentResults as AsyncIterable<unknown>)
            controller.enqueue(part(payload));
          controller.enqueue(encoder.encode('--\r\n'));
          controller.close();
        })().catch((error: unknown) => controller.error(error));
      },
    });
    return new Response(stream, { headers: { 'Content-Type': 'multipart/mixed; boundary="-"; deferSpec=20220824' } });
  };
  return { sent, fetch: fetch as typeof globalThis.fetch, names };
}

/**
 * Subscriptions run by graphql-js, for urql's `subscriptionExchange`: each one asked (its operation,
 * variables and @inContext country) and one event of `priceChanged`, priced in that country (by
 * `priced`, a price that changed), titled as `names` has it (a server's, after its renames).
 */
export function subscriptions(options: { priced?: typeof price; names?: Record<string, string> } = {}) {
  const sent: Sent[] = [];
  const forwardSubscription = (request: { query?: string; variables?: Record<string, unknown> }) => ({
    subscribe(observer: { next(result: ExecutionResult): void; error(error: unknown): void; complete(): void }) {
      let closed = false;
      void (async () => {
        const document = parse(request.query!);
        const operation = getOperationAST(document);
        const country = countryOf(operation, request.variables);
        sent.push({ operation: operation?.name?.value ?? '', variables: request.variables ?? {}, country });
        const priceChanged = async function* ({ id }: { id: string }) {
          yield { priceChanged: productIn(country, id, undefined, options.names ?? titles, options.priced ?? price) };
        };
        const result = await subscribe({
          schema,
          document,
          variableValues: request.variables,
          rootValue: { priceChanged },
        });
        if (!(Symbol.asyncIterator in result)) return void (closed || observer.next(result));
        for await (const event of result) if (!closed) observer.next(event);
        if (!closed) observer.complete();
      })().catch((error: unknown) => observer.error(error));
      return { unsubscribe: () => void (closed = true) };
    },
  });
  return { sent, forwardSubscription };
}

/** The compiler's config of the project. */
export const CONFIG = { operationDirectives: { inContext: ['country', 'language'] } };

export type Exports = {
  connect: (options: object, given?: { directives?: object }) => any;
  product: unknown;
  products: unknown;
  rename: (api: unknown, id: string, title: string) => Promise<unknown>;
  firstPrice: (api: unknown, id: string) => Promise<string | undefined>;
};
