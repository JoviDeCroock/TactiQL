/**
 * Writes the todos example scaled up: `--features` features of five modules each over a few
 * shared ones, about 16 functions a feature (with the default 60: 1,000 functions in 310
 * modules). Spreading is what an app has: pages start queries, and a layout provides the
 * viewer through a context; lists render items with a callback; items render shared leaf
 * components (an avatar every feature spreads), comments and their own parts; hooks own
 * queries their callers read from; a page also renders the next feature's item, so a
 * component is spread by more than one query. It compiles without diagnostics.
 *
 *   node packages/compiler/bench/scaled.ts <dir> [--features 60]
 *
 * Then: `node packages/compiler/bench/profile.ts <dir>`, or the CLI with
 * `--config <dir>/tactiql.config.json`.
 */
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const fixture = join(dirname(fileURLToPath(import.meta.url)), '..', 'test', 'fixtures', 'app');

/**
 * Writes the app into `root` (emptied first); returns the number of modules written. With
 * `leafSites`, a leaf component taking a value argument (`shared/Leaf.tsx`) is rendered by
 * that many features' items, each with one value (see `bench/leaf.ts`).
 */
export function writeScaledApp(root: string, features = 60, { leafSites = 0 }: { leafSites?: number } = {}): number {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  copyFileSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
  copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
  for (const name of ['react.d.ts', 'jsx.d.ts', 'runtime.d.ts'])
    copyFileSync(join(fixture, 'src', name), join(root, 'src', name));
  writeFileSync(join(root, 'tactiql.config.json'), JSON.stringify({ schema: 'schema.graphql' }, null, 2) + '\n');
  let modules = 0;
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, 'src', path)), { recursive: true });
    writeFileSync(join(root, 'src', path), text);
    modules++;
  };

  // Shared modules: leaf components every feature spreads, the viewer's context and hook.
  write(
    'shared/Avatar.tsx',
    `import type { User } from '../graphql';
export function Avatar({ user, size }: { user: User; size: number }) {
  return <img src={user.avatar({ size })} alt={user.name} />;
}
export function AvatarLarge({ user }: { user: User }) {
  return <figure><Avatar user={user} size={96} /><figcaption>{user.name}</figcaption></figure>;
}
`,
  );
  write(
    'shared/Comment.tsx',
    `import type { Comment } from '../graphql';
import { Avatar } from './Avatar';
export function CommentView({ comment }: { comment: Comment }) {
  return <p><Avatar user={comment.author} size={16} /> {comment.body}</p>;
}
`,
  );
  write(
    'shared/Badge.tsx',
    `import type { Todo } from '../graphql';
export function Badge({ todo }: { todo: Todo }) {
  return <span>{todo.done ? 'done' : 'open'} {todo.tags.length}</span>;
}
export function Tags({ todo }: { todo: Todo }) {
  return <ul>{todo.tags.map((tag) => <li key={tag}>{tag}</li>)}</ul>;
}
`,
  );
  write(
    'shared/viewer.ts',
    `import type { User } from '../graphql';
export const ViewerContext = createContext<User | null>(null);
`,
  );
  // The viewer is provided once, by the layout every page is rendered in, with a query of its own.
  write(
    'shared/Layout.tsx',
    `import { startQuery } from '../graphql';
import { ViewerContext } from './viewer';
export function Layout({ children }: { children?: unknown }) {
  const viewer = startQuery().viewer;
  return <ViewerContext value={viewer}><main>{children}</main></ViewerContext>;
}
`,
  );
  write(
    'shared/useViewer.ts',
    `import { startQuery } from '../graphql';
export function useViewer() {
  return startQuery().viewer;
}
`,
  );
  write(
    'shared/format.ts',
    `export const short = (text: string) => text.trim().slice(0, 80);
export const plural = (n: number, word: string) => \`\${n} \${word}\${n === 1 ? '' : 's'}\`;
export function clamp(n: number, low: number, high: number) {
  return Math.max(low, Math.min(high, n));
}
`,
  );

  if (leafSites) {
    write(
      'shared/Leaf.tsx',
      `import type { User } from '../graphql';
export function Leaf({ user, size }: { user: User; size: number }) {
  return <b title={user.avatar({ size })}>{user.name}</b>;
}
`,
    );
  }

  for (let i = 0; i < features; i++) {
    const next = (i + 1) % features;
    const leaf = i < leafSites;
    write(
      `f${i}/Item${i}.tsx`,
      `import type { Todo, User } from '../graphql';
import { Avatar } from '../shared/Avatar';${leaf ? `\nimport { Leaf } from '../shared/Leaf';` : ''}
import { Badge, Tags } from '../shared/Badge';
import { CommentView } from '../shared/Comment';
import { short } from '../shared/format';
import { ViewerContext } from '../shared/viewer';

function ItemAuthor${i}({ user }: { user: User }) {
  const viewer = useContext(ViewerContext);
  return <span><Avatar user={user} size={24} />${leaf ? ' <Leaf user={user} size={20} />' : ''} {user.name}{user.id === viewer?.id && ' (you)'}</span>;
}

function ItemMeta${i}({ todo }: { todo: Todo }) {
  return <small><Badge todo={todo} /> {todo.id}</small>;
}

function ItemComments${i}({ todo }: { todo: Todo }) {
  return <div>{todo.comments({ first: 3 }).map((comment) => <CommentView key={comment.id} comment={comment} />)}</div>;
}

function ItemNote${i}({ todo }: { todo: Todo }) {
  return <em>{todo.note({ locale: 'en' })}</em>;
}

export function ItemTitle${i}({ todo }: { todo: Todo }) {
  return <strong>{short(todo.text)}</strong>;
}

export function Item${i}({ todo, details, onSelect }: { todo: Todo; details: boolean; onSelect?: (todo: Todo) => void }) {
  return (
    <li onClick={() => onSelect?.(todo)}>
      <ItemTitle${i} todo={todo} />
      <ItemMeta${i} todo={todo} />
      {todo.author && <ItemAuthor${i} user={todo.author} />}
      {details && <ItemComments${i} todo={todo} />}
      {details && <ItemNote${i} todo={todo} />}
      {details && <Tags todo={todo} />}
    </li>
  );
}
`,
    );
    write(
      `f${i}/List${i}.tsx`,
      `import type { Todo } from '../graphql';
import { plural } from '../shared/format';
import { Item${i} } from './Item${i}';

function ListEmpty${i}() {
  return <p>Nothing here</p>;
}

function ListFooter${i}({ todos }: { todos: readonly Todo[] }) {
  return <footer>{plural(todos.filter((todo) => todo.done).length, 'done')}</footer>;
}

function ListHeader${i}({ todos }: { todos: readonly Todo[] }) {
  return <header>{todos.length ? todos[0]!.text : ''}</header>;
}

export function List${i}({ todos, details, onPick }: { todos: readonly Todo[]; details: boolean; onPick: (id: string) => void }) {
  if (!todos.length) return <ListEmpty${i} />;
  return (
    <section>
      <ListHeader${i} todos={todos} />
      <ul>{todos.map((todo) => <Item${i} key={todo.id} todo={todo} details={details} onSelect={(t) => onPick(t.id)} />)}</ul>
      <ListFooter${i} todos={todos} />
    </section>
  );
}
`,
    );
    write(
      `f${i}/use${i}.ts`,
      `import { startQuery } from '../graphql';
export function useTodo${i}(id: string) {
  return startQuery().todo({ id });
}
export function useOpen${i}(limit: number) {
  return startQuery().todos({ limit, status: 'OPEN' });
}
export function useBoard${i}() {
  return startQuery().board({ name: 'f${i}' });
}
`,
    );
    write(
      `f${i}/Page${i}.tsx`,
      `import { startMutation, startQuery } from '../graphql';
import { AvatarLarge } from '../shared/Avatar';
import { clamp } from '../shared/format';
import { useViewer } from '../shared/useViewer';
import { Item${next}, ItemTitle${next} } from '../f${next}/Item${next}';
import { List${i} } from './List${i}';
import { useBoard${i}, useOpen${i}, useTodo${i} } from './use${i}';

function PageHeader${i}() {
  const viewer = useViewer();
  return <header>{viewer && <AvatarLarge user={viewer} />}</header>;
}

function Pinned${i}({ id }: { id: string }) {
  const todo = useTodo${i}(id);
  return todo ? <aside><ItemTitle${next} todo={todo} /> {todo.done ? 'done' : ''}</aside> : null;
}

function Sidebar${i}() {
  const open = useOpen${i}(5);
  const board = useBoard${i}();
  return <nav>{board?.name} {open.map((todo) => <span key={todo.id}>{todo.text}</span>)}</nav>;
}

export function Page${i}(props: { limit: number; details: boolean; pinned: string }) {
  const limit = clamp(props.limit, 1, 50);
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ limit });
  const related = query.todo({ id: props.pinned });
  return (
    <>
      <PageHeader${i} />
      <List${i} todos={todos} details={props.details} onPick={(id) => console.log(id)} />
      <button onClick={() => void mutation.deleteTodo({ id: props.pinned })}>Delete</button>
      {related && <Item${next} todo={related} details={false} />}
      <Pinned${i} id={props.pinned} />
      <Sidebar${i} />
    </>
  );
}
`,
    );
    write(
      `f${i}/util${i}.ts`,
      `export const label${i} = (text: string) => \`f${i}: \${text}\`;
${Array.from(
  { length: 6 },
  (_, k) => `export function helper${i}_${k}(values: readonly number[]): number[] {
  return values.filter((value) => value % ${k + 2} === 0).map((value) => value * ${k + 1});
}`,
).join('\n')}
`,
    );
  }
  return modules;
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { features: { type: 'string', default: '60' } },
  });
  const root = resolve(positionals[0] ?? 'scaled-app');
  const modules = writeScaledApp(root, Number(values.features));
  console.log(`Wrote ${modules} modules to ${root}`);
}
