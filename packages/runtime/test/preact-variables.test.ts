import { Window } from 'happy-dom';
import { Client, cacheExchange, subscriptionExchange } from '@urql/core';
import { expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { OperationArtifact } from '../src/index.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
}

const { h, render } = await import('preact');
const { Suspense } = await import('preact/compat');
const { Provider, startQuery } = await import('../src/preact.ts');

// What the compiler produces for a component that reads the author only when `detailed`.
const $tactiql_TodoQuery: OperationArtifact = {
  kind: 'query',
  name: 'TodoQuery',
  id: 'todo',
  document: 'query TodoQuery($detailed: Boolean!) { todo { __typename text author @include(if: $detailed) { __typename name } } }',
};

interface Data {
  todo: { text: string; author: { name: string } };
}

let renders = 0;
function Todo({ detailed }: { detailed: boolean }) {
  if (++renders > 50) throw new Error('render loop');
  const query = (startQuery as (artifact: OperationArtifact, variables: object) => Data)($tactiql_TodoQuery, { detailed });
  return h('p', null, detailed ? `${query.todo.text} by ${query.todo.author.name}` : query.todo.text);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

it('waits for the result of new variables instead of rendering the previous one', { timeout: compileLimit(1) }, async () => {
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
              const todo = { __typename: 'Todo', text: 'Write', ...(detailed ? { author: { __typename: 'User', name: 'Ada' } } : {}) };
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
  await settle();
  expect(root.textContent).toBe('Write');

  render(app(true), root);
  await settle();
  expect(root.textContent).toBe('Write by Ada');

  render(app(false), root);
  await settle();
  expect(root.textContent).toBe('Write');
});
