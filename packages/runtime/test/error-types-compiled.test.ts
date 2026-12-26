/**
 * What a mutation that returns an error type (`PythonError`, no key fields) asks again: nothing, but the queries that
 * show such an error, or have a field of exactly that type. One compiled project, run on React and Preact with urql's
 * document cache against graphql-js.
 */
import { rmSync } from 'node:fs';
import { cacheExchange, Client, fetchExchange } from '@urql/core';
import { Window } from 'happy-dom';
import { buildSchema, graphql } from 'graphql';
import { afterAll, describe, expect, it } from 'vitest';
import { afterCacheExchange } from '../src/index.ts';
import { quiet, until } from './scenarios.ts';
import { build, scratch, viewOf, type Framework } from './compiled-project.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const sdl = `
type Query { schedule: ScheduleOrError! job: JobOrError! sync: Sync! settings: Settings! }
union ScheduleOrError = Schedule | PythonError
union JobOrError = Job | PythonError
type Schedule { id: ID! name: String! }
type Job { id: ID! name: String! }
type PythonError { message: String! }
type Sync { id: ID! lastError: PythonError }
type Settings { theme: String! }
type Mutation { stop: ScheduleOrError! dim: Settings! }
`;

const files: Record<string, string> = {
  'index.tsx': `import { startMutation, startQuery } from './graphql';
export function Schedule() {
  const { schedule } = startQuery();
  return <p>schedule {schedule.__typename === 'Schedule' ? schedule.name : schedule.message}</p>;
}
export function Job() {
  const { job } = startQuery();
  return <p>job {job.__typename === 'Job' ? job.name : job.message}</p>;
}
export function Sync() {
  return <p>sync {startQuery().sync.lastError?.message ?? 'fine'}</p>;
}
export function Settings() {
  return <p>theme {startQuery().settings.theme}</p>;
}
export const calls: Record<string, () => Promise<string>> = {};
export function Buttons() {
  const mutation = startMutation();
  calls.stop = async () => {
    const result = await mutation.stop();
    return result.__typename === 'PythonError' ? result.message : result.name;
  };
  calls.stopQuietly = async () => {
    const result = await mutation.stop({ refetch: false });
    return result.__typename === 'PythonError' ? result.message : result.name;
  };
  calls.stopNamed = async () => {
    const result = await mutation.stop({ refetch: ['PythonError'] });
    return result.__typename === 'PythonError' ? result.message : result.name;
  };
  calls.dim = async () => (await mutation.dim()).theme;
  return null;
}
`,
};
const schema = buildSchema(sdl);
const refused = { __typename: 'PythonError', message: 'refused' };

describe.each<Framework>(['react', 'preact'])('a mutation that returns an error type (%s)', (framework) => {
  async function mount(jobFails: boolean) {
    const { exports } = await build('error-types', framework, sdl, files, 'index.tsx');
    const requests: string[] = [];
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [cacheExchange, afterCacheExchange(), fetchExchange],
      preferGetMethod: false,
      fetch: (async (_url: unknown, init?: RequestInit) => {
        const { query, variables } = JSON.parse(String(init?.body));
        requests.push(/(?:query|mutation)\s+(\w+)/.exec(query)![1]!);
        const rootValue = {
          schedule: { __typename: 'Schedule', id: 's1', name: 'nightly' },
          job: jobFails
            ? { __typename: 'PythonError', message: 'broken' }
            : { __typename: 'Job', id: 'j1', name: 'load' },
          sync: { id: 'y1', lastError: null },
          settings: { theme: 'light' },
          stop: refused,
          dim: { theme: 'dark' },
        };
        const result = await graphql({ schema, source: query, variableValues: variables, rootValue });
        return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
      }) as never,
    });
    const view = await viewOf(framework, window as never);
    const { h, bindings } = view;
    const screens = ['Schedule', 'Job', 'Sync', 'Settings', 'Buttons'];
    view.render(
      h(
        bindings.Provider,
        { value: client },
        h(bindings.QueryBoundary, { pending: 'loading' }, ...screens.map((name) => h(exports[name], { key: name }))),
      ),
    );
    await until(() => expect(view.text()).toMatch(/schedule nightly.*job (load|broken).*sync fine.*theme light/));
    /** The requests a call makes, its own first. */
    const asked = async (call: string, answer: string) => {
      requests.length = 0;
      expect(await exports.calls[call]()).toBe(answer);
      await quiet();
      return [requests[0], ...requests.slice(1).sort()];
    };
    return { asked, close: () => view.unmount() };
  }

  it('asks only the query with a field of that type', async () => {
    const { asked, close } = await mount(false);
    try {
      expect(await asked('stop', 'refused')).toEqual(['src_stop_stopMutation', 'src_SyncQuery']);
      // And again: what the first call left alone is still in the cache, and still left alone.
      expect(await asked('stop', 'refused')).toEqual(['src_stop_stopMutation', 'src_SyncQuery']);
      expect(await asked('stopQuietly', 'refused')).toEqual(['src_stopQuietly_stopMutation']);
      // A type without key fields that is no error: as before.
      expect(await asked('dim', 'dark')).toEqual(['src_dim_dimMutation', 'src_SettingsQuery']);
    } finally {
      close();
    }
  });

  it('asks a query that shows an error of that type', async () => {
    const { asked, close } = await mount(true);
    try {
      expect(await asked('stop', 'refused')).toEqual(['src_stop_stopMutation', 'src_JobQuery', 'src_SyncQuery']);
      expect(await asked('stopQuietly', 'refused')).toEqual(['src_stopQuietly_stopMutation']);
      expect(await asked('stopNamed', 'refused')).toEqual([
        'src_stopNamed_stopMutation',
        'src_JobQuery',
        'src_SyncQuery',
      ]);
      expect(await asked('stop', 'refused')).toEqual(['src_stop_stopMutation', 'src_JobQuery', 'src_SyncQuery']);
    } finally {
      close();
    }
  });
});
