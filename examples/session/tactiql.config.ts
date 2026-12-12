import { defineConfig } from '@tactiql/compiler';

// `signals: true`: connect(signal) and api.live() (src/session.ts).
export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts',
  runtime: '@tactiql/runtime/preact',
  signals: true,
});
