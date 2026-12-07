import { defineConfig } from '@nogql/compiler';

export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts',
  // The app router: modules are server components unless a 'use client' module imports them.
  serverComponents: true,
  // Builds write persisted-operations.json, with the operations of both graphs; production
  // builds send ids only, so the server answers from that manifest.
  persisted: { manifest: 'persisted-operations.json', stripDocuments: 'production' },
});
