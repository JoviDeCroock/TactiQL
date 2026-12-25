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
      <Code file="Terminal">{`npm create vite@latest country-app -- --template react-ts --no-interactive
cd country-app
npm install`}</Code>
    </details>
    <h2 id="pack">Install the packages</h2>
    <p>Run these commands in the directory containing your app’s <code>package.json</code>. TactiQL sends its requests with urql, so you install both. You can keep your TypeScript version.</p>
    <Code file="Terminal">{`npm install @tactiql/runtime @urql/core urql
npm install -D @tactiql/cli @tactiql/compiler @tactiql/vite-plugin`}</Code>
    <h2>Give TactiQL the schema</h2>
    <p>Place your API’s GraphQL schema next to <code>package.json</code>. To try the public Countries API without a server or API key, save the fields this example uses:</p>
    <Code file="schema.graphql">{schema}</Code>
    <Code file="Terminal">{'npx --no -- tactiql init'}</Code>
    <p>Keep the <code>--no --</code>. The npm package named plain <code>tactiql</code> is an unrelated project, and this form never downloads it.</p>
    <p>This creates <code>tactiql.config.ts</code>, the schema types and helpers in <code>src/graphql.ts</code>, a mock client for tests in <code>src/graphql.testing.ts</code>, a <code>QueryRoot</code> component for loading and retrying, a first component to start from, and a section in <code>AGENTS.md</code> and skills for coding agents. In a Vite starter, point TactiQL at the TypeScript project that includes <code>src</code>. If that’s already <code>tsconfig.json</code>, keep the generated config.</p>
    <Code file="tactiql.config.ts · Vite starter">{config}</Code>
    <p>If the CLI couldn’t edit your Vite config, add <code>tactiql()</code> before the React plugin, keeping the other plugins your app uses.</p>
    <Code file="vite.config.ts">{vite}</Code>
    <h2>Read a country</h2>
    <p>Use <code>startQuery()</code> in a component and pass the country code as a field argument. The schema allows a missing country, so handle that case before reading its name.</p>
    <Code file="src/CountryCard.tsx">{countryCard}</Code>
    <h2>Connect to the API</h2>
    <p>The schema tells TactiQL which fields exist. <code>connect()</code> takes the address to fetch them from. If your app already has an urql Provider, keep that client and put <code>QueryRoot</code> around the screen that reads data.</p>
    <p>If your API needs a token, pass <code>{'fetchOptions: () => ({ headers: { authorization: `Bearer ${localStorage.getItem(\'token\') ?? \'\'}` } })'}</code> to <code>connect()</code> as well.</p>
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
