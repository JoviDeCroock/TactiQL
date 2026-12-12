import { defineConfig } from '@tactiql/compiler';

export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts',
  scalars: {
    DateTime: 'Date',
    JSON: 'Record<string, unknown>',
    Money: '{ amount: number; currency: string; note?: string }',
    URL: 'URL',
    Meta: '{ kind: "a" | "b"; tags: string[] }',
  },
});
