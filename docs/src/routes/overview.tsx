import { base, guides, metadata } from '../guides';

export function head() {
  return metadata('From a field read to a query', 'See how a TypeScript field read becomes a GraphQL query, then run NoGQL in the example app.');
}

function FieldPath() {
  return <div class="field-map" role="img" aria-label="Query has a viewer field. The returned User has a name field.">
    <div class="tree">
      <div class="root-node"><i />Query</div>
      <div class="branch viewer-node"><span>viewer</span></div>
      <div class="branch leaf-node"><span>name</span></div>
    </div>
    <span class="map-path" aria-hidden="true">Query.viewer.name</span>
  </div>;
}

const greeting = `import { startQuery } from './graphql';

export function Greeting() {
  const viewer = startQuery().viewer;
  return <p>Hello, {viewer.name}</p>;
}`;

const greetingWithAvatar = `import { startQuery } from './graphql';

export function Greeting() {
  const viewer = startQuery().viewer;
  return (
    <p>
      <img src={viewer.avatar({ size: 32 })} alt="" />
      Hello, {viewer.name}
    </p>
  );
}`;

function highlighted(code: string) {
  // Mark the same field on both sides of the comparison.
  return code.split(/(\b(?:import|from|export function|const|return|query|name|avatar)\b)/g).map((token, index) => {
    if (token === 'name' || token === 'avatar') return <mark key={index}>{token}</mark>;
    return index % 2 ? <span class="keyword" key={index}>{token}</span> : token;
  });
}

function Comparison({ avatar }: { avatar: boolean }) {
  const operation = `query GreetingQuery {
  viewer {
    __typename
${avatar ? '    avatar_dc12a158: avatar(size: 32)\n' : ''}    id
    name
  }
}`;
  return <div class={'comparison ' + (avatar ? 'has-avatar' : 'name-only')}>
    <section class="pane input">
      <h3><span class="file-icon" aria-hidden="true" />Greeting.tsx</h3>
      <pre><code>{highlighted(avatar ? greetingWithAvatar : greeting)}</code></pre>
    </section>
    <section class="pane output">
      <h3><span class="query-icon" aria-hidden="true">{'{ }'}</span>Generated GraphQL</h3>
      <pre><code>{highlighted(operation)}</code></pre>
    </section>
  </div>;
}

export function Component() {
  return <>
    <header class="intro">
      <div><h1>From a field read<br /> to a query<span class="period">.</span></h1>
        <p>Read data in your TypeScript components. NoGQL follows those reads and writes the GraphQL query for you.</p>
        <a class="cta" href={base + 'get-started'}>Run the example <span aria-hidden="true">→</span></a>
      </div>
      <FieldPath />
    </header>
    <section class="example" aria-labelledby="example-title">
      <div class="example-bar"><h2 id="example-title">Inside a greeting</h2><label class="toggle"><input type="checkbox" id="avatar" />Also read the avatar</label></div>
      <Comparison avatar={false} /><Comparison avatar />
      <p class="annotation"><code>viewer.name</code> selects <code>name</code>. NoGQL adds <code>__typename</code> and the key field <code>id</code> so the cache can identify the user.<span class="avatar-note"> The alias on <code>avatar(size: 32)</code> keeps this size distinct from other reads.</span></p>
    </section>
    <section class="guide-index" id="guides"><h2>Field guide</h2><div>{guides.map(guide =>
      <a class="guide-row" href={base + guide.path} key={guide.path}><strong>{guide.title}</strong><span>{guide.summary}</span><i aria-hidden="true">→</i></a>
    )}</div></section>
  </>;
}
