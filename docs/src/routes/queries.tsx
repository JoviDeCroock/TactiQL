import { Code, Guide } from '../reading';
import { base, metadata } from '../guides';

export function head() {
  return metadata('Queries and fragments', 'Compose a GraphQL query from the components that render a country.');
}

export function Component() {
  return <Guide path="queries" intro="Suppose you add a capital beneath the country name. The child component that displays it can declare that dependency simply by reading the field.">
    <h2>Pass the country to a child</h2>
    <p>Starting with the <a href={base + 'get-started'}>Countries app</a>, create a component whose prop uses the generated <code>Country</code> type. Pass it the country you already loaded.</p>
    <Code file="src/Capital.tsx">{`import type { Country } from './graphql';

export function Capital({ country }: { country: Country }) {
  return <p>{country.capital ?? 'No capital listed'}</p>;
}`}</Code>
    <Code file="src/CountryCard.tsx">{`import { Capital } from './Capital';
import { startQuery } from './graphql';

export function CountryCard({ code }: { code: string }) {
  const country = startQuery().country({ code });
  if (!country) return <p>Unknown country.</p>;
  return <section>
    <h1>{country.name}</h1>
    <Capital country={country} />
  </section>;
}`}</Code>
    <p>For Belgium you’ll see Brussels. Print the query again, then trace the new read from the child back to the request.</p>
    <Code file="Terminal">{`npx --no -- tactiql print CountryCardQuery
npx --no -- tactiql why src/Capital.tsx:4 --brief`}</Code>
    <Code file="CountryCardQuery">{`query CountryCardQuery($code: ID!) {
  country_65e1b068: country(code: $code) {
    __typename
    name
    ...Capital_country
  }
}

fragment Capital_country on Country {
  __typename
  capital
}`}</Code>
    <p>A fragment is a group of fields. TactiQL wrote <code>Capital_country</code> from the child’s reads. The line <code>...Capital_country</code> includes those fields in the card’s request, so the name and capital arrive together.</p>
    <p>Try replacing the child’s return line with <code>{'return <p>{country.name}</p>;'}</code> and print again. The card still passes the same object, but <code>capital</code> disappears from the query. Undo the edit to bring it back.</p>
    <h2>Change the query input</h2>
    <p>In <code>country({'{ code }'})</code>, the prop becomes a GraphQL variable. To switch countries, keep the selected code in <code>useState</code> and pass it to <code>CountryCard</code>. TactiQL requests the new country. Store the code, not the country object: the card then always shows what the query returned last.</p>
    <p>To leave the previous result visible while the next code loads, use <code>startQuery({'{ keepPrevious: true }'})</code>. For an indicator, save the query in a variable and call the generated <code>isStale(query)</code>.</p>
    <h2>Show loading, errors and a refresh</h2>
    <p>The <code>QueryRoot</code> from the installation guide shows a loading message for the first request, and an error with a Retry button when it fails. To give one part of a page its own, wrap it in a <code>QueryBoundary</code>:</p>
    <Code file="inside a component · one part of the page">{`import { QueryBoundary } from './graphql';

<QueryBoundary
  pending={<p>Loading the country…</p>}
  fallback={(_error, retry) => <button onClick={retry}>Try again</button>}
>
  <CountryCard code="JP" />
</QueryBoundary>`}</Code>
    <p>To load the data again after a click, save the query in a variable and call <code>{'refetch(query).catch(() => alert(\'Could not refresh.\'))'}</code> in the handler. The old data stays on screen until the new data arrives, and also when the request fails.</p>
    <h2>Choose what shares a request</h2>
    <p>A read in a child that receives a list item contributes fields for every item. That works well for row labels. For a details panel that opens on click, pass the selected ID and start a query inside the panel. Its fields will be fetched when someone opens it.</p>
    <p>When several components share a hook that returns schema data, each caller’s reads contribute to the hook’s operation. Use <code>npx --no -- tactiql print</code> to inspect the combined selection.</p>
  </Guide>;
}
