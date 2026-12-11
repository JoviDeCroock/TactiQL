/**
 * Persisted operations, as the server receives them: urql prints a document again before it
 * sends it (and drops blank lines and the last line break), so the text the compiler emits is
 * the text urql sends. A server that registers the manifest, or one that checks that a text
 * hashes to its id (automatic persisted queries, `@urql/exchange-persisted`), accepts what
 * arrives. Every operation the compiler's fixture app and `examples/todos` send (a derived
 * feed's stub is never sent, its routes' pages operations are) goes through urql's own
 * `fetchExchange`, by GET and by POST, without a cache, with the document cache and with
 * Graphcache (both format the document, which urql then prints again).
 */
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, cacheExchange as documentCache, createRequest, fetchExchange } from '@urql/core';
import { cacheExchange as graphcache } from '@urql/exchange-graphcache';
import { persistedExchange } from '@urql/exchange-persisted';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, sentOperations, type LinkedOperation } from '../../compiler/src/index.ts';
import { compileLimit } from '../../../vitest.shared.ts';
import { persistedHash, toDocument } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const PROJECTS = {
  'the fixture app': { root: join(here, '..', '..', 'compiler', 'test', 'fixtures', 'app'), keyFields: false },
  // The fixtures only the compiler's soundness.test.ts reads, a project of their own (out of the app, so its checks cost less).
  'the soundness fixtures': { root: join(here, '..', '..', 'compiler', 'test', 'fixtures', 'soundness'), keyFields: false },
  'examples/todos': { root: join(here, '..', '..', '..', 'examples', 'todos'), keyFields: undefined },
} as const;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

const CACHES = { 'no cache': undefined, 'the document cache': () => documentCache, Graphcache: () => graphcache({}) } as const;
type Cache = keyof typeof CACHES;
const SETUPS = (Object.keys(CACHES) as Cache[]).flatMap((cache) => [false, true].map((get) => [cache, get] as const));

interface Received {
  query: string | undefined;
  hash: string | undefined;
}

/** A request's `query` and persisted-query hash, by GET or by POST. */
function receive(url: string, init?: RequestInit): Received {
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  const params = new URL(url).searchParams;
  const extensions = body ? body.extensions : params.get('extensions') && JSON.parse(params.get('extensions')!);
  return { query: body ? body.query : params.get('query') ?? undefined, hash: extensions?.persistedQuery?.sha256Hash };
}

const answer = (payload: unknown) => new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json' } });

/**
 * What the server receives for an operation. With `persisted`, it knows no hash at first (the
 * client then sends the text with it): the last request is the one with the text.
 */
async function send(operation: LinkedOperation, preferGetMethod: boolean, cache: Cache, persisted: boolean): Promise<Received[]> {
  const received: Received[] = [];
  const make = CACHES[cache];
  const persist = persistedExchange({ generateHash: persistedHash as never, enableForMutation: true, enableForSubscriptions: true, preferGetForPersistedQueries: preferGetMethod });
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: [...(make ? [make()] : []), ...(persisted ? [persist] : []), fetchExchange],
    preferGetMethod,
    fetchSubscriptions: true,
    fetch: (async (url: string, init?: RequestInit) => {
      const request = receive(url, init);
      received.push(request);
      return answer(request.query === undefined ? { errors: [{ message: 'PersistedQueryNotFound' }] } : { data: null });
    }) as typeof fetch,
  });
  // What the generated module does with an artifact.
  const document = toDocument({ kind: operation.kind, name: operation.name, id: operation.id, document: operation.sent, typenames: [] });
  const result = client.executeRequestOperation(client.createRequestOperation(operation.kind, createRequest(document, {}), { requestPolicy: 'network-only' }));
  await new Promise<void>((resolve) => {
    const { unsubscribe } = result.subscribe(() => {
      resolve();
      queueMicrotask(() => unsubscribe());
    });
  });
  return received;
}

describe.each(['typescript', 'tsrs'] as const)('persisted operations on the wire (%s)', (backend) => {
  const compilers: Compiler[] = [];
  const operations = new Map<string, readonly LinkedOperation[]>();

  beforeAll(async () => {
    for (const [name, { root, keyFields }] of Object.entries(PROJECTS)) {
      const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, ...(keyFields === undefined ? {} : { keyFields }) }));
      compilers.push(compiler);
      operations.set(name, sentOperations(compiler.check().operations));
    }
    // Compiles the projects: about 10 s alone on a quiet machine, both backends.
  }, compileLimit(10));
  afterAll(() => compilers.forEach((compiler) => compiler.close()));

  describe.each(Object.keys(PROJECTS))('%s', (project) => {
    it.each(SETUPS)('sends the manifest text of every operation, which hashes to its id (%s, GET: %s)', async (cache, preferGetMethod) => {
      const all = operations.get(project)!;
      expect(all.length).toBeGreaterThan(project === 'examples/todos' ? 5 : 50);
      const wrong: string[] = [];
      for (const operation of all) {
        const [{ query }] = (await send(operation, preferGetMethod, cache, false)) as [Received];
        if (query !== operation.persistedDocument || sha256(query) !== operation.id) wrong.push(`${operation.name}:\n${JSON.stringify(query)}\n${JSON.stringify(operation.persistedDocument)}`);
      }
      expect(wrong.slice(0, 3).join('\n\n')).toBe('');
    });

    it.each(SETUPS)('with @urql/exchange-persisted and persistedHash: the id, then the text that hashes to it (%s, GET: %s)', async (cache, preferGetMethod) => {
      const wrong: string[] = [];
      for (const operation of operations.get(project)!) {
        const received = await send(operation, preferGetMethod, cache, true);
        const [first, last] = [received[0]!, received.at(-1)!];
        const ok = received.length === 2 && first.query === undefined && first.hash === operation.id &&
          last.hash === operation.id && last.query === operation.persistedDocument && sha256(last.query) === last.hash;
        if (!ok) wrong.push(`${operation.name}: ${JSON.stringify(received)}`);
      }
      expect(wrong.slice(0, 3).join('\n\n')).toBe('');
    });
  });
});
