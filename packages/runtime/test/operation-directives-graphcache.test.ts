/**
 * Graphcache's own config and the config's operation directives, in React and Preact. The
 * normalized cache holds the results of the client's values at `connect` (its home); an operation
 * in other values goes past it (see isolation.ts). So what Graphcache is configured to do acts on
 * the home values only:
 *
 * - `updates`: run for a mutation's answer and a subscription's event in the home values, not for
 *   one in other values (whose readers are asked again, or get the event, instead).
 * - `optimistic`: applied to a mutation in the home values, not to one in other values.
 * - `api.setDirectives()` away and back: the home readers read the store again, and are asked once
 *   (the staleness rule) when a mutation in the other values was answered meanwhile: the store's
 *   older record shows until that answer.
 * - Offline storage (`offlineExchange`) persists the home values' store only: a result in other
 *   values never lands in it.
 */
import { fetchExchange, subscriptionExchange, type Client, type Exchange } from '@urql/core';
import {
  offlineExchange,
  type CacheExchangeOpts,
  type SerializedEntries,
  type StorageAdapter,
} from '@urql/exchange-graphcache';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { Window } from 'happy-dom';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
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

/** Renamed in the api's values. */
export async function rename(api: Api, id: string, title: string) {
  const renamed = await api.mutation.rename({ id, title });
  return renamed && \`\${renamed.title} \${renamed.price}\`;
}

/** The same in the US, whatever the api's values. */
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

export function PriceInUS() {
  const found = startQuery(product, 'p1', { directives: { inContext: { country: 'US' } } });
  return <p>{found?.title} {found?.price};</p>;
}

export function Watch() {
  const latest = startSubscription().priceChanged({ id: 'p1' });
  return <p>{latest ? \`event \${latest.price}\` : 'waiting'};</p>;
}

export function WatchInUS() {
  const latest = startSubscription().priceChanged({ id: 'p1' }, { directives: { inContext: { country: 'US' } } });
  return <p>{latest ? \`event \${latest.price}\` : 'waiting'};</p>;
}
`,
};

type Api = { client: Client; setDirectives(values: object): void };
type Writes = {
  connect(options: object): Api;
  rename(api: Api, id: string, title: string): Promise<string>;
  renameInUS(api: Api, id: string, title: string): Promise<string>;
};
type Prices = Record<'Price' | 'PriceInUS' | 'Watch' | 'WatchInUS', unknown>;

const projects = new Map<Framework, { writes: Writes; prices: Prices }>();
beforeAll(async () => {
  for (const framework of ['react', 'preact'] as const) {
    const built = await build('directive-graphcache', framework, SDL, FILES, 'writes.ts', CONFIG);
    const prices = (await import(pathToFileURL(join(built.out, 'Prices.tsx')).href)) as Prices;
    projects.set(framework, { writes: built.exports as Writes, prices });
  }
}, compileLimit(5));

const CANADA = { inContext: { country: 'CA' } };
const US = { inContext: { country: 'US' } };

/** An api in Canada's values over Graphcache (`cache`: the exchange, made with the given config), with subscriptions when `streams` are given. */
function apiOf(
  framework: Framework,
  cache: Exchange,
  fetch: typeof globalThis.fetch,
  streams?: ReturnType<typeof subscriptions>,
): Api {
  const exchanges: Exchange[] = [
    cache,
    ...(streams ? [subscriptionExchange({ forwardSubscription: streams.forwardSubscription as never })] : []),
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

/** The components under the client's Provider, each under a boundary; every text shown while a check was polled, split at `;`. */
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
    show: (...components: unknown[]) =>
      view.render(
        view.h(
          Provider,
          { value: client },
          ...components.map((component, key) =>
            view.h(
              QueryBoundary,
              { key, pending: view.h(Pending), fallback: (error: Error) => `failed: ${error.message};` },
              view.h(component as never),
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
    unmount: () => view.unmount(),
  };
}

/** Once no request was sent for a while (the fixture's server answers at once). */
async function settled(sent: readonly unknown[]): Promise<void> {
  for (let count = -1; count !== sent.length;) {
    count = sent.length;
    await new Promise((settle) => setTimeout(settle, 50));
  }
}

/** What was sent, as `productQuery CA` or `renameMutation US`. */
const named = (sent: { operation: string; country: string | undefined }[]) =>
  sent.map(({ operation, country }) => `${operation.replace(/^.*_(\w+)$/, '$1')} ${country}`);

/** The country of the variables Graphcache gives an updater. */
const countryIn = (variables: Record<string, unknown>) => String(variables.inContext_country);

describe.each(['react', 'preact'] as const)(
  '%s: Graphcache’s config acts on the api’s values at connect',
  (framework) => {
    it(
      "updates: run for a mutation's answer and a subscription's event in the api's values, not for those in other values",
      async () => {
        const ran: string[] = [];
        const updates: CacheExchangeOpts['updates'] = {
          Mutation: { rename: (_result, _args, _cache, info) => void ran.push(`rename ${countryIn(info.variables)}`) },
          Subscription: {
            priceChanged: (_result, _args, _cache, info) => void ran.push(`priceChanged ${countryIn(info.variables)}`),
          },
        };
        const { fetch } = server();
        const streams = subscriptions({ priced: (country, id) => `${country ?? 'default'} ${id === 'p1' ? 11 : 21}` });
        const api = apiOf(framework, graphcache({ updates }), fetch, streams);
        const { writes, prices } = projects.get(framework)!;
        const view = await screen(framework, api.client);
        try {
          view.show(prices.Price, prices.PriceInUS);
          await view.until(([canada, us]) => expect([canada, us]).toEqual(['Kettle CA 10', 'Kettle US 10']));
          expect(await writes.renameInUS(api, 'p1', 'Soon')).toBe('Soon US 10');
          expect(await writes.rename(api, 'p1', 'Later')).toBe('Later CA 10');
          view.show(prices.Price, prices.PriceInUS, prices.WatchInUS, prices.Watch);
          await view.until((parts) => expect(parts.slice(2, 4)).toEqual(['event US 11', 'event CA 11']));
          // The event in the api's values runs the updater twice: as the stream ends, urql's
          // subscriptionExchange hands its last event out again, and Graphcache writes it again.
          // Neither the US mutation nor the US event runs it.
          await until(() => expect(ran).toEqual(['rename CA', 'priceChanged CA', 'priceChanged CA']));
          await new Promise((settle) => setTimeout(settle, 50));
          expect(ran).toEqual(['rename CA', 'priceChanged CA', 'priceChanged CA']);
          expect(streams.sent.map((each) => each.country).sort()).toEqual(['CA', 'US']);
        } finally {
          view.unmount();
        }
      },
      compileLimit(1),
    );

    it(
      "optimistic: applied to a mutation in the api's values while it runs, not to one in other values",
      async () => {
        const optimistic: CacheExchangeOpts['optimistic'] = {
          rename: (args) => ({
            __typename: 'Product',
            id: args.id,
            title: `${String(args.title)} (sending)`,
            price: 'hoped',
          }),
        };
        let held = gate();
        const { fetch } = server({
          hold: (_request, operation) => (operation.includes('rename') ? held.promise : undefined),
        });
        const api = apiOf(framework, graphcache({ optimistic }), fetch);
        const { writes, prices } = projects.get(framework)!;
        const view = await screen(framework, api.client);
        try {
          view.show(prices.Price, prices.PriceInUS);
          await view.until(([canada, us]) => expect([canada, us]).toEqual(['Kettle CA 10', 'Kettle US 10']));
          // In the US: past the normalized cache, so Graphcache does not run its optimistic config for it.
          const inUS = writes.renameInUS(api, 'p1', 'Soon');
          await new Promise((settle) => setTimeout(settle, 50));
          await view.until(([canada, us]) => expect([canada, us]).toEqual(['Kettle CA 10', 'Kettle US 10']));
          held.release();
          expect(await inUS).toBe('Soon US 10');
          await view.until(([canada, us]) => expect([canada, us]).toEqual(['Soon CA 10', 'Soon US 10']));
          // In Canada: written into the store while it runs, shown by the Canadian reader only.
          held = gate();
          const inCanada = writes.rename(api, 'p1', 'Later');
          await view.until(([canada, us]) => expect([canada, us]).toEqual(['Later (sending) hoped', 'Soon US 10']));
          held.release();
          expect(await inCanada).toBe('Later CA 10');
          await view.until(([canada, us]) => expect([canada, us]).toEqual(['Later CA 10', 'Later US 10']));
          for (const [, us = ''] of view.seen) expect(us).not.toMatch(/sending|hoped/);
        } finally {
          held.release();
          view.unmount();
        }
      },
      compileLimit(1),
    );

    it(
      'api.setDirectives() away and back, nothing written meanwhile: the reader reads the store again, nothing is asked',
      async () => {
        const { fetch, sent } = server();
        const api = apiOf(framework, graphcache(), fetch);
        const { prices } = projects.get(framework)!;
        const view = await screen(framework, api.client);
        try {
          view.show(prices.Price);
          await view.until(([canada]) => expect(canada).toBe('Kettle CA 10'));
          api.setDirectives(US);
          await view.until(([price]) => expect(price).toBe('Kettle US 10'));
          await settled(sent);
          sent.length = 0;
          api.setDirectives(CANADA);
          await view.until(([price]) => expect(price).toBe('Kettle CA 10'));
          await settled(sent);
          expect(named(sent)).toEqual([]);
        } finally {
          view.unmount();
        }
      },
      compileLimit(1),
    );

    it(
      "api.setDirectives() away and back, a mutation answered while away: the reader shows the store's record, is asked once (the staleness rule), and nothing older shows after the answer",
      async () => {
        const { fetch, sent } = server();
        const api = apiOf(framework, graphcache(), fetch);
        const { writes, prices } = projects.get(framework)!;
        const view = await screen(framework, api.client);
        try {
          view.show(prices.Price);
          await view.until(([canada]) => expect(canada).toBe('Kettle CA 10'));
          api.setDirectives(US);
          await view.until(([price]) => expect(price).toBe('Kettle US 10'));
          // In the api's values, the US ones now: past the normalized cache.
          expect(await writes.rename(api, 'p1', 'Soon')).toBe('Soon US 10');
          await view.until(([price]) => expect(price).toBe('Soon US 10'));
          await settled(sent);
          sent.length = 0;
          const back = view.seen.length;
          const fallbacks = view.fallbacks.count;
          api.setDirectives(CANADA);
          await view.until(([price]) => expect(price).toBe('Soon CA 10'));
          await settled(sent);
          expect(named(sent)).toEqual(['productQuery CA']);
          // The store had the record: no fallback meanwhile.
          expect(view.fallbacks.count).toBe(fallbacks);
          // The US answer is not written to the store (its values are not the store's), and no reader
          // in the api's values was mounted to be asked again: back in them, the reader may show the
          // store's record, older than the mutation, until it asks once, as a view that starts to
          // show data from before a patch does. The answer replaces it, and nothing older shows after.
          const shown = view.seen.slice(back).map(([price = '']) => price);
          expect(shown.every((price) => ['Soon US 10', 'Kettle CA 10', 'Soon CA 10'].includes(price))).toBe(true);
          expect(shown.slice(shown.indexOf('Soon CA 10'))).not.toContainEqual(expect.stringMatching(/Kettle/));
        } finally {
          view.unmount();
        }
      },
      compileLimit(1),
    );

    it(
      "offline storage: what is persisted is the store of the api's values at connect; a result in the US never lands in it",
      async () => {
        const persisted: SerializedEntries = {};
        const storage: StorageAdapter = {
          writeData: async (delta) => void Object.assign(persisted, delta),
          readData: async () => ({}),
          writeMetadata: () => {},
          readMetadata: async () => [],
          onOnline: () => {},
        };
        // Graphcache persists nothing under NODE_ENV=test (vitest's): as in an app's development build here.
        const environment = process.env.NODE_ENV;
        process.env.NODE_ENV = 'development';
        const { fetch, sent } = server();
        const api = apiOf(framework, graphcache(offlineExchange({ storage })), fetch);
        const { writes, prices } = projects.get(framework)!;
        const view = await screen(framework, api.client);
        try {
          view.show(prices.Price, prices.PriceInUS);
          await view.until(([canada, us]) => expect([canada, us]).toEqual(['Kettle CA 10', 'Kettle US 10']));
          api.setDirectives(US);
          await view.until(([price]) => expect(price).toBe('Kettle US 10'));
          expect(await writes.rename(api, 'p1', 'Soon')).toBe('Soon US 10');
          api.setDirectives(CANADA);
          await view.until(([canada, us]) => expect([canada, us]).toEqual(['Soon CA 10', 'Soon US 10']));
          await settled(sent);
          await until(() => expect(JSON.stringify(persisted)).toMatch(/Soon/));
          await new Promise((settle) => setTimeout(settle, 100));
          expect(JSON.stringify(persisted)).toMatch(/CA 10/);
          expect(JSON.stringify(persisted)).not.toMatch(/US/);
        } finally {
          view.unmount();
          process.env.NODE_ENV = environment;
        }
      },
      compileLimit(1),
    );
  },
);
