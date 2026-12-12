/**
 * `tactiql print --fixture` of a feed, pasted, mounts page one wherever the API puts the page:
 * Vendure's input objects, Hasura's offset and `where` cursor, Relay, a page number from 1,
 * one value in two arguments. Page one has rows on one request; More after the last page
 * sends nothing; the printed fixtures type-check.
 */
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Window } from 'happy-dom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SchemaModel, schemaTable, screenFixtureOf } from '../../compiler/src/index.ts';
import { compileLimit } from '../../../vitest.shared.ts';
import { mockClientOf, requestLog, type SchemaTable } from '../src/testing.ts';
import { build, scratch } from './compiled-project.ts';
import { quiet, until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
}
const { Suspense, createElement: h, act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Provider } = await import('../src/react.ts');
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const tsc = join(import.meta.dirname, '..', '..', '..', 'node_modules', 'typescript', 'bin', 'tsc');

const sdl = /* GraphQL */ `
type Query {
  search(input: SearchInput!): SearchResponse!
  products(options: ProductListOptions): ProductList!
  messages(limit: Int, offset: Int, where: MessageBoolExp): [Message!]!
  repository(name: String!): Repository
  catalog(page: Int!, perPage: Int!): CatalogPage!
  events(window: Window!, filter: EventFilter): [Event!]!
}

input SearchInput {
  term: String
  skip: Int
  take: Int
  groupByProduct: Boolean
}

type SearchResponse {
  items: [SearchResult!]!
  totalItems: Int!
}

type SearchResult {
  productId: ID!
  productName: String!
  slug: String!
}

input ProductListOptions {
  skip: Int
  take: Int
  filter: ProductFilter
}

input ProductFilter {
  name: String
}

type ProductList {
  items: [Product!]!
  totalItems: Int!
}

type Product {
  id: ID!
  name: String!
}

input MessageBoolExp {
  id: IntComparison
  room: StringComparison
}

input IntComparison {
  _gt: Int
  _lt: Int
}

input StringComparison {
  _eq: String
}

type Message {
  id: Int!
  room: String!
  body: String!
}

type Repository {
  id: ID!
  stargazers(first: Int, after: String): StargazerConnection!
}

type StargazerConnection {
  edges: [StargazerEdge!]!
  pageInfo: PageInfo!
  totalCount: Int!
}

type StargazerEdge {
  cursor: String!
  node: User!
}

type User {
  id: ID!
  login: String!
}

type PageInfo {
  hasNextPage: Boolean!
  endCursor: String
}

type CatalogPage {
  entries: [Product!]!
  nextPage: Int
}

input Window {
  from: Int!
  size: Int!
}

input EventFilter {
  after: Int
}

type Event {
  id: ID!
  at: Int!
}
`;

const app = `import { startPages } from './graphql';

// Vendure: the page is a field of a required input object, the end is read off the total.
export function SearchResults() {
  const feed = startPages(
    (query, skip = 0) => query.search({ input: { term: 'chair', skip, take: 12, groupByProduct: true } }),
    (page, skip) => (skip + 12 < page.totalItems ? skip + 12 : undefined),
  );
  return (
    <div>
      <ul>{feed.pages.flatMap((page) => page.items).map((item) => <li key={item.productId}>{item.productName}</li>)}</ul>
      <button id="more" data-more={String(feed.hasMore)} onClick={() => feed.loadMore()}>More</button>
    </div>
  );
}

// Vendure's list queries: the input object is nullable.
export function ProductCatalog() {
  const feed = startPages(
    (query, skip = 0) => query.products({ options: { skip, take: 10, filter: { name: 'chair' } } }),
    (page, skip) => (skip + 10 < page.totalItems ? skip + 10 : undefined),
  );
  return (
    <div>
      <ul>{feed.pages.flatMap((page) => page.items).map((product) => <li key={product.id}>{product.name}</li>)}</ul>
      <button id="more" data-more={String(feed.hasMore)} onClick={() => feed.loadMore()}>More</button>
    </div>
  );
}

// Hasura: limit and offset are arguments of the field.
export function RoomMessages() {
  const feed = startPages(
    (query, offset = 0) => query.messages({ limit: 20, offset, where: { room: { _eq: 'general' } } }),
    (page, offset) => (page.length === 20 ? offset + 20 : undefined),
  );
  return (
    <div>
      <ul>{feed.pages.flat().map((message) => <li key={message.id}>{message.body}</li>)}</ul>
      <button id="more" data-more={String(feed.hasMore)} onClick={() => feed.loadMore()}>More</button>
    </div>
  );
}

// Hasura, by key: the cursor is inside where, two levels down, and starts absent.
export function LaterMessages() {
  const feed = startPages(
    (query, after: number | null = null) => query.messages({ limit: 20, where: { id: { _gt: after } } }),
    (page) => (page.length === 20 ? page[page.length - 1]!.id : undefined),
  );
  return (
    <div>
      <ul>{feed.pages.flat().map((message) => <li key={message.id}>{message.body}</li>)}</ul>
      <button id="more" data-more={String(feed.hasMore)} onClick={() => feed.loadMore()}>More</button>
    </div>
  );
}

// Relay: first/after, the end in pageInfo, a count beside the edges.
export function Stargazers() {
  const feed = startPages(
    (query, after: string | null = null) => query.repository({ name: 'tactiql' })?.stargazers({ first: 5, after }),
    (page) => (page?.pageInfo.hasNextPage ? page.pageInfo.endCursor ?? undefined : undefined),
  );
  return (
    <div>
      <p>{feed.pages[0]?.totalCount} stars</p>
      <ul>{feed.pages.flatMap((page) => page?.edges ?? []).map((edge) => <li key={edge.cursor}>{edge.node.login}</li>)}</ul>
      <button id="more" data-more={String(feed.hasMore)} onClick={() => feed.loadMore()}>More</button>
    </div>
  );
}

// A page number from 1: page one sends a truthy value.
export function CatalogPages() {
  const feed = startPages(
    (query, page = 1) => query.catalog({ page, perPage: 10 }),
    (result) => result.nextPage ?? undefined,
  );
  return (
    <div>
      <ul>{feed.pages.flatMap((page) => page.entries).map((product) => <li key={product.id}>{product.name}</li>)}</ul>
      <button id="more" data-more={String(feed.hasMore)} onClick={() => feed.loadMore()}>More</button>
    </div>
  );
}

// One value sent in two arguments: the window's start and the filter's.
export function EventLog() {
  const feed = startPages(
    (query, from = 0) => query.events({ window: { from, size: 50 }, filter: { after: from } }),
    (page, from) => (page.length === 50 ? from + 50 : undefined),
  );
  return (
    <div>
      <ul>{feed.pages.flat().map((event) => <li key={event.id}>{event.at}</li>)}</ul>
      <button id="more" data-more={String(feed.hasMore)} onClick={() => feed.loadMore()}>More</button>
    </div>
  );
}
`;

/** Each screen, with the test its printed page function must make. */
const SCREENS = {
  SearchResults: '(input.skip != null && input.skip !== 0',
  ProductCatalog: '(options?.skip != null && options?.skip !== 0',
  RoomMessages: '(offset != null && offset !== 0',
  LaterMessages: '(where?.id?._gt != null',
  Stargazers: '(after != null',
  CatalogPages: '(page != null && page !== 1',
  EventLog: '/* the page is window.from (filter?.after the same value) */ (window.from != null && window.from !== 0',
} as const;
type Screen = keyof typeof SCREENS;

const printed = {} as Record<Screen, string>;
let screens: Record<string, unknown>;
let root: string;
const table = schemaTable(SchemaModel.fromSDL(sdl)) as SchemaTable;

beforeAll(async () => {
  const built = await build('pages-fixtures', 'react', sdl, { 'Shapes.tsx': app }, 'Shapes.tsx', {}, [], (compiler, dir) => {
    root = dir;
    for (const name of Object.keys(SCREENS) as Screen[]) printed[name] = screenFixtureOf(compiler, name)!.code;
  });
  screens = built.exports;
}, compileLimit(20));

/** A printed fixture as a test that pastes it runs it: `mockClient` is the generated module's. */
const evaluate = (code: string) => new Function('mockClient', `return ${code};`)((fixture: object) => mockClientOf(table, fixture as never));

describe('a feed\'s printed fixture, pasted', () => {
  it.each(Object.keys(SCREENS) as Screen[])('%s: page one on one request, and its pages end', async (name) => {
    const client = evaluate(printed[name]);
    const log = requestLog(client);
    const container = document.createElement('div');
    const view = createRoot(container);
    await act(async () => view.render(h(Provider, { value: client } as never, h(Suspense, { fallback: 'Loading' }, h(screens[name] as never)))));
    const rows = () => container.querySelectorAll('li').length;
    const more = () => container.querySelector('#more') as HTMLButtonElement;
    await until(() => expect(rows()).toBeGreaterThan(0));
    await act(() => quiet(20));
    expect(log.sent, log.lines.join('\n')).toHaveLength(1);
    // Each More while the feed has more asks one page; the printed pages end after the second.
    let pages = 1;
    while (more().dataset.more === 'true') {
      expect(pages, log.lines.join('\n')).toBeLessThan(2);
      await act(async () => more().click());
      pages++;
      await until(() => expect(log.sent).toHaveLength(pages));
      await until(() => expect(log.every((entry) => entry.outcome !== undefined)).toBe(true));
      await act(() => quiet(20));
    }
    // After the last page, More sends nothing.
    await act(async () => more().click());
    await act(() => quiet(30));
    expect(log.sent, log.lines.join('\n')).toHaveLength(pages);
    expect(rows()).toBe(1);
    log.stop();
    await act(async () => view.unmount());
    // The test it prints: at the page's path, against page one's value.
    expect(printed[name]).toContain(`=> ${SCREENS[name]}`);
  });

  it('type-check as printed', () => {
    writeFileSync(join(root, 'src', 'printed.ts'), [
      "import { mockClient } from './graphql.testing';",
      ...(Object.keys(SCREENS) as Screen[]).map((name) => `export const ${name} = ${printed[name]};`),
      // The one error, so a tsc that checked nothing does not pass.
      "export const wrong: number = 'not a number';",
      '',
    ].join('\n'));
    let output = '';
    try {
      output = execFileSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.json')], { cwd: root, encoding: 'utf8' });
    } catch (error) {
      output = String((error as { stdout?: string }).stdout ?? error);
    }
    const errors = output.split('\n').filter((line) => line.startsWith('src/'));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^src\/printed\.ts\(\d+,14\): error TS2322/);
  }, compileLimit(10));
});
