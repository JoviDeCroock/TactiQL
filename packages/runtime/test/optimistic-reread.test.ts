/**
 * An optimistic value while a request of the reader's query, sent before the mutation, is on its
 * way. The ledger asks such a query of the network again (`reread`, ledger.ts) so that the older
 * answer cannot write over the mutation's result. Graphcache layers its results by when their
 * requests were sent: a query sent while a mutation's optimistic layer is up lies above that
 * layer, so its answer (the server's data from before the mutation) covers the optimistic value.
 * The ask waits until the mutation settles, and an answer from before the write is dropped while
 * the ask is on its way.
 *
 * In React and Preact, with request counts:
 *
 * 1. A fetch of the reader's key on its way when the mutation starts: the optimistic value shows
 *    at once, the mutation's answer replaces it, and the fetch's older answer never shows after.
 * 2. The same with the mutation failing: the optimistic value goes, and the newest of the data
 *    from before and the fetch's answer shows.
 * 3. Two mutations in a row, the reader asked again between them (a mutation in other directive
 *    values asks the readers of the api's values again).
 *
 * Graphcache with its `optimistic` config; Graphcache with TactiQL's `optimistic` option on the
 * mutation instead; urql's document cache with TactiQL's option.
 */
import { cacheExchange, fetchExchange, type Client, type Exchange } from '@urql/core';
import type { CacheExchangeOpts } from '@urql/exchange-graphcache';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { Window } from 'happy-dom';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { build, viewOf, type Framework } from './compiled-project.ts';
import { CONFIG, SDL, server } from './operation-directives.ts';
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

/** Renamed in the api's values: what shows while it runs is the cache's (Graphcache's optimistic config). */
export async function rename(api: Api, id: string, title: string) {
  const renamed = await api.mutation.rename({ id, title });
  return renamed && \`\${renamed.title} \${renamed.price}\`;
}

/** Renamed in the api's values, with TactiQL's optimistic option. */
export async function renameHoping(api: Api, id: string, title: string) {
  const renamed = await api.mutation.rename({ id, title }, { optimistic: { id, title, price: 'hoped' } });
  return renamed && \`\${renamed.title} \${renamed.price}\`;
}

/** Renamed in the US, whatever the api's values. */
export async function renameInUS(api: Api, id: string, title: string) {
  const renamed = await api.mutation.rename({ id, title }, { directives: { inContext: { country: 'US' } } });
  return renamed && \`\${renamed.title} \${renamed.price}\`;
}
`,
  'Prices.tsx': `import { startQuery } from './graphql';
import { product } from './writes';

export function Price() {
  const found = startQuery(product, 'p1');
  return <p>{found?.title} {found?.price};</p>;
}

export function PriceInUS() {
  const found = startQuery(product, 'p1', { directives: { inContext: { country: 'US' } } });
  return <p>{found?.title} {found?.price};</p>;
}
`,
};

type Api = { client: Client; fetch(definition: unknown, arg: unknown): Promise<unknown> };
type Writes = {
  connect(options: object): Api;
  product: unknown;
  rename(api: Api, id: string, title: string): Promise<string>;
  renameHoping(api: Api, id: string, title: string): Promise<string>;
  renameInUS(api: Api, id: string, title: string): Promise<string>;
};
type Prices = Record<'Price' | 'PriceInUS', unknown>;

const projects = new Map<Framework, { writes: Writes; prices: Prices }>();
beforeAll(async () => {
  for (const framework of ['react', 'preact'] as const) {
    const built = await build('optimistic-reread', framework, SDL, FILES, 'writes.ts', CONFIG);
    const prices = (await import(pathToFileURL(join(built.out, 'Prices.tsx')).href)) as Prices;
    projects.set(framework, { writes: built.exports as Writes, prices });
  }
}, compileLimit(5));

/** Graphcache's optimistic config: the title asked for, and a price hoped for (as TactiQL's option in `renameHoping`). */
const optimistic: CacheExchangeOpts['optimistic'] = {
  rename: (args) => ({ __typename: 'Product', id: args.id, title: args.title, price: 'hoped' }),
};

/** Where the optimistic value comes from, over which cache. */
type Row = 'graphcache config' | 'graphcache option' | 'document option';
const ROWS: readonly Row[] = ['graphcache config', 'graphcache option', 'document option'];

/**
 * The server, with what the tests hold: a mutation (until `mutation.release()`, failing when
 * `failing`; `holdNext(false)`: the next ones are not held), and the answer of the next query
 * after `late()` (its data read at once, from before anything that comes after it, and delivered
 * at `answer.release()`).
 */
function network() {
  let mutation = gate();
  let holding = true;
  const answer = gate();
  let failing = false;
  let catching: ReturnType<typeof gate> | undefined;
  const base = server({
    hold: (_request, operation) => (operation.includes('rename') && holding ? mutation.promise : undefined),
  });
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const body = String(init?.body);
    if (failing && body.includes('renameMutation')) {
      base.sent.push({ operation: 'writes_rename_renameMutation', variables: {}, country: undefined });
      await mutation.promise;
      return Response.json({ data: { rename: null }, errors: [{ message: 'not allowed', path: ['rename'] }] });
    }
    const late = body.includes('productQuery') ? catching : undefined;
    if (late) catching = undefined;
    const response = await base.fetch(url, init);
    if (late) await late.promise;
    return response;
  };
  return {
    fetch,
    sent: base.sent,
    get mutation() {
      return mutation;
    },
    holdNext: (on: boolean) => {
      holding = on;
      mutation = gate();
    },
    answer,
    fail: () => void (failing = true),
    /** The next query's answer is held (`answer`): what `start` sends now. */
    late: <T>(start: () => T): T => {
      catching = answer;
      return start();
    },
    /** The next query's answer is held until the returned gate opens. */
    holdNextQuery: () => (catching = gate()),
    /** Renames on the server, past every client: what a request sent after shows. */
    elsewhere: (title: string) =>
      base.fetch('http://127.0.0.1:9/graphql', {
        method: 'POST',
        body: JSON.stringify({ query: `mutation { rename(id: "p1", title: "${title}") { id } }` }),
      }),
  };
}

function apiOf(framework: Framework, row: Row, fetch: typeof globalThis.fetch, directives?: object): Api {
  const cache: Exchange =
    row === 'graphcache config'
      ? graphcache({ optimistic })
      : row === 'graphcache option'
        ? graphcache()
        : cacheExchange;
  return projects.get(framework)!.writes.connect({
    url: 'http://127.0.0.1:9/graphql',
    fetch,
    preferGetMethod: false,
    exchanges: [cache, fetchExchange],
    ...(directives ? { directives } : {}),
  });
}

/** The renaming whose optimistic value the row shows. */
const renaming = (framework: Framework, row: Row) => (api: Api, title: string) => {
  const { writes } = projects.get(framework)!;
  return row === 'graphcache config' ? writes.rename(api, 'p1', title) : writes.renameHoping(api, 'p1', title);
};

/** The components under the client's Provider, each under a boundary; every text shown while a check was polled, split at `;`. */
async function screen(framework: Framework, client: Client) {
  const view = await viewOf(framework, window as never);
  const { Provider, QueryBoundary } = view.bindings;
  const seen: string[][] = [];
  const look = () => {
    const parts = view.text().split(';');
    seen.push(parts);
    return parts;
  };
  return {
    seen,
    show: (...components: unknown[]) =>
      view.render(
        view.h(
          Provider,
          { value: client },
          ...components.map((component, key) =>
            view.h(
              QueryBoundary,
              { key, pending: 'loading;', fallback: (error: Error) => `failed: ${error.message};` },
              view.h(component as never),
            ),
          ),
        ),
      ),
    until: (check: (parts: string[]) => void) => until(() => check(look())),
    /** What shows over a while, every few milliseconds: what flashes in between is seen. */
    watch: async (ms: number) => {
      for (const end = Date.now() + ms; Date.now() < end;) {
        look();
        await new Promise((settle) => setTimeout(settle, 5));
      }
    },
    unmount: () => view.unmount(),
  };
}

/** Once no request was sent for a while (the server answers at once what it does not hold). */
async function settled(sent: readonly unknown[]): Promise<void> {
  for (let count = -1; count !== sent.length;) {
    count = sent.length;
    await new Promise((settle) => setTimeout(settle, 50));
  }
}

/** What was sent, as `productQuery` or `renameMutation US`. */
const named = (sent: { operation: string; country: string | undefined }[]) =>
  sent.map(({ operation, country }) => `${operation.replace(/^.*_(\w+)$/, '$1')}${country ? ` ${country}` : ''}`);

describe.each((['react', 'preact'] as const).flatMap((framework) => ROWS.map((row) => [framework, row] as const)))(
  '%s, %s',
  (framework, row) => {
    it(
      "a fetch of the reader's query on its way when the mutation starts: the optimistic value at once, then the answer; the fetch's older answer never shows",
      async () => {
        const wire = network();
        const api = apiOf(framework, row, wire.fetch);
        const { writes, prices } = projects.get(framework)!;
        const view = await screen(framework, api.client);
        try {
          view.show(prices.Price);
          await view.until(([price]) => expect(price).toBe('Kettle default 10'));
          await settled(wire.sent);
          wire.sent.length = 0;
          const fetched = wire.late(() => api.fetch(writes.product, 'p1'));
          const renamed = renaming(framework, row)(api, 'Later');
          await view.until(([price]) => expect(price).toBe('Later hoped'));
          await view.watch(50);
          // Nothing asked while the mutation runs: an ask now would answer with the data from before it.
          expect(named(wire.sent)).toEqual(['productQuery', 'renameMutation']);
          const from = view.seen.length;
          wire.mutation.release();
          expect(await renamed).toBe('Later default 10');
          await view.until(([price]) => expect(price).toBe('Later default 10'));
          await settled(wire.sent);
          // The fetch's answer, read before the mutation, comes last.
          wire.answer.release();
          await fetched;
          await view.watch(100);
          for (const [price = ''] of view.seen.slice(from)) expect(price).not.toMatch(/Kettle/);
          expect(view.seen.at(-1)?.[0]).toBe('Later default 10');
          expect(named(wire.sent)).toEqual(['productQuery', 'renameMutation', 'productQuery']);
        } finally {
          wire.mutation.release();
          wire.answer.release();
          view.unmount();
        }
      },
      compileLimit(1),
    );

    it(
      "the same, the fetch's older answer coming after the mutation's answer, while the ask that follows it is on its way: dropped",
      async () => {
        const wire = network();
        const api = apiOf(framework, row, wire.fetch);
        const { writes, prices } = projects.get(framework)!;
        const view = await screen(framework, api.client);
        try {
          view.show(prices.Price);
          await view.until(([price]) => expect(price).toBe('Kettle default 10'));
          await settled(wire.sent);
          wire.sent.length = 0;
          const fetched = wire.late(() => api.fetch(writes.product, 'p1'));
          const renamed = renaming(framework, row)(api, 'Later');
          await view.until(([price]) => expect(price).toBe('Later hoped'));
          const from = view.seen.length;
          // The ask after the mutation is held on the server, and the fetch's answer comes before it.
          const ask = wire.holdNextQuery();
          wire.mutation.release();
          expect(await renamed).toBe('Later default 10');
          // urql's document cache forwards no ask of a key it has on its way: there the ask follows the fetch's answer.
          if (row === 'document option') await view.watch(50);
          else await until(() => expect(named(wire.sent)).toEqual(['productQuery', 'renameMutation', 'productQuery']));
          wire.answer.release();
          await view.watch(100);
          ask.release();
          await fetched;
          await view.watch(100);
          for (const [price = ''] of view.seen.slice(from)) expect(price).not.toMatch(/Kettle/);
          expect(view.seen.at(-1)?.[0]).toBe('Later default 10');
          expect(named(wire.sent)).toEqual(['productQuery', 'renameMutation', 'productQuery']);
        } finally {
          wire.mutation.release();
          wire.answer.release();
          view.unmount();
        }
      },
      compileLimit(1),
    );

    it(
      "the same, the mutation failing: the optimistic value goes, the fetch's answer (newer than the data from before) shows",
      async () => {
        const wire = network();
        const api = apiOf(framework, row, wire.fetch);
        const { writes, prices } = projects.get(framework)!;
        const view = await screen(framework, api.client);
        try {
          view.show(prices.Price);
          await view.until(([price]) => expect(price).toBe('Kettle default 10'));
          await settled(wire.sent);
          // Renamed past this client: the fetch reads it, the reader shows the data from before.
          await wire.elsewhere('Other');
          wire.sent.length = 0;
          wire.fail();
          const fetched = wire.late(() => api.fetch(writes.product, 'p1'));
          const renamed = renaming(framework, row)(api, 'Later');
          await view.until(([price]) => expect(price).toBe('Later hoped'));
          // The fetch answers while the mutation runs: under the optimistic value.
          wire.answer.release();
          await fetched;
          await view.watch(50);
          expect(view.seen.at(-1)?.[0]).toBe('Later hoped');
          wire.mutation.release();
          await expect(renamed).rejects.toThrow(/not allowed/);
          await view.until(([price]) => expect(price).toBe('Other default 10'));
          await settled(wire.sent);
          await view.watch(50);
          expect(view.seen.at(-1)?.[0]).toBe('Other default 10');
          expect(named(wire.sent)).toEqual(['productQuery', 'renameMutation']);
        } finally {
          wire.mutation.release();
          wire.answer.release();
          view.unmount();
        }
      },
      compileLimit(1),
    );

    it(
      "two mutations in a row, the reader asked again between them (the first in other directive values): the second's optimistic value shows",
      async () => {
        const wire = network();
        const api = apiOf(framework, row, wire.fetch, { inContext: { country: 'CA' } });
        const { writes, prices } = projects.get(framework)!;
        const view = await screen(framework, api.client);
        try {
          view.show(prices.Price, prices.PriceInUS);
          await view.until(([canada, us]) => expect([canada, us]).toEqual(['Kettle CA 10', 'Kettle US 10']));
          await settled(wire.sent);
          wire.sent.length = 0;
          // The US one is not held: its answer asks the Canadian reader again, and the second starts as
          // soon as the screen shows the first.
          wire.holdNext(false);
          expect(await writes.renameInUS(api, 'p1', 'Soon')).toBe('Soon US 10');
          wire.holdNext(true);
          await view.until(([canada, us]) => expect([canada, us]).toEqual(['Soon CA 10', 'Soon US 10']));
          const renamed = renaming(framework, row)(api, 'Later');
          await view.until(([canada]) => expect(canada).toBe('Later hoped'));
          await view.watch(50);
          expect(view.seen.at(-1)?.[0]).toBe('Later hoped');
          wire.mutation.release();
          expect(await renamed).toBe('Later CA 10');
          await view.until(([canada, us]) => expect([canada, us]).toEqual(['Later CA 10', 'Later US 10']));
          await settled(wire.sent);
          // Under Graphcache the Canadian reader is asked once more once the second mutation settled: the
          // ask between them was sent before it, and the ledger still takes it for on its way then (the
          // same request was sent while the mutation ran before the ask waited for it).
          const canada = row === 'document option' ? ['productQuery CA'] : ['productQuery CA', 'productQuery CA'];
          expect(named(wire.sent).sort()).toEqual(
            [...canada, 'productQuery US', 'renameMutation CA', 'renameMutation US'].sort(),
          );
        } finally {
          wire.mutation.release();
          wire.answer.release();
          view.unmount();
        }
      },
      compileLimit(1),
    );
  },
);
