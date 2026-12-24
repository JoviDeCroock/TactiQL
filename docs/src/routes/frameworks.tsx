import { Code, Guide } from '../reading';
import { base, metadata, repository } from '../guides';
import { preactMain } from '../quickstart';

export function head() {
  return metadata('Preact and Next.js', 'Install the Preact bindings or fetch a shared query in a Next.js server component.');
}

export function Component() {
  return <Guide path="frameworks" intro="Choose the integration that owns rendering in your app. Preact uses an urql Provider and hooks. In the Next.js App Router, a server page can fetch data before it sends HTML.">
    <p>Both setups start like the <a href={base + 'get-started'}>React installation</a>, with other packages. The full guide covers <a href={repository + '/blob/main/docs/guide/setup.md#preact'}>Preact setup</a> and <a href={repository + '/blob/main/docs/guide/ssr.md#preact'}>Preact server rendering</a>. With TanStack Start, React Router or your own server, follow <a href={repository + '/blob/main/docs/guide/ssr.md'}>Rendering without server components</a>.</p>
    <h2>Preact with Vite</h2>
    <Code file="Terminal">{`npm install @tactiql/runtime @urql/core @urql/preact
npm install -D @tactiql/cli @tactiql/compiler @tactiql/vite-plugin`}</Code>
    <p>Save your API schema as <code>schema.graphql</code> and run <code>npx --no -- tactiql init</code>. The CLI detects a Preact-only app. Check that the generated config sets <code>runtime: '@tactiql/runtime/preact'</code> and selects the tsconfig that includes your components. If you change the runtime, run <code>npx --no -- tactiql codegen</code>.</p>
    <Code file="vite.config.ts">{`import tactiql from '@tactiql/vite-plugin';
import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';

export default defineConfig({ plugins: [tactiql(), preact()] });`}</Code>
    <p>Write <code>CountryCard</code> as in the <a href={base + 'get-started'}>installation guide</a>. It imports <code>startQuery</code> from <code>./graphql</code> in Preact too. The entry point differs:</p>
    <Code file="src/main.tsx">{preactMain}</Code>
    <p>If your API needs a token, add <code>fetchOptions</code> as in the <a href={base + 'get-started'}>installation guide</a>.</p>
    <h2>Next.js App Router</h2>
    <Code file="Terminal">{`npm install @tactiql/next @tactiql/runtime @urql/core urql
npm install -D @tactiql/cli @tactiql/compiler`}</Code>
    <p>Put the schema in the app root, run <code>npx --no -- tactiql init</code>, and add <code>serverComponents: true</code> to the generated TactiQL config. Keep the options in your <code>next.config.ts</code> and wrap the object:</p>
    <Code file="next.config.ts">{`import { withTactiql } from '@tactiql/next';

const nextConfig = {
  // your options
};

export default withTactiql(nextConfig);`}</Code>
    <p>A shared definition gives the query a name you can use on the server and in the browser. The example uses the Countries schema from the installation guide. The paths are those of a new <code>create-next-app</code>. If your pages are in <code>src/app</code>, import from <code>../graphql</code> and <code>../queries</code>.</p>
    <Code file="src/queries.ts">{`import { defineQuery } from './graphql';

export const countryByCode = defineQuery(
  (query, code: string) => query.country({ code }),
);`}</Code>
    <Code file="app/page.tsx">{`import { connection } from 'next/server';
import { cache, Suspense } from 'react';
import { connect } from '../src/graphql';
import { countryByCode } from '../src/queries';

const getApi = cache(() => connect({
  url: 'https://countries.trevorblades.com/graphql',
}));

async function Country() {
  await connection(); // fetch per request, not at build time
  const country = await getApi().fetch(countryByCode, 'BE');
  return <h1>{country?.name ?? 'Unknown country'}</h1>;
}

export default function Page() {
  return <Suspense fallback={<p>Loading…</p>}><Country /></Suspense>;
}`}</Code>
    <p>The request-scoped factory keeps one visitor’s cache separate from another’s. For an interactive child that should stay current after edits, render it under <code>{'<Hydrate api={api}>'}</code> from <code>@tactiql/runtime/react</code>. In its <code>'use client'</code> module, call <code>startQuery(countryByCode, 'BE')</code>. It can then reuse the server result on first render.</p>
    <p>For a signed-in page, read the session inside the request-scoped factory. Run <code>npx --no -- tactiql agents auth</code> for the visitor-credential and sign-out patterns supported by the installed version.</p>
  </Guide>;
}
