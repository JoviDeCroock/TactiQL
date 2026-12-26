// Renders guarded data of every shape through React's Flight renderer (run with
// `node --conditions react-server`, NODE_ENV=development): React's development build probes
// what it serializes (`_debugInfo` on lists, `$$typeof`, `then`, `toJSON`, ...). Prints the payload.
import { cacheExchange, fetchExchange, mapExchange } from '@urql/core';
import { createElement } from 'react';
import { renderToPipeableStream } from 'react-server-dom-webpack/server';
import { connect } from '../../dist/react-server.js';
import { data, shapes } from './data.mjs';
import { Shapes } from './Shapes.mjs';

// An exchange of the app's own could hand out a custom scalar as a `Date`.
const fetch = async () => Response.json({ data });
async function Page() {
  const parse = mapExchange({
    onResult: (result) => ({ ...result, data: result.data && { ...result.data, due: new Date(result.data.due) } }),
  });
  const api = connect({
    url: 'http://localhost/graphql',
    fetch,
    preferGetMethod: false,
    exchanges: [cacheExchange, parse, fetchExchange],
  });
  const [first, again] = await Promise.all([api.fetch(shapes), api.fetch(shapes)]);
  return createElement(Shapes, { ...first, all: [first.todos, again.search] });
}

const manifest = new Proxy(
  {},
  { get: (_, id) => ({ id: String(id).split('#')[0], chunks: [], name: String(id).split('#')[1] }) },
);
renderToPipeableStream(createElement(Page), manifest, {
  onError: (error) => {
    console.error(error);
    process.exitCode = 1;
  },
}).pipe(process.stdout);
