import { Code, Guide, Source } from '../reading';
import { metadata } from '../guides';

export function head() {
  return metadata('Testing and diagnostics', 'Print test fixtures and use the NoGQL CLI to explain fields and compiler diagnostics.');
}

export function Component() {
  return <Guide path="testing" intro="Use the same field names in your tests as in your components. The compiler can print a fixture with the fields a particular screen needs.">
    <h2>Make a screen fixture</h2>
    <Code file="Terminal · examples/todos">{`pnpm exec nogql print --fixture TodoPage`}</Code>
    <p>Use the printed fixture with <code>mockClient</code> from the generated <code>graphql.testing.ts</code>. Pass that client to the screen’s usual Provider. To test a single component that receives schema data as a prop, use <code>mock</code> from <code>@nogql/runtime/testing</code>. It accepts schema field names even when the compiled code reads an alias.</p>
    <p>For a request assertion, attach <code>requestLog(client)</code> before rendering. Inspect its entries after the interaction settles. The <Source path="examples/todos/test/TodoPage.test.tsx">TodoPage test</Source> checks that the header and comments requests start together, then waits for the slower comments to arrive.</p>
    <h2>Find where a field came from</h2>
    <Code file="Terminal · examples/todos">{`pnpm exec nogql print useViewerQuery --json --fields
pnpm exec nogql why src/Header.tsx:7 --json --brief`}</Code>
    <p><code>print</code> starts with the operation and lists the readers behind its fields. <code>why</code> starts with a source line and shows where each read lands. Add a column to the location when several reads share a line.</p>
    <h2>Resolve a diagnostic</h2>
    <p>Run <code>pnpm exec nogql check --json</code> in the package that owns the config. Follow the diagnostic’s source range and help text. For example, <code>pnpm exec nogql explain NOGQL1010</code> explains why a mutation field must be called directly. Check the edited file again, then print its operation to confirm the selection.</p>
    <p>The <Source path="README.md#the-cli">CLI reference</Source> covers more commands. For guidance matched to the installed CLI, run <code>pnpm exec nogql agents --topics</code>.</p>
  </Guide>;
}
