import { defineConfig } from '@nogql/compiler';

// A public endpoint has no persisted-operations manifest: send documents as they are.
// `signals: true`: the api has live(), queries as signals (src/queries.ts).
export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts',
  runtime: '@nogql/runtime/preact',
  signals: true,
});
