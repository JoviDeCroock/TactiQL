import { Code, Guide } from '../reading';
import { base, metadata } from '../guides';
import { config, countryCard, main, schema, vite } from '../quickstart';

export function head() {
  return metadata('Install TactiQL', 'Install TactiQL in a React app and render a country from a public GraphQL API.');
}

export function Component() {
  return <Guide path="get-started" intro="Render the name of a country from a live GraphQL API in your React app. You’ll need Node.js 22.18 or newer, npm, and a Vite project with TypeScript.">
    <p>Using Preact or Next.js? Start with its <a href={base + 'frameworks'}>framework setup</a>.</p>
    <details class="recipe"><summary>Create a React project if you need one</summary>
      <Code file="Terminal">{`npm create vite@latest country-app -- --template react-ts
cd country-app`}</Code>
    </details>
    <h2 id="pack">Install the packages</h2>
    <p>Run these commands in the directory containing your app’s <code>package.json</code>. Skip the first command if you have a TactiQL checkout at <code>../TactiQL</code>.</p>
    <Code file="Terminal">{`git clone https://github.com/JoviDeCroock/TactiQL.git ../TactiQL
node ../TactiQL/scripts/install.mjs`}</Code>
    <p>The installer builds TactiQL and runs npm to add the runtime, compiler, CLI, Vite plugin and missing urql dependencies. You can keep your TypeScript version. Commit <code>vendor/tactiql/</code> with the lockfile so CI can install the same packages.</p>
    <h2>Give TactiQL the schema</h2>
    <p>Place your API’s GraphQL schema next to <code>package.json</code>. To try the public Countries API without a server or API key, save the fields this example uses:</p>
    <Code file="schema.graphql">{schema}</Code>
    <Code file="Terminal">{'npx --no -- tactiql init'}</Code>
    <p>This creates <code>tactiql.config.ts</code>, the schema types and helpers in <code>src/graphql.ts</code>, and a <code>QueryRoot</code> component for loading and retrying. In a Vite starter, point TactiQL at the TypeScript project that includes <code>src</code>. If that’s already <code>tsconfig.json</code>, keep the generated config.</p>
    <Code file="tactiql.config.ts · Vite starter">{config}</Code>
    <p>If the CLI couldn’t edit your Vite config, add <code>tactiql()</code> before the React plugin, keeping the other plugins your app uses.</p>
    <Code file="vite.config.ts">{vite}</Code>
    <h2>Read a country</h2>
    <p>Use <code>startQuery()</code> in a component and pass the country code as a field argument. The schema allows a missing country, so handle that case before reading its name.</p>
    <Code file="src/CountryCard.tsx">{countryCard}</Code>
    <h2>Connect to the API</h2>
    <p>The schema tells TactiQL which fields exist. The client URL tells urql where to fetch them. If your app already has an urql Provider, keep that client and put <code>QueryRoot</code> around the screen that reads data.</p>
    <Code file="src/main.tsx">{main}</Code>
    <Code file="Terminal">{'npm run dev'}</Code>
    <p>Open the address Vite prints. The page should show <strong>Belgium</strong>.</p>
    <h2>Check what you fetched</h2>
    <p>In a second terminal, run these commands from your app directory.</p>
    <Code file="Terminal">{`npx --no -- tactiql check
npx --no -- tactiql print CountryCardQuery`}</Code>
    <Code file="CountryCardQuery">{`query CountryCardQuery($code: ID!) {
  country_65e1b068: country(code: $code) {
    __typename
    name
  }
}`}</Code>
    <p>The schema lists both <code>name</code> and <code>capital</code>. Your card reads only <code>name</code>, so the query leaves out <code>capital</code>. TactiQL adds <code>__typename</code> to identify the object type. The name before the colon is the response key TactiQL generates for this call.</p>
    <p>Change <code>code="BE"</code> to <code>code="JP"</code> to see Japan. That changes the value of <code>$code</code>. The query still asks for the same fields.</p>
  </Guide>;
}
