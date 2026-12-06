import { defineConfig } from '@nogql/compiler';

export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts',
  runtime: '@nogql/runtime/preact',
});
