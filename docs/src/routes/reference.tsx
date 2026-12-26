import { Code, Guide } from '../reading';
import { base, metadata } from '../guides';

export function head() {
  return metadata('API and CLI reference', 'Find the TactiQL helper or command for the task in front of you.');
}

export function Component() {
  return <Guide path="reference" intro="Import schema types and data helpers from the module named by output in tactiql.config.ts. By default, that file is src/graphql.ts.">
    <h2>Pick a data helper</h2>
    <dl class="lookup">
      <dt>startQuery()</dt><dd>Fetch fields read during render. Use <code>keepPrevious: true</code> to keep the last result visible when inputs change. <a href={base + 'queries'}>Queries and fragments</a></dd>
      <dt>startMutation()</dt><dd>Call a mutation field from an event handler. Pair it with <code>useAction</code> when the UI shows pending or error state. <a href={base + 'mutations'}>Mutations</a></dd>
      <dt>startPages()</dt><dd>Append another page without discarding earlier rows. <a href={base + 'pagination'}>Pagination</a></dd>
      <dt>refetch(query)</dt><dd>Refresh an existing query or feed after a user action. Pass the object returned by <code>startQuery()</code> or <code>startPages()</code>.</dd>
      <dt>defineQuery() and connect()</dt><dd>Name a reusable query and run it outside render. Use <code>api.fetch</code> for a result or <code>api.preload</code> to start the request ahead of navigation. <a href={base + 'frameworks'}>Server rendering</a></dd>
      <dt>QueryBoundary</dt><dd>Show a fallback during first load or after a failure. The generated <code>QueryRoot</code> already includes a retry button.</dd>
    </dl>
    <h2>Run a command in your app</h2>
    <dl class="lookup">
      <dt>npx --no -- tactiql init</dt><dd>Set up an app that has a schema file. Use <code>codegen</code> afterward to refresh generated files when the schema changes.</dd>
      <dt>npx --no -- tactiql check</dt><dd>Check the application’s operations. Add a source path for feedback while editing or <code>--json</code> for tools.</dd>
      <dt>npx --no -- tactiql print</dt><dd>Inspect an operation by name or source file. Use <code>--fixture ComponentName</code> to generate test data.</dd>
      <dt>npx --no -- tactiql why</dt><dd>Supply a source location such as <code>src/CountryCard.tsx:6</code> to find which operation includes a read.</dd>
      <dt>npx --no -- tactiql explain</dt><dd>Supply a diagnostic code for its cause and suggested fix.</dd>
    </dl>
    <h2>Configure the schema</h2>
    <p>In <code>tactiql.config.ts</code>, <code>schema</code> locates the SDL, <code>output</code> names the generated module, and <code>tsconfig</code> selects the project to analyze. Paths resolve from the config directory. Use <code>scalars</code> to map custom scalars to TypeScript types. Set <code>keyFields</code> when your API identifies objects by a field other than <code>id</code>.</p>
    <h2>Use TactiQL with a coding agent</h2>
    <p><code>tactiql init</code> adds a short section to <code>AGENTS.md</code> that tells an agent when to use TactiQL and how to check its work. In an app that already has TactiQL, run it again to add it. With <code>--skills</code> it also writes skills to <code>.claude/skills</code> and <code>.agents/skills</code>.</p>
    <Code file="Terminal">{'npx --no -- tactiql init'}</Code>
    <p>For example, ask the agent to “add a Load more button to my reading list” or “find why this screen requests the author’s avatar.” To see the guidance shipped with your installed TactiQL CLI, run <code>npx --no -- tactiql agents --topics</code>.</p>
  </Guide>;
}
