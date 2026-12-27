/**
 * What an operation asked again carries of the one it was made from: urql's `makeOperation` lays the context it is
 * given over the operation's own. What the app put there stays (its `url`, `fetchOptions`, `meta`); what says how the
 * earlier one was read (from the cache, as a look at it before the hook's own read) does not, and the `fetch` that tells
 * tactiql of a response's parts is put around the app's once. On Graphcache, which asks a query again by itself.
 */
import {
  Client,
  createRequest,
  fetchExchange,
  gql,
  mapExchange,
  type Operation,
  type OperationResult,
} from '@urql/core';
import { pipe, subscribe } from 'wonka';
import { expect, it } from 'vitest';
import { normalizedCache } from '../src/graphcache.ts';
import { resultOf } from '../src/hydration.ts';
import { listen, peeking } from '../src/reasons.ts';
import { answerOnItsWay } from '../src/reasons/readers.ts';
import { requestLog } from '../src/testing.ts';
import { until } from './scenarios.ts';

const query = gql`
  query TodoQuery {
    todo {
      __typename
      id
      text
    }
  }
`;
const deferred = gql`
  query PartsQuery {
    todo {
      __typename
      id
      ... @defer {
        text
      }
    }
  }
`;
const rename = gql`
  mutation Rename {
    rename {
      __typename
      id
      text
    }
  }
`;

/** A client over a server of one todo, renamed by each mutation; `hold()` keeps the next query's answer back until it is let go. */
function setup() {
  let version = 0;
  let held: Promise<void> | undefined;
  const sent: { name: string; url: string; headers: Headers }[] = [];
  const forwarded: Operation[] = [];
  const fetch = (async (url: unknown, init?: { body?: unknown; headers?: HeadersInit }) => {
    const { query: document } = JSON.parse(String(init?.body)) as { query: string };
    const name = /\w+ (\w+)/.exec(document)![1]!;
    sent.push({ name, url: String(url), headers: new Headers(init?.headers) });
    if (name === 'Rename') version++;
    const todo = { __typename: 'Todo', id: 't1', text: `v${version}` };
    const wait = name === 'Rename' ? undefined : held;
    if (wait) held = undefined;
    await wait;
    if (name === 'PartsQuery') {
      const parts = [
        { data: { todo: { __typename: 'Todo', id: 't1' } }, pending: [{ id: '0', path: ['todo'] }], hasNext: true },
        { incremental: [{ id: '0', data: { text: todo.text } }], completed: [{ id: '0' }], hasNext: false },
      ];
      return new Response(parts.map((part) => `event: next\ndata: ${JSON.stringify(part)}\n\n`).join(''), {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }
    return Response.json({ data: { [name === 'Rename' ? 'rename' : 'todo']: todo } });
  }) as unknown as typeof globalThis.fetch;
  const client = new Client({
    url: 'http://127.0.0.1:9/graphql',
    exchanges: [
      normalizedCache(),
      mapExchange({ onOperation: (operation) => void forwarded.push(operation) }),
      fetchExchange,
    ],
    fetch,
    preferGetMethod: false,
  });
  return {
    client,
    sent,
    forwarded,
    hold: () => {
      let release = () => {};
      held = new Promise<void>((resolve) => (release = resolve));
      return release;
    },
  };
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const text = (result: OperationResult | undefined) =>
  (result?.data as { todo: { text?: string } } | undefined)?.todo.text;

const own = {
  url: 'http://127.0.0.1:9/of-the-app',
  fetchOptions: { headers: { 'x-app': 'yes' } },
  meta: { source: 'TodoScreen' },
};

type Setup = ReturnType<typeof setup>;
/** Who read the query last, as the cache knows it: the cache asks the query again with that read's operation. */
const readers: Record<string, (at: Setup) => void> = {
  'the app asking again with an operation the cache answered': ({ client }) => {
    const { operation } = client.readQuery(query, {}, own as never)!;
    client.reexecuteOperation({ ...operation, context: { ...operation.context, requestPolicy: 'cache-first' } });
  },
  'a call site looking at the cache before its hook reads': ({ client }) => {
    client.readQuery(query, {}, { ...peeking(own as never), requestPolicy: 'cache-only' });
  },
};

it.each(Object.entries(readers))(
  "beside a request from before a mutation, the network is asked with the app's url, fetchOptions and meta, as a request of its own, the last to read being %s",
  async (_who, read) => {
    const at = setup();
    const { client, sent, forwarded, hold } = at;
    const log = requestLog(client);
    const results: OperationResult[] = [];
    const reader = pipe(
      client.executeQuery(createRequest(query, {}), own as never),
      subscribe((result) => void results.push(result)),
    );
    try {
      await until(() => expect(text(results.at(-1))).toBe('v0'));
      // A request from before the mutation, still on its way when it settles.
      const release = hold();
      const before = client.query(query, {}, { ...own, requestPolicy: 'network-only' } as never).toPromise();
      await until(() => expect(sent).toHaveLength(2));
      read(at);
      await sleep(5);
      await client.mutation(rename, {}).toPromise();
      const names = ['TodoQuery', 'TodoQuery', 'Rename', 'TodoQuery'];
      await until(() => expect(sent.map(({ name }) => name)).toEqual(names));
      const asked = forwarded.at(-1)!;
      expect(asked.context.requestPolicy).toBe('network-only');
      expect(asked.context.meta).toMatchObject(own.meta);
      expect(sent.at(-1)!.url).toBe(own.url);
      expect(sent.at(-1)!.headers.get('x-app')).toBe('yes');
      release();
      await before;
      await until(() => expect(text(results.at(-1))).toBe('v1'));
      // Its answer is the network's: nothing of the query is on its way, for a `refetch()` to wait on.
      await sleep(5);
      expect(answerOnItsWay(client, asked.key)).toBeUndefined();
      // Each request sent has its line in the log: the first, the one from before the mutation (its answer dropped), and this one.
      const outcomes = log.filter(({ operation }) => operation === 'TodoQuery').map(({ outcome }) => outcome);
      expect(outcomes.filter((outcome) => outcome === 'network' || outcome === 'superseded')).toEqual([
        'network',
        'superseded',
        'network',
      ]);
      expect(sent.map(({ name }) => name)).toEqual(names);
    } finally {
      reader.unsubscribe();
      log.stop();
    }
  },
);

it('each payload of a response in parts is told once, however often the cache read the query again before, and after a mutation', async () => {
  const { client, sent } = setup();
  let told = 0;
  const stop = listen(client, { payload: () => void told++ });
  const results: OperationResult[] = [];
  const reader = pipe(
    client.executeQuery(createRequest(deferred, {})),
    subscribe((result) => void results.push(result)),
  );
  try {
    await until(() => expect(text(results.at(-1))).toBe('v0'));
    const once = told;
    // Each answer of another query of the todo has the cache read this one again.
    for (let time = 0; time < 3; time++) await client.query(query, {}, { requestPolicy: 'network-only' }).toPromise();
    for (const requests of [2, 3]) {
      told = 0;
      const { operation } = results.at(-1)!;
      client.reexecuteOperation({ ...operation, context: { ...operation.context, requestPolicy: 'network-only' } });
      await until(() => expect(sent.filter(({ name }) => name === 'PartsQuery')).toHaveLength(requests));
      await until(() => expect(told).toBeGreaterThanOrEqual(once));
      await sleep(30);
      expect(told).toBe(once);
      // From a mutation on, tactiql puts a `fetch` of its own around the app's too.
      await client.mutation(rename, {}).toPromise();
    }
  } finally {
    reader.unsubscribe();
    stop();
  }
});

it('a result a server sent does not count as the answer to the request whose operation carries it: the overlays of the tab stay over it', () => {
  const { client } = setup();
  const operation = client.createRequestOperation('query', createRequest(query, {}), {
    ...own,
    // As the store of optimistic values stamps a request sent after a mutation settled (see answers.ts).
    tactiqlStamp: { at: 7, run: 1 },
  } as never);
  const { context } = resultOf(operation, { data: '{"todo":null}', at: 0 }, 'miss').operation;
  expect(context.tactiqlStamp).toBeUndefined();
  expect(context.meta).toEqual({ ...own.meta, cacheOutcome: 'miss' });
});
