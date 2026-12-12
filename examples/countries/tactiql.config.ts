import { defineConfig } from '@tactiql/compiler';

// A public endpoint has no persisted-operations manifest: send documents as they are.
export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts',
});
