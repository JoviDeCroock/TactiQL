import { defineConfig } from '@tactiql/compiler';

// No `persisted.stripDocuments` here: the browser runs the documents, so they must ship.
export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts',
});
