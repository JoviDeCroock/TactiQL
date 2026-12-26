/**
 * Fields the types of a union or interface return differently (`Run.status: RunStatus!`, `Backfill.status:
 * BulkStatus!`): the request asks for each shape under a key of its own, and the code reads every one by its name, in
 * queries, mutations, feeds, what a mutation patches and the errors of a query. React and Preact, urql's document
 * cache and Graphcache, against graphql-js.
 */
import { cacheExchange as documentCache, Client, fetchExchange } from '@urql/core';
import { rmSync } from 'node:fs';
import { buildSchema, graphql, parse, validate } from 'graphql';
import { afterAll, describe, expect, it } from 'vitest';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { afterCacheExchange } from '../src/index.ts';
import { build, scratch, viewOf, type Framework } from './compiled-project.ts';
import { window } from './dom.ts';
import { quiet, until } from './scenarios.ts';

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const sdl = `
type Query { feed: [Entry!]! log(offset: Int!, limit: Int!): [Entry!]! risky: [Entry!]! }
interface Entry { id: ID! name: String owner: Owner }
type Owner { id: ID! login: String! team: String! }
enum RunStatus { STARTED SUCCESS }
enum BulkStatus { REQUESTED DONE }
type Run implements Entry { id: ID! name: String! owner: Owner! status: RunStatus! steps: [Step!]! note: String }
type Backfill implements Entry { id: ID! name: String owner: Owner status: BulkStatus! steps: Step note: Note }
type Step { id: ID! title: String! }
type Note { text: String! }
type Mutation { finish(id: ID!): Entry! }
`;

const files: Record<string, string> = {
  'Feed.tsx': `import { refetch, startMutation, startQuery, type Run } from './graphql';
export const handles: Record<string, (...args: any[]) => Promise<unknown>> = {};
export const seen: { rows: unknown[] } = { rows: [] };
function Title({ run }: { run: Run }) { return <b>{run.name}/{run.owner.team}</b>; }
export function Screen() {
  const query = startQuery();
  const mutation = startMutation();
  handles.refetch = async () => refetch(query);
  handles.finish = async (id: string) => {
    const entry = await mutation.finish({ id });
    return entry.__typename === 'Run' ? entry.status : entry.__typename === 'Backfill' ? entry.status : '';
  };
  handles.finishShown = async (id: string) => mutation.finish({ id }, { optimistic: { __typename: 'Run', id, status: 'SUCCESS' } });
  seen.rows = [...query.feed];
  return <p>F[{query.feed.map((entry) => <i key={entry.id}>
    {entry.name ?? 'unnamed'}:{entry.owner?.login ?? 'nobody'}:
    {entry.__typename === 'Run' ? <>{entry.status}:{entry.steps.map((step) => step.title).join('+')}:<Title run={entry} /></> : null}
    {entry.__typename === 'Backfill' ? <>{entry.status}:{entry.steps?.title ?? 'no step'}</> : null};</i>)}]</p>;
}
`,
  'Log.tsx': `import { startPages } from './graphql';
export const handles: Record<string, () => Promise<unknown>> = {};
export function Screen() {
  const feed = startPages((query, offset = 0) => query.log({ offset, limit: 1 }), (page, offset) => (page.length === 1 ? offset + 1 : null));
  handles.more = async () => feed.loadMore();
  return <p>L[{feed.pages.flat().map((entry) => entry.__typename === 'Run' ? entry.status : entry.__typename === 'Backfill' ? entry.status : '').join(',')}]</p>;
}
`,
  'Risky.tsx': `import { errorsOf, refetch, startQuery } from './graphql';
export const handles: Record<string, () => Promise<unknown>> = {};
export function Screen() {
  const query = startQuery({ partial: true });
  handles.refetch = async () => refetch(query);
  return <p>R[{query.risky.map((entry) => entry.__typename === 'Run' ? entry.note ?? 'none' : entry.__typename === 'Backfill' ? entry.note?.text ?? 'none' : '').join(',')}
    {errorsOf(query).map((error) => error.path?.join('.')).join(' ')}]</p>;
}
`,
  'index.tsx': `export * as Feed from './Feed';
export * as Log from './Log';
export * as Risky from './Risky';
`,
};

const schema = buildSchema(sdl);

function server() {
  const state = { run: 'STARTED', backfill: 'REQUESTED', documents: [] as string[] };
  const run = () => ({
    __typename: 'Run',
    id: 'r1',
    name: 'nightly',
    owner: { id: 'o1', login: 'ada', team: 'data' },
    status: state.run,
    steps: [
      { id: 's1', title: 'load' },
      { id: 's2', title: 'check' },
    ],
    note: () => {
      throw new Error('no note');
    },
  });
  const backfill = () => ({
    __typename: 'Backfill',
    id: 'b1',
    name: null,
    owner: null,
    status: state.backfill,
    steps: { id: 's3', title: 'all' },
    note: { text: 'slow' },
  });
  const rootValue = {
    feed: () => [run(), backfill()],
    log: ({ offset, limit }: { offset: number; limit: number }) => [run(), backfill()].slice(offset, offset + limit),
    risky: () => [run(), backfill()],
    finish: ({ id }: { id: string }) => {
      if (id === 'r1') state.run = 'SUCCESS';
      else state.backfill = 'DONE';
      return id === 'r1' ? run() : backfill();
    },
  };
  const fetch = async (_input: unknown, init: { body: string }) => {
    const { query, variables } = JSON.parse(init.body) as { query: string; variables: Record<string, unknown> };
    state.documents.push(query);
    const answer = await graphql({ schema, source: query, rootValue, variableValues: variables });
    return new Response(JSON.stringify(answer), { headers: { 'content-type': 'application/json' } });
  };
  return { state, fetch };
}

type Cache = 'document cache' | 'Graphcache';
async function mount(framework: Framework, cache: Cache, screen: string) {
  const { exports, compiled } = await build('own-names', framework, sdl, files, 'index.tsx');
  const { state, fetch } = server();
  const client = new Client({
    url: 'http://localhost/graphql',
    fetch: fetch as never,
    preferGetMethod: false,
    exchanges: [cache === 'Graphcache' ? graphcache({}) : documentCache, afterCacheExchange(), fetchExchange],
  });
  const view = await viewOf(framework, window as never);
  const { h, bindings } = view;
  const module = exports[screen];
  const show = (shown = true) =>
    view.render(
      h(
        bindings.Provider,
        { value: client },
        h(bindings.QueryBoundary, { pending: 'loading' }, shown ? h(module.Screen, {}) : 'away'),
      ),
    );
  show();
  return { module, view, state, show, compiled };
}

const FEED = 'F[nightly:ada:STARTED:load+check:nightly/data;unnamed:nobody:REQUESTED:all;]';

describe.each<[Framework, Cache]>([
  ['react', 'document cache'],
  ['react', 'Graphcache'],
  ['preact', 'document cache'],
  ['preact', 'Graphcache'],
])('fields types return differently, read by their names (%s, %s)', (framework, cache) => {
  it('asks valid GraphQL, and shows each type its own', async () => {
    const { module, view, state, show } = await mount(framework, cache, 'Feed');
    try {
      await until(() => expect(view.text()).toBe(FEED));
      expect(state.documents).toHaveLength(1);
      expect(validate(schema, parse(state.documents[0]!))).toEqual([]);
      expect(Object.keys(module.seen.rows[0]).sort()).toEqual(['__typename', 'id', 'name', 'owner', 'status', 'steps']);
      expect(module.seen.rows[0].owner).toEqual({ __typename: 'Owner', id: 'o1', login: 'ada', team: 'data' });

      // Shown again from the cache, and asked again: rows that did not change keep their objects.
      show(false);
      await until(() => expect(view.text()).toBe('away'));
      show();
      await until(() => expect(view.text()).toBe(FEED));
      const [run, backfill] = module.seen.rows;
      state.backfill = 'DONE';
      await module.handles.refetch();
      await until(() => expect(view.text()).toContain('nobody:DONE'));
      expect(module.seen.rows[0]).toBe(run);
      expect(module.seen.rows[1]).not.toBe(backfill);
    } finally {
      view.unmount();
    }
  });

  it('gives a mutation its result by those names, and patches what is shown', async () => {
    const { module, view, state } = await mount(framework, cache, 'Feed');
    try {
      await until(() => expect(view.text()).toBe(FEED));
      expect(await module.handles.finish('b1')).toBe('DONE');
      await until(() => expect(view.text()).toContain('nobody:DONE'));
      const finished = module.handles.finishShown('r1');
      await until(() => expect(view.text()).toContain('ada:SUCCESS'));
      await finished;
      await quiet();
      expect(view.text()).toContain('ada:SUCCESS:load+check:nightly/data');
      for (const document of state.documents) expect(validate(schema, parse(document))).toEqual([]);
    } finally {
      view.unmount();
    }
  });

  it('reads the pages of a feed by them', async () => {
    const { module, view } = await mount(framework, cache, 'Log');
    try {
      await until(() => expect(view.text()).toBe('L[STARTED]'));
      await module.handles.more();
      await until(() => expect(view.text()).toBe('L[STARTED,REQUESTED]'));
    } finally {
      view.unmount();
    }
  });

  // (Graphcache without a schema hands out no data for a first answer whose field failed.)
  it.runIf(cache === 'document cache')('names the field of an error as the code reads it', async () => {
    const { module, view, state } = await mount(framework, cache, 'Risky');
    try {
      await until(() => expect(view.text()).toBe('R[none,slowrisky.0.note]'));
      // Also in the GraphQL error itself, which the server sent with the key of its own.
      expect(state.documents[0]).toMatch(/on Run \{[^}]*\bnote_\w+: note\b/);
      const failed = await module.handles.refetch().catch((error: unknown) => error);
      expect(failed.graphQLErrors[0].path).toEqual(['risky', 0, 'note']);
    } finally {
      view.unmount();
    }
  });
});

it('installs what gives the names back only in modules whose operations need it', async () => {
  const { compiled } = await build('own-names', 'react', sdl, files, 'index.tsx');
  expect(Object.entries(compiled).flatMap(([file, code]) => (code.includes('installNames') ? [file] : []))).toEqual([
    'Feed.tsx',
    'Log.tsx',
    'Risky.tsx',
  ]);
  const plain = {
    'index.tsx': `import { startQuery } from './graphql';\nexport function Screen() { return <p>{startQuery().feed.map((entry) => entry.id).join()}</p>; }\n`,
  };
  const other = await build('own-names-none', 'react', sdl, plain, 'index.tsx');
  expect(other.compiled['index.tsx']).not.toMatch(/installNames|"names":/);
});
