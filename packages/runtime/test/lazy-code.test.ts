/**
 * The code of a lazy component loads with the query it reads (lazy-code.ts), compiled by the tactiql compiler and run with
 * React and with Preact: its import starts while the query's answer is on its way, once, and only where it renders.
 */
import { rmSync } from 'node:fs';
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { Window } from 'happy-dom';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { installApiCalls } from '../src/api-calls.ts';
import { connect } from '../src/client.ts';
import { features } from '../src/features.ts';
import { installLazyCode } from '../src/lazy-code.ts';
import { build, scratch, viewOf, type Framework } from './compiled-project.ts';
import { gate } from './incremental.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const sdl = 'type Query { todo(id: ID!): Todo }\ntype Todo { id: ID! text: String! note: String! }';
const log: string[] = ((globalThis as { lazyLog?: string[] }).lazyLog = []);
afterEach(() => void log.splice(0));

const files = (framework: Framework) => ({
  'Page.tsx': `import { lazy, Suspense } from '${framework === 'react' ? 'react' : 'preact/compat'}';
import { defineQuery, startQuery } from './graphql';
const Notes = lazy(() => import('./Notes'));
export function Page({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return <p>none</p>;
  return <main>{todo.text}<Suspense fallback="..."><Notes todo={todo} /></Suspense></main>;
}
export const page = defineQuery((query, { id }: { id: string }) => query.todo({ id }));
export function Defined({ id }: { id: string }) {
  const todo = startQuery(page, { id });
  if (!todo) return <p>none</p>;
  return <main>{todo.text}<Suspense fallback="..."><Notes todo={todo} /></Suspense></main>;
}
export function Toggled({ id, open }: { id: string; open: boolean }) {
  const todo = startQuery().todo({ id });
  if (!todo) return <p>none</p>;
  return <main>{todo.text}<Suspense fallback="...">{open && <Notes todo={todo} />}</Suspense></main>;
}
`,
  'Notes.tsx': `import type { Todo } from './graphql';
(globalThis as unknown as { lazyLog: string[] }).lazyLog.push('code');
export default function Notes({ todo }: { todo: Todo }) { return <i>{todo.note}</i>; }
`,
});

/** A server that answers once `answer` is released. */
function serve(answer: Promise<unknown>) {
  return new Client({
    url: 'http://localhost/graphql',
    preferGetMethod: false,
    exchanges: [cacheExchange, fetchExchange],
    fetch: async (_url, init) => {
      const { query } = JSON.parse(String(init?.body)) as { query: string };
      log.push('request');
      await answer;
      log.push('answer');
      const key = /(todo_\w+): todo/.exec(query)![1]!;
      return Response.json({ data: { [key]: { __typename: 'Todo', id: 't1', text: 'text ', note: 'note' } } });
    },
  });
}

describe.each<Framework>(['react', 'preact'])('the code of a lazy component (%s)', (framework) => {
  // A module is imported once per process: each test compiles a project of its own.
  const load = async (name: string) => {
    const { exports } = await build(name, framework, sdl, files(framework), 'Page.tsx');
    return exports as Record<'Page' | 'Toggled', (props: Record<string, unknown>) => unknown> & { page: unknown };
  };

  it(
    'is asked for while the answer is on its way',
    async () => {
      const { Page } = await load('LazyPage');
      const answer = gate();
      const view = await viewOf(framework, window);
      const { Provider, QueryBoundary } = view.bindings;
      view.render(
        view.h(
          Provider,
          { value: serve(answer.promise) },
          view.h(QueryBoundary, { pending: 'pending', fallback: () => 'failed' }, view.h(Page, { id: 't1' })),
        ),
      );
      try {
        await until(() => expect(log).toContain('request'));
        // The answer waits for the code: without the import beside the request this never ends.
        await until(() => expect(log).toContain('code'));
        expect(log).not.toContain('answer');
        expect(view.text()).toBe('pending');
        answer.release();
        await until(() => expect(view.text()).toBe('text note'));
        expect(log.filter((entry) => entry === 'code')).toHaveLength(1);
      } finally {
        answer.release();
        view.unmount();
      }
    },
    compileLimit(2),
  );

  it(
    'is asked for by a preload',
    async () => {
      const { page } = await load('LazyPreload');
      const answer = gate();
      installApiCalls();
      const preload = (
        connect(serve(answer.promise)) as unknown as { preload(definition: unknown, arg: unknown): Promise<void> }
      ).preload(page, { id: 't1' });
      try {
        await until(() => expect(log).toContain('code'));
        expect(log).not.toContain('answer');
      } finally {
        answer.release();
        await preload;
      }
    },
    compileLimit(2),
  );

  it(
    'waits for the prop it renders under, and loads with the request that prop makes',
    async () => {
      const { Toggled } = await load('LazyToggled');
      const answers = [gate(), gate()];
      let asked = 0;
      const client = serve({
        then: (done: (value: unknown) => void) => answers[asked++]!.promise.then(done),
      } as unknown as Promise<unknown>);
      const view = await viewOf(framework, window);
      const { Provider, QueryBoundary } = view.bindings;
      const show = (open: boolean) =>
        view.render(
          view.h(
            Provider,
            { value: client },
            view.h(
              QueryBoundary,
              { pending: 'pending', fallback: () => 'failed' },
              view.h(Toggled, { id: 't1', open }),
            ),
          ),
        );
      show(false);
      try {
        answers[0]!.release();
        await until(() => expect(view.text()).toBe('text '));
        expect(log).toEqual(['request', 'answer']);
        show(true);
        await until(() => expect(log).toHaveLength(4));
        expect(log.slice(2).sort()).toEqual(['code', 'request']);
        answers[1]!.release();
        await until(() => expect(view.text()).toBe('text note'));
      } finally {
        for (const answer of answers) answer.release();
        view.unmount();
      }
    },
    compileLimit(2),
  );
});

describe('installLazyCode', () => {
  it('runs an import once its variables hold, once; one that fails is left to the component; none on a server', async () => {
    const runs: string[] = [];
    const artifact = {};
    installLazyCode(artifact, [
      [async () => void runs.push('always')],
      [
        async () => {
          runs.push('fails');
          throw new Error('offline');
        },
      ],
      [async () => void runs.push('open and wide'), ['open', 'wide']],
    ]);
    const before = globalThis.window;
    Object.defineProperty(globalThis, 'window', { value: undefined, configurable: true, writable: true });
    try {
      features.code!(artifact, { open: true, wide: true });
      expect(runs).toEqual([]);
    } finally {
      Object.defineProperty(globalThis, 'window', { value: before, configurable: true, writable: true });
    }
    features.code!(artifact, { open: true });
    expect(runs).toEqual(['always', 'fails']);
    features.code!(artifact, { open: true, wide: true });
    features.code!(artifact, { open: true, wide: true });
    expect(runs).toEqual(['always', 'fails', 'open and wide']);
    // An unhandled rejection would fail the run.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
});
