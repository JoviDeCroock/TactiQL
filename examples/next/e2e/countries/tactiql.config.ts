import { defineConfig } from '@tactiql/compiler';

// A second app beside the example (its end-to-end test is e2e/countries.test.ts): a schema
// whose prices depend on the country each request is sent for.
export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts',
  serverComponents: true,
  operationDirectives: { inContext: ['country'] },
  snapshot: false,
});
