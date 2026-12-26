/**
 * One file named in two spellings: in another case on a file system that ignores case (an import `./list` of `List.ts`
 * resolves on macOS, and a bundler hands the module over in the import's spelling), or through a symlinked directory
 * (`/var` and `/private/var` on macOS). Whichever spelling an update gives, the compiler takes the file by the name the
 * program knows it by, so its overlay holds one text per file and never two spellings the checker refuses together. On a
 * file system that tells case apart, `src/list.ts` and `src/List.ts` stay two files. An update the checker refuses
 * leaves the compiler as it was: the next one goes through.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { BuildSession, Compiler, resolveConfig, type BackendName } from '../src/index.ts';
import { UNCOMPILED_ENTRIES } from '../src/project/compiled-entries.ts';
import { runtimeStub } from './projectRuntime.ts';

const fixture = join(import.meta.dirname, 'fixtures', 'app');

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A project with the fixture app's schema and tsconfig (which includes `src`), and the given files under its root. */
function project(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-spellings-')));
  roots.push(root);
  mkdirSync(join(root, 'src'));
  copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
  for (const name of ['schema.graphql', 'tsconfig.json']) copyFileSync(join(fixture, name), join(root, name));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}

const list = (field: string, name = 'List') =>
  `import { startQuery } from './graphql';\nexport function ${name}() {\n  return startQuery().todos({ limit: 3 }).map((todo) => todo.${field});\n}\n`;
// Outside the tsconfig's `include`: the program knows it by the spelling of the import that brought it in.
const helper = (field: string) =>
  `import { startQuery } from '../src/graphql';\nexport function Helper() {\n  return startQuery().todos({ limit: 2 }).map((todo) => todo.${field});\n}\n`;
const main = (spelling: string) =>
  `import { List } from './List';\nimport { Helper } from '../extra/${spelling}';\nexport const both = [List, Helper];\n`;

/** The fields `todos` selects in a document or a compiled module (whose document is a string literal, its line breaks escaped). */
const fieldsIn = (code: string | undefined) =>
  code
    ?.replace(/\\n/g, '\n')
    .match(/todos\(limit: \d\) \{([^}]*)\}/)?.[1]!
    .trim()
    .split(/\s+/);

/** What each operation of the project selects on `todos`, by name. */
const selected = (compiler: Compiler) =>
  Object.fromEntries(compiler.check().operations.map((operation) => [operation.name, fieldsIn(operation.document)]));

/** Whether the file system under `root` finds a name in any case. */
const ignoresCase = (root: string) => existsSync(join(root, 'SCHEMA.GRAPHQL'));

/** A tsconfig that includes `src`, with JSX and `~/` for `src/`. */
const aliased = JSON.stringify({
  compilerOptions: {
    strict: true,
    target: 'esnext',
    module: 'esnext',
    moduleResolution: 'bundler',
    jsx: 'preserve',
    noEmit: true,
    skipLibCheck: true,
    types: [],
    paths: { '~/*': ['./src/*'] },
  },
  include: ['src'],
});

// Both backends: whether a request is refused, and what an incremental compile reads, are the checker's answers.
describe.each<BackendName>(['typescript', 'tsrs'])('one file in two spellings, on %s', (backend) => {
  it(
    'takes an overlay in another case than the program knows the file by as that file, also after one in its own case',
    async (context) => {
      const root = project({ 'src/List.ts': list('text') });
      if (!ignoresCase(root)) return context.skip();
      const known = join(root, 'src', 'List.ts');
      const other = join(root, 'src', 'list.ts');
      const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
      try {
        compiler.check();
        compiler.update({ overlay: { [known]: list('done') } });
        expect(selected(compiler)).toEqual({ ListQuery: ['__typename', 'done', 'id'] });
        compiler.update({ overlay: { [other]: list('tags') } });
        // The edit is the program's file: what it makes fall is taken as for any edit of it.
        expect(compiler.lastEdit()?.changed).toEqual([known]);
        expect(compiler.lastEdit()?.everything).toBeUndefined();
        expect(compiler.lastEdit()?.falls).toContain(known);
        expect(selected(compiler)).toEqual({ ListQuery: ['__typename', 'id', 'tags'] });
        compiler.update({});
        // A watcher that reports the file in the import's spelling: the overlay is what is on disk again.
        compiler.update({ changed: [other] });
        expect(selected(compiler)).toEqual({ ListQuery: ['__typename', 'id', 'text'] });
      } finally {
        compiler.close();
      }
    },
    compileLimit(4),
  );

  it(
    'keeps a dev session going when an import of a module changes case, and a watcher reports the old spelling',
    async (context) => {
      const root = project({
        'src/List.ts': list('text'),
        'src/main.ts': main('helper'),
        'extra/Helper.ts': helper('text'),
      });
      if (!ignoresCase(root)) return context.skip();
      const session = new BuildSession({ config: { schema: 'schema.graphql', output: 'src/graphql.ts', backend } });
      await session.start(root, { serve: true, production: false });
      try {
        const compiler = session.compiler!;
        // The bundler hands the module over in the import's spelling, which is the program's.
        expect(compiler.sourceFiles()).toContain(join(root, 'extra', 'helper.ts'));
        expect(fieldsIn(session.transform(join(root, 'extra', 'helper.ts'), helper('done'))?.code)).toEqual([
          '__typename',
          'done',
          'id',
        ]);
        // The import is fixed: the program knows the module by the new spelling, and the bundler hands it over in it.
        writeFileSync(join(root, 'src', 'main.ts'), main('Helper'));
        session.changed([{ file: join(root, 'src', 'main.ts'), event: 'update' }]);
        expect(compiler.sourceFiles()).toContain(join(root, 'extra', 'Helper.ts'));
        expect(fieldsIn(session.transform(join(root, 'extra', 'Helper.ts'), helper('tags'))?.code)).toEqual([
          '__typename',
          'id',
          'tags',
        ]);
        // Saved, and reported in the spelling the watcher started with: what is on disk.
        writeFileSync(join(root, 'extra', 'Helper.ts'), helper('done'));
        session.changed([{ file: join(root, 'extra', 'helper.ts'), event: 'update' }]);
        expect(Object.values(selected(compiler)).sort()).toEqual([
          ['__typename', 'done', 'id'],
          ['__typename', 'id', 'text'],
        ]);
        compiler.update({});
      } finally {
        session.close();
      }
    },
    compileLimit(6),
  );

  it(
    'takes an overlay through a symlinked directory, or past it, as the file the program knows by the root it was given',
    async () => {
      const real = project({ 'src/List.ts': list('text') });
      const linked = `${real}-linked`;
      symlinkSync(real, linked, 'dir');
      roots.push(linked);
      const known = join(linked, 'src', 'List.ts');
      const compiler = await Compiler.create(resolveConfig({ root: linked, schema: 'schema.graphql', backend }));
      try {
        expect(compiler.sourceFiles()).toContain(known);
        compiler.check();
        compiler.update({ overlay: { [join(real, 'src', 'List.ts')]: list('done') } });
        expect(compiler.lastEdit()?.changed).toEqual([known]);
        expect(compiler.lastEdit()?.everything).toBeUndefined();
        expect(compiler.lastEdit()?.falls).toContain(known);
        expect(selected(compiler)).toEqual({ ListQuery: ['__typename', 'done', 'id'] });
        compiler.update({ overlay: { [known]: list('tags') } });
        expect(selected(compiler)).toEqual({ ListQuery: ['__typename', 'id', 'tags'] });
        writeFileSync(join(real, 'src', 'List.ts'), list('id'));
        compiler.update({ changed: [join(real, 'src', 'List.ts')] });
        expect(selected(compiler)).toEqual({ ListQuery: ['__typename', 'id'] });
      } finally {
        compiler.close();
      }
    },
    compileLimit(4),
  );

  it(
    'compiles a module a bundler hands over by its real path, the program knowing it through a symlinked folder, and names it so when its output changes',
    async () => {
      // The tsconfig's `include` walks into src/shared; a bundler resolves the import to vendor/shared, as Vite, Rolldown,
      // esbuild, webpack and Rspack do by default.
      const parent = `import type { User } from '~/graphql';\nimport { Avatar } from '~/Avatar';\nexport function Parent({ user }: { user: User }) {\n  return <div><Avatar user={user} size={48} /><Avatar user={user} size={96} /></div>;\n}\n`;
      const avatar = (size: string) =>
        `import type { User } from '~/graphql';\nexport function Avatar({ user, size }: { user: User; size: number }) {\n  return <img src={user.avatar({ size: ${size} }) ?? ''} />;\n}\n`;
      const root = project({
        'tsconfig.json': aliased,
        'src/App.tsx': `import { startQuery } from '~/graphql';\nimport { Parent } from '~/shared/Parent';\nexport function App() {\n  const viewer = startQuery().viewer;\n  return viewer ? <Parent user={viewer} /> : null;\n}\n`,
        'vendor/shared/Parent.tsx': parent,
        'src/Avatar.tsx': avatar('size'),
      });
      symlinkSync(join('..', 'vendor', 'shared'), join(root, 'src', 'shared'), 'dir');
      const real = join(root, 'vendor', 'shared', 'Parent.tsx');
      const session = new BuildSession({ config: { schema: 'schema.graphql', output: 'src/graphql.ts', backend } });
      await session.start(root, { serve: true, production: false });
      try {
        expect(session.compiler!.sourceFiles()).toContain(join(root, 'src', 'shared', 'Parent.tsx'));
        // The second avatar asks for another size than the first: the parent passes it the key the app's query selects it under.
        const passed = () =>
          /\$tactiql=\{\{"avatar_\w+":"(avatar_\w+)"\}\}/.exec(session.transform(real, parent)?.code ?? '')?.[1];
        const app = join(root, 'src', 'App.tsx');
        const selected = () =>
          session.transform(app, readFileSync(app, 'utf8'))!.operations[0]!.document.match(/avatar_\w+(?=: avatar)/g);
        const before = passed();
        expect(selected()).toContain(before);
        session.transform(join(root, 'src', 'Avatar.tsx'), avatar('size'));
        // The child asks for other sizes: the key the parent passes changes, and the session says so by the bundler's name.
        writeFileSync(join(root, 'src', 'Avatar.tsx'), avatar('size + 1'));
        expect(session.changed([{ file: join(root, 'src', 'Avatar.tsx'), event: 'update' }])).toContain(real);
        const after = passed();
        expect(after).not.toBe(before);
        expect(selected()).toContain(after);
      } finally {
        session.close();
      }
    },
    compileLimit(6),
  );

  it(
    'keeps two files whose names differ only in case apart, on a file system that tells case apart',
    async (context) => {
      const root = project({ 'src/List.ts': list('text') });
      if (ignoresCase(root)) return context.skip();
      const upper = join(root, 'src', 'List.ts');
      const lower = join(root, 'src', 'list.ts');
      writeFileSync(lower, list('text', 'Lower'));
      const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
      try {
        compiler.check();
        compiler.update({ overlay: { [lower]: list('tags', 'Lower') } });
        // Taken by its own name, not as the other file.
        expect(compiler.lastEdit()?.changed).toEqual([lower]);
        // The checker decides case for itself, from the system it runs on: on macOS it folds case on a volume that tells
        // case apart too, and has one of the two files. Where it has both, each keeps its own text.
        if (!compiler.sourceFiles().includes(lower)) return;
        compiler.update({ overlay: { [upper]: list('done'), [lower]: list('tags', 'Lower') } });
        expect(Object.values(selected(compiler)).sort()).toEqual([
          ['__typename', 'done', 'id'],
          ['__typename', 'id', 'tags'],
        ]);
      } finally {
        compiler.close();
      }
    },
    compileLimit(4),
  );

  // The two stages an update can fail at: typescript refuses an empty path in snapshot.update, tsrs takes it and has no
  // project after; a directory is taken by both, and bind finds no generated schema module.
  it.each([
    ['an empty path', () => ''],
    [
      'a directory, which the checker takes and then has no generated schema module',
      (root: string) => join(root, 'src'),
    ],
  ])(
    'leaves the compiler as it was when an update fails on %s, so the next update goes through',
    async (_name, key) => {
      const root = project({ 'src/List.ts': list('text') });
      const known = join(root, 'src', 'List.ts');
      const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
      try {
        compiler.update({ overlay: { [known]: list('done') } });
        expect(selected(compiler)).toEqual({ ListQuery: ['__typename', 'done', 'id'] });
        expect(() => compiler.update({ overlay: { [key(root)]: 'export {};\n' } })).toThrow();
        compiler.update({});
        expect(selected(compiler)).toEqual({ ListQuery: ['__typename', 'done', 'id'] });
        compiler.update({ overlay: { [known]: list('tags') } });
        expect(selected(compiler)).toEqual({ ListQuery: ['__typename', 'id', 'tags'] });
      } finally {
        compiler.close();
      }
    },
    compileLimit(4),
  );
});

// Both backends: which files the program holds, and where its imports resolve, are the checker's answers.
describe.each<BackendName>(['typescript', 'tsrs'])('a file the program and a bundler name apart, on %s', (backend) => {
  const avatar = (name: string, size: number) =>
    `import type { User } from '~/graphql';\nexport function ${name}({ user }: { user: User }) {\n  return <img src={user.avatar({ size: ${size} }) ?? ''} />;\n}\n`;
  let root: string;
  let session: BuildSession;
  beforeAll(async () => {
    root = project({
      'tsconfig.json': aliased,
      'src/App.tsx':
        `import { startQuery } from '~/graphql';\nimport { Row as A } from '~/a/Row';\nimport { Row as B } from '~/b/Row';\nimport { Item } from '~/leaves/Item';\n` +
        `export function App() {\n  const viewer = startQuery().viewer;\n  return viewer ? <div><A user={viewer} /><B user={viewer} /><Item user={viewer} /></div> : null;\n}\n`,
      // Linked into src twice, as src/a and src/b.
      'vendor/twice/Row.tsx': avatar('Row', 48),
      // Linked as src/leaves. Its sibling is one file from either side; `../format` is src/format.ts to the program and
      // vendor/format.ts to a bundler, which takes the module by its real path.
      'vendor/leaves/Item.tsx':
        `import type { User } from '~/graphql';\nimport { label } from './Label';\nimport { format } from '../format';\n` +
        `export function Item({ user }: { user: User }) {\n  return <p>{label}{format(user)}</p>;\n}\n`,
      'vendor/leaves/Label.ts': `export const label = 'User: ';\n`,
      'src/format.ts': `import type { User } from '~/graphql';\nexport const format = (user: User) => user.name;\n`,
      'vendor/format.ts': `import type { User } from '~/graphql';\nexport const format = (user: User) => user.id;\n`,
      // Outside the tsconfig's `include`, and nothing in it imports them.
      'extra/Outside.tsx': `import { startQuery } from '../src/graphql';\nexport const name = () => startQuery().viewer?.name;\n`,
    });
    for (const [link, target] of [
      ['a', 'twice'],
      ['b', 'twice'],
      ['leaves', 'leaves'],
    ])
      symlinkSync(join('..', 'vendor', target!), join(root, 'src', link!), 'dir');
    session = new BuildSession({ config: { schema: 'schema.graphql', output: 'src/graphql.ts', backend } });
    await session.start(root, { serve: false, production: true });
  }, compileLimit(6));
  afterAll(() => session?.close());

  const at = (code: string) => session.compiler!.check().diagnostics.filter((diagnostic) => diagnostic.code === code);

  it('reports a file the program holds under two names, at each, naming both and the file on disk (TACTIQL1262)', () => {
    const found = at('TACTIQL1262');
    expect(found.map((diagnostic) => diagnostic.file).sort()).toEqual([
      join(root, 'src', 'a', 'Row.tsx'),
      join(root, 'src', 'b', 'Row.tsx'),
    ]);
    for (const diagnostic of found) {
      expect(diagnostic.severity).toBe('error');
      for (const name of ['src/a/Row.tsx', 'src/b/Row.tsx', 'vendor/twice/Row.tsx'])
        expect(diagnostic.message).toContain(name);
    }
    // A bundler hands the module over by its real path: the build fails on it too.
    const handed = session.transform(join(root, 'vendor', 'twice', 'Row.tsx'), avatar('Row', 48));
    expect(handed?.errors.map((diagnostic) => diagnostic.code)).toContain('TACTIQL1262');
  });

  it('reports an import in a linked folder that the program and a bundler resolve to two files, at the import (TACTIQL1263)', () => {
    const found = at('TACTIQL1263');
    expect(found).toHaveLength(1);
    const item = join(root, 'src', 'leaves', 'Item.tsx');
    expect(found[0]).toMatchObject({ severity: 'error', file: item });
    expect(readFileSync(item, 'utf8').slice(found[0]!.start, found[0]!.end)).toBe("'../format'");
    for (const name of ['src/format.ts', 'vendor/format.ts']) expect(found[0]!.message).toContain(name);
  });

  // Outside the tsconfig's `include`, handed over as a bundler hands a test, a story or an entry. Only Outside.tsx is on
  // disk (the compiler asks the checker for it first, as for a file just created).
  it.each<[string, string, string, readonly string[]]>([
    [
      'type imports only',
      'extra/types.ts',
      "import type { User } from '../src/graphql';\nimport { type Todo } from '~/graphql';\nexport const both = (user: User, todo: Todo) => user.name + todo.text;\n",
      [],
    ],
    [
      'what runs as written (a setup file)',
      'extra/setup.tsx',
      "import { bindMockClient, mockLive, requestLog } from '@tactiql/runtime/testing';\nimport { Hydrate, Provider } from '@tactiql/runtime/react';\n" +
        "import { QueryError } from '@tactiql/runtime';\nimport { connect, errorsOf, isRefreshing } from '../src/graphql';\n" +
        'export const used = [bindMockClient, mockLive, requestLog, Hydrate, Provider, QueryError, errorsOf, isRefreshing];\n' +
        'export const preload = (client: never, definition: never) => connect(client).preload(definition);\n',
      [],
    ],
    [
      'imports written in comments',
      'extra/commented.ts',
      "// import { startQuery } from '../src/graphql';\n/* import { mock } from '@tactiql/runtime/testing'; */\nexport const none = 1;\n",
      [],
    ],
    [
      'imports written in a string and a template literal',
      'extra/written.tsx',
      'export const text = "import { startQuery } from \'../src/graphql\'";\n' +
        "export const shown = (n: number) => `${n} import { mock } from '@tactiql/runtime/testing' ${`${n}`} import { defineQuery } from '~/graphql'`;\n",
      [],
    ],
    [
      // Read as a template, the regular expression's backtick would hide the import.
      'an import after a template and a regular expression with a backtick',
      'extra/after.ts',
      "const a = `${1}`;\nconst tick = /`/;\nimport { startPages } from '../src/graphql';\nexport const all = [a, tick, startPages];\n",
      ['startPages'],
    ],
    ['startQuery from the generated module', 'extra/Outside.tsx', '', ['startQuery']],
    [
      'startQuery renamed, through an alias',
      'extra/query.tsx',
      "import { isStale, startQuery as start } from '~/graphql';\nexport const name = () => start().viewer?.name;\nexport { isStale };\n",
      ['startQuery'],
    ],
    [
      'two definitions',
      'extra/defined.ts',
      "import { defineQuery, startMutation } from '../src/graphql';\nexport const both = [defineQuery, startMutation];\n",
      ['defineQuery', 'startMutation'],
    ],
    [
      'connect with .query()',
      'extra/connected.ts',
      "import { connect } from '../src/graphql';\nexport const todos = (client: never) => connect(client).query((query) => query.todos({ limit: 2 }));\n",
      ['connect'],
    ],
    [
      'mock()',
      'extra/fixture.ts',
      "import { mock } from '@tactiql/runtime/testing';\nexport const user = mock({ id: '1', name: 'Ada' });\n",
      ['mock'],
    ],
    [
      'a namespace import',
      'extra/namespace.ts',
      "import * as tactiql from '@tactiql/runtime/react';\nexport const read = () => tactiql.startQuery();\n",
      ['tactiql'],
    ],
  ])(
    'fails the build at a name a module outside the program must be compiled to use (TACTIQL1265): %s',
    (_case, name, given, names) => {
      const file = join(root, name);
      const code = given || readFileSync(file, 'utf8');
      const result = session.transform(file, code);
      if (!names.length) return expect(result).toBeUndefined();
      expect(result!.code).toBeUndefined();
      expect(result!.errors.map((error) => [error.code, code.slice(error.start, error.end)])).toEqual(
        names.map((each) => ['TACTIQL1265', each]),
      );
      for (const error of result!.errors) {
        expect(error.file).toBe(file);
        for (const words of [name, 'tsconfig.json', '"include"']) expect(error.message).toContain(words);
      }
    },
  );
});

// The names TACTIQL1265 reports are the runtime's own: each entry point its "reached the runtime without being compiled"
// guards name, and no other.
it('reports outside the program the entry points the runtime guards, and the runtime guards those', () => {
  const runtime = join(import.meta.dirname, '..', '..', 'runtime', 'src');
  const guarded = new Set<string>();
  const fallback = /export function notCompiled\(entry = '([^']+)'\)/.exec(
    readFileSync(join(runtime, 'index.ts'), 'utf8'),
  )![1]!;
  for (const name of readdirSync(runtime).filter((each) => each.endsWith('.ts'))) {
    const text = readFileSync(join(runtime, name), 'utf8');
    for (const match of text.matchAll(/\bnotCompiled\((?:'([^']+)')?\)|\bguardUncompiled\([^,()]+,\s*'([^']+)'\)/g))
      guarded.add(match[1] ?? match[2] ?? fallback);
    // The one guard that names its entry by a variable is guardUncompiled's, whose callers name it and are counted above.
    expect(text.match(/\bnotCompiled\((?!'|\))(?!entry = )/g) ?? []).toEqual(
      name === 'client.ts' ? ['notCompiled('] : [],
    );
  }
  expect([...guarded].sort()).toEqual([...UNCOMPILED_ENTRIES].sort());
});
