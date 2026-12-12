import { defineConfig } from '@tactiql/compiler';

export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts',
  // The app router: modules are server components unless a 'use client' module imports them.
  serverComponents: true,
  // Production builds write persisted-operations.json, with the operations of both graphs,
  // and send ids only; the server answers from the manifest of the build that is running
  // (process.env.TACTIQL_MANIFEST: <distDir>/tactiql/persisted-operations.json, which next dev
  // writes too, never this file).
  persisted: { manifest: 'persisted-operations.json', stripDocuments: 'production' },
  // startQuery(todo) reads a todo again by its id: the schema has no node(id:).
  refetch: { Todo: 'todo' },
});
