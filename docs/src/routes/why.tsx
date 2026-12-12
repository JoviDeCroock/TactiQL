import { Code, Guide } from '../reading';
import { base, metadata, repository } from '../guides';

export function head() {
  return metadata('Why TactiQL?', 'Decide whether component-driven queries fit your app and understand what adopting TactiQL costs.');
}

export function Component() {
  return <Guide path="why" intro="A directory and a detail page share a country label. You want both to show the capital. Which files do you edit?">
    <h2>Change the label once</h2>
    <p>Add the paragraph that reads <code>country.capital</code> in the label. Both pages already pass it a country.</p>
    <Code file="CountryLabel.tsx">{`import type { Country } from './graphql';

export function CountryLabel({ country }: { country: Country }) {
  return <article>
    <h2>{country.name}</h2>
    <p>{country.capital ?? 'No capital listed'}</p>
  </article>;
}`}</Code>
    <p>At build time TactiQL follows the prop back to each page’s query. It groups the label’s fields into a GraphQL fragment and includes that fragment in both queries. Each page gets the capital with the name in one request.</p>
    <h2>What if only the detail page needs it?</h2>
    <p>Move the paragraph into the detail page. If the label was the directory’s only reader of <code>capital</code>, the directory stops asking for it. The detail page still gets it.</p>
    <p>This matters when a directory shows 50 countries. Reading the capital in a row asks for up to 50 capitals. To fetch just one after a click, pass the selected code to a separate query. You can <a href={repository + '/tree/main/examples/countries#change-one-row'}>try that edit in the Countries example</a>.</p>
    <h2>What the compiler checks</h2>
    <p>The schema tells you which fields you can read. TactiQL selects the fields the code can use, plus <code>__typename</code> and cache keys such as <code>id</code>. If a condition depends on the response, the query must cover both possible outcomes. You can <a href={base + 'testing'}>trace any selected field</a> back to its source.</p>
    <p>If TactiQL sees a schema read and can’t tell which query supplies the data, the build fails with a suggested fix. Keep the generated types on props and function parameters. A cast to <code>any</code> can hide a read from the compiler.</p>
    <h2>Decide whether it fits</h2>
    <p>If you already use urql, you can keep your client, exchanges and GraphQL server. Start with one screen under the existing Provider. The new pieces are a schema file, the build plugin, and typed helpers imported from the generated module.</p>
    <p>If an operation is a contract shared by several clients, or you rely on directives that TactiQL cannot express, keep that operation as a document. The generated queries and your existing urql queries can coexist.</p>
  </Guide>;
}
