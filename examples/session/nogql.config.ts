import { defineConfig } from '@nogql/compiler';

// `signals: true`: connect(signal) and api.live() (src/session.ts).
export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts',
  runtime: '@nogql/runtime/preact',
  signals: true,
});
