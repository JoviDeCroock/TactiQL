import { CombinedError, type Client } from '@urql/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { OperationArtifact } from '../src/index.ts';
import './dom.ts';
import { createTestClient } from './test-client.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { Component, StrictMode, Suspense, act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Provider, startMutation, startQuery, startSubscription } = await import('../src/react.ts');
// Mutations built by hand, not by the compiler, which would install the store of mutations where they are.
(await import('../src/mutations.ts')).installMutations();

const subscription: OperationArtifact = {
  kind: 'subscription',
  name: 'Feed_todoAddedSubscription',
  id: 'feed',
  document: 'subscription Feed_todoAddedSubscription($listId: ID) { todoAdded(listId: $listId) { __typename id } }',
};

const mutation: OperationArtifact = {
  kind: 'mutation',
  name: 'Add_addTodoMutation',
  id: 'add',
  document: 'mutation Add_addTodoMutation($text: String!) { addTodo(text: $text) { __typename id } }',
};

let cleanup: (() => void) | undefined;
afterEach(() => {
  if (cleanup) act(cleanup);
  cleanup = undefined;
});

/** Renders `render` under a Provider; returns a function to render it again with new props. */
async function mount<P>(client: Client, render: (props: P) => unknown, props: P, strict = false) {
  const container = document.createElement('div');
  const root = createRoot(container as unknown as Element);
  const Probe = (props: P) => (render(props), null);
  const update = async (next: P) => {
    const tree = createElement(Provider, { value: client }, createElement(Probe as never, next as never));
    await act(async () => root.render(strict ? createElement(StrictMode, null, tree) : tree));
  };
  cleanup = () => root.unmount();
  await update(props);
  return update;
}

/** Renders `Probe` under an error boundary (then runs `step`); returns the errors it caught. */
async function catching(client: Client, Probe: () => null, step?: () => void) {
  const caught: unknown[] = [];
  class Boundary extends Component<{ children: unknown }, { error?: unknown }> {
    override state: { error?: unknown } = {};
    static getDerivedStateFromError(error: unknown) {
      caught.push(error);
      return { error };
    }
    override render() {
      return this.state.error ? null : (this.props.children as never);
    }
  }
  const root = createRoot(document.createElement('div') as unknown as Element);
  cleanup = () => root.unmount();
  const consoleError = console.error;
  console.error = () => {};
  try {
    const tree = createElement(Boundary, null, createElement(Suspense, { fallback: null }, createElement(Probe)));
    await act(async () => root.render(createElement(Provider, { value: client }, tree)));
    if (step) await act(async () => step());
  } finally {
    console.error = consoleError;
  }
  return caught;
}

const event = (id: string) => ({ data: { todoAdded: { __typename: 'Todo', id } } });

describe('startSubscription (React)', () => {
  it('folds each event once when the stream completes', async () => {
    const { client, open } = createTestClient();
    const seen: unknown[] = [];
    await mount(
      client,
      () => {
        const executor = startSubscription() as (...args: unknown[]) => unknown;
        seen.push(
          executor(subscription, 'todoAdded', { listId: 'a' }, (ids: string[] = [], todo: { id: string }) => [
            ...ids,
            todo.id,
          ]),
        );
      },
      {},
    );
    const stream = open()[0]!;
    await act(async () => stream.next(event('7')));
    await act(async () => stream.complete());
    expect(seen.at(-1)).toEqual(['7']);
  });

  /** Subscribes with `listId`, latest event or folded ids; `seen` holds every rendered value. */
  const subscribeTo = async (reducer: boolean, strict = false) => {
    const { client, open, streams } = createTestClient();
    const seen: unknown[] = [];
    const fold = (ids: string[] = [], todo: { id: string }) => [...ids, todo.id];
    const update = await mount<{ listId: string; pause?: boolean }>(
      client,
      ({ listId, pause }) => {
        const executor = startSubscription() as (...args: unknown[]) => unknown;
        seen.push(
          reducer
            ? executor(subscription, 'todoAdded', { listId }, fold, { pause })
            : executor(subscription, 'todoAdded', { listId }, { pause }),
        );
      },
      { listId: 'a' },
      strict,
    );
    const latest = () => (reducer ? seen.at(-1) : (seen.at(-1) as { id: string } | undefined)?.id);
    return { update, open, streams, seen, latest };
  };

  for (const reducer of [false, true]) {
    const expected = (ids: string[]) => (reducer ? ids : ids.at(-1));

    it(`starts over when it goes back to earlier variables${reducer ? ', with a reducer' : ''}`, async () => {
      const { update, open, latest } = await subscribeTo(reducer);
      expect(latest()).toBeUndefined();
      await act(async () => open()[0]!.next(event('old')));
      expect(latest()).toEqual(expected(['old']));

      await update({ listId: 'b' });
      expect(latest()).toBeUndefined();
      expect(open()[0]!.variables).toEqual({ listId: 'b' });
      await update({ listId: 'a' });
      // A new stream for the same variables: nothing until its first event.
      expect(latest()).toBeUndefined();
      expect(open()).toHaveLength(1);
      await act(async () => open()[0]!.next(event('new')));
      expect(latest()).toEqual(expected(['new']));
    });

    it(`never folds an event of a closed stream into the next one${reducer ? ', with a reducer' : ''}`, async () => {
      const { update, open, streams, latest } = await subscribeTo(reducer);
      const first = open()[0]!;
      // Delivered as the variables change, and again after the stream closed.
      await act(async () => {
        first.next(event('a1'));
        update({ listId: 'b' });
      });
      expect(first.closed).toBe(true);
      expect(latest()).toBeUndefined();
      await act(async () => first.next(event('late')));
      expect(latest()).toBeUndefined();
      await act(async () => open()[0]!.next(event('b1')));
      expect(latest()).toEqual(expected(['b1']));
      expect(streams.filter((stream) => stream.kind === 'subscription')).toHaveLength(2);
    });

    it(`returns nothing while paused and starts over when resumed${reducer ? ', with a reducer' : ''}`, async () => {
      const { update, open, latest } = await subscribeTo(reducer);
      await act(async () => open()[0]!.next(event('1')));
      expect(latest()).toEqual(expected(['1']));
      await update({ listId: 'a', pause: true });
      expect(open()).toHaveLength(0);
      expect(latest()).toBeUndefined();
      await update({ listId: 'a', pause: false });
      expect(latest()).toBeUndefined();
      await act(async () => open()[0]!.next(event('2')));
      expect(latest()).toEqual(expected(['2']));
    });

    it(`works in StrictMode${reducer ? ', with a reducer' : ''}`, async () => {
      const { update, open, latest } = await subscribeTo(reducer, true);
      expect(open()).toHaveLength(1);
      await act(async () => open()[0]!.next(event('1')));
      await act(async () => open()[0]!.next(event('2')));
      expect(latest()).toEqual(expected(['1', '2']));
      await update({ listId: 'b' });
      await update({ listId: 'a' });
      expect(latest()).toBeUndefined();
      expect(open()).toHaveLength(1);
      await act(async () => open()[0]!.next(event('3')));
      expect(latest()).toEqual(expected(['3']));
    });
  }

  it('does not subscribe while paused', async () => {
    const { client, open } = createTestClient();
    const seen: unknown[] = [];
    const update = await mount(
      client,
      ({ pause }: { pause: boolean }) => {
        const executor = startSubscription() as (...args: unknown[]) => unknown;
        seen.push(executor(subscription, 'todoAdded', { listId: 'a' }, { pause }));
      },
      { pause: true },
    );

    expect(open()).toHaveLength(0);
    await update({ pause: false });
    expect(open()).toHaveLength(1);
    await act(async () => open()[0]!.next(event('1')));
    expect(seen.at(-1)).toEqual({ __typename: 'Todo', id: '1' });
  });

  it('throws errors while rendering, for an error boundary', async () => {
    const { client, open } = createTestClient();
    const caught = await catching(
      client,
      () => {
        const executor = startSubscription() as (...args: unknown[]) => unknown;
        executor(subscription, 'todoAdded', { listId: 'a' });
        return null;
      },
      () => open()[0]!.next({ errors: [{ message: 'Nope' }] } as never),
    );
    // React renders once more before giving up; it is the same error both times.
    expect(new Set(caught).size).toBe(1);
    expect(caught[0]).toBeInstanceOf(CombinedError);
    expect((caught[0] as CombinedError).graphQLErrors[0]!.message).toBe('Nope');
  });
});

describe('startMutation (React)', () => {
  it('resolves to the root field, with a stable executor per client', async () => {
    const { client, streams } = createTestClient((variables) => ({
      data: { addTodo: { __typename: 'Todo', id: `new:${variables.text}` } },
    }));
    const executors: unknown[] = [];
    const update = await mount(client, (_: { render: number }) => executors.push(startMutation()), { render: 1 });
    await update({ render: 2 });
    expect(executors).toHaveLength(2);
    expect(executors[0]).toBe(executors[1]);

    const run = executors[0] as (...args: unknown[]) => Promise<unknown>;
    await expect(run(mutation, 'addTodo', { text: 'milk' })).resolves.toEqual({ __typename: 'Todo', id: 'new:milk' });
    expect(streams.at(-1)!.kind).toBe('mutation');
  });

  it("rejects with urql's CombinedError when the result has errors", async () => {
    const { client } = createTestClient(() => ({ data: null, errors: [{ message: 'Text is empty' }] }) as never);
    let run: ((...args: unknown[]) => Promise<unknown>) | undefined;
    await mount(client, () => (run = startMutation() as never), {});
    const result = run!(mutation, 'addTodo', { text: '' });
    await expect(result).rejects.toBeInstanceOf(CombinedError);
    await expect(result).rejects.toThrow('Text is empty');
  });

  it('explains uncompiled calls', async () => {
    const { client } = createTestClient();
    let executor: Record<string, unknown> & ((...args: unknown[]) => unknown) = undefined as never;
    let subscriptionExecutor: Record<string, unknown> = undefined as never;
    await mount(
      client,
      () => {
        executor = startMutation() as never;
        subscriptionExecutor = startSubscription() as never;
      },
      {},
    );
    expect(() => executor.addTodo).toThrow('tactiql: startMutation() reached the runtime without being compiled.');
    expect(() => executor()).toThrow('tactiql: startMutation() reached the runtime without being compiled.');
    expect(() => subscriptionExecutor.todoAdded).toThrow(
      'tactiql: startSubscription() reached the runtime without being compiled.',
    );
    // Tools that probe values (promises, serializers) are left alone.
    expect(executor.then).toBeUndefined();
  });
});

describe('startQuery (React)', () => {
  it('throws in development when a read the compiler could not see is missing from the response', async () => {
    const { client } = createTestClient(() => ({ data: { todos: [{ __typename: 'Todo', id: 't1' }] } }));
    const list: OperationArtifact = {
      kind: 'query',
      name: 'List_Query',
      id: 'list',
      document: 'query List_Query { todos { __typename id } }',
    };
    const read: unknown[] = [];
    const caught = await catching(client, () => {
      const data = startQuery(list) as { todos: { id: string }[] };
      // The compiler sees through the generated types, never through \`any\`.
      const todo = data.todos[0] as any;
      read.push(todo.id);
      read.push(todo.text);
      return null;
    });
    expect(read).toEqual(['t1', 't1']); // React renders once more before giving up
    expect(String(caught[0])).toContain('tactiql: "text" was read from the data of List_Query at todos.0');
  });
});
