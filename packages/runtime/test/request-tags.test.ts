/**
 * Every operation tactiql starts carries `operation.context.tactiql` (why it was started), in
 * a production build too: an exchange can read it (a header for server logs, devtools).
 */
import {
  Client,
  cacheExchange,
  makeResult,
  composeExchanges,
  createRequest,
  fetchExchange,
  gql,
  makeOperation,
  mapExchange,
  type Exchange,
  type Operation,
} from '@urql/core';
import { readFileSync } from 'node:fs';
import { filter, fromPromise, mergeMap, pipe } from 'wonka';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { afterCacheExchange, because } from '../src/reasons.ts';
import { REQUEST_REASONS, requestLog } from '../src/testing.ts';
import { cleanUp, project, type Project } from './live-build.ts';

const FILES: Record<string, string> = {
  'queries.ts': `import { client } from './client';
import { connect, defineQuery } from './graphql';

export const api = connect(client);
export const todoQuery = defineQuery((query, id: string) => query.todo({ id }));
export async function text() {
  const todo = await api.fetch(todoQuery, '1');
  return todo?.text;
}
`,
};

interface Queries {
  text(): Promise<string | undefined>;
}

afterAll(cleanUp);

describe('why an operation was started', () => {
  let compiled: Project;
  const environment = process.env.NODE_ENV;

  beforeAll(async () => {
    compiled = await project('tags', 'typescript', FILES);
  });
  afterAll(() => {
    process.env.NODE_ENV = environment;
    compiled.close();
  });

  it('an exchange sees it in a production build: id, reason and cause, without the variables', async () => {
    expect(compiled.diagnostics).toEqual([]);
    process.env.NODE_ENV = 'production';
    const seen: Operation[] = [];
    const exchange = composeExchanges([
      mapExchange({ onOperation: (operation) => void seen.push(operation) }),
      cacheExchange,
    ]);
    const { load } = compiled.build({ verify: false, exchange });
    const queries = await load<Queries>('queries.ts');
    expect(await queries.text()).toBe('todo 1');
    const query = seen.find((operation) => operation.kind === 'query')!;
    expect(query.context.tactiql).toEqual({
      id: expect.any(Number),
      reason: 'call',
      cause: { name: 'queries_todoQueryQuery' },
    });
    expect(JSON.stringify(query.context.tactiql)).not.toContain('"1"');
  });
});

describe('the request log names the requests that went out', () => {
  const document = gql('query TodoQuery { todo { __typename id } }');
  /** A client without a cache whose server holds each answer until `release()`. */
  function setup() {
    const sent: number[] = [];
    const held: (() => void)[] = [];
    const fetch = (async () => {
      sent.push(sent.length + 1);
      await new Promise<void>((resolve) => held.push(resolve));
      return new Response(JSON.stringify({ data: { todo: { __typename: 'Todo', id: '1' } } }), {
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof globalThis.fetch;
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [afterCacheExchange(), fetchExchange],
      fetch,
    });
    const log = requestLog(client);
    const release = () => held.splice(0).forEach((resolve) => resolve());
    return { client, log, sent, release };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  // urql's queue keeps one operation per key: the cache asking again in the same tick
  // replaces the request tactiql asked again, and that operation is the one that goes out.
  it('a request asked again keeps its reason when another operation of its key replaces it in the queue', async () => {
    const { client, log, sent, release } = setup();
    const request = createRequest(document, {});
    const operation = client.createRequestOperation('query', request);
    const subscription = client.executeRequestOperation(operation).subscribe(() => {});
    await settle();
    release();
    await settle();
    const current = log[0]!;
    expect(current.outcome).toBe('network');
    const asked = client.createRequestOperation('query', request, { requestPolicy: 'network-only' });
    because({ reason: 'stale', cause: { name: 'empty' }, after: 1 }, () => client.reexecuteOperation(asked));
    client.reexecuteOperation(client.createRequestOperation('query', request, { requestPolicy: 'network-only' }));
    await settle();
    release();
    await settle();
    expect(sent).toHaveLength(2);
    expect(log.lines, log.lines.join('\n')).toEqual([
      'query TodoQuery (mount)',
      'query TodoQuery (stale: empty) after 1',
    ]);
    subscription.unsubscribe();
    log.stop();
  });

  // urql drops what it queued for a key torn down: the reason goes with it.
  it('a request asked again and dropped with its key gives its reason to no later request', async () => {
    const { client, log, release } = setup();
    const request = createRequest(document, {});
    const operation = client.createRequestOperation('query', request);
    const first = client.executeRequestOperation(operation).subscribe(() => {});
    await settle();
    release();
    await settle();
    because({ reason: 'stale', cause: { name: 'empty' }, after: 1 }, () =>
      client.reexecuteOperation(client.createRequestOperation('query', request, { requestPolicy: 'network-only' })),
    );
    first.unsubscribe();
    await settle();
    const second = client
      .executeRequestOperation(client.createRequestOperation('query', request, { requestPolicy: 'network-only' }))
      .subscribe(() => {});
    await settle();
    release();
    await settle();
    expect(log.lines, log.lines.join('\n')).toEqual(['query TodoQuery (mount)', 'query TodoQuery (mount)']);
    second.unsubscribe();
    log.stop();
  });

  // A reader that subscribes again to the source it had (Preact's hook does, after a render
  // that suspended) dispatches the same operation again: another request, another entry.
  it('an operation dispatched again after its teardown is another entry', async () => {
    const { client, log, sent, release } = setup();
    const source = client.executeRequestOperation(client.createRequestOperation('query', createRequest(document, {})));
    const first = source.subscribe(() => {});
    await settle();
    release();
    await settle();
    first.unsubscribe();
    const second = source.subscribe(() => {});
    await settle();
    release();
    await settle();
    expect(sent).toHaveLength(2);
    expect(log.lines, log.lines.join('\n')).toEqual(['query TodoQuery (mount)', 'query TodoQuery (mount)']);
    expect(log.map((entry) => entry.outcome)).toEqual(['network', 'network']);
    second.unsubscribe();
    log.stop();
  });

  // A teardown after the fetch started drops the answer, not the request: the server saw it.
  it('a request urql lets go of is cancelled, before or after it went out', async () => {
    const { client, log, sent, release } = setup();
    const operation = client.createRequestOperation('query', createRequest(document, {}));
    const before = client.executeRequestOperation(operation).subscribe(() => {});
    before.unsubscribe();
    await settle();
    expect(sent).toHaveLength(0);
    const after = client.executeRequestOperation(operation).subscribe(() => {});
    await settle();
    expect(sent).toHaveLength(1);
    after.unsubscribe();
    release();
    await settle();
    expect(log.lines, log.lines.join('\n')).toEqual([
      'query TodoQuery (mount) [cancelled]',
      'query TodoQuery (mount) [cancelled]',
    ]);
    log.stop();
  });
});

// The log hears a request went out from `afterCacheExchange()` (see reasons/after-cache.ts, `afterCache`):
// nothing of what the app put on an operation's context is replaced for it.
describe("an operation's context keeps the app's fetch", () => {
  const document = gql('query TodoQuery { todo { __typename id } }');
  const answer = () =>
    new Response(JSON.stringify({ data: { todo: { __typename: 'Todo', id: '1' } } }), {
      headers: { 'content-type': 'application/json' },
    });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("the fetch exchange gets the app's own function, with no log listening and with one", async () => {
    const fetch = (async () => answer()) as typeof globalThis.fetch;
    const seen: unknown[] = [];
    const watch = mapExchange({ onOperation: (operation) => void seen.push(operation.context.fetch) });
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [cacheExchange, afterCacheExchange(), watch, fetchExchange],
      fetch,
    });
    const request = createRequest(document, {});
    const quiet = await client
      .executeRequestOperation(client.createRequestOperation('query', request, { requestPolicy: 'network-only' }))
      .toPromise();
    expect(quiet.data).toBeDefined();
    const log = requestLog(client);
    const heard = await client
      .executeRequestOperation(client.createRequestOperation('query', request, { requestPolicy: 'network-only' }))
      .toPromise();
    expect(heard.data).toBeDefined();
    await settle();
    expect(seen).toHaveLength(2);
    expect(seen.every((each) => each === fetch)).toBe(true);
    expect(log.lines, log.lines.join('\n')).toEqual(['query TodoQuery (mount)']);
    log.stop();
  });

  it("an app exchange that compares or calls the context's fetch works with the log on", async () => {
    const fetch = (async () => answer()) as typeof globalThis.fetch;
    let compared = 0;
    let called = 0;
    // An app's exchange that recognizes its own fetch and wraps it to count the calls.
    const own = mapExchange({
      onOperation: (operation) => {
        if (operation.context.fetch !== fetch) return operation;
        compared++;
        const mine = operation.context.fetch;
        return makeOperation(operation.kind, operation, {
          ...operation.context,
          fetch: (input, init) => (called++, mine(input, init)),
        });
      },
    });
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [cacheExchange, afterCacheExchange(), own, fetchExchange],
      fetch,
    });
    const log = requestLog(client);
    const result = await client
      .executeRequestOperation(client.createRequestOperation('query', createRequest(document, {})))
      .toPromise();
    await settle();
    expect(result.data).toEqual({ todo: { __typename: 'Todo', id: '1' } });
    expect({ compared, called }).toEqual({ compared: 1, called: 1 });
    expect(
      log.map((entry) => entry.outcome),
      log.lines.join('\n'),
    ).toEqual(['network']);
    log.stop();
  });
});

it("the debugging guide's table lists every reason, in order", () => {
  const readme = readFileSync(new URL('../../../docs/guide/debugging.md', import.meta.url), 'utf8');
  const section = readme.slice(readme.indexOf('## Find the reason'));
  const table = section.slice(0, section.search(/\n#+ /));
  const reasons = [...table.matchAll(/^\| `(\w+)` \|/gm)].map((row) => row[1]);
  expect(reasons).toEqual([...REQUEST_REASONS]);
});

// A request the log shows has an outcome once nothing more can come of it: no entry stays open
// after urql let go of its key.
describe('the request log, when urql lets go of a key', () => {
  const document = gql('query TodoQuery { todo { __typename id text } }');
  const answer = (number: number) =>
    new Response(JSON.stringify({ data: { todo: { __typename: 'Todo', id: '1', text: `answer ${number}` } } }), {
      headers: { 'content-type': 'application/json' },
    });
  /** A client whose server holds each answer until `release()`; `aborted` counts the fetches a teardown aborted. */
  function setup(sending: Exchange = fetchExchange) {
    const sent: number[] = [];
    const aborted: number[] = [];
    const held: (() => void)[] = [];
    const fetch = (async (_input: unknown, init?: RequestInit) => {
      const number = sent.push(sent.length + 1);
      let answered = false;
      init?.signal?.addEventListener('abort', () => answered || aborted.push(number));
      await new Promise<void>((resolve) => held.push(resolve));
      answered = true;
      return answer(number);
    }) as typeof globalThis.fetch;
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [cacheExchange, afterCacheExchange(), sending],
      fetch,
    });
    const log = requestLog(client);
    const release = () => held.splice(0).forEach((resolve) => resolve());
    return { client, log, sent, aborted, release };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  // urql's teardown of a key carries the operation it holds for it (the reader's); the cache's
  // own ask of the key that went out meanwhile (a refetch after a mutation) goes with it.
  it('a request of the key that went out under another operation is cancelled: the teardown aborted its fetch', async () => {
    const { client, log, sent, aborted, release } = setup();
    const operation = client.createRequestOperation('query', createRequest(document, {}));
    const reader = client.executeRequestOperation(operation).subscribe(() => {});
    await settle();
    release();
    await settle();
    client.reexecuteOperation(
      makeOperation('query', operation, { ...operation.context, requestPolicy: 'network-only' }),
    );
    await settle();
    expect(sent).toHaveLength(2);
    reader.unsubscribe();
    await settle();
    expect(aborted).toEqual([2]);
    release();
    await settle();
    expect(
      log.map((entry) => entry.outcome),
      log.lines.join('\n'),
    ).toEqual(['network', 'cancelled']);
    log.stop();
  });

  // An exchange that sends without listening for teardowns (one of the app's own): the fetch
  // goes on, and its answer comes after urql let go of the key, for no reader.
  it('a request whose fetch goes on after urql let go of its key is cancelled, then a request read by nothing once its answer comes', async () => {
    const sending: Exchange = () => (operations$) =>
      pipe(
        operations$,
        filter((operation) => operation.kind === 'query'),
        mergeMap((operation) =>
          fromPromise(
            (operation.context.fetch as typeof fetch)('http://localhost/graphql', {}).then(async (response) =>
              makeResult(operation, await response.json()),
            ),
          ),
        ),
      );
    const { client, log, sent, aborted, release } = setup(sending);
    const operation = client.createRequestOperation('query', createRequest(document, {}));
    const reader = client.executeRequestOperation(operation).subscribe(() => {});
    await settle();
    release();
    await settle();
    client.reexecuteOperation(
      makeOperation('query', operation, { ...operation.context, requestPolicy: 'network-only' }),
    );
    await settle();
    expect(sent).toHaveLength(2);
    reader.unsubscribe();
    await settle();
    // The log cannot see whether an exchange aborts: urql's fetchExchange does.
    expect(log.map((entry) => entry.outcome)).toEqual(['network', 'cancelled']);
    release();
    await settle();
    await settle();
    expect(aborted).toEqual([]);
    // The server answered, and the cache stored the answer: a request, read by nothing.
    expect(log.map((entry) => [entry.outcome, entry.detail])).toEqual([
      ['network', undefined],
      ['network', 'answered after urql let go of its key: read by nothing'],
    ]);
    expect(client.readQuery(document, {})?.data).toEqual({ todo: { __typename: 'Todo', id: '1', text: 'answer 2' } });
    log.stop();
  });
});
