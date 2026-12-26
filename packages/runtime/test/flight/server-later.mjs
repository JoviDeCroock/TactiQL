// A server component page with <Later> on a server that streams (connect({ stream: true })),
// rendered to React's Flight protocol as a server would (see server.mjs): the page fetches the
// query and preloads it for a client component that reads it too (`LiveComments`). The comments
// are held until the flush with the page went out. Prints one JSON line per flush React made
// (`{ "chunk": text }`: what it wrote until it called the destination's `flush()`, decoded whole),
// then the requests the GraphQL server got (`{ "requests": n }`). A flush is written in pieces of
// React's buffer (a few kilobytes): a piece may end inside a row, or inside a character.
// `node ... server-later.mjs fail`: the part fails. `frozen`: the server's clock stands still, so
// the part comes in the millisecond of the first part (as a fast part does).
import { createElement } from 'react';
import { Writable } from 'node:stream';
import { renderToPipeableStream } from 'react-server-dom-webpack/server';
import { Hydrate, Later, connect } from '../../dist/react-server.js';
import { createDeferServer, gate } from '../incremental.ts';
import { todoPage } from './definitions.mjs';
import { LiveComments } from './LiveComments.mjs';

const server = createDeferServer();
const comments = gate();
server.hold = () => comments.promise;
if (process.argv.includes('fail')) server.failComments = () => true;
if (process.argv.includes('frozen')) {
  const at = performance.now();
  performance.now = () => at;
}

/** A server component under <Later>: it reads the part's fields of the objects api.fetch gave. */
function Comments({ todo }) {
  return createElement(
    'ul',
    null,
    ...todo.comments.map((comment) => createElement('li', { key: comment.id }, comment.body)),
  );
}

async function Page() {
  const api = connect({ url: 'http://localhost/graphql', fetch: server.fetch, preferGetMethod: false, stream: true });
  // Preloaded for the client component and fetched by the page in one render: one request.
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
/** The pieces of the flush React is writing. */
let pieces = [];
const flushed = () => {
  if (!pieces.length) return;
  const text = Buffer.concat(pieces).toString('utf8');
  pieces = [];
  process.stdout.write(JSON.stringify({ chunk: text }) + '\n');
  // The flush with the page went out: the part comes now.
  if (!released && text.includes('first;')) {
    released = true;
    comments.release();
  }
};
const out = new Writable({
  write(chunk, _encoding, callback) {
    pieces.push(Buffer.from(chunk));
    callback();
  },
  final(callback) {
    flushed();
    process.stdout.write(JSON.stringify({ requests: server.requests.length }) + '\n');
    callback();
  },
});
// React calls it once a flush is written (as it does for a compression stream).
Object.assign(out, { flush: flushed });
renderToPipeableStream(createElement(Page), manifest, { onError: (error) => console.error(error) }).pipe(out);
