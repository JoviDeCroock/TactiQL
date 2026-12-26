// Two requests at once on one api made for every request on purpose (`connect({ shared: true })`),
// rendered to React's Flight protocol as a server would (see server.mjs). Ada's page reads her todo
// (t1, its comments a part that is held until Grace's page started streaming), Grace's page reads
// hers (t2): the variable that tells them apart is the one a visitor's token would be. Ada's page
// renders its <Hydrate> late, after Grace's took what it takes; Grace's page preloads without
// awaiting, and has a second <Hydrate> in a boundary that streams later, once Ada's part came.
// Prints one JSON line per write of each page (`{ "page": "ada" | "grace", "chunk": text }`), then
// `{ "done": true }`.
import { createElement, Suspense } from 'react';
import { Writable } from 'node:stream';
import { renderToPipeableStream } from 'react-server-dom-webpack/server';
import { Hydrate, Later, connect } from '../../dist/react-server.js';
import { createDeferServer, gate } from '../incremental.ts';
import { todoPage } from './definitions.mjs';

const server = createDeferServer();
const adaPart = gate();
// Ada's comments (t1's part) come once Grace's page wrote its first chunk.
server.hold = (_request, todo) => (todo === 't1' ? adaPart.promise : undefined);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const api = connect({
  url: 'http://localhost/graphql',
  fetch: server.fetch,
  preferGetMethod: false,
  stream: true,
  shared: true,
});

function Comments({ todo }) {
  return createElement(
    'ul',
    null,
    ...todo.comments.map((comment) => createElement('li', { key: comment.id }, comment.body)),
  );
}

async function AdaPage() {
  void api.preload(todoPage, 't1');
  const data = await api.fetch(todoPage, 't1');
  // Her <Hydrate> renders after Grace's took what it takes.
  await delay(60);
  return createElement(
    Hydrate,
    { api, url: '/graphql' },
    createElement('h1', null, `${data.todo.text};`),
    createElement(Later, {
      pending: createElement('p', null, 'Loading comments…'),
      fallback: createElement('p', null, 'Could not load the comments.'),
      $parts: [
        {
          label: 'TodoPage_Comments',
          of: data.todo,
          has: [
            ['comments', '*', 'body'],
            ['comments', '*', 'id'],
          ],
        },
      ],
      children: createElement(Comments, { todo: data.todo }),
    }),
  );
}

/** A boundary of Grace's page that streams later, with a <Hydrate> of its own: once Ada's part came. */
async function GraceLater() {
  await adaPart.promise;
  await delay(40);
  return createElement(Hydrate, { api, url: '/graphql' }, createElement('p', null, 'later;'));
}

async function GracePage() {
  // Not awaited: her <Hydrate> waits for it.
  void api.preload(todoPage, 't2');
  return createElement(
    Hydrate,
    { api, url: '/graphql' },
    createElement('h1', null, 'grace;'),
    createElement(Suspense, { fallback: createElement('p', null, 'waiting') }, createElement(GraceLater)),
  );
}

const manifest = new Proxy(
  {},
  { get: (_, id) => ({ id: String(id).split('#')[0], chunks: [], name: String(id).split('#')[1] }) },
);
let open = 2;
function render(page, Page) {
  const out = new Writable({
    write(chunk, _encoding, callback) {
      process.stdout.write(JSON.stringify({ page, chunk: Buffer.from(chunk).toString('utf8') }) + '\n');
      if (page === 'grace') adaPart.release();
      callback();
    },
    final(callback) {
      if (--open === 0) process.stdout.write(JSON.stringify({ done: true }) + '\n');
      callback();
    },
  });
  renderToPipeableStream(createElement(Page), manifest, { onError: (error) => console.error(error) }).pipe(out);
}

render('ada', AdaPage);
// Grace's request comes while Ada's fetch is on its way.
setTimeout(() => render('grace', GracePage), 5);
