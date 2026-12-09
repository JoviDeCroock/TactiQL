import { Code, Guide, Source } from '../reading';
import { metadata } from '../guides';

export function head() {
  return metadata('Queries and fragments', 'See how a query gathers fields from hooks and typed child components.');
}

export function Component() {
  return <Guide path="queries" intro="A query belongs to the function that starts it. Its fields can come from several files.">
    <h2>Return data from a hook</h2>
    <Code file="src/useViewer.ts">{`import { startQuery } from './graphql';

export function useViewer() {
  return startQuery().viewer;
}`}</Code>
    <p>A component can call <code>useViewer()</code> and read <code>viewer.name</code>. Another can ask for an avatar. The compiler gathers both reads into <code>useViewerQuery</code>. To see who contributed a field, run <code>pnpm exec nogql print useViewerQuery --json --fields</code> in the example package.</p>
    <h2>Pass an item to a child</h2>
    <Code file="src/TodoRow.tsx">{`import type { Todo } from './graphql';

export function TodoRow({ todo }: { todo: Todo }) {
  return <li>{todo.text}</li>;
}`}</Code>
    <p>When a parent passes an item from <code>query.todos</code> to <code>TodoRow</code>, the generated <code>Todo</code> type tells the compiler which schema object the child receives. The row contributes a fragment selecting <code>text</code>. The parent spreads that fragment into its query, fetching the text with the list.</p>
    <h2>Choose where a read belongs</h2>
    <p>If only an expanded panel needs comments, passing a todo from the list to that panel can select comments on every row. Pass the selected ID instead and start a query in the panel. Its arguments can then use that ID when the panel opens.</p>
    <p>For a field argument derived from user input, compute the value before calling <code>startQuery()</code>. NoGQL needs the argument when the request starts. Fields with different arguments receive distinct response keys.</p>
    <p>See how the <Source path="examples/todos/src/TodoList.tsx">list</Source> passes an ID to the <Source path="examples/todos/src/TodoDetails.tsx">details panel</Source>.</p>
  </Guide>;
}
