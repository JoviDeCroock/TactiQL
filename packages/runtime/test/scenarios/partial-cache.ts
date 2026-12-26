/**
 * A query or a feed a schema-aware Graphcache has only in part: it stays pending until the whole result
 * is in, goes to the error boundary when its request fails, and shows that part first with
 * `partial: true`. Run by `suite.ts`.
 */
import { expect } from 'vitest';
import type { Pages } from '../../src/index.ts';
import { artifact, createServer, schemaGraphcache, sleep, type Todo, until } from '../scenarios.ts';
import type { ScenariosSuite } from './suite.ts';

export function partialCache(suite: ScenariosSuite): void {
  const { view, h, it, describe, startPages, app, seen, Todos, List, Prices } = suite;
  for (const policy of [undefined, 'cache-first', 'cache-and-network', 'network-only'] as const) {
    describe(`a query a schema-aware Graphcache has only in part (${policy ?? 'default policy'})`, () => {
      const warm = async (server: ReturnType<typeof createServer>) => {
        const client = server.client(schemaGraphcache());
        view.render(app(client, h(Todos, { limit: 2 })));
        await until(() => expect(view.text()).toBe('t1,t2'));
        seen.renders = [];
        return client;
      };

      it('goes to the error boundary when its request fails, showing nothing of the cache', async () => {
        const server = createServer();
        const client = await warm(server);
        server.fail = 1;
        view.render(app(client, h(Prices, { limit: 2, policy })));
        await until(() => expect(view.text()).toBe('error: PricesQuery failed: The server is down'));
        expect(seen.renders).toEqual([]);
      });

      it('stays pending until the whole result is in', async () => {
        const server = createServer();
        const client = await warm(server);
        server.delay = () => 60;
        const before = suite.fallbacks;
        view.render(app(client, h(Prices, { limit: 2, policy })));
        await until(() => expect(view.text()).toBe('t1=1 EUR,t2=2 EUR'));
        expect(suite.fallbacks).toBeGreaterThan(before);
        expect(seen.renders.flat()).toEqual(seen.renders.flat().map(() => 't1=1 EUR,t2=2 EUR'));
      });
    });
  }

  /** `List` reading `price({ currency: 'EUR' })` too: pages a warm cache has only in part. */
  const pricedList = artifact(
    'PricedList_listPagesQuery',
    'query PricedList_listPagesQuery($offset: Int!, $limit: Int!) { todoList(offset: $offset, limit: $limit) { __typename id text price(currency: "EUR") } }',
  );
  function PricedList() {
    const feed = startPages<(Todo & { price: string | null })[]>(
      pricedList,
      (offset = 0) => [{ offset, limit: 2 }, offset],
      (query) => (query as { todoList: (Todo & { price: string | null })[] }).todoList,
      (page, offset) => ((page as Todo[]).length === 2 ? (offset as number) + 2 : undefined),
    );
    seen.feed = feed as Pages<unknown>;
    const ids = feed.pages.flat().map((todo) => `${todo.text}=${todo.price ?? '-'}`);
    seen.renders.push(ids);
    return h(
      'p',
      null,
      `${ids.join(',')}${feed.hasMore ? ' +' : ''}${feed.loading ? ' …' : ''}${feed.error ? ' !' : ''}`,
    );
  }
  const warmList = async (server: ReturnType<typeof createServer>) => {
    const client = server.client(schemaGraphcache());
    view.render(app(client, h(List, null)));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    view.render(app(client, h('p', null, 'away')));
    seen.renders = [];
    return client;
  };

  it("a feed's first page a schema-aware Graphcache has only in part goes to the error boundary when its request fails", async () => {
    const server = createServer();
    const client = await warmList(server);
    server.fail = 1;
    view.render(app(client, h(PricedList, null)));
    await until(() => expect(view.text()).toBe('error: PricedList_listPagesQuery failed: The server is down'));
    expect(seen.renders).toEqual([]);
  });

  it("a feed's pages a schema-aware Graphcache has only in part show once the whole page is in, and a failed one is a failed page", async () => {
    const server = createServer();
    const client = await warmList(server);
    server.delay = () => 40;
    view.render(app(client, h(PricedList, null)));
    await until(() => expect(view.text()).toBe('t1=1 EUR,t2=2 EUR +'));
    server.fail = 1;
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1=1 EUR,t2=2 EUR + !'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1=1 EUR,t2=2 EUR,t3=3 EUR,t4=4 EUR +'));
    expect(seen.renders.flat().some((text) => text.endsWith('=-'))).toBe(false);
  });

  it('a query a schema-aware Graphcache has only in part shows that part first with partial: true', async () => {
    const server = createServer();
    const client = server.client(schemaGraphcache());
    view.render(app(client, h(Todos, { limit: 2 })));
    await until(() => expect(view.text()).toBe('t1,t2'));
    seen.renders = [];
    server.delay = () => 60;
    view.render(app(client, h(Prices, { limit: 2, partial: true })));
    await until(() => expect(view.text()).toBe('t1=1 EUR,t2=2 EUR'));
    expect(seen.renders.flat()[0]).toBe('t1=-,t2=-');
  });

  it('under cache-only, a query a schema-aware Graphcache has only in part is not in the cache, like one it lacks', async () => {
    const server = createServer();
    const client = server.client(schemaGraphcache());
    view.render(app(client, h(Todos, { limit: 2 })));
    await until(() => expect(view.text()).toBe('t1,t2'));
    seen.renders = [];
    const requests = server.requests.length;
    view.render(app(client, h(Prices, { limit: 2, policy: 'cache-only' })));
    await sleep(50);
    const partly = view.text();
    view.render(app(client, h(Prices, { limit: 3, policy: 'cache-only' })));
    await sleep(50);
    expect(partly).toBe(view.text());
    expect(seen.renders).toEqual([]);
    expect(server.requests.length).toBe(requests);
  });
}
