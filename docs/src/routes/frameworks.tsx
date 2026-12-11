import { Code, Guide } from '../reading';
import { base, metadata } from '../guides';

export function head() {
  return metadata('Preact and Next.js', 'Install the Preact bindings or fetch a shared query in a Next.js server component.');
}

export function Component() {
  return <Guide path="frameworks" intro="Choose the integration that owns rendering in your app. Preact uses an urql Provider and hooks. In the Next.js App Router, a server page can fetch data before it sends HTML.">
    <p>First <a href={base + 'get-started#pack'}>pack the NoGQL packages</a> into your app’s <code>vendor/nogql</code> directory.</p>
    <h2>Preact with Vite</h2>
    <Code file="Terminal · existing Preact app">{`npm install ./vendor/nogql/nogql-runtime.tgz @urql/core@6 @urql/preact@5 graphql@17
npm install -D ./vendor/nogql/nogql-cli.tgz ./vendor/nogql/nogql-compiler.tgz ./vendor/nogql/nogql-vite-plugin.tgz typescript@7.1.1-rc`}</Code>
    <p>Save your API schema as <code>schema.graphql</code> and run <code>npx --no -- nogql init</code>. The CLI detects a Preact-only app. Check that the generated config sets <code>runtime: '@nogql/runtime/preact'</code> and selects the tsconfig that includes your components. If you change the runtime, run <code>npx --no -- nogql codegen</code>.</p>
    <Code file="vite.config.ts">{`import nogql from '@nogql/vite-plugin';
import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';

export default defineConfig({ plugins: [nogql(), preact()] });`}</Code>
    <p>Use <code>Provider</code> from <code>@nogql/runtime/preact</code> with your client. Inside it, wrap query components in the generated <code>QueryRoot</code>. The component still imports <code>startQuery</code> and schema types from <code>./graphql</code>.</p>
    <h2>Next.js App Router</h2>
    <Code file="Terminal · existing Next.js app">{`npm install ./vendor/nogql/nogql-runtime.tgz urql@5 @urql/core@6 graphql@17
npm install -D ./vendor/nogql/nogql-cli.tgz ./vendor/nogql/nogql-compiler.tgz ./vendor/nogql/nogql-unplugin.tgz ./vendor/nogql/nogql-next.tgz typescript@7.1.1-rc`}</Code>
    <p>Put the schema in the app root, run <code>npx --no -- nogql init</code>, and add <code>serverComponents: true</code> to the generated NoGQL config. Wrap your existing Next config:</p>
    <Code file="next.config.ts">{`import { withNogql } from '@nogql/next';

export default withNogql({});`}</Code>
    <p>A shared definition gives the query a name you can use on the server and in the browser. The example uses the Countries schema from the installation guide.</p>
    <Code file="src/queries.ts">{`import { defineQuery } from './graphql';

export const countryByCode = defineQuery(
  (query, code: string) => query.country({ code }),
);`}</Code>
    <Code file="src/app/page.tsx">{`import { cache } from 'react';
import { connect } from '../graphql';
import { countryByCode } from '../queries';

const getApi = cache(() => connect({
  url: 'https://countries.trevorblades.com/graphql',
}));

export default async function Page() {
  const country = await getApi().fetch(countryByCode, 'BE');
  return <h1>{country?.name ?? 'Unknown country'}</h1>;
}`}</Code>
    <p>The request-scoped factory keeps one visitor’s cache separate from another’s. For an interactive child that should stay current after edits, render it under <code>{'<Hydrate api={api}>'}</code> from <code>@nogql/runtime/react</code>. In its <code>'use client'</code> module, call <code>startQuery(countryByCode, 'BE')</code>. It can then reuse the server result on first render.</p>
    <p>For a signed-in page, read the session inside the request-scoped factory. Run <code>npx --no -- nogql agents auth</code> for the visitor-credential and sign-out patterns supported by the installed version.</p>
  </Guide>;
}
