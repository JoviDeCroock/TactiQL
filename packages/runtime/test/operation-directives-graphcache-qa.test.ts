/**
 * The config's operation directives under a normalized cache (Graphcache), beside urql's document
 * cache, in React and Preact: an optimistic value and a subscription's event reach the readers of
 * the values they were sent in, and never a reader of other values. Both ways: sent with a call's
 * own values (the US) while the api's are Canada's, and sent in the api's values. A mutation's
 * answer asks again each mounted reader of the other values whose result holds one of its types,
 * once (Graphcache as the document cache does), and no reader of other types; an error answer and
 * a subscription's event ask nothing again.
 */
import { cacheExchange, fetchExchange, subscriptionExchange, type Client, type Exchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { connect } from '../src/signals.ts';
import { Window } from 'happy-dom';
import { onPush, pipe } from 'wonka';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { build, viewOf, type Framework } from './compiled-project.ts';
import { CONFIG, SDL, server, subscriptions } from './operation-directives.ts';
import { gate, until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

const FILES: Record<string, string> = {
  'writes.ts': `import { connect, defineQuery, type Api } from './graphql';

export { connect };

export const product = defineQuery((query, id: string) => {
  const found = query.product({ id });
  return found && { title: found.title, price: found.price };
});

/** Renamed in the api's values, a title and price shown while the mutation runs. */
export async function renameHoping(api: Api, id: string, title: string, price: string) {
  const renamed = await api.mutation.rename({ id, title }, { optimistic: { id, title, price } });
  return renamed && \`\${renamed.title} \${renamed.price}\`;
}

/** The same in the US, whatever the api's values. */
export async function renameHopingInUS(api: Api, id: string, title: string, price: string) {
  const renamed = await api.mutation.rename({ id, title }, {
    directives: { inContext: { country: 'US' } },
    optimistic: { id, title, price },
  });
  return renamed && \`\${renamed.title} \${renamed.price}\`;
}

/** Renamed in the US, whatever the api's values, with nothing shown while it runs. */
export async function renameInUS(api: Api, id: string, title: string) {
  const renamed = await api.mutation.rename({ id, title }, { directives: { inContext: { country: 'US' } } });
  return renamed && \`\${renamed.title} \${renamed.price}\`;
}
`,
  'Prices.tsx': `import { startQuery, startSubscription } from './graphql';
import { product } from './writes';

export function Price() {
  const found = startQuery(product, 'p1');
  return <p>{found?.title} {found?.price};</p>;
}

/** The same, saying when it renders with data (the render that commits it, before its effects). */
export function PriceShown({ shown }: { shown: () => void }) {
  const found = startQuery(product, 'p1');
  if (found) shown();
  return <p>{found?.title} {found?.price};</p>;
}

/** The same product in the US, whatever the api's values. */
export function PriceInUS() {
  const found = startQuery(product, 'p1', { directives: { inContext: { country: 'US' } } });
  return <p>{found?.title} {found?.price};</p>;
}

/** A product there is none of: a reader that can hold a Product, with nothing in it. */
export function Missing() {
  const found = startQuery(product, 'p9');
  return <p>{found?.title ?? 'none'};</p>;
}

export function MissingInUS() {
  const found = startQuery(product, 'p9', { directives: { inContext: { country: 'US' } } });
  return <p>{found?.title ?? 'none'};</p>;
}

/** The shop: a reader of another type than the mutation's. */
export function ShopName() {
  return <p>{startQuery().shop?.name};</p>;
}

export function ShopNameInUS() {
  return <p>{startQuery({ directives: { inContext: { country: 'US' } } }).shop?.name};</p>;
}

/** Shown only when on: off, nothing is asked (the hook is paused). */
export function Toggled({ on }: { on: boolean }) {
  const query = startQuery();
  const found = on ? query.product({ id: 'p1' }) : null;
  return <p>{found ? \`toggled \${found.title} \${found.price}\` : 'off'};</p>;
}

export function ToggledInUS({ on }: { on: boolean }) {
  const query = startQuery({ directives: { inContext: { country: 'US' } } });
  const found = on ? query.product({ id: 'p1' }) : null;
  return <p>{found ? \`toggled \${found.title} \${found.price}\` : 'off'};</p>;
}

/** Always from the network. */
export function Fresh() {
  const found = startQuery(product, 'p1', { requestPolicy: 'network-only' });
  return <p>fresh {found?.title} {found?.price};</p>;
}

export function FreshInUS() {
  const found = startQuery(product, 'p1', { requestPolicy: 'network-only', directives: { inContext: { country: 'US' } } });
  return <p>fresh {found?.title} {found?.price};</p>;
}

/** A reader of its own query, mounted while a mutation is on its way. */
export function Loading() {
  const found = startQuery().product({ id: 'p2' });
  return <p>loaded {found?.title} {found?.price};</p>;
}

export function LoadingInUS() {
  const found = startQuery({ directives: { inContext: { country: 'US' } } }).product({ id: 'p2' });
  return <p>loaded {found?.title} {found?.price};</p>;
}

/** Price changes in the api's values; each event asks again the queries that hold a Product. */
export function WatchRefetching() {
  const latest = startSubscription().priceChanged({ id: 'p1' }, { refetch: ['Product'] });
  return <p>{latest ? \`event \${latest.price}\` : 'waiting'};</p>;
}

/** Price changes in the api's values. */
export function Watch() {
  const latest = startSubscription().priceChanged({ id: 'p1' });
  return <p>{latest ? \`event \${latest.price}\` : 'waiting'};</p>;
}

/** Price changes in the US, whatever the api's values. */
export function WatchInUS() {
  const latest = startSubscription().priceChanged({ id: 'p1' }, { directives: { inContext: { country: 'US' } } });
  return <p>{latest ? \`event \${latest.price}\` : 'waiting'};</p>;
}
`,
};

type Api = { client: Client };
type Writes = {
  connect(options: object): Api;
  renameHoping(api: Api, id: string, title: string, price: string): Promise<string>;
  renameHopingInUS(api: Api, id: string, title: string, price: string): Promise<string>;
  renameInUS(api: Api, id: string, title: string): Promise<string>;
};
type Prices = Record<
  | 'Price'
  | 'PriceShown'
  | 'WatchRefetching'
  | 'PriceInUS'
  | 'Missing'
  | 'MissingInUS'
  | 'ShopName'
  | 'ShopNameInUS'
  | 'Toggled'
  | 'ToggledInUS'
  | 'Fresh'
  | 'FreshInUS'
  | 'Loading'
  | 'LoadingInUS'
  | 'Watch'
  | 'WatchInUS',
  unknown
>;

const projects = new Map<Framework, { writes: Writes; prices: Prices }>();
beforeAll(async () => {
  for (const framework of ['react', 'preact'] as const) {
    const built = await build('directive-graphcache-qa', framework, SDL, FILES, 'writes.ts', CONFIG);
    const prices = (await import(pathToFileURL(join(built.out, 'Prices.tsx')).href)) as Prices;
    projects.set(framework, { writes: built.exports as Writes, prices });
  }
}, compileLimit(5));

const CANADA = { inContext: { country: 'CA' } };

/** Once no request was sent for a while (what was asked as readers mounted has answered: the fixture's server answers at once). */
async function settled(sent: readonly unknown[]): Promise<void> {
  for (let count = -1; count !== sent.length;) {
    count = sent.length;
    await new Promise((settle) => setTimeout(settle, 50));
  }
}

/** The queries sent, as `p1 CA`. */
const queriesIn = (sent: { operation: string; variables: Record<string, unknown>; country: string | undefined }[]) =>
  sent
    .filter((each) => each.operation.endsWith('Query'))
    .map((each) => `${each.variables.id === undefined ? 'shop' : String(each.variables.id)} ${each.country}`);
type Cache = 'document' | 'graphcache';

/** An exchange of the app that is no cache: it passes on what it takes in. */
const passing: Exchange =
  ({ forward }) =>
  (operations$) =>
    forward(operations$);

/** An api in Canada's values over the cache, with subscriptions when `streams` are given. */
function apiOf(
  framework: Framework,
  cache: Cache | 'none',
  fetch: typeof globalThis.fetch,
  streams?: Pick<ReturnType<typeof subscriptions>, 'forwardSubscription'>,
  edge?: Exchange,
): Api {
  const exchanges: Exchange[] = [
    cache === 'graphcache' ? graphcache() : cache === 'document' ? cacheExchange : passing,
    ...(streams ? [subscriptionExchange({ forwardSubscription: streams.forwardSubscription as never })] : []),
    ...(edge ? [edge] : []),
    fetchExchange,
  ];
  return projects.get(framework)!.writes.connect({
    url: 'http://127.0.0.1:9/graphql',
    fetch,
    preferGetMethod: false,
    directives: CANADA,
    exchanges,
  });
}

/**
 * The components under the client's Provider, each under a boundary, shown again by `show`; every text
 * the view showed while a check was polled, split at `;` (what a part showed in between is seen,
 * not only where it ended).
 */
async function screen(framework: Framework, client: Client) {
  const view = await viewOf(framework, window as never);
  const { Provider, QueryBoundary } = view.bindings;
  const seen: string[][] = [];
  // Every render of a boundary's fallback, also one no check was polled during.
  const fallbacks = { count: 0 };
  const Pending = () => {
    fallbacks.count++;
    return 'loading;';
  };
  return {
    seen,
    fallbacks,
    // Each under its own boundary: one that suspends leaves the others on screen.
    show: (...components: unknown[]) =>
      view.render(
        view.h(
          Provider,
          { value: client },
          ...components.map((component, key) =>
            view.h(
              QueryBoundary,
              { key, pending: view.h(Pending), fallback: (error: Error) => `failed: ${error.message};` },
              Array.isArray(component) ? view.h(component[0], component[1]) : view.h(component),
            ),
          ),
        ),
      ),
    until: (check: (parts: string[]) => void) =>
      until(() => {
        const parts = view.text().split(';');
        seen.push(parts);
        check(parts);
      }),
    text: () => view.text(),
    unmount: () => view.unmount(),
  };
}

describe.each([
  ['react', 'document'],
  ['react', 'graphcache'],
  ['preact', 'document'],
  ['preact', 'graphcache'],
] as const)('%s, %s cache: a write reaches the readers of its values only', (framework, cache) => {
  it(
    "an optimistic value sent with the call's own values (the US): shown in the US reader while it runs, never in the Canadian one",
    async () => {
      const held = gate();
      const { fetch, sent } = server({
        hold: (_request, operation) => (operation.includes('rename') ? held.promise : undefined),
      });
      const api = apiOf(framework, cache, fetch);
      const { writes, prices } = projects.get(framework)!;
      const view = await screen(framework, api.client);
      try {
        view.show(
          prices.Price,
          prices.PriceInUS,
          prices.Missing,
          prices.MissingInUS,
          prices.ShopName,
          prices.ShopNameInUS,
        );
        await view.until((parts) =>
          expect(parts.slice(0, 6)).toEqual(['Kettle CA 10', 'Kettle US 10', 'none', 'none', 'Shop CA', 'Shop US']),
        );
        sent.length = 0;
        const renamed = writes.renameHopingInUS(api, 'p1', 'Soon', 'US soon');
        await view.until(([canada, us]) => expect([canada, us]).toEqual(['Kettle CA 10', 'Soon US soon']));
        // The optimistic value does not cross: nothing is asked while the mutation runs.
        expect(queriesIn(sent)).toEqual([]);
        held.release();
        expect(await renamed).toBe('Soon US 10');
        await view.until(([canada, us]) => expect([canada, us]).toEqual(['Soon CA 10', 'Soon US 10']));
        await new Promise((settle) => setTimeout(settle, 50));
        for (const [canada = ''] of view.seen) expect(canada).not.toMatch(/US/);
        // The Canadian readers that can hold a Product, once each (the one with nothing in it too, as the
        // document cache's rule is the query's types); the US ones are their own cache's; the shop's never.
        expect(queriesIn(sent).sort()).toEqual(['p1 CA', 'p9 CA']);
      } finally {
        held.release();
        view.unmount();
      }
    },
    compileLimit(1),
  );

  it(
    "an optimistic value sent in the api's values (Canada): shown in the Canadian reader while it runs, never in the US one",
    async () => {
      const held = gate();
      const { fetch, sent } = server({
        hold: (_request, operation) => (operation.includes('rename') ? held.promise : undefined),
      });
      const api = apiOf(framework, cache, fetch);
      const { writes, prices } = projects.get(framework)!;
      const view = await screen(framework, api.client);
      try {
        view.show(
          prices.Price,
          prices.PriceInUS,
          prices.Missing,
          prices.MissingInUS,
          prices.ShopName,
          prices.ShopNameInUS,
        );
        await view.until((parts) =>
          expect(parts.slice(0, 6)).toEqual(['Kettle CA 10', 'Kettle US 10', 'none', 'none', 'Shop CA', 'Shop US']),
        );
        sent.length = 0;
        const renamed = writes.renameHoping(api, 'p1', 'Soon', 'CA soon');
        await view.until(([canada, us]) => expect([canada, us]).toEqual(['Soon CA soon', 'Kettle US 10']));
        expect(queriesIn(sent)).toEqual([]);
        held.release();
        expect(await renamed).toBe('Soon CA 10');
        await view.until(([canada, us]) => expect([canada, us]).toEqual(['Soon CA 10', 'Soon US 10']));
        await new Promise((settle) => setTimeout(settle, 50));
        for (const [, us = ''] of view.seen) expect(us).not.toMatch(/CA/);
        expect(queriesIn(sent).sort()).toEqual(['p1 US', 'p9 US']);
      } finally {
        held.release();
        view.unmount();
      }
    },
    compileLimit(1),
  );

  it(
    'a subscription with its own values (the US): its event reaches the US reader, never the Canadian one',
    async () => {
      const { fetch, sent } = server();
      const streams = subscriptions({ priced: (country, id) => `${country ?? 'default'} ${id === 'p1' ? 11 : 21}` });
      const api = apiOf(framework, cache, fetch, streams);
      const { prices } = projects.get(framework)!;
      const view = await screen(framework, api.client);
      try {
        view.show(prices.Price, prices.PriceInUS);
        await view.until(([canada, us]) => expect([canada, us]).toEqual(['Kettle CA 10', 'Kettle US 10']));
        view.show(prices.Price, prices.PriceInUS, prices.WatchInUS);
        await view.until(([canada, us, event]) =>
          expect([canada, us, event]).toEqual(['Kettle CA 10', 'Kettle US 11', 'event US 11']),
        );
        await new Promise((settle) => setTimeout(settle, 50));
        await view.until(([canada, us]) => expect([canada, us]).toEqual(['Kettle CA 10', 'Kettle US 11']));
        for (const [canada = ''] of view.seen) expect(canada).not.toMatch(/US/);
        expect(streams.sent.map((each) => each.country)).toEqual(['US']);
        // An event asks no query again, on either side (as in urql's document cache).
        expect(queriesIn(sent)).toEqual(['p1 CA', 'p1 US']);
      } finally {
        view.unmount();
      }
    },
    compileLimit(1),
  );

  it(
    "a subscription in the api's values (Canada): its event reaches the Canadian reader, never the US one",
    async () => {
      const { fetch, sent } = server();
      const streams = subscriptions({ priced: (country, id) => `${country ?? 'default'} ${id === 'p1' ? 11 : 21}` });
      const api = apiOf(framework, cache, fetch, streams);
      const { prices } = projects.get(framework)!;
      const view = await screen(framework, api.client);
      try {
        view.show(prices.Price, prices.PriceInUS);
        await view.until(([canada, us]) => expect([canada, us]).toEqual(['Kettle CA 10', 'Kettle US 10']));
        view.show(prices.Price, prices.PriceInUS, prices.Watch);
        await view.until(([canada, us, event]) =>
          expect([canada, us, event]).toEqual(['Kettle CA 11', 'Kettle US 10', 'event CA 11']),
        );
        await new Promise((settle) => setTimeout(settle, 50));
        await view.until(([canada, us]) => expect([canada, us]).toEqual(['Kettle CA 11', 'Kettle US 10']));
        for (const [, us = ''] of view.seen) expect(us).not.toMatch(/CA/);
        expect(streams.sent.map((each) => each.country)).toEqual(['CA']);
        expect(queriesIn(sent)).toEqual(['p1 CA', 'p1 US']);
      } finally {
        view.unmount();
      }
    },
    compileLimit(1),
  );

  it.each(['own', "api's"] as const)(
    'a mutation answered with an error, in the %s values: no reader of either side is asked again',
    async (values) => {
      const base = server();
      // The rename fails on the server; the queries are answered.
      const fetch: typeof globalThis.fetch = async (url, init) =>
        String(init?.body).includes('renameMutation')
          ? Response.json({ data: null, errors: [{ message: 'not allowed' }] })
          : base.fetch(url, init);
      const api = apiOf(framework, cache, fetch);
      const { writes, prices } = projects.get(framework)!;
      const view = await screen(framework, api.client);
      try {
        view.show(prices.Price, prices.PriceInUS);
        await view.until(([canada, us]) => expect([canada, us]).toEqual(['Kettle CA 10', 'Kettle US 10']));
        base.sent.length = 0;
        await expect(
          values === 'own'
            ? writes.renameHopingInUS(api, 'p1', 'Soon', 'US soon')
            : writes.renameHoping(api, 'p1', 'Soon', 'CA soon'),
        ).rejects.toThrow(/not allowed/);
        await new Promise((settle) => setTimeout(settle, 50));
        await view.until(([canada, us]) => expect([canada, us]).toEqual(['Kettle CA 10', 'Kettle US 10']));
        expect(queriesIn(base.sent)).toEqual([]);
      } finally {
        view.unmount();
      }
    },
    compileLimit(1),
  );

  it(
    'the first reader of a new api is in other values (the US): the readers mounted after it still hear of their cache',
    async () => {
      const { fetch, sent } = server();
      const api = apiOf(framework, cache, fetch);
      const { writes, prices } = projects.get(framework)!;
      const view = await screen(framework, api.client);
      try {
        // Mounted before the api sent anything: what its cache is, the api does not know yet.
        view.show(prices.PriceInUS);
        await view.until(([us]) => expect(us).toBe('Kettle US 10'));
        view.show(prices.PriceInUS, prices.Price);
        await view.until(([us, canada]) => expect([us, canada]).toEqual(['Kettle US 10', 'Kettle CA 10']));
        await settled(sent);
        sent.length = 0;
        expect(await writes.renameHoping(api, 'p1', 'Soon', 'CA soon')).toBe('Soon CA 10');
        await view.until(([us, canada]) => expect([us, canada]).toEqual(['Soon US 10', 'Soon CA 10']));
        await new Promise((settle) => setTimeout(settle, 50));
        // The US reader is asked again, once; the Canadian one is written the answer, in either cache.
        expect(queriesIn(sent)).toEqual(['p1 US']);
      } finally {
        view.unmount();
      }
    },
    compileLimit(1),
  );
});

describe.each([
  ['react', 'document'],
  ['react', 'graphcache'],
  ['preact', 'document'],
  ['preact', 'graphcache'],
] as const)(
  '%s, %s cache: the other side\u2019s readers that are paused, network-only or still loading when a mutation answers',
  (framework, cache) => {
    it.each(['own', "api's"] as const)(
      'a mutation in the %s values',
      async (values) => {
        // The mutation's side, and the other side's readers.
        const inUS = values === 'own';
        const other = inUS ? 'CA' : 'US';
        const held = gate();
        const heldLoad = gate();
        const { fetch, sent } = server({
          hold: (request, operation) => {
            if (operation.includes('rename')) return held.promise;
            // The other side's reader still loading when the mutation answers: its request is held until after.
            return operation.endsWith('LoadingQuery') || operation.endsWith('LoadingInUSQuery')
              ? heldLoad.promise
              : undefined;
          },
        });
        const api = apiOf(framework, cache, fetch);
        const { writes, prices } = projects.get(framework)!;
        const view = await screen(framework, api.client);
        const toggled = inUS ? prices.Toggled : prices.ToggledInUS;
        const fresh = inUS ? prices.Fresh : prices.FreshInUS;
        const loading = inUS ? prices.Loading : prices.LoadingInUS;
        const asked = () =>
          sent
            .filter((each) => each.operation.endsWith('Query'))
            .map((each) => `${each.operation.replace(/^.*_(\w+)Query$/, '$1')} ${each.country}`);
        const count = (name: string) => asked().filter((each) => each === `${name} ${other}`).length;
        // What the view library says of the hooks as a reader turns on.
        const said = vi.spyOn(console, 'error');
        try {
          view.show([toggled, { on: false }], fresh);
          await view.until((parts) => expect(parts.slice(0, 2)).toEqual(['off', `fresh Kettle ${other} 10`]));
          // What the readers asked as they mounted has answered: a query still on its way when the mutation answers is not one the cache can ask again.
          await settled(sent);
          const renamed = inUS
            ? writes.renameHopingInUS(api, 'p1', 'Soon', 'US soon')
            : writes.renameHoping(api, 'p1', 'Soon', 'CA soon');
          view.show([toggled, { on: false }], fresh, loading);
          await until(() => expect(asked().at(-1)).toMatch(/^Loading/));
          sent.length = 0;
          held.release();
          await renamed;
          // The network-only reader: asked once on the mutation's answer, as the document cache asks it.
          await view.until((parts) => expect(parts[1]).toBe(`fresh Soon ${other} 10`));
          // Still loading then: its request, answered after the mutation, is what it shows.
          heldLoad.release();
          await view.until((parts) => expect(parts[2]).toBe(`loaded Teapot ${other} 20`));
          await new Promise((settle) => setTimeout(settle, 50));
          // Paused: nothing asked; turned on, its first load, with the mutation's answer in it.
          expect(count('Toggled') + count('ToggledInUS')).toBe(0);
          view.show([toggled, { on: true }], fresh, loading);
          await view.until((parts) => expect(parts[0]).toBe(`toggled Soon ${other} 10`));
          await new Promise((settle) => setTimeout(settle, 50));
          expect({ product: count('product'), loading: count('Loading') + count('LoadingInUS') }).toEqual({
            product: 1,
            loading: 0,
          });
          // Off and on, a call site has the same hooks with the same dependencies.
          expect(said.mock.calls.map((each) => String(each[0]))).toEqual([]);
        } finally {
          said.mockRestore();
          held.release();
          heldLoad.release();
          view.unmount();
        }
      },
      compileLimit(1),
    );
  },
);

describe.each(['react', 'preact'] as const)(
  "%s, Graphcache: a mutation in other values answered while a reader of the api's values subscribes again",
  (framework) => {
    // urql's hook lets go of a reader's request after the render that read it and subscribes again
    // as it commits (Preact after paint): a re-ask in between is dropped by urql, and the store
    // still has the older record. The request that subscribes again asks the network, once.
    // Mutated at once after its first render, the ask again after the mutation's answer is on its way
    // when urql's hook lets go of the reader's first request (a teardown held until the ask answers).
    // Two orders then, and the test cannot choose between them: the ask answers before the hook subscribes
    // again (React's passive effects, Preact after paint), or after. Before, nothing heard the answer and
    // an ask stays owed to the reader, which Graphcache's store already answers: \`owing\` drops it, as the
    // cache holds an answer from the ask or after it. Without that check one more request goes out in
    // about half the runs (React), so the scenario runs eight times on fresh clients: that order comes in
    // all but one run in 256, and every run must count two requests.
    it.each(['at once after its first render', 'once what was asked has settled'] as const)(
      'mutated %s: the reader is asked once, its data stays on screen, and it ends on the answer',
      async (when) => {
        for (let run = 0; run < (when === 'at once after its first render' ? 8 : 1); run++) {
          const { fetch, sent } = server();
          const api = apiOf(framework, 'graphcache', fetch);
          const { writes, prices } = projects.get(framework)!;
          const view = await screen(framework, api.client);
          try {
            view.show(prices.Price);
            await view.until(([canada]) => expect(canada).toBe('Kettle CA 10'));
            const fallbacks = view.fallbacks.count;
            if (when === 'once what was asked has settled') await settled(sent);
            expect(await writes.renameInUS(api, 'p1', 'Soon')).toBe('Soon US 10');
            await view.until(([canada]) => expect(canada).toBe('Soon CA 10'));
            await settled(sent);
            await new Promise((settle) => setTimeout(settle, 100));
            // At the server: the first load, and once after the mutation's answer. In React, when the
            // mutation's answer lands before the view registers, the staleness rule asks it too, while
            // the ask again is on its way: that ask's answer is from after the write, and it is not sent.
            expect(queriesIn(sent), `run ${run + 1}`).toEqual(['p1 CA', 'p1 CA']);
            // The record it had stays on screen meanwhile: no fallback after the first data.
            expect(view.fallbacks.count).toBe(fallbacks);
            expect(view.text().split(';')[0]).toBe('Soon CA 10');
          } finally {
            view.unmount();
          }
        }
      },
      compileLimit(4),
    );

    it(
      "answered as the reader's first data is committed: the reader is asked once, and ends on the answer",
      async () => {
        const mutation = gate();
        const { fetch, sent } = server({
          hold: (_request, operation) => (operation.includes('rename') ? mutation.promise : undefined),
        });
        const api = apiOf(framework, 'graphcache', fetch);
        const { writes, prices } = projects.get(framework)!;
        // The mutation is on its way before the reader mounts; its answer comes as the reader renders
        // its first data (released by that render: it arrives after the commit, before the hook's effects).
        const renamed = writes.renameInUS(api, 'p1', 'Soon');
        await until(() => expect(sent.some((each) => each.operation.includes('rename'))).toBe(true));
        const view = await screen(framework, api.client);
        try {
          view.show([prices.PriceShown, { shown: () => mutation.release() }]);
          expect(await renamed).toBe('Soon US 10');
          await view.until(([canada]) => expect(canada).toBe('Soon CA 10'));
          await settled(sent);
          await new Promise((settle) => setTimeout(settle, 100));
          // React registers the view as it commits, after the mutation: the staleness rule asks it too,
          // while the ask again (sent after the write) is on its way: not sent.
          expect(queriesIn(sent)).toEqual(['p1 CA', 'p1 CA']);
          expect(view.text().split(';')[0]).toBe('Soon CA 10');
        } finally {
          mutation.release();
          view.unmount();
        }
      },
      compileLimit(1),
    );

    it(
      "two mutations answered as the reader's first data is committed: one ask is owed to it, paid by one request",
      async () => {
        const mutations = gate();
        const { fetch, sent } = server({
          hold: (_request, operation) => (operation.includes('rename') ? mutations.promise : undefined),
        });
        const api = apiOf(framework, 'graphcache', fetch);
        const { writes, prices } = projects.get(framework)!;
        const first = writes.renameInUS(api, 'p1', 'Soon');
        const second = writes.renameInUS(api, 'p1', 'Later');
        await until(() => expect(sent.filter((each) => each.operation.includes('rename'))).toHaveLength(2));
        const view = await screen(framework, api.client);
        try {
          view.show([prices.PriceShown, { shown: () => mutations.release() }]);
          expect([await first, await second]).toEqual(['Soon US 10', 'Later US 10']);
          await view.until(([canada]) => expect(canada).toBe('Later CA 10'));
          await settled(sent);
          await new Promise((settle) => setTimeout(settle, 100));
          expect(queriesIn(sent)).toEqual(['p1 CA', 'p1 CA']);
        } finally {
          mutations.release();
          view.unmount();
        }
      },
      compileLimit(1),
    );

    it(
      'an ask again on its way when the reader unmounts: it ends with its answer, and nothing of the key stays active',
      async () => {
        const asked = gate();
        let queries = 0;
        const { fetch, sent } = server({
          hold: (_request, operation) =>
            operation.endsWith('productQuery') && ++queries === 2 ? asked.promise : undefined,
        });
        // What reaches the network's edge, by key: a query until its teardown.
        const active = new Set<number>();
        const edge: Exchange =
          ({ forward }) =>
          (operations$) =>
            forward(
              pipe(
                operations$,
                onPush((operation) => {
                  if (operation.kind === 'query') active.add(operation.key);
                  else if (operation.kind === 'teardown') active.delete(operation.key);
                }),
              ),
            );
        const api = apiOf(framework, 'graphcache', fetch, undefined, edge);
        const { writes, prices } = projects.get(framework)!;
        const view = await screen(framework, api.client);
        let mounted = true;
        try {
          view.show(prices.Price);
          await view.until(([canada]) => expect(canada).toBe('Kettle CA 10'));
          await settled(sent);
          expect(await writes.renameInUS(api, 'p1', 'Soon')).toBe('Soon US 10');
          await until(() => expect(queriesIn(sent)).toEqual(['p1 CA', 'p1 CA']));
          view.unmount();
          mounted = false;
          await new Promise((settle) => setTimeout(settle, 50));
          // Held until its answer: the request is still the network's.
          expect(active.size).toBe(1);
          asked.release();
          await until(() => expect(active.size).toBe(0));
          await settled(sent);
          expect(queriesIn(sent)).toEqual(['p1 CA', 'p1 CA']);
        } finally {
          asked.release();
          if (mounted) view.unmount();
        }
      },
      compileLimit(1),
    );
  },
);

describe.each(['react', 'preact'] as const)(
  '%s, document cache: an ask owed to a reader that subscribes again',
  (framework) => {
    // An event's refetch asks again without emptying the document cache: the ask owed to the reader is
    // paid by a request (cache-and-network), not by a read of the cache's older result.
    it(
      "an event's refetch answered as the reader's first data is committed: one request, and the server's new title shows",
      async () => {
        const event = gate();
        const { fetch, sent, names } = server();
        let subscribed = false;
        const streams = {
          forwardSubscription: () => ({
            subscribe(observer: { next(result: unknown): void }) {
              subscribed = true;
              let closed = false;
              void event.promise.then(
                () =>
                  closed ||
                  observer.next({
                    data: { priceChanged: { __typename: 'Product', id: 'p1', title: 'Soon', price: 'CA 11' } },
                  }),
              );
              return { unsubscribe: () => void (closed = true) };
            },
          }),
        };
        const api = apiOf(framework, 'document', fetch, streams);
        const { prices } = projects.get(framework)!;
        const view = await screen(framework, api.client);
        try {
          view.show(prices.WatchRefetching);
          await until(() => expect(subscribed).toBe(true));
          // Renamed on the server by someone else; the event comes as the reader's first data is committed.
          view.show(prices.WatchRefetching, [
            prices.PriceShown,
            {
              shown: () => {
                names.p1 = 'Soon';
                event.release();
              },
            },
          ]);
          await view.until((parts) => expect(parts[1]).toBe('Soon CA 10'));
          await settled(sent);
          await new Promise((settle) => setTimeout(settle, 100));
          expect(queriesIn(sent)).toEqual(['p1 CA', 'p1 CA']);
          expect(view.text().split(';')[1]).toBe('Soon CA 10');
        } finally {
          event.release();
          view.unmount();
        }
      },
      compileLimit(1),
    );
  },
);

describe.each(['react', 'preact'] as const)(
  '%s, a client without a cache, with an exchange of the app',
  (framework) => {
    it(
      'its first reader in other values (the US) sends its request once, as every reader after it',
      async () => {
        const { fetch, sent } = server();
        const api = apiOf(framework, 'none', fetch);
        const { prices } = projects.get(framework)!;
        const view = await screen(framework, api.client);
        try {
          // Mounted before anything was sent: a client without normalizedCache() keeps no values apart, so
          // nothing waits to learn what its cache is, and its first read in other values is one request.
          view.show(prices.PriceInUS);
          await view.until(([us]) => expect(us).toBe('Kettle US 10'));
          await settled(sent);
          expect(queriesIn(sent)).toEqual(['p1 US']);
          sent.length = 0;
          // Each reader after it holds its own result, one request each.
          view.show(prices.PriceInUS, prices.Price, prices.MissingInUS);
          await view.until((parts) => expect(parts.slice(0, 3)).toEqual(['Kettle US 10', 'Kettle CA 10', 'none']));
          await settled(sent);
          expect(queriesIn(sent).sort()).toEqual(['p1 CA', 'p9 US']);
        } finally {
          view.unmount();
        }
      },
      compileLimit(1),
    );
  },
);

// React only: what throws is the client's exchanges, the same under either binding.
describe("react, a cache of the app's own: one tactiql does not know (urql's cacheExchange, wrapped)", () => {
  const own: Exchange = (input) => cacheExchange(input);
  const connectOwn = (fetch: typeof globalThis.fetch): Api =>
    projects.get('react')!.writes.connect({
      url: 'http://127.0.0.1:9/graphql',
      fetch,
      preferGetMethod: false,
      directives: CANADA,
      exchanges: [own, fetchExchange],
    });

  it(
    "readers in the api's values only: shown, as on any cache",
    async () => {
      const { fetch, sent } = server();
      const { prices } = projects.get('react')!;
      const view = await screen('react', connectOwn(fetch).client);
      try {
        view.show(prices.Price, prices.Missing);
        await view.until((parts) => expect(parts.slice(0, 2)).toEqual(['Kettle CA 10', 'none']));
        await settled(sent);
        expect(queriesIn(sent).sort()).toEqual(['p1 CA', 'p9 CA']);
      } finally {
        view.unmount();
      }
    },
    compileLimit(1),
  );

  it.each([
    ["after one in the api's values", ['Price', 'PriceInUS']],
    ['first', ['PriceInUS']],
  ] as const)(
    'a reader in other values (the US) %s fails, saying what to write instead, and sends nothing',
    async (_order, readers) => {
      const { fetch, sent } = server();
      const { prices } = projects.get('react')!;
      const view = await screen('react', connectOwn(fetch).client);
      try {
        if (readers.length > 1) {
          view.show(prices.Price);
          await view.until(([ca]) => expect(ca).toBe('Kettle CA 10'));
        }
        view.show(...readers.map((name) => prices[name]));
        await view.until((parts) => expect(parts[readers.length - 1]).toMatch(/^failed: /));
        const failed = view.text();
        expect(failed).toContain("import { normalizedCache } from '@tactiql/runtime/graphcache'");
        expect(failed).toContain('exchanges: [cacheExchange, fetchExchange]');
        await settled(sent);
        expect(queriesIn(sent).filter((line) => line.endsWith('US'))).toEqual([]);
      } finally {
        view.unmount();
      }
    },
    compileLimit(1),
  );
});

describe('an argument given null and one not given: values of their own', () => {
  it('normalizedCache(): a query asked with null is sent, and leaves what was asked without it alone', async () => {
    const sent: unknown[] = [];
    const api = connect({
      url: 'http://127.0.0.1:9/graphql',
      exchanges: [graphcache(), fetchExchange],
      preferGetMethod: false,
      // Without the argument the server takes its own default (Canada); null asks for the world's price.
      fetch: async (_url: unknown, init?: { body?: unknown }) => {
        const { variables } = JSON.parse(String(init?.body)) as { variables: Record<string, unknown> };
        const country = 'inContext_country' in variables ? variables['inContext_country'] : 'CA';
        sent.push(country);
        return Response.json({
          data: { product: { __typename: 'Product', id: 'p1', price: country === null ? 7 : 10 } },
        });
      },
    } as never);
    const price = async (variables: object) =>
      (
        (
          await api.client
            .query(
              'query Price($inContext_country: String) @inContext(country: $inContext_country) { product { __typename id price } }',
              variables,
            )
            .toPromise()
        ).data as { product: { price: number } }
      ).product.price;
    expect(await price({})).toBe(10);
    expect(await price({ inContext_country: null })).toBe(7);
    expect(await price({})).toBe(10);
    expect(sent).toEqual(['CA', null]);
  });
});
