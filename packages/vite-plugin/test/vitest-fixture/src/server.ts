import { Client, fetchExchange } from '@urql/core';
import { buildSchema, graphql } from 'graphql';
import { readFileSync } from 'node:fs';

const schema = buildSchema(readFileSync(new URL('../schema.graphql', import.meta.url), 'utf8'));
const rootValue = { viewer: { id: 'u1', name: 'Ada', email: 'ada@example.com', handle: 'ada', settings: { theme: 'dark' } } };

/** A client whose requests run against the schema in process: the response has what the document selects. */
export function client(): Client {
  return new Client({
    url: 'http://localhost/graphql',
    exchanges: [fetchExchange],
    preferGetMethod: false,
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      const result = await graphql({ schema, source: body.query, variableValues: body.variables, rootValue });
      return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
    },
  });
}
