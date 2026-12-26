import { Writable } from 'node:stream';
import { cacheExchange, fetchExchange } from '@urql/core';
import { normalizedCache as graphcache } from '../../dist/graphcache.js';
import { createElement, Suspense } from 'react';
import { renderToPipeableStream } from 'react-server-dom-webpack/server';
import { connect, Hydrate, Later } from '../../dist/react-server.js';
import { createDeferServer, gate } from '../incremental.ts';
import { todoPage } from './definitions.mjs';
import { SharedPrice } from './SharedPrice.mjs';
import { product } from './shared-price-definition.mjs';

const scenario = process.argv[2];
const countries = scenario === 'countries';
const same = scenario.startsWith('same');
const firstRead = gate();
const secondRead = gate();
const firstAsked = gate();
const secondStarted = gate();
const releaseLate = gate();
const lateStarted = gate();
const partAsked = gate();
const abortStarted = gate();
const defer = createDeferServer();
defer.hold = (_request, todo) => (todo === 't1' ? releaseLate.promise : undefined);
const sent = [];
const fetch = async (url, init) => {
  const {
    variables: { id, country },
    operationName,
  } = JSON.parse(init.body);
  if (operationName === 'TodoPageQuery') {
    sent.push(id);
    if (id === 't1') partAsked.release();
    return defer.fetch(url, init);
  }
  sent.push(country ? `${id}:${country}` : id);
  if (scenario === 'same-in-flight') {
    firstAsked.release();
    await secondStarted.promise;
  }
  if (id === 'late') {
    lateStarted.release();
    await releaseLate.promise;
  }
  if (id === 'error') return Response.json({ errors: [{ message: 'query failed' }] });
  if (id === 'aborted' && sent.filter((each) => each === id).length > 1) {
    abortStarted.release();
    await new Promise((resolve) => init.signal.addEventListener('abort', resolve, { once: true }));
    throw new Error('fetch aborted');
  }
  const value = same && id === 'same' ? `same revision ${sent.length}` : `${id} ${country ?? 'price'}`;
  return Response.json({ data: { product: { __typename: 'Product', id, price: value } } });
};
const api = connect({
  url: 'http://localhost/graphql',
  fetch,
  preferGetMethod: false,
  shared: true,
  stream: scenario === 'later',
  exchanges: [scenario === 'normalized' ? graphcache() : cacheExchange, fetchExchange],
});

const directives = (country) => ({ inContext: { country } });
const heading = (price) => createElement('h1', { key: 'heading' }, price);
const manifest = new Proxy(
  {},
  { get: (_, id) => ({ id: String(id).split('#')[0], chunks: [], name: String(id).split('#')[1] }) },
);

function render(Page) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const output = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(Buffer.from(chunk));
        callback();
      },
    });
    output.on('finish', () => resolve(Buffer.concat(chunks).toString('utf8')));
    output.on('error', reject);
    renderToPipeableStream(createElement(Page), manifest, { onError: reject }).pipe(output);
  });
}

async function Page({ side }) {
  const first = side === 'first';
  if (!first) await (scenario === 'same-in-flight' ? firstAsked.promise : firstRead.promise);
  const id = same ? 'same' : countries ? 'market' : side;
  const setup = countries ? directives(first ? 'CA' : 'US') : undefined;
  const options = {
    directives: setup,
    requestPolicy: scenario === 'same-revalidated' ? 'network-only' : 'cache-first',
  };
  const pending = api.fetch(product, id, options);
  if (!first) secondStarted.release();
  const price = await pending;
  (first ? firstRead : secondRead).release();
  if (first) await secondRead.promise;
  return createElement(
    Hydrate,
    { api, directives: setup ?? false },
    createElement(
      'section',
      null,
      heading(price),
      createElement('p', { key: 'client' }, createElement(SharedPrice, { id })),
    ),
  );
}

async function BrokenPage() {
  const price = await api.fetch(product, 'first');
  firstRead.release();
  await secondRead.promise;
  if (scenario === 'error') {
    await api.fetch(product, 'error').catch(() => undefined);
  } else {
    const controller = new AbortController();
    const read = api
      .fetch(product, 'aborted', { signal: controller.signal, requestPolicy: 'network-only' })
      .catch(() => undefined);
    await abortStarted.promise;
    controller.abort('page aborted query');
    await read;
  }
  return createElement(
    Hydrate,
    { api, directives: false },
    createElement(
      'section',
      null,
      heading(price),
      createElement('p', { key: 'client' }, createElement(SharedPrice, { id: 'first' })),
    ),
  );
}

let late;
async function LatePage() {
  const price = await api.fetch(product, 'first');
  const payload = await Hydrate({ api, directives: false, children: createElement('section', null, heading(price)) });
  late = api.preload(product, 'late');
  await lateStarted.promise;
  return payload;
}

async function OtherPage() {
  const price = await api.fetch(product, 'second');
  return createElement(
    Hydrate,
    { api, directives: false },
    createElement(
      'section',
      null,
      heading(price),
      createElement('p', { key: 'client' }, createElement(SharedPrice, { id: 'second' })),
    ),
  );
}

function Comments({ todo }) {
  return createElement('p', null, ...todo.comments.map((comment) => comment.body));
}

async function StreamPage({ id }) {
  void api.preload(todoPage, id);
  const { todo } = await api.fetch(todoPage, id);
  return createElement(
    Hydrate,
    { api, directives: false },
    createElement(
      'section',
      null,
      heading(todo.text),
      createElement(Later, {
        key: 'comments',
        pending: createElement('p', null, 'waiting for comments'),
        fallback: createElement('p', null, 'failed to load comments'),
        $parts: [
          {
            label: 'TodoPage_Comments',
            of: todo,
            has: [
              ['comments', '*', 'body'],
              ['comments', '*', 'id'],
            ],
          },
        ],
        children: createElement(Comments, { todo }),
      }),
    ),
  );
}

let first;
let second;
if (scenario === 'late-preload') {
  first = await render(LatePage);
  const other = render(OtherPage);
  releaseLate.release();
  await late;
  second = await other;
} else if (scenario === 'later') {
  const stream = render(() =>
    createElement(Suspense, { fallback: 'waiting' }, createElement(StreamPage, { id: 't1' })),
  );
  await partAsked.promise;
  second = await render(() => createElement(StreamPage, { id: 't2' }));
  releaseLate.release();
  first = await stream;
} else {
  if (scenario === 'aborted') {
    await render(async () => heading(await api.fetch(product, 'aborted')));
  }
  [first, second] = await Promise.all([
    render(scenario === 'error' || scenario === 'aborted' ? BrokenPage : () => createElement(Page, { side: 'first' })),
    render(() => createElement(Page, { side: 'second' })),
  ]);
}
process.stdout.write(JSON.stringify({ first, second, sent }) + '\n');
