// Refreshes schema.graphql from the live API by introspection: `pnpm fetch-schema`,
// then `pnpm codegen`. Sends the introspection query and nothing else. Without
// descriptions: Hasura's are the same five sentences on every one of its 926 list fields.
import { writeFileSync } from 'node:fs';
import { buildClientSchema, getIntrospectionQuery, printSchema, type IntrospectionQuery } from 'graphql';
import { ENDPOINT } from '../src/endpoint.ts';

const response = await fetch(ENDPOINT, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'user-agent': 'graphql-client' },
  body: JSON.stringify({ query: getIntrospectionQuery({ descriptions: false }) }),
});
if (!response.ok) throw new Error(`${ENDPOINT} answered ${response.status}`);
const { data, errors } = (await response.json()) as { data?: IntrospectionQuery; errors?: unknown };
if (!data) throw new Error(`Introspection failed: ${JSON.stringify(errors)}`);

const sdl = printSchema(buildClientSchema(data));
writeFileSync(new URL('../schema.graphql', import.meta.url), `${sdl}\n`);
console.log(`schema.graphql: ${sdl.length} bytes`);
