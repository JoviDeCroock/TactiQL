export const schema = `type Query {
  country(code: ID!): Country
}

type Country {
  name(lang: String): String!
  capital: String
}`;

export const countryCard = `import { startQuery } from './graphql';

export function CountryCard({ code }: { code: string }) {
  const country = startQuery().country({ code });
  if (!country) return <p>Unknown country.</p>;
  return <h1>{country.name}</h1>;
}`;

export const config = `import { defineConfig } from '@tactiql/compiler';

export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts',
  tsconfig: 'tsconfig.app.json',
});`;

export const vite = `import tactiql from '@tactiql/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({ plugins: [tactiql(), react()] });`;

export const main = `import { Provider } from '@tactiql/runtime/react';
import { createRoot } from 'react-dom/client';
import { CountryCard } from './CountryCard';
import { connect } from './graphql';
import { QueryRoot } from './QueryRoot';

const api = connect({ url: 'https://countries.trevorblades.com/graphql' });

createRoot(document.getElementById('root')!).render(
  <Provider value={api.client}>
    <QueryRoot><CountryCard code="BE" /></QueryRoot>
  </Provider>,
);`;

export const preactMain = `import { Provider } from '@tactiql/runtime/preact';
import { render } from 'preact';
import { CountryCard } from './CountryCard';
import { connect } from './graphql';
import { QueryRoot } from './QueryRoot';

const api = connect({ url: 'https://countries.trevorblades.com/graphql' });

render(
  <Provider value={api.client}>
    <QueryRoot><CountryCard code="BE" /></QueryRoot>
  </Provider>,
  document.getElementById('app')!,
);`;

export const countryTest = `import { Provider } from '@tactiql/runtime/react';
import { prerender } from 'react-dom/static';
import { expect, it } from 'vitest';
import { CountryCard } from './CountryCard';
import { mockClient } from './graphql.testing';

it('shows the country matching the code', async () => {
  const client = mockClient({
    query: {
      country: ({ code }) => code === 'BE' ? { name: 'Belgium' } : null,
    },
  });
  const { prelude } = await prerender(
    <Provider value={client}><CountryCard code="BE" /></Provider>,
  );
  expect(await new Response(prelude).text()).toContain('Belgium');
});`;
