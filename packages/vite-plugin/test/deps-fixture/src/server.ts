import { Client, fetchExchange } from '@urql/core';
import { buildSchema, graphql } from 'graphql';
import { readFileSync } from 'node:fs';

const schema = buildSchema(readFileSync(new URL('../schema.graphql', import.meta.url), 'utf8'));
const viewer = { id: 'u1', name: 'Ada', email: 'ada@example.com', handle: 'ada', avatar: 'ada.png' };
const todo = { id: 't1', text: 'Write', done: false, note: 'soon', due: 'today', author: viewer };
const rootValue = { viewer, todos: () => [todo] };

/** A client whose requests run against the schema in process; `sent` hears each document. */
export function client(sent?: (document: string) => void): Client {
  return new Client({
    url: 'http://localhost/graphql',
    exchanges: [fetchExchange],
    preferGetMethod: false,
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      sent?.(body.query);
      const result = await graphql({ schema, source: body.query, variableValues: body.variables, rootValue });
      return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
    },
  });
}
