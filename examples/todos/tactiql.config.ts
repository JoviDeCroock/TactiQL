import { defineConfig } from '@tactiql/compiler';

export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts',
  // Builds write persisted-operations.json: the id → document map your server loads.
  persisted: true,
});
