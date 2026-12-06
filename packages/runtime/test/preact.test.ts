import { Client, cacheExchange, subscriptionExchange } from '@urql/core';
import { h } from 'preact';
import { renderToStringAsync } from 'preact-render-to-string';
import { expect, it } from 'vitest';
import type { OperationArtifact } from '../src/index.ts';
import { Provider, startQuery } from '../src/preact.ts';

// What the compiler turns `const query = startQuery(); query.viewer.name` into.
const $nogql_ViewerQuery: OperationArtifact = {
  kind: 'query',
  name: 'ViewerQuery',
  id: 'viewer',
  document: 'query ViewerQuery { viewer { __typename name } }',
};

function Viewer() {
  const query = (startQuery as (artifact: OperationArtifact) => { viewer: { name: string } })($nogql_ViewerQuery);
  return h('p', null, `Signed in as ${query.viewer.name}`);
}

it('renders a compiled startQuery with @nogql/runtime/preact', { timeout: 5000 }, async () => {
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
  expect(requests).toEqual([expect.objectContaining({ documentId: undefined, query: expect.stringContaining('query ViewerQuery') })]);
});
