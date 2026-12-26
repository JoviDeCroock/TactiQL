import { Window } from 'happy-dom';
import { Client, cacheExchange, subscriptionExchange } from '@urql/core';
import { expect, it } from 'vitest';
import { compileLimit, lookUntil } from '../../../vitest.shared.ts';
import type { OperationArtifact } from '../src/index.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

const { h, render } = await import('preact');
const { Suspense } = await import('preact/compat');
const { Provider, startQuery } = await import('../src/preact.ts');

// What the compiler produces for a component that reads the author only when `detailed`.
const $tactiql_TodoQuery: OperationArtifact = {
  kind: 'query',
  name: 'TodoQuery',
  id: 'todo',
  document:
    'query TodoQuery($detailed: Boolean!) { todo { __typename text author @include(if: $detailed) { __typename name } } }',
};

interface Data {
  todo: { text: string; author: { name: string } };
}

let renders = 0;
function Todo({ detailed }: { detailed: boolean }) {
  if (++renders > 50) throw new Error('render loop');
  const query = (startQuery as (artifact: OperationArtifact, variables: object) => Data)($tactiql_TodoQuery, {
    detailed,
  });
  return h('p', null, detailed ? `${query.todo.text} by ${query.todo.author.name}` : query.todo.text);
}

/**
 * What the page shows once it shows `text`: a look every 10 ms, given up only after 5 s and 500
 * looks (lookUntil's rule), so a stall of this process does not use up the wait.
 */
const shown = (root: Element, text: string) =>
  lookUntil(
    () => root.textContent,
    (seen) => seen === text,
    { timeout: 5_000, every: 10 },
  );

it(
  'waits for the result of new variables instead of rendering the previous one',
  { timeout: compileLimit(1) },
  async () => {
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [
        cacheExchange,
        subscriptionExchange({
          enableAllOperations: true,
          forwardSubscription: (request) => ({
            subscribe(sink) {
              setTimeout(() => {
                const detailed = (request.variables as { detailed: boolean }).detailed;
                const todo = {
                  __typename: 'Todo',
                  text: 'Write',
                  ...(detailed ? { author: { __typename: 'User', name: 'Ada' } } : {}),
                };
                sink.next({ data: { todo } });
                sink.complete();
              }, 5);
              return { unsubscribe() {} };
            },
          }),
        }),
      ],
    });

    const root = window.document.createElement('div') as unknown as Element;
    const app = (detailed: boolean) =>
      h(Provider, { value: client }, h(Suspense, { fallback: h('p', null, 'Loading') }, h(Todo, { detailed })));

    render(app(false), root);
    expect(await shown(root, 'Write')).toBe('Write');

    render(app(true), root);
    expect(await shown(root, 'Write by Ada')).toBe('Write by Ada');

    render(app(false), root);
    expect(await shown(root, 'Write')).toBe('Write');
  },
);
