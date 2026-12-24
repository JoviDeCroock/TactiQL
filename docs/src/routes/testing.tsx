import { Code, Guide } from '../reading';
import { base, metadata } from '../guides';
import { countryTest } from '../quickstart';

export function head() {
  return metadata('Testing and diagnostics', 'Render a screen against a fixture and trace an unexpected GraphQL field.');
}

export function Component() {
  return <Guide path="testing" intro="Test what the user sees with a client that answers by schema field name. Your tests can keep using country and name when the generated operation changes its response keys.">
    <h2>Render a screen without a server</h2>
    <p>In the <a href={base + 'get-started'}>Countries app</a>, install Vitest and print a fixture for the screen. The generated <code>graphql.testing.ts</code> provides a client typed against your schema. If you added a child that reads the capital, include its value in the fixture too.</p>
    <Code file="Terminal">{`npm install -D vitest happy-dom
npx --no -- tactiql print --fixture CountryCard`}</Code>
    <Code file="src/CountryCard.test.tsx">{countryTest}</Code>
    <p>Run <code>npx --no -- vitest run</code>. React 19’s <code>prerender</code> waits for the query. With React Testing Library’s <code>render</code>, put <code>QueryRoot</code> around the card and add <code>--environment happy-dom</code>. Vitest reads the app’s Vite config. If you use a separate Vitest config, add <code>tactiql()</code> there as well.</p>
    <p>For a child that only receives a <code>Country</code> prop, pass <code>{'mock<Country>({ name: "Belgium", capital: "Brussels" })'}</code> from <code>@tactiql/runtime/testing</code>. A screen that starts a query needs a client in its Provider.</p>
    <h2>Explain an unexpected field</h2>
    <p>If a request contains a field you didn’t expect, print the operation with <code>--fields --json</code> to find the reader that selected it. To trace in the other direction, give <code>why</code> the file and line of a read in your component.</p>
    <Code file="Terminal · installation example">{`npx --no -- tactiql print CountryCardQuery --fields --json
npx --no -- tactiql why src/CountryCard.tsx:6 --brief`}</Code>
    <h2>Fix a failed check</h2>
    <p>Run <code>npx --no -- tactiql check</code> from the app directory. Follow the source location and suggested edit. For example, TACTIQL1010 means a mutation field was stored before it was called. Keep the object that <code>startMutation()</code> returned and call its method directly in the handler. Get the explanation for your error with <code>npx --no -- tactiql explain</code> followed by its code.</p>
  </Guide>;
}
