import { Code, Guide } from '../reading';
import { base, metadata } from '../guides';

export function head() {
  return metadata('Why TactiQL?', 'Decide whether component-driven queries fit your app and understand what adopting TactiQL costs.');
}

export function Component() {
  return <Guide path="why" intro="TactiQL is useful when the same component appears on several screens and its data needs change over time. The component’s TypeScript reads become the source of its GraphQL selection.">
    <h2>Change a card once</h2>
    <p>Imagine a country card on both a directory and a detail page. Today it shows a name. Tomorrow you want the capital underneath. With handwritten operations, you add the field to a shared fragment or to both pages’ selections, then update the component.</p>
    <Code file="CountryCard.tsx">{`import type { Country } from './graphql';

export function CountryCard({ country }: { country: Country }) {
  return <article>
    <h2>{country.name}</h2>
    <p>{country.capital ?? 'No capital listed'}</p>
  </article>;
}`}</Code>
    <p>With TactiQL, that last field read is enough. Each page passes its country to the card. At build time TactiQL follows the prop and adds the card’s fragment to each page’s operation. The capital arrives with the name, including on the page you didn’t edit.</p>
    <h2>See what a screen costs</h2>
    <p>You can still review the document that goes over the network. Run <code>npx --no -- tactiql print</code> with the parent operation’s name to see the fields and contributing fragments. This matters for lists. Add an expensive field to a shared row and every list using that row can fetch it for every item. Put an on-demand detail behind a separate query when only one item needs it.</p>
    <h2>Decide whether it fits</h2>
    <p>If you already use urql, you can keep your client, exchanges and GraphQL server. Start with one screen under the existing Provider. The new pieces are a schema file, the build plugin, and typed helpers imported from the generated module.</p>
    <p>TactiQL works best when data moves through typed props, functions and hooks. A value cast to <code>any</code> or stored somewhere the build can’t trace may need to be passed differently. If an operation is an explicit contract shared by several clients, or you rely on handwritten directives that TactiQL cannot express, keep that operation as a document. The generated queries and your existing urql queries can coexist.</p>
    <p>To try the tradeoff on one component, <a href={base + 'get-started'}>install TactiQL and fetch a country by code</a>.</p>
  </Guide>;
}
