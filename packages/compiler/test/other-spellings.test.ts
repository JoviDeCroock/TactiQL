/** Code written another way than the common one (`!` around a function, a block that ends in `return`, `- -size`) means what it means. */
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `type Query { todos(first: Int!, after: String): TodoPage! todo(id: ID!): Todo }
type TodoPage { items: [Todo!]! next: String }
type Todo { id: ID! text(size: Int): String! author: User groups: [Group!]! }
type User { id: ID! name: String! }
type Group { content: String! n: Int! }
type Mutation { touch(id: ID!): Todo! }`;

const SIGNALS = `export interface Signal<T> { value: T; peek(): T; subscribe(fn: (value: T) => void): () => void }
export declare function signal<T>(value: T): Signal<T>;`;

const grouped = (item: string) => `import { startMutation, startQuery } from './graphql';
export function Groups({ on }: { on: boolean }) {
  const todo = startQuery().todo({ id: '1' })!;
  const mutation = startMutation();
  const touch = () => mutation.touch({ id: todo.id }, { optimistic: { id: todo.id, groups: todo.groups.flatMap((g) => ${item}) } });
  return <p onClick={touch}>{todo.groups.map((g) => g.content + g.n).join()}</p>;
}
`;

const MODULES: Readonly<Record<string, string>> = {
  '../node_modules/@preact/signals-core/index.d.ts': SIGNALS,
  'Feed.tsx': `import { startPages, type Query } from './graphql';
export function Feed() {
  const feed = startPages(((query: Query, after: string | null = null) => query.todos({ first: 10, after }))!, (page) => page.next);
  return <p>{feed.pages.flatMap((page) => page.items).map((todo) => todo.text({})).join()}</p>;
}
`,
  // Functions in `!`, called in another module.
  'runs.ts': `import type { Todo } from './graphql';
export const run = ((todos: readonly Todo[], pick: (todo: Todo) => string) => todos.map((todo) => pick(todo)))!;
`,
  'Run.tsx': `import { startQuery, type Todo } from './graphql';
import { run } from './runs';
const textOf = ((todo: Todo) => todo.text({}))!;
export function Run() {
  return <p>{run([startQuery().todo({ id: '1' })!], textOf)}</p>;
}
`,
  'Handler.tsx': `import { startQuery } from './graphql';
const load = (() => startQuery().todo({ id: '1' })?.text({}))!;
export function Handler() {
  return <p onClick={() => load()}>load</p>;
}
`,
  'Guarded.tsx': `import { startQuery, type Todo } from './graphql';
function Part({ todo, on }: { todo: Todo; on: boolean }) {
  if (!on) {
    console.log('off');
    return null;
  }
  return <i>{todo.author?.name}</i>;
}
export function Guarded({ on }: { on: boolean }) {
  return <Part todo={startQuery().todo({ id: '1' })!} on={on} />;
}
`,
  'Minus.tsx': `import { signal } from '@preact/signals-core';
import { startQuery, type Todo } from './graphql';
const size = signal(5);
function Text({ todo }: { todo: Todo }) {
  return <i>{todo.text({ size: - -size.value })}</i>;
}
export function Minus() {
  return <Text todo={startQuery().todo({ id: '1' })!} />;
}
`,
  'KeptNull.tsx': grouped('(on ? { content: g.content, n: 1 } : null)'),
  'KeptAll.tsx': grouped('[{ content: g.content, n: 1 }]'),
  'details.tsx': `import type { Todo } from './graphql';
export default function Details({ todo }: { todo: Todo }) { return <i>{todo.author?.name}</i>; }
`,
  'Lazy.tsx': `import { lazy } from 'react';
import { startQuery } from './graphql';
const Quiet = lazy(() => {
  const options = { get label() { return 'details'; } };
  void options;
  return import('./details');
});
export function Lazy() { return <Quiet todo={startQuery().todo({ id: '1' })!} />; }
`,
  'unread.tsx': `import { lazy, type ComponentType } from 'react';
import type { Todo } from './graphql';
const path = './details';
export const FromVariable = lazy(() => import(path) as Promise<{ default: ComponentType<{ todo: Todo }> }>);
`,
  'Unread.page.tsx': `import { startQuery } from './graphql';
import { FromVariable } from './unread';
export function UnreadPage() { return <FromVariable todo={startQuery().todo({ id: '1' })!} />; }
`,
  'pushed.tsx': `import { startQuery, type Todo } from './graphql';
const renders: ((todo: Todo) => string)[] = [];
renders.push((todo) => todo.author?.name ?? 'nobody');
export function Pushed() {
  const todo = startQuery().todo({ id: '1' })!;
  return <p>{renders.map((render) => render(todo)).join()}</p>;
}
`,
};

describe.each<BackendName>(['typescript', 'tsrs'])('other spellings of the same code (%s)', (backend) => {
  it(
    'are read as the common ones',
    async () => {
      let minus = '';
      const { diagnostics, operations } = await checkProject(SDL, MODULES, backend, (compiler, result) => {
        void result;
        minus = compiler.transform(`${compiler.config.root}/src/Minus.tsx`)!.code!;
      });
      const said = (name: string) => diagnostics.filter((each) => each.file.endsWith(`/${name}`));
      const codesOf = (name: string) => said(name).map((each) => `${each.code}[${each.recipe}]`);
      const documentOf = (name: string) =>
        operations.find((each) => new RegExp(`^${name}(_|Query)`).test(each.name))?.document.replace(/\s+/g, ' ') ?? '';
      // A page function in `!`.
      expect(codesOf('Feed.tsx')).toEqual([]);
      expect(documentOf('Feed')).toMatch(/todos\(after: \$after, first: 10\) \{.*\btext\b/);
      expect([...codesOf('runs.ts'), ...codesOf('Run.tsx')]).toEqual([]);
      expect(documentOf('Run')).toMatch(/\btext\b/);
      // A function in `!` that calls a hook, called from a handler.
      expect(codesOf('Handler.tsx').map((each) => each.slice(0, 11))).toEqual(['TACTIQL1102']);
      // An exit that does something first holds the rest behind its test.
      expect(documentOf('Guarded')).toMatch(/author @include\(if: \$on\)/);
      // Two minuses are not a decrement.
      expect(minus).toMatch(/- -[^-]*\.value/);
      expect(minus).not.toMatch(/--[^-\s]*\.value/);
      // `flatMap` keeps a null.
      expect(codesOf('KeptNull.tsx')).toEqual(['TACTIQL1074[whole]']);
      expect(said('KeptNull.tsx')[0]!.message).toMatch(/^An item of "groups" .* cannot be nothing \("null"/);
      expect(codesOf('KeptAll.tsx')).toEqual([]);
      // A getter in a loader returns for itself.
      expect(codesOf('Lazy.tsx')).toEqual([]);
      expect(documentOf('Lazy')).toMatch(/author \{[^}]*name/);
      // What another module's loader loads is quoted from that module.
      expect(said('Unread.page.tsx').map((each) => each.message)).toEqual([
        expect.stringContaining('the path it loads, "path", is not written out'),
      ]);
      // The data is a parameter already.
      const pushed = said('pushed.tsx').find((each) => each.code === 'TACTIQL1001')!.message;
      expect(pushed).toContain('is a parameter of a function put in "renders"');
      expect(pushed).not.toContain('or from a parameter of the function it is used in');
    },
    compileLimit(5),
  );
});
