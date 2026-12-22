import { defineConfig } from '@tactiql/compiler';

export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts',
  // The client can run on Graphcache too (src/client.ts): write graphql.cache.ts, its keys and possibleTypes.
  graphcache: true,
  // A rename returns what the details page shows, so Graphcache updates every screen from it
  // and no request follows. The default ('own') returns only what the call reads.
  mutationResults: 'shared',
});
