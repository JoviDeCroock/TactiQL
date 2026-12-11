import { Code, Guide } from '../reading';
import { base, metadata } from '../guides';
import { config, countryCard, main, schema, vite } from '../quickstart';

export function head() {
  return metadata('Install NoGQL', 'Install NoGQL in a React app and render a country from a public GraphQL API.');
}

export function Component() {
  return <Guide path="get-started" intro="Render the name of a country from a live GraphQL API in your React app. You’ll need Node.js 22.18 or newer, npm, pnpm 12.21.0, and a Vite project with TypeScript.">
    <p>Using Preact or Next.js? Start with its <a href={base + 'frameworks'}>framework setup</a>.</p>
    <details class="recipe"><summary>Create a React project if you need one</summary>
      <Code file="Terminal">{`npm create vite@latest country-app -- --template react-ts
cd country-app`}</Code>
    </details>
    <h2 id="pack">Pack the NoGQL packages</h2>
    <p>From your app directory, build the packages from a NoGQL checkout you have access to. Keep the tarballs your app uses with its lockfile for CI.</p>
    <Code file="Terminal">{`git clone https://github.com/JoviDeCroock/NoGQL.git ../NoGQL
pnpm --dir ../NoGQL install --frozen-lockfile
pnpm --dir ../NoGQL build
mkdir -p vendor/nogql
pnpm --dir ../NoGQL --filter '@nogql/*' pack --out "$PWD/vendor/nogql/%s.tgz"`}</Code>
    <h2>Install the packages</h2>
    <p>Run these commands in the directory containing your app’s <code>package.json</code>. The runtime uses urql to send requests. The Vite plugin compiles the fields you read into GraphQL operations during development and production builds.</p>
    <Code file="Terminal">{`npm install ./vendor/nogql/nogql-runtime.tgz urql@5 @urql/core@6 graphql@17
npm install -D ./vendor/nogql/nogql-cli.tgz ./vendor/nogql/nogql-compiler.tgz ./vendor/nogql/nogql-vite-plugin.tgz typescript@7.1.1-rc`}</Code>
    <p>The compiler needs the TypeScript 7.1 checker.</p>
    <h2>Give NoGQL the schema</h2>
    <p>Place your API’s GraphQL schema next to <code>package.json</code>. To try the public Countries API without a server or API key, save the fields this example uses:</p>
    <Code file="schema.graphql">{schema}</Code>
    <Code file="Terminal">{'npx --no -- nogql init'}</Code>
    <p>This creates <code>nogql.config.ts</code>, the schema types and helpers in <code>src/graphql.ts</code>, and a <code>QueryRoot</code> component for loading and retrying. In a Vite starter, point NoGQL at the TypeScript project that includes <code>src</code>. If that’s already <code>tsconfig.json</code>, keep the generated config.</p>
    <Code file="nogql.config.ts · Vite starter">{config}</Code>
    <p>Add <code>nogql()</code> before the React plugin, keeping the other plugins your app uses.</p>
    <Code file="vite.config.ts">{vite}</Code>
    <h2>Read a country</h2>
    <p>Use <code>startQuery()</code> in a component and pass the country code as a field argument. The schema allows a missing country, so handle that case before reading its name.</p>
    <Code file="src/CountryCard.tsx">{countryCard}</Code>
    <h2>Connect to the API</h2>
    <p>The schema tells NoGQL which fields exist. The client URL tells urql where to fetch them. If your app already has an urql Provider, keep that client and put <code>QueryRoot</code> around the screen that reads data.</p>
    <Code file="src/main.tsx">{main}</Code>
    <Code file="Terminal">{'npm run dev'}</Code>
    <p>Open the address Vite prints. The page should show <strong>Belgium</strong>. Change <code>code="BE"</code> to <code>code="JP"</code> and the heading becomes <strong>Japan</strong>.</p>
    <p>In a second terminal in your app directory, run <code>npx --no -- nogql print CountryCardQuery</code>. The operation takes a code variable and selects <code>name</code>. Add <code>country.capital</code> to the component to include it in the same request.</p>
  </Guide>;
}
