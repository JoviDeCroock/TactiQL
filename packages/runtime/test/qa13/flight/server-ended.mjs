// QA13: the server component page of ../../flight/server-later.mjs, on a server that streams,
// whose upstream response in parts ends without the part. `cut-with-payload`: the response ends
// in the read that brought its first payload. `cut-later`: it ends once the flush with the page
// went out. `never`: the part never comes and the upstream stays open; the page request's signal
// (`abort`) is aborted once the page flushed, as when the visitor left.
// Prints one JSON line per flush (`{ "chunk": text }`), then `{ "requests": n, "ended": true }`
// once the render ended, or `{ "hung": true, ... }` when it did not within 3 s of the page's flush.
import { createElement } from 'react';
import { Writable } from 'node:stream';
import { renderToPipeableStream } from 'react-server-dom-webpack/server';
import { Hydrate, Later, connect } from '../../../dist/react-server.js';
import { createDeferServer, gate } from '../../incremental.ts';
import { todoPage } from '../../flight/definitions.mjs';
import { LiveComments } from '../../flight/LiveComments.mjs';

const mode = process.argv[2];
const server = createDeferServer();
const cut = gate();
let fetch = server.fetch;
if (mode === 'cut-with-payload') server.cutAfter = () => 1;
else {
  server.hold = () => new Promise(() => {});
  if (mode === 'cut-later') {
    fetch = async (input, init) => {
      const response = await server.fetch(input, init);
      const reader = response.body.getReader();
      const body = new ReadableStream({
        async start(controller) {
          const first = await reader.read();
          if (!first.done) controller.enqueue(first.value);
          await cut.promise;
          controller.close();
        },
      });
      return new Response(body, { status: response.status, headers: response.headers });
    };
  }
}

function Comments({ todo }) {
  return createElement(
    'ul',
    null,
    ...todo.comments.map((comment) => createElement('li', { key: comment.id }, comment.body)),
  );
}

async function Page() {
  const api = connect({ url: 'http://localhost/graphql', fetch, preferGetMethod: false, stream: true });
  void api.preload(todoPage, 't1');
  const data = await api.fetch(todoPage, 't1');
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
    createElement(LiveComments, { id: 't1' }),
  );
}

const manifest = new Proxy(
  {},
  { get: (_, id) => ({ id: String(id).split('#')[0], chunks: [], name: String(id).split('#')[1] }) },
);
let released = false;
let pieces = [];
let watchdog;
let render;
const flushed = () => {
  if (!pieces.length) return;
  const text = Buffer.concat(pieces).toString('utf8');
  pieces = [];
  process.stdout.write(JSON.stringify({ chunk: text }) + '\n');
  if (!released && text.includes('first;')) {
    released = true;
    cut.release();
    if (mode === 'never') setTimeout(() => render.abort(new Error('the visitor left')), 50);
    watchdog = setTimeout(() => {
      process.stdout.write(
        JSON.stringify({ hung: true, requests: server.requests.length, aborted: server.aborted.length }) + '\n',
      );
      process.exit(0);
    }, 3000);
  }
};
const out = new Writable({
  write(chunk, _encoding, callback) {
    pieces.push(Buffer.from(chunk));
    callback();
  },
  final(callback) {
    flushed();
    clearTimeout(watchdog);
    // A moment for what the end of the render lets go of.
    setTimeout(() => {
      process.stdout.write(
        JSON.stringify({ ended: true, requests: server.requests.length, aborted: server.aborted.length }) + '\n',
      );
      callback();
      process.exit(0);
    }, 200);
  },
});
Object.assign(out, { flush: flushed });
render = renderToPipeableStream(createElement(Page), manifest, {
  onError: (error) => void process.stdout.write(JSON.stringify({ error: String(error?.message ?? error) }) + '\n'),
});
render.pipe(out);
