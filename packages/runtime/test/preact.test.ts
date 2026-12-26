import { cpSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import {
  Client,
  CombinedError,
  cacheExchange,
  formatDocument,
  subscriptionExchange,
  type ExecutionResult,
} from '@urql/core';
import { parse, print } from 'graphql';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { renderToStringAsync } from 'preact-render-to-string';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig } from '../../compiler/src/index.ts';
import type { OperationArtifact } from '../src/index.ts';
import { installMutations } from '../src/mutations.ts';
import { Provider, startMutation, startQuery, startSubscription } from '../src/preact.ts';

// Mutations built by hand, not by the compiler, which would install the store of mutations where they are.
installMutations();

// What the compiler turns `const query = startQuery(); query.viewer.name` into.
const $tactiql_ViewerQuery: OperationArtifact = {
  kind: 'query',
  name: 'ViewerQuery',
  id: 'viewer',
  document: 'query ViewerQuery { viewer { __typename name } }',
};

function Viewer() {
  const query = (startQuery as (artifact: OperationArtifact) => { viewer: { name: string } })($tactiql_ViewerQuery);
  return h('p', null, `Signed in as ${query.viewer.name}`);
}

it('renders a compiled startQuery with @tactiql/runtime/preact', { timeout: compileLimit(1) }, async () => {
  const requests: unknown[] = [];
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: [
      // Rendering again after suspending reads the result from the cache.
      cacheExchange,
      subscriptionExchange({
        enableAllOperations: true,
        forwardSubscription: (request) => ({
          subscribe(sink) {
            requests.push(request);
            setTimeout(() => {
              sink.next({ data: { viewer: { __typename: 'User', name: 'Ada' } } });
              sink.complete();
            });
            return { unsubscribe() {} };
          },
        }),
      }),
    ],
  });

  const html = await renderToStringAsync(h(Provider, { value: client }, h(Viewer, null)));

  // The markers are where the component suspended until the data arrived.
  expect(html).toBe('<!--$s--><p>Signed in as Ada</p><!--/$s-->');
  expect(requests).toEqual([
    expect.objectContaining({ documentId: undefined, query: expect.stringContaining('query ViewerQuery') }),
  ]);
});

it('renders two readers of one query on the server with one request', { timeout: compileLimit(1) }, async () => {
  let requests = 0;
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: [
      cacheExchange,
      subscriptionExchange({
        enableAllOperations: true,
        forwardSubscription: () => ({
          subscribe(sink) {
            requests++;
            setTimeout(() => {
              sink.next({ data: { viewer: { __typename: 'User', name: 'Ada' } } });
              sink.complete();
            });
            return { unsubscribe() {} };
          },
        }),
      }),
    ],
  });

  const html = await renderToStringAsync(
    h(Provider, { value: client }, h('div', null, h(Viewer, null), h(Viewer, null))),
  );

  expect(html.replaceAll(/<!--\/?\$s-->/g, '')).toBe('<div><p>Signed in as Ada</p><p>Signed in as Ada</p></div>');
  expect(requests).toBe(1);
});

/**
 * The compiler, on the modules of its test app this file takes artifacts from (with what they import, the schema and
 * the app's declarations), shared by the tests of this file. Without the app's other thousand operations, which a
 * mutation's document reads beside its own, the project analyses in a second; the documents keep every shape these
 * tests send (inline fragments, defaults, the subscriptions' variables). The whole app's documents go through urql's
 * caches in persisted-wire.test.ts. Made once, under a limit that only catches a hang.
 */
const COLD_START = compileLimit(6);
const app = join(dirname(fileURLToPath(import.meta.url)), '../../compiler/test/fixtures/app');
const fixtures = join(dirname(fileURLToPath(import.meta.url)), '.scratch', `preact-${process.pid}`);
const MODULES = ['abstract.ts', 'policy.tsx', 'mutations.tsx', 'TodoList.tsx', 'subscriptions.tsx', 'TodoItem.tsx'];
let compiler: Compiler;
beforeAll(async () => {
  rmSync(fixtures, { recursive: true, force: true });
  for (const file of ['schema.graphql', 'tsconfig.json']) cpSync(join(app, file), join(fixtures, file));
  for (const file of [...MODULES, ...readdirSync(join(app, 'src')).filter((name) => name.endsWith('.d.ts'))])
    cpSync(join(app, 'src', file), join(fixtures, 'src', file));
  compiler = await Compiler.create(resolveConfig({ root: fixtures, schema: 'schema.graphql', backend: 'typescript' }));
  compiler.transform(join(fixtures, 'src', 'mutations.tsx'));
}, COLD_START);
afterAll(() => {
  compiler.close();
  rmSync(fixtures, { recursive: true, force: true });
});

it("sends the compiler's documents unchanged: urql's formatting adds nothing", async () => {
  let inline = 0;
  for (const file of ['abstract.ts', 'policy.tsx', 'mutations.tsx', 'TodoList.tsx']) {
    for (const { document } of compiler.transform(join(fixtures, 'src', file))?.operations ?? []) {
      if (!document) continue;
      if (document.includes('... on ')) inline++;
      // urql adds `__typename` to every selection set below the root that lacks one.
      expect(print(formatDocument(parse(document)))).toBe(print(parse(document)));
    }
  }
  expect(inline).toBeGreaterThan(0);
});

describe('executors in the browser (Preact)', () => {
  const window = new Window({ url: 'http://localhost/' });
  const document = window.document as unknown as Document;

  // Artifacts the compiler produces for the call sites in its own test fixtures.
  const artifacts = new Map<string, OperationArtifact>();
  beforeAll(() => {
    for (const file of ['subscriptions.tsx', 'mutations.tsx']) {
      for (const { kind, name, id, document } of compiler.transform(join(fixtures, 'src', file))!.operations) {
        artifacts.set(name, { kind, name, id, document });
      }
    }
  });
  afterAll(() => window.close());

  interface Stream {
    kind: string;
    query: string | undefined;
    variables: Record<string, unknown> | undefined;
    next(result: ExecutionResult): void;
    complete(): void;
    closed: boolean;
  }

  function createTestClient(respond: (variables: Record<string, unknown>) => ExecutionResult = () => ({ data: {} })) {
    const streams: Stream[] = [];
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [
        subscriptionExchange({
          enableAllOperations: true,
          forwardSubscription: (request, operation) => ({
            subscribe(sink) {
              const stream: Stream = {
                kind: operation.kind,
                query: request.query,
                variables: request.variables as Record<string, unknown> | undefined,
                next: (result) => sink.next(result),
                complete: () => sink.complete(),
                closed: false,
              };
              streams.push(stream);
              if (operation.kind === 'mutation') {
                Promise.resolve().then(() => {
                  // A respond that throws must fail the render, not leave it waiting for good.
                  let result: ExecutionResult;
                  try {
                    result = respond(stream.variables ?? {});
                  } catch (error) {
                    result = {
                      errors: [{ message: `the test's respond threw: ${String((error as Error)?.message ?? error)}` }],
                    } as never;
                  }
                  sink.next(result);
                  sink.complete();
                });
              }
              return {
                unsubscribe() {
                  stream.closed = true;
                },
              };
            },
          }),
        }),
      ],
    });
    const open = () => streams.filter((stream) => stream.kind === 'subscription' && !stream.closed);
    return { client, streams, open };
  }

  let container: Element | undefined;
  afterEach(() => {
    if (container) act(() => render(null, container!));
    container = undefined;
  });

  async function mount<P>(client: Client, view: (props: P) => unknown, props: P) {
    container = document.createElement('div');
    const Probe = (props: P) => (view(props), null);
    const update = async (next: P) => {
      await act(() => render(h(Provider, { value: client }, h(Probe as never, next as never)), container!));
    };
    await update(props);
    return update;
  }

  const event = (id: string, text = id) => ({ data: { todoAdded: { __typename: 'Todo', id, text } } });

  /** Calls the compiled `Feed` subscriptions, one operation: the latest todo, or the texts folded by a reducer. */
  const subscribeTo = async (reducer: boolean) => {
    const { client, open, streams } = createTestClient();
    const seen: unknown[] = [];
    const update = await mount<{ authorId: string; pause?: boolean }>(
      client,
      ({ authorId, pause }) => {
        const subscription = startSubscription() as (...args: unknown[]) => unknown;
        seen.push(
          reducer
            ? subscription(
                artifacts.get('subscriptions_Feed_todoAddedSubscription'),
                'todoAdded',
                { authorId },
                (all: string[] = [], todo: { text: string }) => [...all, todo.text],
                { pause },
              )
            : subscription(
                artifacts.get('subscriptions_Feed_todoAddedSubscription'),
                'todoAdded',
                { authorId },
                { pause },
              ),
        );
      },
      { authorId: 'a' },
    );
    const latest = () => (reducer ? seen.at(-1) : (seen.at(-1) as { text: string } | undefined)?.text);
    return { update, open, streams, latest };
  };

  for (const reducer of [false, true]) {
    const expected = (texts: string[]) => (reducer ? texts : texts.at(-1));
    const suffix = reducer ? ', with a reducer' : '';

    it(`subscribes with the compiled document, and starts over on earlier variables${suffix}`, async () => {
      const { update, open, latest } = await subscribeTo(reducer);
      expect(latest()).toBeUndefined();
      expect(open()).toHaveLength(1);
      expect(open()[0]!.query).toContain('subscription subscriptions_Feed_todoAddedSubscription(');
      expect(open()[0]!.variables).toEqual({ authorId: 'a' });
      await act(() => open()[0]!.next(event('old')));
      expect(latest()).toEqual(expected(['old']));

      await update({ authorId: 'b' });
      expect(latest()).toBeUndefined();
      expect(open()[0]!.variables).toEqual({ authorId: 'b' });
      await update({ authorId: 'a' });
      expect(latest()).toBeUndefined();
      await act(() => open()[0]!.next(event('new')));
      expect(latest()).toEqual(expected(['new']));
    });

    it(`never folds an event of a closed stream into the next one${suffix}`, async () => {
      const { update, open, latest } = await subscribeTo(reducer);
      const first = open()[0]!;
      await act(async () => {
        first.next(event('a1'));
        await update({ authorId: 'b' });
      });
      expect(first.closed).toBe(true);
      expect(latest()).toBeUndefined();
      await act(() => first.next(event('late')));
      expect(latest()).toBeUndefined();
      await act(() => open()[0]!.next(event('b1')));
      expect(latest()).toEqual(expected(['b1']));
    });

    it(`returns nothing while paused and starts over when resumed${suffix}`, async () => {
      const { update, open, latest } = await subscribeTo(reducer);
      await act(() => open()[0]!.next(event('1')));
      await act(() => open()[0]!.next(event('2')));
      expect(latest()).toEqual(expected(['1', '2']));
      await update({ authorId: 'a', pause: true });
      expect(open()).toHaveLength(0);
      expect(latest()).toBeUndefined();
      await update({ authorId: 'a', pause: false });
      expect(latest()).toBeUndefined();
      await act(() => open()[0]!.next(event('3')));
      expect(latest()).toEqual(expected(['3']));
    });
  }

  it('folds each event once when the stream completes', async () => {
    const { update, open, latest } = await subscribeTo(true);
    const stream = open()[0]!;
    await act(() => stream.next(event('7')));
    await act(() => stream.complete());
    await update({ authorId: 'a' });
    expect(latest()).toEqual(['7']);
  });

  it('throws subscription errors while rendering', async () => {
    const { client, open } = createTestClient();
    const caught: unknown[] = [];
    const update = await mount(
      client,
      () => {
        const subscription = startSubscription() as (...args: unknown[]) => unknown;
        try {
          subscription(artifacts.get('subscriptions_Feed_todoAddedSubscription'), 'todoAdded', { authorId: 'a' });
        } catch (error) {
          caught.push(error);
        }
      },
      {},
    );
    await act(() => open()[0]!.next({ errors: [{ message: 'Nope' }] } as never));
    await update({});
    expect(caught[0]).toBeInstanceOf(CombinedError);
  });

  it('runs a compiled mutation', async () => {
    const { client, streams } = createTestClient((variables) => ({
      data: { addTodo: { __typename: 'Todo', id: 'new', text: variables.text } },
    }));
    let mutation: ((...args: unknown[]) => Promise<unknown>) | undefined;
    await mount(client, () => (mutation = startMutation() as never), {});
    const todo = await mutation!(artifacts.get('mutations_save_addTodoMutation'), 'addTodo', {
      text: 'milk',
      done: undefined,
    });
    expect(todo).toEqual({ __typename: 'Todo', id: 'new', text: 'milk' });
    expect(streams.at(-1)!.query).toContain(
      'mutation mutations_save_addTodoMutation($text: String!, $done: Boolean! = true)',
    );
  });
});
