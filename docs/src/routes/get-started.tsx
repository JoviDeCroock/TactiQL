import { Code, Guide, Source } from '../reading';
import { metadata } from '../guides';

export function head() {
  return metadata('Get started', 'Run the React example, change an avatar read and inspect the operation the compiler generates.');
}

export function Component() {
  return <Guide path="get-started" intro="The React example runs a GraphQL server inside the page. You can change a component and inspect its query without setting up a backend.">
    <h2>Run the example</h2>
    <p>Start with Git, Node.js 22.18 or newer, and pnpm. The repository pins the pnpm version in <code>package.json</code>. If you already have the checkout, start at <code>pnpm install</code> in its root.</p>
    <Code file="Terminal">{`git clone https://github.com/JoviDeCroock/NoGQL
cd NoGQL
pnpm install
pnpm build
pnpm --filter nogql-example-todos dev`}</Code>
    <p>Open the local address Vite prints. The greeting above the todo list reads the viewer’s name and avatar. Leave the app running and open a second terminal in the repository root.</p>
    <h2>Print the greeting’s query</h2>
    <Code file="Terminal">{`cd examples/todos
pnpm exec nogql print useViewerQuery`}</Code>
    <p>The <code>useViewer</code> hook starts the query. <code>Header</code> reads the fields, so both <code>name</code> and <code>avatar(size: 32)</code> appear under <code>viewer</code>. The CLI prints the source of each contribution above the document.</p>
    <h2>Change the avatar size</h2>
    <p>In <Source path="examples/todos/src/Header.tsx">src/Header.tsx</Source>, change the argument of <code>viewer.avatar</code> from <code>32</code> to <code>48</code>. Print the operation again from the same directory.</p>
    <Code file="Terminal">{`pnpm exec nogql check src/Header.tsx
pnpm exec nogql print useViewerQuery`}</Code>
    <p>The response key to the left of the colon changes with the size. Both selections belong to <code>useViewerQuery</code> because the hook starts the query.</p>
    <Code file="useViewerQuery · field before and after">{`# Before
avatar_dc12a158: avatar(size: 32)

# After
avatar_36198bdf: avatar(size: 48)`}</Code>
    <h2>How the app is wired</h2>
    <p>The <Source path="examples/todos/nogql.config.ts">NoGQL config</Source> points to the schema and the generated TypeScript module. The <Source path="examples/todos/vite.config.ts">Vite config</Source> loads the NoGQL plugin before React. The app supplies an urql client through <code>Provider</code> and handles first loads and errors in <code>QueryBoundary</code>.</p>
    <p>For another framework, open the <Source path="examples/preact/README.md">Preact example</Source> or the <Source path="examples/next/README.md">Next.js example</Source>.</p>
  </Guide>;
}
