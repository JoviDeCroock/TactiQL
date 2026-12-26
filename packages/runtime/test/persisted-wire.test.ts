// Send each distinct artifact through urql. The compiler's link step prints the documents and the manifest the same way
// on either checker (the compiler's own tests run both), so each project is compiled on one.
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, cacheExchange as documentCache, createRequest, fetchExchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { persistedExchange } from '@urql/exchange-persisted';
import { beforeAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, sentOperations, type LinkedOperation } from '../../compiler/src/index.ts';
import { compileLimit } from '../../../vitest.shared.ts';
import { persistedHash, toDocument } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
/** Each project, with the seconds its compile takes alone on a quiet machine (the soundness fixtures': 3,240 operations). */
const PROJECTS = {
  'the fixture app': {
    root: join(here, '..', '..', 'compiler', 'test', 'fixtures', 'app'),
    keyFields: false,
    quiet: 10,
  },
  'the soundness fixtures': {
    root: join(here, '..', '..', 'compiler', 'test', 'fixtures', 'soundness'),
    keyFields: false,
    quiet: 30,
  },
  'examples/todos optimized': {
    root: join(here, '..', '..', '..', 'examples', 'todos'),
    keyFields: undefined,
    quiet: 10,
  },
  // Objects written in arguments (`where: {name: {_ilike: $a}}`).
  'examples/pokedex optimized': {
    root: join(here, '..', '..', '..', 'examples', 'pokedex'),
    keyFields: undefined,
    quiet: 10,
    // As its config has them: the compiler writes the example's schema module.
    scalars: { smallint: 'number', float8: 'number', jsonb: 'unknown' },
  },
  'examples/todos': { root: join(here, '..', '..', '..', 'examples', 'todos'), keyFields: undefined, quiet: 10 },
} as const;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

const CACHES = {
  'no cache': undefined,
  'the document cache': () => documentCache,
  Graphcache: () => graphcache({}),
} as const;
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
  return {
    query: body ? body.query : (params.get('query') ?? undefined),
    hash: extensions?.persistedQuery?.sha256Hash,
  };
}

const answer = (payload: unknown) =>
  new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json' } });

type WireOperation = Pick<LinkedOperation, 'kind' | 'name' | 'id' | 'sent' | 'persistedDocument'>;

/**
 * What the server receives for an operation. With `persisted`, it knows no hash at first (the
 * client then sends the text with it): the last request is the one with the text.
 */
async function send(
  operation: WireOperation,
  preferGetMethod: boolean,
  cache: Cache,
  persisted: boolean,
): Promise<Received[]> {
  const received: Received[] = [];
  const make = CACHES[cache];
  const persist = persistedExchange({
    generateHash: persistedHash as never,
    enableForMutation: true,
    enableForSubscriptions: true,
    preferGetForPersistedQueries: preferGetMethod,
  });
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
  const document = toDocument({
    kind: operation.kind,
    name: operation.name,
    id: operation.id,
    document: operation.sent,
    typenames: [],
  });
  const result = client.executeRequestOperation(
    client.createRequestOperation(operation.kind, createRequest(document, {}), { requestPolicy: 'network-only' }),
  );
  await new Promise<void>((resolve) => {
    const { unsubscribe } = result.subscribe(() => {
      resolve();
      queueMicrotask(() => unsubscribe());
    });
  });
  return received;
}

describe.each(Object.entries(PROJECTS))(
  'persisted operations on the wire for %s',
  (project, { root, keyFields, quiet, ...config }) => {
    const operations = new Map<string, WireOperation>();
    beforeAll(async () => {
      const compiler = await Compiler.create(
        resolveConfig({
          root,
          optimizeQueries: project.endsWith(' optimized'),
          schema: 'schema.graphql',
          backend: 'typescript',
          ...config,
          ...(keyFields === undefined ? {} : { keyFields }),
        }),
      );
      try {
        const checked = compiler.check();
        const artifacts = sentOperations(checked.operations);
        expect(artifacts.length).toBeGreaterThan(project.startsWith('examples/') ? 3 : 50);
        if (project.endsWith(' optimized')) expect(artifacts.some((op) => op.optimized)).toBe(true);
        if (project.startsWith('examples/pokedex'))
          expect(artifacts.some((op) => op.optimized && /\([^)]*\{/.test(op.sent))).toBe(true);
        for (const { kind, name, id, sent, persistedDocument, test } of artifacts) {
          // Test modules send requests too, but their operations stay out of the production manifest.
          if (!test) expect(checked.manifest[id], name).toBe(persistedDocument);
          const operation = { kind, name, id, sent, persistedDocument };
          operations.set(JSON.stringify(operation), operation);
        }
      } finally {
        compiler.close();
      }
    }, compileLimit(quiet));

    it.each(SETUPS)(
      'sends the manifest text of every operation, which hashes to its id (%s, GET: %s)',
      async (cache, preferGetMethod) => {
        const wrong: string[] = [];
        for (const operation of operations.values()) {
          const [{ query }] = (await send(operation, preferGetMethod, cache, false)) as [Received];
          if (query !== operation.persistedDocument || sha256(query) !== operation.id)
            wrong.push(`${operation.name}:\n${JSON.stringify(query)}\n${JSON.stringify(operation.persistedDocument)}`);
        }
        expect(wrong.slice(0, 3).join('\n\n')).toBe('');
      },
    );

    it.each(SETUPS)(
      'with @urql/exchange-persisted and persistedHash: the id, then the text that hashes to it (%s, GET: %s)',
      async (cache, preferGetMethod) => {
        const wrong: string[] = [];
        for (const operation of operations.values()) {
          const received = await send(operation, preferGetMethod, cache, true);
          const [first, last] = [received[0]!, received.at(-1)!];
          const ok =
            received.length === 2 &&
            first.query === undefined &&
            first.hash === operation.id &&
            last.hash === operation.id &&
            last.query === operation.persistedDocument &&
            sha256(last.query) === last.hash;
          if (!ok) wrong.push(`${operation.name}: ${JSON.stringify(received)}`);
        }
        expect(wrong.slice(0, 3).join('\n\n')).toBe('');
      },
    );
  },
);
