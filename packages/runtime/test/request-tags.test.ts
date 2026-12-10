/**
 * Every operation nogql starts carries `operation.context.nogql` (why it was started), in
 * a production build too: an exchange can read it (a header for server logs, devtools).
 */
import { Client, cacheExchange, composeExchanges, createRequest, fetchExchange, gql, makeOperation, mapExchange, type Operation } from '@urql/core';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { because } from '../src/reasons.ts';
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

describe('the request log names the requests that went out', () => {
  const document = gql('query TodoQuery { todo { __typename id } }');
  /** A client without a cache whose server holds each answer until `release()`. */
  function setup() {
    const sent: number[] = [];
    const held: (() => void)[] = [];
    const fetch = (async () => {
      sent.push(sent.length + 1);
      await new Promise<void>((resolve) => held.push(resolve));
      return new Response(JSON.stringify({ data: { todo: { __typename: 'Todo', id: '1' } } }), { headers: { 'content-type': 'application/json' } });
    }) as typeof globalThis.fetch;
    const client = new Client({ url: 'http://localhost/graphql', exchanges: [fetchExchange], fetch });
    const log = requestLog(client);
    const release = () => held.splice(0).forEach((resolve) => resolve());
    return { client, log, sent, release };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  // urql's queue keeps one operation per key: the cache asking again in the same tick
  // replaces the request nogql asked again, and that operation is the one that goes out.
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
    expect(log.lines, log.lines.join('\n')).toEqual(['query TodoQuery (mount)', 'query TodoQuery (stale: empty) after 1']);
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
      client.reexecuteOperation(client.createRequestOperation('query', request, { requestPolicy: 'network-only' })));
    first.unsubscribe();
    await settle();
    const second = client.executeRequestOperation(client.createRequestOperation('query', request, { requestPolicy: 'network-only' })).subscribe(() => {});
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
  it('a request urql lets go of after it went out is a request; one let go of before is cancelled', async () => {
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
    expect(log.lines, log.lines.join('\n')).toEqual(['query TodoQuery (mount) [cancelled]', 'query TodoQuery (mount)']);
    log.stop();
  });

  // urql's teardown of a key carries the operation it holds for it (the reader's): the cache's
  // own ask of the key that went out meanwhile (a refetch after a mutation) is let go of with it.
  it('a request of the key that went out under another operation is a request when urql lets go of the key', async () => {
    const { client, log, sent, release } = setup();
    const operation = client.createRequestOperation('query', createRequest(document, {}));
    const reader = client.executeRequestOperation(operation).subscribe(() => {});
    await settle();
    release();
    await settle();
    client.reexecuteOperation(makeOperation('query', operation, { ...operation.context, requestPolicy: 'network-only' }));
    await settle();
    expect(sent).toHaveLength(2);
    reader.unsubscribe();
    release();
    await settle();
    expect(log.map((entry) => entry.outcome), log.lines.join('\n')).toEqual(['network', 'network']);
    log.stop();
  });
});

it("the README's table lists every reason, in order", () => {
  const readme = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8');
  const section = readme.slice(readme.indexOf('### Why did it fetch?'));
  const table = section.slice(0, section.search(/\n#+ /));
  const reasons = [...table.matchAll(/^\| `(\w+)` \|/gm)].map((row) => row[1]);
  expect(reasons).toEqual([...REQUEST_REASONS]);
});
