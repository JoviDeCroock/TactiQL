import { defineConfig } from '@tactiql/compiler';

// No components here: the runtime without hooks.
export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts',
  runtime: '@tactiql/runtime',
});
