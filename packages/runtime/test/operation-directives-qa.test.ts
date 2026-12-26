import {
  cacheExchange,
  fetchExchange,
  mapExchange,
  subscriptionExchange,
  type Client,
  type Exchange,
} from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { persistedExchange } from '@urql/exchange-persisted';
import { Window } from 'happy-dom';
import { useLayoutEffect } from 'react';
import { beforeAll, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { SchemaModel, schemaTable } from '../../compiler/src/index.ts';
import { afterCacheExchange, persistedHash, type OperationArtifact } from '../src/index.ts';
import { mockClientOf, requestLog } from '../src/testing.ts';
import { build, viewOf, type Framework } from './compiled-project.ts';
import { CONFIG, LIVE_FILES, SDL, server, subscriptions, type Exports } from './operation-directives.ts';
import { gate, until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

const CANADA = { inContext: { country: 'CA' } };
const US = { inContext: { country: 'US' } };
const FILES = {
  'Prices.tsx': `import { connect, defineQuery, Later, refetch, startPages, startQuery, startSubscription, type Product } from './graphql';

export { connect };
export const product = defineQuery((query, id: string) => query.product({ id }));

export function Price({ country }: { country?: 'CA' | 'US' }) {
  const found = startQuery(product, 'p1', { directives: { inContext: { country } } });
  return <p>{found?.price};</p>;
}

/** How many times CountedPrice rendered, and how many it may: past that it throws (a render loop ends red). */
export const counted = { renders: 0, bound: Infinity };

/** Canada's price, whatever the client's values: a change of them leaves its request as it is. */
export function CountedPrice() {
  if (++counted.renders > counted.bound) throw new Error(\`CountedPrice rendered \${counted.renders} times\`);
  const found = startQuery(product, 'p1', { directives: { inContext: { country: 'CA' } } });
  return <p>{found?.price};</p>;
}

/** How many times TypedPrice rendered, and how many it may (see \`counted\`). */
export const typed = { renders: 0, bound: Infinity };

/** A typeahead's reader: the product typed so far, in the country picked. */
export function TypedPrice({ id, country }: { id: string; country?: 'CA' | 'US' }) {
  if (++typed.renders > typed.bound) throw new Error(\`TypedPrice rendered \${typed.renders} times\`);
  const found = startQuery(product, id, { directives: { inContext: { country } } });
  return <p>{found?.price};</p>;
}

export function KeyedPrice({ product }: { product: Product }) {
  return <p>{startQuery(product).price};</p>;
}

export function Market() {
  const parent = startQuery({ directives: { inContext: { country: 'US' } } }).product({ id: 'p1' });
  return parent && <><p>{parent.price};</p><KeyedPrice product={parent} /></>;
}

function ProductReviews({ product }: { product: Product }) {
  const feed = startPages(
    product,
    (product, offset = 0) => product.reviews({ first: 1, offset }),
    (page, offset) => page.length ? offset + 1 : null,
  );
  return <section>
    {feed.pages.flatMap((page) => page.map((review) => <p key={review.id}>{review.body};</p>))}
    <button onClick={() => feed.loadMore()}>next review</button>
  </section>;
}

export function NestedMarket() {
  const parent = startQuery({ directives: { inContext: { country: 'US' } } }).product({ id: 'p1' });
  return parent && <ProductReviews product={parent} />;
}

export function ClientMarket({ reviews, shown }: { reviews?: boolean; shown?: (product: Product) => void }) {
  const parent = startQuery({ keepPrevious: true }).product({ id: 'p1' });
  if (parent) shown?.(parent);
  return parent && <>
    <p>{parent.price};</p>
    {reviews && <ProductReviews product={parent} />}
  </>;
}

export function Feed() {
  const feed = startPages(
    (query, after: string | null = null) => query.products({ first: 1, after }),
    (page) => page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null,
  );
  return <section>
    {feed.pages.flatMap((page) => page.edges.map((edge) => <p key={edge.cursor}>{edge.node.price};</p>))}
    <button onClick={() => feed.loadMore()}>more</button>
    <button onClick={() => refetch(feed)}>refresh</button>
  </section>;
}

export function Watch({ country }: { country?: 'CA' | 'US' }) {
  const value = startSubscription().priceChanged({ id: 'p1' }, { directives: { inContext: { country } } });
  return <p>{value?.price ?? 'waiting'};</p>;
}

function Reviews({ product }: { product: Product }) {
  return <p>{product.reviews({ first: 5 }).map((review) => review.body).join(', ')}</p>;
}

export function DeferredMarket() {
  const parent = startQuery({ directives: { inContext: { country: 'US' } } }).product({ id: 'p1' });
  return parent && <section>
    <p>{parent.price};</p>
    <Later pending="waiting" fallback={(_error, retry) => <button onClick={retry}>retry</button>}>
      <Reviews product={parent} />
    </Later>
  </section>;
}
`,
};

type App = Exports &
  Record<'counted' | 'typed', { renders: number; bound: number }> &
  Record<
    | 'Price'
    | 'Market'
    | 'NestedMarket'
    | 'ClientMarket'
    | 'KeyedPrice'
    | 'CountedPrice'
    | 'TypedPrice'
    | 'Feed'
    | 'Watch'
    | 'DeferredMarket',
    unknown
  >;
const apps = new Map<Framework, App>();

beforeAll(async () => {
  for (const framework of ['react', 'preact'] as const) {
    const built = await build('directive-qa', framework, SDL, FILES, 'Prices.tsx', CONFIG);
    apps.set(framework, built.exports as App);
  }
}, compileLimit(5));

function apiOf(
  framework: Framework,
  fixture: ReturnType<typeof server>,
  normalized = false,
  persisted = false,
  beforeFetch: Exchange[] = [],
) {
  const app = apps.get(framework)!;
  const artifact = (app.product as { artifact: OperationArtifact }).artifact;
  const lookup = new Map([[artifact.id, artifact.document]]);
  const fetch: typeof globalThis.fetch = (url, init) => {
    const body = JSON.parse(String(init?.body));
    if (persisted) {
      expect(body.query).toBeUndefined();
      body.query = lookup.get(body.extensions.persistedQuery.sha256Hash);
      expect(body.query).toBeDefined();
    }
    return fixture.fetch(url, { ...init, body: JSON.stringify(body) });
  };
  return app.connect({
    url: 'http://localhost/graphql',
    preferGetMethod: false,
    fetch,
    directives: CANADA,
    exchanges: [
      normalized ? graphcache() : cacheExchange,
      afterCacheExchange(),
      ...(persisted ? [persistedExchange({ generateHash: persistedHash, preferGetForPersistedQueries: false })] : []),
      ...beforeFetch,
      fetchExchange,
    ],
  });
}

async function screen(framework: Framework, client: Client) {
  const view = await viewOf(framework, window as never);
  const {
    h,
    bindings: { Provider, QueryBoundary },
  } = view;
  return {
    ...view,
    show: (...children: unknown[]) =>
      view.render(
        h(
          Provider,
          { value: client },
          ...children.map((child, key) => h(QueryBoundary, { key, pending: 'loading', fallback: 'failed' }, child)),
        ),
      ),
  };
}

it.each([
  ['react', false, false],
  ['react', false, true],
  ['react', true, false],
  ['react', true, true],
  ['preact', false, false],
] as const)(
  '%s keeps concurrent readers in their own countries (normalized: %s, persisted: %s)',
  async (framework, normalized, persisted) => {
    const fixture = server();
    const api = apiOf(framework, fixture, normalized, persisted);
    const { Price } = apps.get(framework)!;
    const first = await screen(framework, api.client);
    try {
      first.show(first.h(Price, { country: 'CA' }));
      await until(() => expect(first.text()).toBe('CA 10;'));
      first.show(first.h(Price, { country: 'CA' }), first.h(Price, { country: 'US' }));
      await until(() => expect(first.text()).toMatch(/^CA 10;.* 10;$/));
      expect({ rendered: first.text(), countries: fixture.sent.map(({ country }) => country) }).toEqual({
        rendered: 'CA 10;US 10;',
        countries: ['CA', 'US'],
      });
    } finally {
      first.unmount();
    }
    const warm = await screen(framework, api.client);
    try {
      warm.show(warm.h(Price, { country: 'CA' }), warm.h(Price, { country: 'US' }));
      await until(() => {
        expect(warm.text()).not.toContain('loading');
        expect(warm.text()).not.toBe('');
      });
      expect({ rendered: warm.text(), countries: fixture.sent.map(({ country }) => country) }).toEqual({
        rendered: 'CA 10;US 10;',
        countries: ['CA', 'US'],
      });
    } finally {
      warm.unmount();
    }
  },
  compileLimit(1),
);

it(
  'under a normalized cache, api.setDirectives() asks in the new values and back, never answered from the other country',
  async () => {
    const fixture = server();
    const api = apiOf('react', fixture, true);
    const { Price } = apps.get('react')!;
    const view = await screen('react', api.client);
    try {
      view.show(view.h(Price, {}));
      await until(() => expect(view.text()).toBe('CA 10;'));
      api.setDirectives(US);
      await until(() => expect(view.text()).toBe('US 10;'));
      api.setDirectives(CANADA);
      await until(() => expect(view.text()).toBe('CA 10;'));
      // Back in the client's own values, the normalized cache has the Canadian result still.
      expect(fixture.sent.map(({ country }) => country)).toEqual(['CA', 'US']);
    } finally {
      view.unmount();
    }
  },
  compileLimit(1),
);

it.each([false, true])(
  'a keyed read remains in the country of the parent product (normalized: %s)',
  async (normalized) => {
    const fixture = server();
    const api = apiOf('react', fixture, normalized);
    const view = await screen('react', api.client);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      view.show(view.h(apps.get('react')!.Market));
      await until(() => expect(view.text()).toMatch(/^US 10;.* 10;$/));
      expect({
        rendered: view.text(),
        countries: fixture.sent.map(({ country }) => country),
        warnings: warn.mock.calls,
      }).toEqual({ rendered: 'US 10;US 10;', countries: ['US', 'US'], warnings: [] });
    } finally {
      warn.mockRestore();
      view.unmount();
    }
  },
  compileLimit(1),
);

it.each([false, true])(
  'a nested feed appends pages from its parent’s country (normalized: %s)',
  async (normalized) => {
    const fixture = server();
    const api = apiOf('react', fixture, normalized);
    const view = await screen('react', api.client);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      view.show(view.h(apps.get('react')!.NestedMarket));
      await until(() => expect(view.text()).toBe('review 1 in US;next review'));
      view.click('next review');
      await until(() => expect(view.text()).toContain('review 2'));
      expect({
        rendered: view.text(),
        countries: fixture.sent.map(({ country }) => country),
        warnings: warn.mock.calls,
      }).toEqual({ rendered: 'review 1 in US;review 2 in US;next review', countries: ['US', 'US'], warnings: [] });
    } finally {
      warn.mockRestore();
      view.unmount();
    }
  },
  compileLimit(1),
);

/**
 * A server whose answers to the requests `held` picks wait for the test, and the signal each
 * request was sent with: whether a request the page no longer needs was let go.
 */
function holding(held: (operation: string, country: string | undefined) => boolean) {
  const gates: { operation: string; country: string | undefined; release(): void }[] = [];
  const base = server({
    hold: (number) => {
      const { operation, country } = base.sent[number]!;
      if (!held(operation, country)) return undefined;
      const each = gate();
      gates.push({ operation, country, release: each.release });
      return each.promise;
    },
  });
  const signals: (AbortSignal | undefined)[] = [];
  const fetch: typeof globalThis.fetch = (url, init) => {
    signals.push(init?.signal ?? undefined);
    return base.fetch(url, init);
  };
  const release = (operation: string, country: string) =>
    gates.find((each) => each.operation === operation && each.country === country)!.release();
  const aborted = (operation: string, country: string) =>
    base.sent.flatMap((each, at) =>
      each.operation === operation && each.country === country ? [!!signals[at]?.aborted] : [],
    );
  return { ...base, fetch, release, aborted, releaseAll: () => gates.forEach((each) => each.release()) };
}

const MARKET = 'Prices_ClientMarketQuery';

it(
  'a keyed read mounted while api.setDirectives() is on its way follows the client’s new values, as its parent does',
  async () => {
    const KEYED = 'Prices_KeyedPriceQuery';
    const fixture = holding((operation, country) => operation === MARKET && country === 'US');
    const api = apiOf('react', fixture);
    const { ClientMarket, KeyedPrice } = apps.get('react')!;
    const view = await screen('react', api.client);
    let parent: unknown;
    const shown = (product: unknown) => void (parent = product);
    try {
      view.show(view.h(ClientMarket, { shown }));
      await until(() => expect(view.text()).toBe('CA 10;'));
      api.setDirectives(US);
      await until(() =>
        expect(fixture.sent.map(({ operation, country }) => `${operation} ${country}`)).toEqual([
          `${MARKET} CA`,
          `${MARKET} US`,
        ]),
      );
      // The parent shows its Canadian product until its US answer, which is on its way: a keyed
      // read of it mounted now asks in the US at once, sending nothing in Canada.
      const Keyed = () => view.h(KeyedPrice, { product: parent });
      view.show(view.h(ClientMarket, { shown }), view.h(Keyed));
      await until(() => expect(view.text()).toBe('CA 10;US 10;'));
      fixture.release(MARKET, 'US');
      await until(() => expect(view.text()).toBe('US 10;US 10;'));
      expect(fixture.sent.map(({ operation, country }) => `${operation} ${country}`)).toEqual([
        `${MARKET} CA`,
        `${MARKET} US`,
        `${KEYED} US`,
      ]);
    } finally {
      fixture.releaseAll();
      view.unmount();
    }
  },
  compileLimit(1),
);

it(
  'a nested feed’s loadMore() while api.setDirectives() is on its way asks in the client’s new values, as its parent does',
  async () => {
    const PAGES = 'Prices_ProductReviews_feedPagesQuery';
    const fixture = holding((operation, country) => operation === MARKET && country === 'US');
    const api = apiOf('react', fixture);
    const { ClientMarket } = apps.get('react')!;
    const view = await screen('react', api.client);
    try {
      view.show(view.h(ClientMarket, { reviews: true }));
      await until(() => expect(view.text()).toBe('CA 10;review 1 in CA;next review'));
      api.setDirectives(US);
      await until(() => expect(fixture.sent.map(({ country }) => country)).toEqual(['CA', 'US']));
      view.click('next review');
      await until(() => expect(view.text()).toContain('review 2'));
      fixture.release(MARKET, 'US');
      await until(() => expect(view.text()).toBe('US 10;review 1 in US;review 2 in US;next review'));
      expect(fixture.sent.map(({ operation, country }) => `${operation} ${country}`)).toEqual([
        `${MARKET} CA`,
        `${MARKET} US`,
        `${PAGES} US`,
      ]);
    } finally {
      fixture.releaseAll();
      view.unmount();
    }
  },
  compileLimit(1),
);

it(
  'under Graphcache with storage, a first operation in other values is not answered from the restored home records',
  async () => {
    // What a Canadian visit left in the storage (Graphcache's offline storage: IndexedDB in a browser),
    // as Graphcache writes it (it persists nothing while NODE_ENV is test).
    const kept: Record<string, string> = {
      'Query.product({"id":"p1"})': ':"Product:p1"',
      'Product:p1.__typename': '"Product"',
      'Product:p1.id': '"p1"',
      'Product:p1.price': '"CA 10"',
    };
    const storage = {
      writeData: async () => {},
      readData: async () => ({ ...kept }),
      writeMetadata: () => {},
      readMetadata: async () => [],
    };
    const app = apps.get('react')!;
    const connectWith = (fixture: ReturnType<typeof server>) =>
      app.connect({
        url: 'http://localhost/graphql',
        preferGetMethod: false,
        fetch: fixture.fetch,
        directives: CANADA,
        exchanges: [graphcache({ storage }), afterCacheExchange(), fetchExchange],
      });
    // The next visit: the store restored from the storage, the first operation a US reader's.
    const fixture = server();
    const view = await screen('react', connectWith(fixture).client);
    try {
      view.show(view.h(app.Price, { country: 'US' }));
      await until(() => expect(view.text()).not.toBe('loading'));
      await until(() => expect(view.text()).toBe('US 10;'));
      view.show(view.h(app.Price, { country: 'US' }), view.h(app.Price, { country: 'CA' }));
      await until(() => expect(view.text()).toBe('US 10;CA 10;'));
      // The Canadian reader is answered from the restored store; the US one asked the network.
      expect(fixture.sent.map(({ country }) => country)).toEqual(['US']);
    } finally {
      view.unmount();
    }
  },
  compileLimit(1),
);

it(
  'under Graphcache, a first api.fetch in other values (network-only) writes nothing into the normalized store',
  async () => {
    const fixture = server();
    const app = apps.get('react')!;
    const api = app.connect({
      url: 'http://localhost/graphql',
      preferGetMethod: false,
      fetch: fixture.fetch,
      directives: CANADA,
      exchanges: [graphcache(), afterCacheExchange(), fetchExchange],
    });
    const fetchIn = (country: string) =>
      (api.fetch as (definition: unknown, arg: string, options: object) => Promise<unknown>)(app.product, 'p1', {
        directives: { inContext: { country } },
      });
    expect(await fetchIn('US')).toMatchObject({ price: 'US 10' });
    const view = await screen('react', api.client);
    try {
      view.show(view.h(app.Price, {}));
      await until(() => expect(view.text()).toBe('CA 10;'));
      expect(fixture.sent.map(({ country }) => country)).toEqual(['US', 'CA']);
    } finally {
      view.unmount();
    }
  },
  compileLimit(1),
);

it(
  'without a cache among the exchanges, the probe that looks for it is never sent',
  async () => {
    const fixture = server();
    const app = apps.get('react')!;
    const api = app.connect({
      url: 'http://localhost/graphql',
      preferGetMethod: false,
      fetch: fixture.fetch,
      directives: CANADA,
      exchanges: [mapExchange({}), fetchExchange],
    });
    const view = await screen('react', api.client);
    try {
      view.show(view.h(app.Price, { country: 'US' }), view.h(app.Price, {}));
      await until(() => expect(view.text()).toBe('US 10;CA 10;'));
      expect(fixture.sent.map(({ operation, country }) => `${operation} ${country}`).sort()).toEqual([
        'Prices_productQuery CA',
        'Prices_productQuery US',
      ]);
    } finally {
      view.unmount();
    }
  },
  compileLimit(1),
);

// A decision, not an accident: the first request is not ended. It runs to its answer, which the
// cache keeps for the next reader of those arguments; the moved reader never shows it.
it.each(['react', 'preact'] as const)(
  '%s: a reader whose arguments change while its first request is held leaves that request to its answer, never shows it, and a later reader of it gets the cached answer without a request',
  async (framework) => {
    const fixture = holding((_operation, country) => country === 'CA');
    const api = apiOf(framework, fixture);
    const { Price } = apps.get(framework)!;
    const view = await screen(framework, api.client);
    try {
      view.show(view.h(Price, { country: 'CA' }));
      await until(() => expect(fixture.sent.map(({ country }) => country)).toEqual(['CA']));
      view.show(view.h(Price, { country: 'US' }));
      await new Promise((settle) => setTimeout(settle, 50));
      // Not ended: the request is still on its way.
      expect(fixture.aborted('Prices_productQuery', 'CA')).toEqual([false]);
      fixture.release('Prices_productQuery', 'CA');
      await until(() => expect(view.text()).toBe('US 10;'));
      await new Promise((settle) => setTimeout(settle, 50));
      expect(view.text()).toBe('US 10;');
      view.show(view.h(Price, { country: 'US' }), view.h(Price, { country: 'CA' }));
      await until(() => expect(view.text()).toBe('US 10;CA 10;'));
      // (Its signal reads aborted by now: urql's fetch ends with an abort also after a complete answer.)
      expect(fixture.sent.map(({ country }) => country)).toEqual(['CA', 'US']);
    } finally {
      fixture.releaseAll();
      view.unmount();
    }
  },
  compileLimit(1),
);

/** The product a request asked for, and its country: `p2 US`. */
const typedAs = ({ variables, country }: { variables: Record<string, unknown>; country: string | undefined }) =>
  `${String(Object.values(variables).find((value) => value === 'p1' || value === 'p2'))} ${country}`;

it.each([
  ['react', 'QueryBoundary'],
  ['react', 'Suspense'],
  ['preact', 'QueryBoundary'],
  ['preact', 'Suspense'],
] as const)(
  '%s under %s: a typeahead reader whose arguments change twice while its first request is held',
  async (framework, boundary) => {
    // Every request held until the test lets it answer, by what it asked.
    const gates = new Map<string, ReturnType<typeof gate>>();
    const fixture = server({
      hold: (number) => {
        const each = gate();
        gates.set(typedAs(fixture.sent[number]!), each);
        return each.promise;
      },
    });
    const release = (asked: string) => gates.get(asked)!.release();
    const sent = () => fixture.sent.map(typedAs);
    const api = apiOf(framework, fixture);
    const app = apps.get(framework)!;
    const view = await screen(framework, api.client);
    const { Suspense } = framework === 'react' ? await import('react') : await import('preact/compat');
    const show = (props: { id: string; country: 'CA' | 'US' }) =>
      boundary === 'QueryBoundary'
        ? view.show(view.h(app.TypedPrice, props))
        : view.render(
            view.h(
              view.bindings.Provider,
              { value: api.client },
              view.h(Suspense, { fallback: 'loading' }, view.h(app.TypedPrice, props)),
            ),
          );
    const before = app.typed.renders;
    // A render loop throws at the bound instead of holding the event loop (see CountedPrice).
    app.typed.bound = before + 50;
    try {
      show({ id: 'p1', country: 'CA' });
      await until(() => expect(sent()).toEqual(['p1 CA']));
      if (framework === 'preact' && boundary === 'Suspense') {
        // Preact's own Suspense renders a suspended reader with its new props only once what it threw
        // settled: the reader asks for its latest arguments when the first request answered.
        show({ id: 'p2', country: 'CA' });
        await new Promise((settle) => setTimeout(settle, 50));
        show({ id: 'p2', country: 'US' });
        await new Promise((settle) => setTimeout(settle, 50));
        expect({ sent: sent(), text: view.text() }).toEqual({ sent: ['p1 CA'], text: 'loading' });
        release('p1 CA');
        await until(() => expect(sent()).toEqual(['p1 CA', 'p2 US']));
      } else {
        // Each change asks at once, without any request answered.
        show({ id: 'p2', country: 'CA' });
        await until(() => expect(sent()).toEqual(['p1 CA', 'p2 CA']));
        show({ id: 'p2', country: 'US' });
        await until(() => expect(sent()).toEqual(['p1 CA', 'p2 CA', 'p2 US']));
      }
      expect(view.text()).toBe('loading');
      release('p2 US');
      await until(() => expect(view.text()).toBe('US 20;'));
      const renders = app.typed.renders - before;
      expect(renders, `TypedPrice rendered ${renders} times`).toBeLessThanOrEqual(12);
      for (const asked of gates.keys()) release(asked);
      await new Promise((settle) => setTimeout(settle, 50));
      expect(view.text()).toBe('US 20;');
      expect(sent()).toHaveLength(framework === 'preact' && boundary === 'Suspense' ? 2 : 3);
    } finally {
      app.typed.bound = Infinity;
      for (const each of gates.values()) each.release();
      view.unmount();
    }
  },
  compileLimit(1),
);

it.each(['react', 'preact'] as const)(
  '%s: a request a directives change leaves as it is stays suspended once, without rendering again and again',
  async (framework) => {
    const held = gate();
    const fixture = server({ hold: () => held.promise });
    const api = apiOf(framework, fixture);
    const app = apps.get(framework)!;
    const view = await screen(framework, api.client);
    try {
      view.show(view.h(app.CountedPrice));
      await until(() => expect(fixture.sent.map(({ country }) => country)).toEqual(['CA']));
      expect(view.text()).toBe('loading');
      const before = app.counted.renders;
      // A render loop (a settled promise handed out again) throws at the bound instead of holding the
      // event loop: the boundary shows its fallback, and the count says how many renders there were.
      app.counted.bound = before + 50;
      // Its values are its own: the change settles what it suspends on, it renders, and suspends
      // again on the same request, still on its way, until that answers.
      api.setDirectives(US);
      await new Promise((settle) => setTimeout(settle, 100));
      const renders = app.counted.renders - before;
      expect(renders, `CountedPrice rendered ${renders} times after the change`).toBeLessThanOrEqual(2);
      expect({ text: view.text(), sent: fixture.sent.length }).toEqual({ text: 'loading', sent: 1 });
      held.release();
      await until(() => expect(view.text()).toBe('CA 10;'));
      expect(fixture.sent.map(({ country }) => country)).toEqual(['CA']);
    } finally {
      app.counted.bound = Infinity;
      held.release();
      view.unmount();
    }
  },
  compileLimit(1),
);

it.each(['react', 'preact'] as const)(
  '%s: a feed keeps the latest country when the previous change\u2019s first page answers late',
  async (framework) => {
    const held = gate();
    const fixture = server({ hold: (request) => (request === 1 ? held.promise : undefined) });
    const api = apiOf(framework, fixture);
    const view = await screen(framework, api.client);
    try {
      view.show(view.h(apps.get(framework)!.Feed));
      await until(() => expect(view.text()).toBe('CA 10;morerefresh'));
      api.setDirectives(US);
      await until(() => expect(fixture.sent.map(({ country }) => country)).toEqual(['CA', 'US']));
      // The US first page is held: the next change asks at once, and shows without waiting for it.
      api.setDirectives({});
      await until(() =>
        expect({ rendered: view.text(), countries: fixture.sent.map(({ country }) => country) }).toEqual({
          rendered: 'default 10;morerefresh',
          countries: ['CA', 'US', undefined],
        }),
      );
    } finally {
      held.release();
      view.unmount();
    }
  },
  compileLimit(1),
);

it.each(['react', 'preact'] as const)(
  '%s keeps the latest country when the previous request answers late',
  async (framework) => {
    const held = gate();
    const returned = gate();
    const fixture = server({ hold: (request) => (request === 1 ? held.promise : undefined) });
    const api = apiOf(framework, {
      ...fixture,
      async fetch(...args) {
        const response = await fixture.fetch(...args);
        const variables = JSON.parse(String(args[1]?.body)).variables;
        if (variables.inContext_country === 'US') returned.release();
        return response;
      },
    });
    const view = await screen(framework, api.client);
    const log = requestLog(api.client);
    try {
      view.show(view.h(apps.get(framework)!.Price));
      await until(() => expect(view.text()).toBe('CA 10;'));
      log.clear();
      api.setDirectives(US);
      await until(() => expect(fixture.sent.map(({ country }) => country)).toEqual(['CA', 'US']));
      api.setDirectives({});
      let beforeRelease: unknown;
      try {
        await until(() =>
          expect({
            rendered: view.text(),
            countries: fixture.sent.map(({ country }) => country),
          }).toEqual({ rendered: 'default 10;', countries: ['CA', 'US', undefined] }),
        );
      } catch (error) {
        beforeRelease = error;
      }
      held.release();
      await returned.promise;
      await api.fetch(apps.get(framework)!.product, 'p1', { requestPolicy: 'cache-first' });
      if (beforeRelease) throw beforeRelease;
      expect(view.text()).toBe('default 10;');
      expect(fixture.sent.map(({ country }) => country)).toEqual(['CA', 'US', undefined]);
      expect(
        log.filter((entry) => entry.reason === 'directives' && entry.outcome !== 'cache').map(({ reason }) => reason),
      ).toEqual(['directives', 'directives']);
    } finally {
      held.release();
      log.stop();
      view.unmount();
    }
  },
  compileLimit(1),
);

it(
  'coalesces two changes in the same commit and ignores undefined or reordered arguments',
  async () => {
    let requests = 0;
    const client = mockClientOf(
      schemaTable(SchemaModel.fromSDL(SDL)),
      {
        query: { product: ({ id }: { id: string }) => ({ id, price: `fixture ${++requests}` }) },
      },
      { directives: CANADA },
    );
    const app = apps.get('react')!;
    const api = app.connect(client);
    const view = await screen('react', client);
    const log = requestLog(client);
    try {
      view.show(view.h(app.Price));
      await until(() => expect(view.text()).toBe('fixture 1;'));
      api.setDirectives(US);
      api.setDirectives({ inContext: { language: 'FR' } });
      await until(() => expect(view.text()).toBe('fixture 2;'));
      api.setDirectives({ inContext: { language: 'FR', country: undefined } });
      api.setDirectives({ inContext: { country: undefined, language: 'FR' } });
      await api.fetch(app.product, 'p1', { requestPolicy: 'cache-first' });
      expect(requests).toBe(2);
      expect(log.filter(({ outcome }) => outcome === 'network').map(({ variables }) => variables)).toEqual([
        { id: 'p1', inContext_country: 'CA' },
        { id: 'p1', inContext_language: 'FR' },
      ]);
      expect(log.sent).toEqual(['query Prices_productQuery (mount)', 'query Prices_productQuery (directives)']);
    } finally {
      log.stop();
      view.unmount();
    }
  },
  compileLimit(1),
);

it(
  'notices a directive change from a layout effect before the reader subscribes',
  async () => {
    const fixture = server();
    const api = apiOf('react', fixture);
    const { Price } = apps.get('react')!;
    const view = await screen('react', api.client);
    function SetOnCommit() {
      useLayoutEffect(() => api.setDirectives(US), []);
      return null;
    }
    function Page() {
      return view.h('section', null, view.h(Price), view.h(SetOnCommit));
    }
    try {
      view.show(view.h(Page));
      await until(() => expect(view.text()).toBe('US 10;'));
      expect(fixture.sent.map(({ country }) => country)).toEqual(['CA', 'US']);
    } finally {
      view.unmount();
    }
  },
  compileLimit(1),
);

it(
  'starts the changed feed at page one and loads and refetches only the new country',
  async () => {
    const fixture = server();
    const api = apiOf('react', fixture);
    const view = await screen('react', api.client);
    try {
      view.show(view.h(apps.get('react')!.Feed));
      await until(() => expect(view.text()).toBe('CA 10;morerefresh'));
      view.click('more');
      await until(() => expect(view.text()).toBe('CA 10;CA 20;morerefresh'));
      api.setDirectives(US);
      await until(() => expect(view.text()).toBe('US 10;morerefresh'));
      view.click('more');
      await until(() => expect(view.text()).toBe('US 10;US 20;morerefresh'));
      view.click('refresh');
      await until(() =>
        expect(fixture.sent.map(({ country, variables }) => [country, variables.after])).toEqual([
          ['CA', null],
          ['CA', 'p1'],
          ['US', null],
          ['US', 'p1'],
          ['US', null],
          ['US', 'p1'],
        ]),
      );
      expect(view.text()).toBe('US 10;US 20;morerefresh');
    } finally {
      view.unmount();
    }
  },
  compileLimit(1),
);

it(
  'restarts a subscription in the new country and leaves an explicit subscription in its own country',
  async () => {
    const fixture = server();
    const streams = subscriptions();
    const api = apiOf('react', fixture, false, false, [
      subscriptionExchange({ forwardSubscription: streams.forwardSubscription as never }),
    ]);
    const view = await screen('react', api.client);
    const { Watch } = apps.get('react')!;
    try {
      view.show(view.h(Watch), view.h(Watch, { country: 'US' }));
      await until(() => expect(view.text()).toBe('CA 10;US 10;'));
      api.setDirectives({});
      await until(() => expect(view.text()).toBe('default 10;US 10;'));
      expect(streams.sent.map(({ country }) => country)).toEqual(['CA', 'US', undefined]);
    } finally {
      view.unmount();
    }
  },
  compileLimit(1),
);

it(
  'retries a Later part in its explicit country after the client changes country',
  async () => {
    const fixture = server({ failReviews: (request) => request === 0 });
    const api = apiOf('react', fixture);
    const view = await screen('react', api.client);
    try {
      view.show(view.h(apps.get('react')!.DeferredMarket));
      await until(() => expect(view.text()).toBe('US 10;retry'));
      api.setDirectives({});
      view.click('retry');
      await until(() => expect(view.text()).toBe('US 10;great in US'));
      expect(fixture.sent.map(({ country }) => country)).toEqual(['US', 'US']);
    } finally {
      view.unmount();
    }
  },
  compileLimit(1),
);

it(
  'mounts in the client’s country after preloading in another country',
  async () => {
    const fixture = server();
    const api = apiOf('react', fixture);
    const { Price, product } = apps.get('react')!;
    await api.preload(product, 'p1', { directives: US });
    const view = await screen('react', api.client);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      view.show(view.h(Price));
      await until(() => expect(view.text()).toBe('CA 10;'));
      expect(fixture.sent.map(({ country }) => country)).toEqual(['US', 'CA']);
    } finally {
      warn.mockRestore();
      view.unmount();
    }
  },
  compileLimit(1),
);

it(
  'updates a live signal when the client changes countries',
  async () => {
    const { exports: live } = await build('directive-qa-live', 'preact', SDL, LIVE_FILES, 'live.ts', {
      ...CONFIG,
      signals: true,
    });
    const { effect } = await import('@preact/signals-core');
    const held = gate();
    const fixture = server({ hold: (request) => (request === 1 ? held.promise : undefined) });
    const api = live.connect({
      url: 'http://localhost/graphql',
      fetch: fixture.fetch,
      preferGetMethod: false,
      directives: CANADA,
    });
    const query = api.live(live.product, live.selected);
    const shown: string[] = [];
    const stop = effect(() => {
      if (query.data.value) shown.push(query.data.value.price);
    });
    try {
      await until(() => expect(shown.at(-1)).toBe('CA 10'));
      api.setDirectives(US);
      await until(() => expect(fixture.sent).toHaveLength(2));
      api.setDirectives({});
      await until(() => expect(shown.at(-1)).toBe('default 10'));
      held.release();
      await api.fetch(live.product, 'p1', { requestPolicy: 'cache-first' });
      expect(shown).not.toContain('US 10');
      expect(shown.at(-1)).toBe('default 10');
      expect(fixture.sent.map(({ country }) => country)).toEqual(['CA', 'US', undefined]);
    } finally {
      held.release();
      stop();
      query.dispose();
    }
  },
  compileLimit(5),
);
