// Records the responses the tests replay: runs each compiled operation below against the
// live API, with the variables the test's clicks produce, and writes test/recordings.json.
// Run it after changing what the app reads: `pnpm record`.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { recordingKey, type Recordings } from '../test/recorded.ts';
import { ENDPOINT } from '../src/endpoint.ts';


const page = { limit: 25, offset: 0, _ilike: '%%', pokemontypes: {} };
const fireChar = { ...page, _ilike: '%char%', pokemontypes: { type: { name: { _eq: 'fire' } } } };
const requests: [operation: string, variables: Record<string, unknown>][] = [
  ['TypeFilterQuery', {}],
  ['usePokedexPagesQuery', page],
  ['usePokedexPagesQuery', { ...page, offset: 24 }],
  ['usePokedexPagesQuery', { ...page, _ilike: '%char%' }],
  ['usePokedexPagesQuery', fireChar],
  ['PokemonDetailsQuery', { _eq: 4 }],
  ['PokemonDetailsQuery', { _eq: 5 }],
  ['TeamQuery', { _in: [4] }],
];

const printed = JSON.parse(execFileSync('pnpm', ['exec', 'nogql', 'print', '--json'], { encoding: 'utf8' })) as {
  operations: { name: string; document: string }[];
};
const documents = new Map(printed.operations.map((operation) => [operation.name, operation.document]));

const recordings: Recordings = {};
for (const [operation, variables] of requests) {
  const query = documents.get(operation);
  if (!query) throw new Error(`nogql print has no operation ${operation}`);
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'graphql-client' },
    body: JSON.stringify({ query, operationName: operation, variables }),
  });
  recordings[recordingKey(operation, variables)] = await response.json();
}
writeFileSync(new URL('../test/recordings.json', import.meta.url), `${JSON.stringify(recordings, null, 1)}\n`);
console.log(`Recorded ${requests.length} responses`);
