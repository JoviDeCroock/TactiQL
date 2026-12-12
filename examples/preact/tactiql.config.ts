import { defineConfig } from '@tactiql/compiler';

export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts',
  runtime: '@tactiql/runtime/preact',
});
