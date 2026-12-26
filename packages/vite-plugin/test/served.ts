/**
 * The project the tests of what a running tool serves edit (`served.test.ts`, the unplugin's
 * `served.test.ts`, the manifest tests): a generated app of about `22 + lists + widgets` modules with
 * React linked in, and the edits a step makes to its files. The steps are in `served-scenarios.ts`, the
 * cold build a tool is held to in `served-reference.ts`, and `play` in `served-play.ts`.
 */
import type { BackendName } from '@tactiql/compiler';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
/** Inside the package, so the projects resolve the runtime, `@urql/core` and `graphql`. */
export const scratch = join(here, '.scratch', `served-${process.pid}`);

export const read = (root: string, file: string) => readFileSync(join(root, file), 'utf8');
export function write(root: string, file: string, text: string): void {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
}
export function replace(root: string, file: string, from: string, to: string): void {
  const text = read(root, file);
  if (!text.includes(from)) throw new Error(`${file} does not contain ${from}`);
  write(root, file, text.replace(from, to));
}
export const remove = (root: string, file: string) => rmSync(join(root, file), { recursive: true, force: true });
export function rename(root: string, from: string, to: string): void {
  mkdirSync(dirname(join(root, to)), { recursive: true });
  renameSync(join(root, from), join(root, to));
}

/** The source modules of a project (from its root), the generated module and declaration files aside. */
export function sources(root: string): string[] {
  const out: string[] = [];
  const visit = (directory: string) => {
    if (!existsSync(directory)) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (
        /\.[cm]?[jt]sx?$/.test(entry.name) &&
        !/\.d\.[cm]?ts$/.test(entry.name) &&
        path !== join(root, 'src', 'graphql.ts')
      )
        out.push(relative(root, path));
    }
  };
  for (const directory of ['src', 'extra', 'shared']) visit(join(root, directory));
  return out.sort();
}

/** A generated project at `name` for a backend, with React linked from the runtime's dependencies. */
export function makeProject(name: string, backend: BackendName, lists = 2, widgets = 6): string {
  const root = join(scratch, name);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  generate(root, backend, lists, widgets);
  linkModules(root);
  return realpathSync(root);
}

function linkModules(root: string): void {
  const runtime = join(here, '..', '..', 'runtime', 'node_modules');
  mkdirSync(join(root, 'node_modules', '@types'), { recursive: true });
  for (const dependency of ['react', 'react-dom', '@types/react', '@types/react-dom']) {
    if (existsSync(join(runtime, dependency)) && !existsSync(join(root, 'node_modules', dependency))) {
      symlinkSync(realpathSync(join(runtime, dependency)), join(root, 'node_modules', dependency), 'dir');
    }
  }
}

const SCHEMA = `type Query {
  todos(limit: Int, offset: Int, status: Status): [Todo!]!
  todoPages(first: Int!, after: String): TodoConnection!
  search(text: String!): [SearchResult!]!
  todo(id: ID!): Todo
  viewer: User!
}
interface Node { id: ID! }
type Todo implements Node {
  id: ID!
  text: String!
  status: Status!
  note: String
  due: String
  priority: Int!
  tags: [String!]!
  archived: Boolean!
  author: User!
}
type TodoConnection { edges: [TodoEdge!]! pageInfo: PageInfo! }
type TodoEdge { cursor: String! node: Todo! }
type PageInfo { hasNextPage: Boolean! endCursor: String }
type User implements Node {
  id: ID!
  name: String!
  email: String!
  handle: String!
  bio: String
  avatar(size: Int!): String!
}
union SearchResult = Todo | User
enum Status { OPEN DONE }
type Mutation {
  addTodo(text: String!): Todo!
  toggleTodo(id: ID!): Todo!
}
type Subscription { todoAdded: Todo! }
`;

export const AVATAR = (reads: string) => `import { AVATAR } from '../../constants';
import type { User } from '../../graphql';

export function Avatar({ user }: { user: User }) {
  return <img src={user.avatar({ size: AVATAR })} alt={${reads}} />;
}
`;

const FIELDS = ['todo.text', 'todo.status', 'todo.note', 'todo.due', 'todo.priority', 'todo.tags.join()'];
const groupOf = (n: number) => `g${n % 3}`;

/** Writes the project: about `22 + lists + widgets` modules. */
export function generate(root: string, backend: BackendName, lists: number, widgets: number): void {
  const files: Record<string, string> = {};
  const add = (file: string, text: string) => (files[file] = text);
  add('schema.graphql', SCHEMA);
  add(
    'tactiql.config.ts',
    `import { defineConfig } from '@tactiql/compiler';

export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts',
  backend: '${backend}',
  persisted: { manifest: 'persisted-operations.json' },
});
`,
  );
  add(
    'tsconfig.base.json',
    JSON.stringify(
      {
        compilerOptions: {
          target: 'es2023',
          lib: ['es2023', 'dom', 'dom.iterable'],
          module: 'esnext',
          moduleResolution: 'bundler',
          jsx: 'react-jsx',
          strict: true,
          noEmit: true,
          skipLibCheck: true,
        },
      },
      null,
      2,
    ) + '\n',
  );
  add('tsconfig.json', JSON.stringify({ extends: './tsconfig.base.json', include: ['src'] }, null, 2) + '\n');
  const listNames = Array.from({ length: lists }, (_, k) => `List${k}`);
  add(
    'src/main.tsx',
    `import { createRoot } from 'react-dom/client';
import { App } from './App';

createRoot(document.getElementById('root')!).render(<App />);
`,
  );
  add(
    'src/App.tsx',
    `import { QueryBoundary } from './graphql';
import { AddTodo } from './actions/AddTodo';
${listNames.map((name) => `import { ${name} } from './lists/${name}';`).join('\n')}
import { DetailPage } from './pages/DetailPage';
import { FeedPage } from './pages/FeedPage';
import { Latest } from './pages/Latest';
import { SearchPage } from './pages/SearchPage';
import { TodosPage } from './pages/TodosPage';
import { ViewerPage } from './pages/ViewerPage';

export function App() {
  return (
    <QueryBoundary fallback={() => <p>failed</p>}>
      <ViewerPage />
      <TodosPage limit={3} />
      <DetailPage id="t1" />
      <FeedPage />
      <Latest />
      <SearchPage text="a" />
      <AddTodo />
${listNames.map((name) => `      <${name} />`).join('\n')}
    </QueryBoundary>
  );
}
`,
  );
  add(
    'src/queries.ts',
    `import { defineQuery } from './graphql';

export const viewer = defineQuery((query) => query.viewer);
export const todoById = defineQuery((query, id: string) => query.todo({ id }));
`,
  );
  add('src/constants.ts', `export const PAGE = 5;\nexport const AVATAR = 24;\n`);
  add('src/types.ts', `import type { Todo } from './graphql';\n\nexport type RowFields = Pick<Todo, 'id' | 'text'>;\n`);
  add(
    'src/context.ts',
    `import { createContext } from 'react';\nimport type { User } from './graphql';\n\nexport const ViewerContext = createContext<User | null>(null);\n`,
  );
  add(
    'src/hooks/useViewer.ts',
    `import { startQuery } from '../graphql';\n\nexport function useViewer() {\n  return startQuery().viewer;\n}\n`,
  );
  add(
    'src/pages/TodosPage.tsx',
    `import { ViewerContext } from '../context';
import { PAGE } from '../constants';
import { startQuery } from '../graphql';
import { TodoRow } from '../todos/TodoRow';
import { ContextReader } from '../viewer/ContextReader';

export function TodosPage({ limit }: { limit: number }) {
  const query = startQuery();
  const todos = query.todos({ limit });
  const more = query.todos({ limit: PAGE, status: 'DONE' });
  return (
    <ViewerContext value={query.viewer}>
      <ul>
        {todos.map((todo) => <TodoRow key={todo.id} todo={todo} />)}
      </ul>
      <p>{more.length} done</p>
      <ContextReader />
    </ViewerContext>
  );
}
`,
  );
  add(
    'src/todos/TodoRow.tsx',
    `import type { Todo } from '../graphql';
import { TodoMeta } from './meta/TodoMeta';

export function TodoRow({ todo }: { todo: Todo }) {
  return <li>{todo.text} <TodoMeta todo={todo} /></li>;
}
`,
  );
  add(
    'src/todos/meta/TodoMeta.tsx',
    `import type { Todo } from '../../graphql';
import { AuthorBadge } from '../../users/AuthorBadge';

export function TodoMeta({ todo }: { todo: Todo }) {
  return <small>{todo.status} <AuthorBadge user={todo.author} /></small>;
}
`,
  );
  add(
    'src/users/AuthorBadge.tsx',
    `import type { User } from '../graphql';
import { Avatar } from './avatar/Avatar';

export function AuthorBadge({ user }: { user: User }) {
  return <span><Avatar user={user} /> {user.name}</span>;
}
`,
  );
  add('src/users/avatar/Avatar.tsx', AVATAR('""'));
  add(
    'src/pages/ViewerPage.tsx',
    `import { startQuery } from '../graphql';
import { viewer } from '../queries';
import { ViewerCard } from '../viewer/ViewerCard';
import { ViewerMail } from '../viewer/ViewerMail';
import { ViewerName } from '../viewer/ViewerName';

export function ViewerPage() {
  const user = startQuery(viewer);
  return <header><ViewerCard user={user} /><ViewerName /><ViewerMail /></header>;
}
`,
  );
  add(
    'src/viewer/ViewerCard.tsx',
    `import type { User } from '../graphql';
import { Avatar } from '../users/avatar/Avatar';

export function ViewerCard({ user }: { user: User }) {
  return <div><Avatar user={user} />{user.handle}</div>;
}
`,
  );
  add(
    'src/viewer/ViewerName.tsx',
    `import { useViewer } from '../hooks/useViewer';\n\nexport function ViewerName() {\n  return <b>{useViewer().name}</b>;\n}\n`,
  );
  add(
    'src/viewer/ViewerMail.tsx',
    `import { useViewer } from '../hooks/useViewer';\n\nexport function ViewerMail() {\n  return <i>{useViewer().email}</i>;\n}\n`,
  );
  add(
    'src/viewer/ContextReader.tsx',
    `import { useContext } from 'react';\nimport { ViewerContext } from '../context';\n\nexport function ContextReader() {\n  return <em>{useContext(ViewerContext)?.handle}</em>;\n}\n`,
  );
  add(
    'src/pages/DetailPage.tsx',
    `import { startQuery } from '../graphql';
import { todoById } from '../queries';
import { TodoRow } from '../todos/TodoRow';

export function DetailPage({ id }: { id: string }) {
  const todo = startQuery(todoById, id);
  if (!todo) return null;
  return <article><TodoRow todo={todo} />{todo.note}</article>;
}
`,
  );
  add(
    'src/pages/FeedPage.tsx',
    `import { startPages } from '../graphql';
import { TodoRow } from '../todos/TodoRow';

export function FeedPage() {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return <ol>{feed.pages.flatMap((page) => page.edges).map((edge) => <TodoRow key={edge.cursor} todo={edge.node} />)}</ol>;
}
`,
  );
  add(
    'src/pages/Latest.tsx',
    `import { startSubscription } from '../graphql';
import { TodoRow } from '../todos/TodoRow';

export function Latest() {
  const subscription = startSubscription();
  const latest = subscription.todoAdded();
  if (!latest) return <p>none</p>;
  return <p><TodoRow todo={latest} /></p>;
}
`,
  );
  add(
    'src/actions/AddTodo.tsx',
    `import { startMutation } from '../graphql';

export function AddTodo() {
  const mutation = startMutation();
  return <button onClick={async () => { const todo = await mutation.addTodo({ text: 'new' }); console.log(todo.text, todo.author.name); }}>Add</button>;
}
`,
  );
  add(
    'src/pages/SearchPage.tsx',
    `import { startQuery } from '../graphql';
import { AuthorBadge } from '../users/AuthorBadge';

export function SearchPage({ text, wide = false }: { text: string; wide?: boolean }) {
  const query = startQuery();
  const results = query.search({ text });
  return (
    <ul>
      {results.map((result) => result.__typename === 'Todo'
        ? <li key={result.id}>{result.text}{wide && result.note}</li>
        : <li key={result.id}><AuthorBadge user={result} /></li>)}
    </ul>
  );
}
`,
  );
  for (let n = 0; n < widgets; n++) {
    add(
      `src/widgets/${groupOf(n)}/W${n}.tsx`,
      `import type { Todo } from '../../graphql';

export function W${n}({ todo }: { todo: Todo }) {
  return <span>{${FIELDS[n % FIELDS.length]}}</span>;
}
`,
    );
  }
  for (let k = 0; k < lists; k++) {
    const per = Math.max(1, Math.floor(widgets / Math.max(1, lists)));
    const mine = Array.from({ length: per }, (_, i) => k * per + i).filter((n) => n < widgets);
    add(
      `src/lists/List${k}.tsx`,
      `import { startQuery } from '../graphql';
${mine.map((n) => `import { W${n} } from '../widgets/${groupOf(n)}/W${n}';`).join('\n')}

export function List${k}() {
  const todos = startQuery().todos({ limit: ${k + 1}, offset: ${k} });
  return <ul>{todos.map((todo) => <li key={todo.id}>${mine.map((n) => `<W${n} todo={todo} />`).join('')}</li>)}</ul>;
}
`,
    );
  }
  for (const [file, text] of Object.entries(files)) write(root, file, text);
}
