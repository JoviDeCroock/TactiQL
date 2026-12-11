/**
 * Every operation nogql starts carries `operation.context.nogql` (why it was started), in
 * a production build too: an exchange can read it (a header for server logs, devtools).
 */
import { Client, cacheExchange, makeResult, composeExchanges, createRequest, fetchExchange, gql, makeOperation, mapExchange, type Exchange, type Operation } from '@urql/core';
import { readFileSync } from 'node:fs';
import { filter, fromPromise, mergeMap, pipe } from 'wonka';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { afterCacheExchange } from '../src/reasons.ts';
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
    const exchange = composeExchanges([mapExchange({ onOperation: (operation) => void seen.push(operation) }), cacheExchange]);
    const { load } = compiled.build({ verify: false, exchange });
    const queries = await load<Queries>('queries.ts');
    expect(await queries.text()).toBe('todo 1');
    const query = seen.find((operation) => operation.kind === 'query')!;
    expect(query.context.nogql).toEqual({ id: expect.any(Number), reason: 'call', cause: { name: 'queries_todoQueryQuery' } });
    expect(JSON.stringify(query.context.nogql)).not.toContain('"1"');
  });
});

it("the testing guide's table lists every reason, in order", () => {
  const readme = readFileSync(new URL('../../../docs/guide/testing.md', import.meta.url), 'utf8');
  const section = readme.slice(readme.indexOf('### Why did it fetch?'));
  const table = section.slice(0, section.search(/\n#+ /));
  const reasons = [...table.matchAll(/^\| `(\w+)` \|/gm)].map((row) => row[1]);
  expect(reasons).toEqual([...REQUEST_REASONS]);
});

// A request the log shows has an outcome once nothing more can come of it: no entry stays open
// after urql let go of its key.
describe('the request log, when urql lets go of a key', () => {
  const document = gql('query TodoQuery { todo { __typename id text } }');
  const answer = (number: number) => new Response(JSON.stringify({ data: { todo: { __typename: 'Todo', id: '1', text: `answer ${number}` } } }), { headers: { 'content-type': 'application/json' } });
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
    const client = new Client({ url: 'http://localhost/graphql', exchanges: [cacheExchange, afterCacheExchange(), sending], fetch });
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
    client.reexecuteOperation(makeOperation('query', operation, { ...operation.context, requestPolicy: 'network-only' }));
    await settle();
    expect(sent).toHaveLength(2);
    reader.unsubscribe();
    await settle();
    expect(aborted).toEqual([2]);
    release();
    await settle();
    expect(log.map((entry) => entry.outcome), log.lines.join('\n')).toEqual(['network', 'cancelled']);
    log.stop();
  });

  // An exchange that sends without listening for teardowns (one of the app's own): the fetch
  // goes on, and its answer comes after urql let go of the key, for no reader.
  it('a request whose fetch goes on after urql let go of its key is cancelled, then a request read by nothing once its answer comes', async () => {
    const sending: Exchange = () => (operations$) =>
      pipe(
        operations$,
        filter((operation) => operation.kind === 'query'),
        mergeMap((operation) => fromPromise((operation.context.fetch as typeof fetch)('http://localhost/graphql', {}).then(async (response) => makeResult(operation, await response.json())))),
      );
    const { client, log, sent, aborted, release } = setup(sending);
    const operation = client.createRequestOperation('query', createRequest(document, {}));
    const reader = client.executeRequestOperation(operation).subscribe(() => {});
    await settle();
    release();
    await settle();
    client.reexecuteOperation(makeOperation('query', operation, { ...operation.context, requestPolicy: 'network-only' }));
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
    expect(log.map((entry) => [entry.outcome, entry.detail])).toEqual([['network', undefined], ['network', "answered after urql let go of its key: read by nothing"]]);
    expect(client.readQuery(document, {})?.data).toEqual({ todo: { __typename: 'Todo', id: '1', text: 'answer 2' } });
    log.stop();
  });
});
