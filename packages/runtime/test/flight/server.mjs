// Renders a server component tree to React's Flight protocol, as a server would: run with
// `node --conditions react-server` and react-server-dom-webpack's node loader, which turns
// 'use client' modules into client references. Prints the payload.
import { createElement } from 'react';
import { renderToPipeableStream } from 'react-server-dom-webpack/server';
import { Hydrate, connect } from '../../dist/react-server.js';
import { Count } from './Count.mjs';
import { todosOf } from './definitions.mjs';
import { Status } from './Status.mjs';

const todos = [
  { __typename: 'Todo', id: 't1', text: 't1', author: { __typename: 'User', id: 'u1', name: 'Ada' } },
  { __typename: 'Todo', id: 't2', text: 't2', author: { __typename: 'User', id: 'u1', name: 'Ada' } },
];
const fetch = async (_url, init) => {
  const { variables } = JSON.parse(init.body);
  return Response.json({ data: { todos_1: todos.slice(0, variables.limit) } });
};
// A server component: a client per request, the data fetched, a snapshot prop and a preload.
async function Page() {
  const api = connect({ url: 'http://localhost/graphql', fetch, preferGetMethod: false });
  const [first] = await api.fetch(todosOf, 1);
  void api.preload(todosOf, 2);
  return createElement(
    Hydrate,
    { api, url: '/graphql' },
    createElement(Status, { todo: first }),
    ' / ',
    createElement(Count, { limit: 2 }),
  );
}

// Every client reference resolves to its module, named by its URL.
const manifest = new Proxy(
  {},
  { get: (_, id) => ({ id: String(id).split('#')[0], chunks: [], name: String(id).split('#')[1] }) },
);
renderToPipeableStream(createElement(Page), manifest, { onError: (error) => console.error(error) }).pipe(
  process.stdout,
);
