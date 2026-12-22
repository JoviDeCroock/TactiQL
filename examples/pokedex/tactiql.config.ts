import { defineConfig } from '@tactiql/compiler';

// A public endpoint has no persisted-operations manifest: send documents as they are.
export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts',
  // The client can run on Graphcache too (src/client.ts): write graphql.cache.ts, its keys and possibleTypes.
  graphcache: true,
  // Hasura's Postgres scalars. A `jsonb` value is whatever JSON the column holds.
  scalars: { smallint: 'number', float8: 'number', jsonb: 'unknown' },
});
