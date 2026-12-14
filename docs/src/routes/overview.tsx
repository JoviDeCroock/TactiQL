import { base, guides, metadata } from '../guides';

export function head() {
  return metadata('TactiQL documentation', 'Read fields in React or Preact components. TactiQL compiles those reads into GraphQL queries and updates them when your code changes.');
}

function SharedField({ capital }: { capital: boolean }) {
  return <div class={'comparison ' + (capital ? 'with-capital' : 'name-only')}>
    <section class="pane input">
      <h3>CountryLabel.tsx</h3>
      <pre><code>{'import type { Country } from \'./graphql\';\n\ntype Props = { country: Country };\n\nexport function CountryLabel({ country }: Props) {\n'}
        {capital ? <>{"  return <section>\n    <h2>{country."}<mark>name</mark>{"}</h2>\n    <p>{country."}<mark>capital</mark>{"}</p>\n  </section>;"}</>
          : <>{"  return <h2>{country."}<mark>name</mark>{"}</h2>;"}</>}
        {'\n}'}</code></pre>
    </section>
    <section class="pane output">
      <h3>GraphQL shared by both queries</h3>
      <pre><code>{'fragment CountryLabel_country on Country {\n  __typename\n'}{capital && <>{'  '}<mark>capital</mark>{'\n'}</>}{'  '}<mark>name</mark>{'\n}'}</code></pre>
      <p>{capital
        ? 'Both pages now fetch the capital. The directory gets it for every country in the list.'
        : 'Both pages fetch the name. Neither asks for the capital.'}</p>
    </section>
  </div>;
}

const directoryQuery = `query DirectoryQuery {
  countries {
    __typename
    code
    ...CountryLabel_country
  }
}`;
const detailQuery = `query CountryPageQuery($code: ID!) {
  country_65e1b068: country(code: $code) {
    __typename
    ...CountryLabel_country
  }
}`;

export function Component() {
  return <div class="overview">
    <header class="intro">
      <h1>Read fields where you use them<span class="period">.</span></h1>
      <div><p>Write <code>country.name</code> once in a React or Preact component. TactiQL adds <code>name</code> to the GraphQL query for every screen that uses the component. Remove the last read and the field drops out of the query.</p>
        <div class="intro-links"><a class="cta" href={base + 'get-started'}>Install TactiQL <span aria-hidden="true">→</span></a><a href={base + 'why'}>Why TactiQL?</a></div>
      </div>
    </header>
    <section class="example" aria-labelledby="example-title">
      <div class="example-bar"><h2 id="example-title">One label on two screens</h2><label class="toggle"><input type="checkbox" />Read country.capital</label></div>
      <div class="label-preview" aria-live="polite"><span>On screen</span><strong>Belgium</strong><span class="capital-result">Brussels</span></div>
      <SharedField capital={false} /><SharedField capital />
      <details class="operations"><summary>See the directory and detail queries</summary>
        <div class="comparison"><section class="pane"><h3>Directory</h3><pre><code>{directoryQuery}</code></pre></section>
          <section class="pane"><h3>Detail page</h3><pre><code>{detailQuery}</code></pre></section></div>
        <p>Each page starts its own query. The <code>...CountryLabel_country</code> line includes the label’s fields in that request. The directory also reads <code>code</code> as a list key. TactiQL adds <code>__typename</code> to identify the object type.</p>
      </details>
    </section>
    <section class="guide-index" id="guides"><h2>Guides</h2><div>{guides.map(guide =>
      <a class="guide-row" href={base + guide.path} key={guide.path}><strong>{guide.title}</strong><span>{guide.summary}</span><i aria-hidden="true">→</i></a>
    )}</div></section>
  </div>;
}
