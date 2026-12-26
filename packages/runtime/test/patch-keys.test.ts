/**
 * `patch` of types keyed by something else than `id` (QA9's untried list): the compiler's
 * fixture `patch-keys`, compiled with tsrs under `keyFields: ['id', 'code']` (an Account is
 * keyed by its code alone, a Ledger by its id and code together), run with React on urql's
 * document cache and on Graphcache with the `keys` tactiql generates (`graphql.cache.ts`), each
 * with and without `afterCacheExchange()`. Both mutations answer `Boolean!`: the patch alone
 * says what changed. The patch shows in the list, in the query by key and in the ledger while
 * the mutation is on its way, stays once it succeeds and goes once it fails. A patch without
 * the key field is refused when compiled (TACTIQL1071), and print says which queries it asks.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client, cacheExchange, fetchExchange, type Exchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { buildSchema, execute, parse } from 'graphql';
import { Window } from 'happy-dom';
import { afterAll, describe, expect, it } from 'vitest';
import {
  Compiler,
  generateGraphcacheModule,
  mutationAsks,
  patchReaches,
  resolveConfig,
  SchemaModel,
  type LinkedOperation,
} from '../../compiler/src/index.ts';
import { afterCacheExchange } from '../src/reasons.ts';
import { quiet, until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
const { Suspense, createElement: h, act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Provider } = await import('../src/react.ts');
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '../../compiler/test/fixtures/patch-keys');
const sources = join(here, '..', 'src');
const scratch = join(here, '.scratch', `patch-keys-${process.pid}`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const keyFields = ['id', 'code'];
const sdl = readFileSync(join(fixture, 'schema.graphql'), 'utf8');

/** The fixture compiled by tsrs, `Accounts` and the generated modules written as an app's build would. */
async function compile(out: string) {
  const root = join(scratch, 'tsrs');
  mkdirSync(root, { recursive: true });
  cpSync(fixture, root, { recursive: true });
  const config = resolveConfig({ root, schema: 'schema.graphql', backend: 'tsrs', keyFields });
  const compiler = await Compiler.create(config);
  try {
    const result = compiler.check();
    mkdirSync(out, { recursive: true });
    for (const file of ['graphql.ts', 'Accounts.tsx']) {
      const path = join(root, 'src', file);
      const code =
        (file === 'graphql.ts' ? undefined : compiler.transform(path, undefined, { verify: true })?.code) ??
        readFileSync(path, 'utf8');
      const resolved = code.replace(
        /(["'])@tactiql\/runtime(?:\/(\w+))?\1/g,
        (_match, quote: string, entry: string | undefined) =>
          `${quote}${join(sources, `${entry ?? 'index'}.ts`)}${quote}`,
      );
      writeFileSync(join(out, file.replace(/\.tsx$/, '.ts')), resolved);
    }
    writeFileSync(
      join(out, 'graphql.cache.ts'),
      generateGraphcacheModule(SchemaModel.fromSDL(sdl), { keyFields, schema: false }),
    );
    return result;
  } finally {
    compiler.close();
  }
}

const out = join(scratch, 'app');
const { diagnostics, operations } = await compile(out);
const { Accounts } = (await import(pathToFileURL(join(out, 'Accounts.ts')).href)) as { Accounts: unknown };
const generated = (await import(pathToFileURL(join(out, 'graphql.cache.ts')).href)) as {
  graphcache: Record<string, unknown>;
};

/** A server of the schema: two accounts and a ledger; a mutation's answer is held until the test releases it. */
function createServer() {
  const state = {
    accounts: [
      { code: 'a1', name: 'first' },
      { code: 'a2', name: 'second' },
    ],
    ledger: { id: 'l1', code: 'L', total: 1 },
  };
  const server = {
    fail: false,
    release: () => {},
    held: Promise.resolve(),
    flight: 0,
    hold() {
      server.held = new Promise<void>((resolve) => (server.release = resolve));
    },
    client(...exchanges: Exchange[]) {
      return new Client({
        url: 'http://localhost/graphql',
        exchanges: [...exchanges, fetchExchange],
        fetch,
        requestPolicy: 'cache-first',
        preferGetMethod: false,
      });
    },
  };
  const schema = buildSchema(sdl);
  const rootValue = {
    accounts: () => state.accounts,
    account: ({ code }: { code: string }) => state.accounts.find((account) => account.code === code) ?? null,
    ledger: () => state.ledger,
    rename: ({ code, name }: { code: string; name: string }) => {
      const found = state.accounts.find((account) => account.code === code);
      if (found) found.name = name;
      return !!found;
    },
    bump: ({ total }: { total: number }) => ((state.ledger.total = total), true),
  };
  const fetch = async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
    server.flight++;
    try {
      const body = JSON.parse(String(init?.body)) as { query: string; variables?: Record<string, unknown> };
      const mutation = body.query.trimStart().startsWith('mutation');
      if (mutation) await server.held;
      const result =
        mutation && server.fail
          ? { errors: [{ message: 'The server is down' }] }
          : JSON.parse(
              JSON.stringify(
                await execute({ schema, document: parse(body.query), rootValue, variableValues: body.variables ?? {} }),
              ),
            );
      return Response.json(result);
    } finally {
      server.flight--;
    }
  };
  return server;
}

const caches: [string, () => Exchange[]][] = [
  ['document cache', () => [cacheExchange]],
  ['document cache, afterCacheExchange()', () => [cacheExchange, afterCacheExchange()]],
  ['Graphcache with the generated keys', () => [graphcache({ ...generated.graphcache })]],
  [
    'Graphcache with the generated keys, afterCacheExchange()',
    () => [graphcache({ ...generated.graphcache }), afterCacheExchange()],
  ],
];

const before = 'a1:first a2:second | first | 1';

/** Mounts `Accounts`, makes the call with its answer held, and returns what shows while it is held and once it answered. */
async function run(exchanges: Exchange[], call: 'rename' | 'bump', fails: boolean) {
  const server = createServer();
  const client = server.client(...exchanges);
  const calls: Record<string, unknown> = {};
  const container = window.document.createElement('div') as unknown as HTMLElement;
  const screen = createRoot(container);
  const text = () => container.textContent ?? '';
  try {
    await act(async () =>
      screen.render(
        h(
          Provider,
          { value: client } as never,
          h(Suspense, { fallback: 'Loading' }, h(Accounts as never, { out: calls })),
        ),
      ),
    );
    await until(() => expect(text()).toBe(before));
    server.hold();
    server.fail = fails;
    let done!: Promise<unknown>;
    await act(async () => void (done = (calls[call] as () => Promise<unknown>)().catch(() => 'failed')));
    await until(() => expect(text()).not.toBe(before));
    const held = text();
    server.release();
    await act(async () => void (await done));
    await until(() => expect(server.flight).toBe(0));
    await act(() => quiet(30));
    return { held, now: text() };
  } finally {
    await act(async () => screen.unmount());
  }
}

describe('a patch of types keyed by keyFields other than id', () => {
  it('compiles; a patch without the key field is refused; print says which queries it asks', () => {
    const errors = diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
    expect(errors.map((diagnostic) => `${diagnostic.file.split('/').pop()} ${diagnostic.code}`)).toEqual([
      'Unkeyed.tsx TACTIQL1071',
    ]);
    expect(errors[0]!.message).toContain('has no code');
    const queries = operations.filter((operation) => operation.kind === 'query');
    const rename = operations.find(
      (operation) => operation.name === 'Accounts_rename_renameMutation',
    ) as LinkedOperation;
    expect(rename.patch).toEqual({ Account: ['name'] });
    // The patch writes Account.name, which the query shows: asked again for the server's value.
    const ask = (name: string) => {
      const operation = operations.find((each) => each.name === name) as LinkedOperation;
      return mutationAsks(
        operation,
        queries,
        patchReaches(SchemaModel.fromSDL(sdl), operation.patch!, operation.entities, queries),
      );
    };
    expect(ask('Accounts_rename_renameMutation')).toEqual([
      { query: 'AccountsQuery', asked: 'yes', why: ['patch writes Account.name'] },
    ]);
    expect(ask('Accounts_bump_bumpMutation')).toEqual([
      { query: 'AccountsQuery', asked: 'yes', why: ['patch writes Ledger.total'] },
    ]);
  });

  for (const [cacheName, exchanges] of caches) {
    it(`${cacheName}: an Account by its code shows the patch in the list and by key, and keeps it`, async () => {
      expect(await run(exchanges(), 'rename', false)).toEqual({
        held: 'a1:renamed a2:second | renamed | 1',
        now: 'a1:renamed a2:second | renamed | 1',
      });
    });
    it(`${cacheName}: a Ledger by its id and code shows the patch, and keeps it`, async () => {
      expect(await run(exchanges(), 'bump', false)).toEqual({
        held: 'a1:first a2:second | first | 9',
        now: 'a1:first a2:second | first | 9',
      });
    });
    it(`${cacheName}: a failed mutation takes the patch back`, async () => {
      expect(await run(exchanges(), 'rename', true)).toEqual({
        held: 'a1:renamed a2:second | renamed | 1',
        now: before,
      });
    });
  }
});
