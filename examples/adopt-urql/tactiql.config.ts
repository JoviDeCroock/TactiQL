import { defineConfig } from '@tactiql/compiler';

export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts',
  // A rename returns what the details page shows, so Graphcache updates every screen from it
  // and no request follows. The default ('own') returns only what the call reads.
  mutationResults: 'shared',
});
