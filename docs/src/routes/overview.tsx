import { base, guides, metadata } from '../guides';

export function head() {
  return metadata('TactiQL documentation', 'Install TactiQL with npm and use GraphQL data in React, Preact, or Next.js.');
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
      <h3>Fragment included in both queries</h3>
      <pre><code>{'fragment CountryLabel_country on Country {\n  __typename\n'}{capital && <>{'  '}<mark>capital</mark>{'\n'}</>}{'  '}<mark>name</mark>{'\n}'}</code></pre>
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
      <h1>GraphQL in your<br />components<span class="period">.</span></h1>
      <div><p>TactiQL turns the fields your React or Preact components read into GraphQL queries. Add the capital to a shared country label and both the directory and the detail page fetch it.</p>
        <div class="intro-links"><a class="cta" href={base + 'get-started'}>Install TactiQL <span aria-hidden="true">→</span></a><a href={base + 'why'}>Why TactiQL?</a></div>
      </div>
    </header>
    <section class="example" aria-labelledby="example-title">
      <div class="example-bar"><h2 id="example-title">One label on two screens</h2><label class="toggle"><input type="checkbox" />Show the capital</label></div>
      <div class="label-preview"><span>On screen</span><strong>Belgium</strong><span class="capital-result">Brussels</span></div>
      <SharedField capital={false} /><SharedField capital />
      <details class="operations"><summary>See the directory and detail queries</summary>
        <div class="comparison"><section class="pane"><h3>Directory</h3><pre><code>{directoryQuery}</code></pre></section>
          <section class="pane"><h3>Detail page</h3><pre><code>{detailQuery}</code></pre></section></div>
        <p>Each request includes the fragment above. The directory also reads the country code to key its list items.</p>
      </details>
    </section>
    <section class="guide-index" id="guides"><h2>Guides</h2><div>{guides.map(guide =>
      <a class="guide-row" href={base + guide.path} key={guide.path}><strong>{guide.title}</strong><span>{guide.summary}</span><i aria-hidden="true">→</i></a>
    )}</div></section>
  </div>;
}
