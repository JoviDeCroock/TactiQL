/**
 * Test modules never widen a document: what the app fetches is what the app reads. A
 * test's reads of an operation an app module contributes to are checked against what
 * the app selects (TACTIQL1320 for one the app does not fetch) and add nothing; an
 * operation only tests start compiles as before and is marked `test`, outside the
 * persisted manifest. `tests: []` turns the rule off.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { isTestModule, TEST_GLOBS } from '../src/project/config.ts';
import {
  Compiler,
  hoverAt,
  lensesIn,
  readsAt,
  registry,
  resolveConfig,
  why,
  whyFile,
  writeSchemaModule,
  type BackendName,
  type TactiqlConfig,
} from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures', 'app');
/** Inside the package, so that the generated module resolves `@tactiql/runtime` and reads are typed. */
const scratch = join(here, '.scratch');

it("the default tests: test and spec files, __tests__ and __mocks__ anywhere, the project's test, tests and e2e folders, stories", () => {
  const config = { root: '/p', tests: [...TEST_GLOBS] };
  const tests = [
    'src/Todo.test.tsx',
    'src/a/b.spec.ts',
    'src/__tests__/x.ts',
    'src/__mocks__/api.ts',
    'test/setup.ts',
    'tests/x.tsx',
    'e2e/next.test.ts',
    'e2e/fixtures/page.tsx',
    'src/Todo.stories.tsx',
  ];
  // A folder of the app that is named like one is the app's: a Next.js route `src/app/e2e/`, `src/test/` pages.
  const app = ['src/Todo.tsx', 'src/app/e2e/page.tsx', 'src/app/test/page.tsx', 'src/tests.ts', 'src/latest.ts'];
  expect(tests.filter((file) => !isTestModule(config, `/p/${file}`))).toEqual([]);
  expect(app.filter((file) => isTestModule(config, `/p/${file}`))).toEqual([]);
  expect(isTestModule({ root: '/p', tests: [] }, '/p/src/Todo.test.tsx')).toBe(false);
});

const APP: Record<string, string> = {
  'queries.ts': `import { defineQuery } from './graphql';
export const todo = defineQuery((query, id: string) => query.todo({ id }));
export const list = defineQuery((query) => query.todos({ limit: 10 }));
`,
  'TodoPage.tsx': `import { startQuery } from './graphql';
import { todo } from './queries';
export function TodoPage({ id }: { id: string }) {
  const data = startQuery(todo, id);
  if (!data) return null;
  return <h1>{data.text}{data.author?.name}</h1>;
}
`,
  'List.tsx': `import { startQuery, type Todo } from './graphql';
import { list } from './queries';
export function Row({ todo }: { todo: Todo }) {
  return <li>{todo.text}</li>;
}
export function List() {
  const todos = startQuery(list, undefined);
  return <ul>{todos.map((todo) => <Row key={todo.id} todo={todo} />)}</ul>;
}
`,
};

/** A test reading only what the app reads, through a helper and a callback. */
const SAME = `import { connect } from './graphql';
import { todo, list } from './queries';
const api = connect({ url: '/graphql' });
const title = (t: { text: string }) => t.text;
export async function run() {
  const one = await api.fetch(todo, '1');
  const all = await api.fetch(list);
  return [title(one!), one?.author?.name, all.map((t) => t.text)];
}
`;

/** A test reading what the app does not: done (directly), tags (through a helper), comments (in a fragment component). */
const MORE = `import { connect, type Todo } from './graphql';
import { todo, list } from './queries';
const api = connect({ url: '/graphql' });
const tagsOf = (t: Todo) => t.tags;
function Done({ todo }: { todo: Todo }) {
  return <b>{todo.comments({ first: 1 }).length}</b>;
}
export async function run() {
  const one = await api.fetch(todo, '1');
  const all = await api.fetch(list);
  return [one?.done, tagsOf(one!), all.map((t) => <Done todo={t} />)];
}
`;

/** A test whose fragment component renders one of another test module: a fragment of a test module in a test module's. */
const NESTED = `import { connect, type Todo } from './graphql';
import { todo, list } from './queries';
import { Tags } from './__tests__/Tags';
const api = connect({ url: '/graphql' });
function Done({ todo }: { todo: Todo }) {
  return <b>{todo.done}<Tags todo={todo} /></b>;
}
export async function run() {
  const one = await api.fetch(todo, '1');
  const all = await api.fetch(list);
  return [one?.author?.name, one?.done, all.map((t) => <Done todo={t} />)];
}
`;
const TAGS = `import type { Todo } from '../graphql';
export function Tags({ todo }: { todo: Todo }) {
  return <i>{todo.text}{todo.tags.length}</i>;
}
`;

/** A test whose own query nothing in the app starts. */
const OWN = `import { connect } from './graphql';
const api = connect({ url: '/graphql' });
export async function run() {
  return api.query((query) => query.todo({ id: '1' })?.note({ locale: 'en' }));
}
`;

/** TACTIQL1320's recipes, as an agent applies them: `before` and `after` where they stand in a test and in the app. */
const recipe = (id: string) => registry.TACTIQL1320!.recipes.find((each) => each.id === id)!;
const RECIPE_APP = (body: string) => `import { startQuery, defineQuery } from './graphql';
export const todoById = defineQuery((query, id: string) => query.todo({ id }));
export function TodoPage({ id }: { id: string }) {
  const todo = startQuery(todoById, id);
  if (!todo) return null;
  ${body}
}
`;
const RECIPE_TEST = (body: string) => `import { expect, it } from 'vitest';
import { connect } from './graphql';
import { todoById } from './TodoPage';
const api = connect({ url: '/graphql' });
it('reads the todo', async () => {
  ${body.replace(/\n/g, '\n  ')}
});
`;

/** Components with a field argument: the app shows author `one` at one size, and the author of `both` at two. */
const SIZES = {
  'Avatar.tsx': `import type { Todo, User } from './graphql';
export function Note({ todo, locale }: { todo: Todo; locale: string }) {
  return <i>{todo.note({ locale })}</i>;
}
export function Avatar({ user, size }: { user: User; size: number }) {
  return <img src={user.avatar({ size }) ?? ''} />;
}
export function Card({ user, size }: { user: User; size: number }) {
  return <Avatar user={user} size={size} />;
}
`,
  'Page.tsx': `import { startQuery, defineQuery } from './graphql';
import { Card, Note } from './Avatar';
export const noted = defineQuery((query) => query.todo({ id: '3' }));
export function Noted() {
  const todo = startQuery(noted);
  return todo ? <Note todo={todo} locale="$en" /> : null;
}
export const one = defineQuery((query) => query.todo({ id: '1' }));
export const both = defineQuery((query) => query.todo({ id: '2' }));
export function One() {
  const todo = startQuery(one);
  return todo?.author ? <Card user={todo.author} size={24} /> : null;
}
export function Both() {
  const todo = startQuery(both);
  return todo?.author ? <p><Card user={todo.author} size={24} /><Card user={todo.author} size={48} /></p> : null;
}
`,
  'Page.test.tsx': `import { startQuery, type User } from './graphql';
import { Avatar, Card, Note } from './Avatar';
import { both, noted, one } from './Page';
export const Text = () => <Note todo={startQuery(noted)!} locale="$nl" />;
const Own = ({ user, size }: { user: User; size: number }) => <i>{user.avatar({ size })}</i>;
export const Same = () => <Card user={startQuery(one)!.author!} size={24} />;
export const Unknown = ({ size }: { size: number }) => <Card user={startQuery(one)!.author!} size={size} />;
export const Other = () => <Card user={startQuery(one)!.author!} size={48} />;
export const Inner = () => <Avatar user={startQuery(one)!.author!} size={49} />;
export const Read = () => <Own user={startQuery(one)!.author!} size={50} />;
export const Second = () => <Card user={startQuery(both)!.author!} size={48} />;
export function Two() {
  const user = startQuery(both)!.author!;
  return <p><Card user={user} size={24} /><Card user={user} size={48} /></p>;
}
export function Three() {
  const user = startQuery(both)!.author!;
  return <p><Card user={user} size={24} /><Card user={user} size={51} /></p>;
}
`,
};

describe.each<BackendName>(['typescript', 'tsrs'])('test modules on %s', (backend) => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  const create = async (files: Record<string, string>, config: Partial<TactiqlConfig> = {}) => {
    mkdirSync(scratch, { recursive: true });
    const root = realpathSync(mkdtempSync(join(scratch, 'tests-')));
    roots.push(root);
    copyFileSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
    copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
    mkdirSync(join(root, 'src'));
    for (const name of ['jsx.d.ts', 'modules.d.ts']) copyFileSync(join(fixture, 'src', name), join(root, 'src', name));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, 'src', name)), { recursive: true });
      writeFileSync(join(root, 'src', name), text);
    }
    // The fixture's own src/graphql.ts is generated and not committed: write the project's.
    const resolved = resolveConfig({ root, schema: 'schema.graphql', backend, ...config });
    writeSchemaModule(resolved);
    return { root, compiler: await Compiler.create(resolved) };
  };

  /** The app without a test module, whose manifest the tests below compare theirs with: compiled once. */
  let appOnly: Promise<ReturnType<Compiler['check']>> | undefined;
  const appCheck = () =>
    (appOnly ??= create(APP).then(({ compiler }) => {
      try {
        return compiler.check();
      } finally {
        compiler.close();
      }
    }));

  const byName = (result: ReturnType<Compiler['check']>) =>
    Object.fromEntries(result.operations.map((operation) => [operation.name, operation]));
  const errors = (result: ReturnType<Compiler['check']>, code = 'TACTIQL1320') =>
    result.diagnostics.filter((diagnostic) => diagnostic.code === code);
  /** `why` at the first occurrence of a text in a module: each operation's test note. */
  const whyAt = (compiler: Compiler, file: string, text: string) => {
    const source = readFileSync(file, 'utf8');
    const at = source.indexOf(text);
    const before = source.slice(0, at).split('\n');
    const result = why(compiler, file, before.length, before.at(-1)!.length + text.length);
    return result?.operations.map((inclusion) => ({ operation: inclusion.operation.name, test: inclusion.test }));
  };

  it('a test reading what the app reads changes nothing', async () => {
    const before = await appCheck();
    const both = await create({ ...APP, 'page.test.tsx': SAME });
    try {
      const after = both.compiler.check();
      expect(after.diagnostics.map((diagnostic) => diagnostic.message)).toEqual(
        before.diagnostics.map((diagnostic) => diagnostic.message),
      );
      expect(after.manifest).toEqual(before.manifest);
      // why: a test's read, which the app fetches.
      expect(whyAt(both.compiler, join(both.root, 'src', 'page.test.tsx'), 'author?.name')).toEqual([
        { operation: 'queries_todoQuery', test: { fetched: true } },
      ]);
      const todo = after.operations.find((operation) => operation.name === 'queries_todoQuery')!;
      expect(todo.leftOut).toEqual([{ name: 'page_run_todo', file: join(both.root, 'src', 'page.test.tsx') }]);
    } finally {
      both.compiler.close();
    }
  });

  it('a test reading what the app does not is TACTIQL1320 at the read, and the document does not gain it', async () => {
    const before = await appCheck();
    const { root, compiler } = await create({ ...APP, 'page.test.tsx': MORE });
    try {
      const result = compiler.check();
      expect(result.manifest).toEqual(before.manifest);
      const documents = Object.values(byName(result))
        .map((operation) => operation.document)
        .join('\n');
      expect(documents).not.toMatch(/\b(done|tags|comments)\b/);

      const found = errors(result);
      const text = readFileSync(join(root, 'src', 'page.test.tsx'), 'utf8');
      const at = (diagnostic: (typeof found)[number]) => text.slice(diagnostic.start, diagnostic.end);
      expect(found.map((diagnostic) => diagnostic.file)).toEqual(found.map(() => join(root, 'src', 'page.test.tsx')));
      const messages = found.map((diagnostic) => `${at(diagnostic)}: ${diagnostic.message}`).join('\n');
      for (const field of ['done', 'tags', 'comments'])
        expect(messages).toMatch(new RegExp(`\\b${field}\\b[^\\n]*which the app does not fetch`));
      expect(messages).toMatch(/a test cannot add to what the app fetches/);
      expect(messages).toMatch(/queries_todoQuery|todo/);
      for (const diagnostic of found) expect(diagnostic.help ?? '').toMatch(/startQuery|api\.query|query\(/);

      expect(whyAt(compiler, join(root, 'src', 'page.test.tsx'), 'one?.done')).toEqual([
        { operation: 'queries_todoQuery', test: { fetched: false } },
      ]);
      // The app's own reads are not a test's.
      expect(whyAt(compiler, join(root, 'src', 'TodoPage.tsx'), 'data.text')).toEqual([
        { operation: 'queries_todoQuery', test: undefined },
      ]);

      // The app's own modules have nothing to say about it.
      expect(errors(result).filter((diagnostic) => !diagnostic.file.endsWith('.test.tsx'))).toEqual([]);
    } finally {
      compiler.close();
    }
  });

  it('a test that renders a component of the app with arguments the app does not fetch there is TACTIQL1320', async () => {
    const { root, compiler } = await create(SIZES);
    try {
      const result = compiler.check();
      const text = readFileSync(join(root, 'src', 'Page.test.tsx'), 'utf8');
      const found = result.diagnostics.map(
        (each) => `${text.slice(each.start, each.end)}: ${each.code} ${each.message.split(': a test cannot')[0]}`,
      );
      const gets = 'where it gets what the app fetches for its own components, User.avatar(size: 24)';
      const renders = (component: string, query: string, size: number) =>
        `TACTIQL1320 ${component}, which this test renders with the data of Page_${query}Query, reads User.avatar(size: ${size}), ${gets}`;
      expect(found).toEqual([
        // A string with a "$" in it is no variable.
        'startQuery(noted)!: TACTIQL1320 Note, which this test renders with the data of Page_notedQuery, reads Todo.note(locale: "$nl"), ' +
          'where it gets what the app fetches for its own components, Todo.note(locale: "$en")',
        `user.avatar: TACTIQL1320 user.avatar reads User.avatar(size: 50) from Page_oneQuery, ${gets}`,
        `startQuery(one)!.author!: ${renders('Card', 'one', 48)}`,
        `startQuery(one)!.author!: ${renders('Avatar', 'one', 49)}`,
        `startQuery(both)!.author!: ${renders('Card', 'both', 48)}`,
        `user: ${renders('Card', 'both', 51)}`,
      ]);
    } finally {
      compiler.close();
    }
  });

  // One backend: what is tested is how a compiler holding a whole check answers, over analyses the tests above compare
  // on both.
  if (backend === 'typescript') {
    it('a compiler holding a whole check says why, hovers and finds reads in test modules as a fresh one does', async () => {
      const files = { ...APP, 'page.test.tsx': NESTED, '__tests__/Tags.tsx': TAGS };
      const { root, compiler: held } = await create(files);
      const fresh = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
      try {
        held.check();
        const reads = (compiler: Compiler) =>
          Object.keys(files).flatMap((name) =>
            (whyFile(compiler, join(root, 'src', name)) ?? []).flatMap((result) =>
              result.read
                ? [{ name, file: join(root, 'src', name), start: result.read.start, why: JSON.stringify(result) }]
                : [],
            ),
          );
        // Why, the hover of every read and each module's lenses first: the fresh compiler's walk the held one's check
        // replaces. Then readsAt, which checks the whole project. (`tactiql at` is these.)
        const answers = (compiler: Compiler) => {
          const each = reads(compiler).map(
            (read) => `${read.name} ${read.why} ${JSON.stringify(hoverAt(compiler, read.file, read.start))}`,
          );
          const lenses = Object.keys(files).map((name) =>
            JSON.stringify(lensesIn(compiler, join(root, 'src', name), { operations: true })),
          );
          return [
            ...each,
            ...lenses,
            ...reads(compiler).map((read) => JSON.stringify(readsAt(compiler, read.file, read.start))),
          ];
        };
        const expected = answers(fresh);
        const text = expected.join('\n');
        for (const field of ['done', 'tags'])
          expect(text).toMatch(new RegExp(`"field":"${field}"[^\\n]*"fetched":false`));
        expect(text).toMatch(/__tests__\/Tags\.tsx {"file[^\n]*"test":{"fetched":true}/);
        expect(answers(held)).toEqual(expected);
      } finally {
        fresh.close();
        held.close();
      }
    });
  }

  it("TACTIQL1320's recipes, applied, leave nothing to report and fetch what the test reads", async () => {
    const query = recipe('query-in-test');
    const app = recipe('read-in-app');
    const before = await create({
      'TodoPage.tsx': RECIPE_APP(app.before),
      'TodoPage.test.ts': RECIPE_TEST(query.before),
    });
    const inTest = await create({
      'TodoPage.tsx': RECIPE_APP(app.before),
      'TodoPage.test.ts': RECIPE_TEST(query.after),
    });
    const inApp = await create({
      'TodoPage.tsx': RECIPE_APP(app.after),
      'TodoPage.test.ts': RECIPE_TEST(query.before),
    });
    try {
      const all = before.compiler.check();
      const reported = errors(all);
      expect(reported.map((diagnostic) => diagnostic.recipe)).toEqual(['query-in-test']);
      expect(reported[0]!.file).toBe(join(before.root, 'src', 'TodoPage.test.ts'));

      // The test's own query: nothing to report, its document has the field, and it is not in the manifest.
      const own = inTest.compiler.check();
      expect(own.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([]);
      const tests = own.operations.filter((operation) => operation.test);
      expect(tests.map((operation) => operation.document).join('\n')).toMatch(/\bdone\b/);
      expect(Object.keys(own.manifest)).toEqual(
        own.operations.filter((operation) => !operation.test).map((operation) => operation.id),
      );

      // Read in the app: the app's document has it, and the test reads it there.
      const shown = inApp.compiler.check();
      expect(shown.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([]);
      expect(shown.operations.find((operation) => operation.name === 'TodoPage_todoByIdQuery')?.document).toMatch(
        /\bdone\b/,
      );
    } finally {
      for (const each of [before, inTest, inApp]) each.compiler.close();
    }
  });

  it('an operation only tests start compiles, is marked test, and is not in the manifest', async () => {
    const { compiler } = await create({ ...APP, 'own.test.ts': OWN });
    try {
      const result = compiler.check();
      const own = result.operations.filter((operation) => operation.file.endsWith('own.test.ts'));
      expect(own).toHaveLength(1);
      expect(own[0]!.test).toBe(true);
      expect(own[0]!.document).toMatch(/note\(locale: "en"\)|note\(locale: \$/);
      expect(Object.keys(result.manifest)).not.toContain(own[0]!.id);
      expect(
        result.operations
          .filter((operation) => !operation.test)
          .map((operation) => operation.id)
          .sort(),
      ).toEqual(Object.keys(result.manifest).sort());
      expect(errors(result)).toEqual([]);
    } finally {
      compiler.close();
    }
  });

  it('tests: [] restores widening', async () => {
    const { compiler } = await create({ ...APP, 'page.test.tsx': MORE }, { tests: [] });
    try {
      const result = compiler.check();
      expect(errors(result)).toEqual([]);
      const documents = result.operations.map((operation) => operation.document).join('\n');
      expect(documents).toMatch(/\bdone\b/);
      expect(documents).toMatch(/\btags\b/);
      expect(result.operations.some((operation) => operation.test)).toBe(false);
    } finally {
      compiler.close();
    }
  });
});

// Every example's manifest without its test modules is checked on the compile snapshot.test.ts makes of it.
