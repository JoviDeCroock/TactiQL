/**
 * What an edit makes fall (`Compiler.lastEdit`): besides the frames that read the edited file's text, every frame of a
 * module importing, at any depth and through re-exports, a file whose declarations changed. The checker hands a module
 * types made from files whose nodes it never resolves (a key union two imports away, a re-export retargeted): only the
 * declaration output of the edited file says so. Each case first shows the edit changes what the module compiles to,
 * then that its frames fall; a control edit that leaves the declarations as they are makes them stay.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const fixture = join(import.meta.dirname, 'fixtures', 'app');

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A project with the fixture app's schema and the given modules under `src/`. */
function project(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-digests-')));
  roots.push(root);
  mkdirSync(join(root, 'src'));
  copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
  for (const name of ['schema.graphql', 'tsconfig.json']) copyFileSync(join(fixture, name), join(root, name));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, 'src', name)), { recursive: true });
    writeFileSync(join(root, 'src', name), text);
  }
  return root;
}

/** Each operation's document, by name. */
const documents = (compiler: Compiler) =>
  Object.fromEntries(compiler.check().operations.map((operation) => [operation.name, operation.document]));

/**
 * After a warm check, overlays `file` with `from` replaced by `to`: what changed in the documents, and the effect.
 * The overlay is undone after.
 */
const editOn =
  (backend: BackendName) => async (files: Record<string, string>, file: string, from: string, to: string) => {
    const root = project(files);
    const compiler = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', backend, mutationResults: 'shared' }),
    );
    try {
      const before = documents(compiler);
      const path = join(root, 'src', file);
      const text = readFileSync(path, 'utf8');
      expect(text).toContain(from);
      compiler.update({ overlay: { [path]: text.replace(from, to) } });
      const effect = compiler.lastEdit()!;
      const after = documents(compiler);
      const changed = Object.keys(after)
        .filter((name) => after[name] !== before[name])
        .sort();
      return { root, effect, changed, falls: [...effect.falls].map((id) => id.replace(`${root}/`, '')).sort() };
    } finally {
      compiler.close();
    }
  };

describe.each<BackendName>(['typescript', 'tsrs'])('what an edit makes fall, on %s', (backend) => {
  const edit = editOn(backend);

  // QA16 finding 9, its type alias: Consumer.ts imports external.d.ts, which imports Keys.ts.
  const keys = {
    'Keys.ts':
      "export type TextKey = 'text';\nexport interface Selection {\n  key: 'text';\n}\nconst unused = 1;\nexport const size = unused + 1;\n",
    'external.d.ts':
      "import type { Todo } from './graphql';\nimport type { Selection, TextKey } from './Keys';\n\n" +
      "export declare function show(todo: Pick<Todo, TextKey>): string;\nexport declare function pick(todo: Pick<Todo, Selection['key']>): string;\n",
    'Consumer.ts':
      "import { startQuery } from './graphql';\nimport { pick, show } from './external';\n\n" +
      "export function AliasUse() {\n  return show(startQuery().todo({ id: '1' })!);\n}\n\nexport function InterfaceUse() {\n  return pick(startQuery().todo({ id: '2' })!);\n}\n",
  };

  it(
    "drops a module whose argument's type a declaration two imports away spells, when the declaration changes (QA16 #9, a type alias)",
    async () => {
      const { effect, changed, falls } = await edit(
        keys,
        'Keys.ts',
        "export type TextKey = 'text';",
        "export type TextKey = 'text' | 'done';",
      );
      expect(changed).toEqual(['Consumer_AliasUseQuery']);
      expect(effect.declarations.map((file) => file.split('/').pop())).toEqual(['Keys.ts']);
      expect(falls).toEqual(
        expect.arrayContaining(['src/Consumer.ts', 'link:src/Consumer.ts', 'output:src/Consumer.ts']),
      );
    },
    compileLimit(4),
  );

  it(
    'drops it when an interface the declaration names changes (QA16 #9, an interface)',
    async () => {
      const { changed, falls } = await edit(keys, 'Keys.ts', "  key: 'text';", "  key: 'text' | 'done';");
      expect(changed).toEqual(['Consumer_InterfaceUseQuery']);
      expect(falls).toEqual(
        expect.arrayContaining(['src/Consumer.ts', 'link:src/Consumer.ts', 'output:src/Consumer.ts']),
      );
    },
    compileLimit(4),
  );

  it(
    'keeps it when the edit leaves the declarations as they are',
    async () => {
      const { effect, changed, falls } = await edit(keys, 'Keys.ts', 'const unused = 1;', 'const unused = 2;');
      expect(changed).toEqual([]);
      expect(effect.declarations).toEqual([]);
      expect(falls.filter((id) => id.includes('Consumer'))).toEqual([]);
    },
    compileLimit(4),
  );

  // QA16 finding 10: App.tsx renders Row through a barrel that re-exports it; the barrel's path is retargeted.
  const row = (name: string, field: string) =>
    "import { fragment } from './graphql';\nimport type { Todo } from './graphql';\n\n" +
    `export function ${name}({ todo }: { todo: Todo }) {\n  return <p>{todo.${field}}</p>;\n}\n`;
  const barrel = {
    'Row.tsx': row('Row', 'text'),
    'AltRow.tsx': row('Row', 'tags.length'),
    'barrel.ts': "export { Row } from './Row';\n",
    'App.tsx':
      "import { startQuery } from './graphql';\nimport { Row } from './barrel';\n\n" +
      'export function App() {\n  return <div>{startQuery().todos({ limit: 3 }).map((todo) => <Row key={todo.id} todo={todo} />)}</div>;\n}\n',
  };

  it(
    "drops a module that imports a barrel whose re-export is retargeted, though its analysis never read the barrel's nodes (QA16 #10)",
    async () => {
      const { effect, changed, falls } = await edit(barrel, 'barrel.ts', "from './Row'", "from './AltRow'");
      expect(changed).toEqual(['AppQuery']);
      expect(effect.declarations.map((file) => file.split('/').pop())).toEqual(['barrel.ts']);
      expect(falls).toEqual(expect.arrayContaining(['src/App.tsx', 'link:src/App.tsx', 'output:src/App.tsx']));
    },
    compileLimit(4),
  );

  /** After a warm check, overlays `file` with `change` of its text: the effect, and the frames that fall. */
  const ending = async (file: string, change: (text: string) => string) => {
    const root = project(keys);
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
    try {
      compiler.check();
      const path = join(root, 'src', file);
      compiler.update({ overlay: { [path]: change(readFileSync(path, 'utf8')) } });
      const effect = compiler.lastEdit()!;
      return {
        effect,
        inert: effect.inert.map((each) => each.split('/').pop()),
        falls: [...effect.falls].map((id) => id.replace(`${root}/`, '')).sort(),
      };
    } finally {
      compiler.close();
    }
  };

  it(
    'keeps every reader of a declaration file whose change comes after its last token: no node of it changed',
    async () => {
      const { effect, inert, falls } = await ending(
        'external.d.ts',
        (text) => `${text}\n// a note\n/* and a block\n   comment */\n\n`,
      );
      expect(inert).toEqual(['external.d.ts']);
      expect(effect.declarations).toEqual([]);
      expect(falls).toEqual([]);
    },
    compileLimit(4),
  );

  it(
    "drops the module's own frames for a change after its last token, and no importer's",
    async () => {
      const { inert, falls } = await ending('Keys.ts', (text) => `${text}// at the end\n`);
      expect(inert).toEqual(['Keys.ts']);
      expect(falls.filter((id) => id.includes('Consumer'))).toEqual([]);
    },
    compileLimit(4),
  );

  it.each([
    ['a comment before the first declaration, which moves every token', (text: string) => `// first\n${text}`],
    ['a comment right after the last token', (text: string) => `${text.trimEnd()}// glued\n`],
    ['an unclosed comment at the end', (text: string) => `${text}\n/* open\n`],
    ['a declaration at the end', (text: string) => `${text}\nexport declare const more: number;\n`],
  ])(
    'drops the readers of a declaration file for %s',
    async (_, change) => {
      const { effect, inert, falls } = await ending('external.d.ts', change);
      expect(inert).toEqual([]);
      expect(effect.declarations.map((file) => file.split('/').pop())).toEqual(['external.d.ts']);
      expect(falls).toEqual(
        expect.arrayContaining(['src/Consumer.ts', 'link:src/Consumer.ts', 'output:src/Consumer.ts']),
      );
    },
    compileLimit(4),
  );

  it(
    'drops every frame for a file that is no file of the program',
    async () => {
      const root = project(keys);
      const compiler = await Compiler.create(
        resolveConfig({ root, schema: 'schema.graphql', backend, mutationResults: 'shared' }),
      );
      try {
        compiler.check();
        const tsconfig = join(root, 'tsconfig.json');
        compiler.update({ overlay: { [tsconfig]: readFileSync(tsconfig, 'utf8') } });
        const effect = compiler.lastEdit()!;
        expect(effect.everything).toBe(`${tsconfig} is no file of the program`);
        expect([...effect.falls]).toEqual(expect.arrayContaining([join(root, 'src', 'Consumer.ts')]));
      } finally {
        compiler.close();
      }
    },
    compileLimit(4),
  );
});

// A subscription's event carries what queries read on the types it moves (`sharedFields`, `readsOn`, `argumentsRead`):
// its link takes that from the rest of the project, not every file, so an edit that reads nothing new on those types
// leaves it standing. The frames and the reads by type are the compiler's own, not the checker's answers: one backend.
describe('what an edit makes fall of an event that carries what queries read', () => {
  const edit = editOn('typescript');
  const feed =
    "import { startSubscription } from './graphql';\n\nexport function Feed() {\n  return startSubscription().todoAdded({})?.id;\n}\n";
  const one = (read: string) =>
    "import { startQuery } from './graphql';\n\nconst label = 'todo';\n\n" +
    `export function One() {\n  return [label, startQuery().todo({ id: '1' })?.${read}];\n}\n`;
  const viewer =
    "import { startQuery } from './graphql';\n\nexport function Viewer() {\n  return startQuery().viewer?.name;\n}\n";
  const files = { 'Feed.ts': feed, 'One.ts': one('text'), 'Viewer.ts': viewer };
  const feedFrames = (falls: readonly string[]) => falls.filter((id) => id.includes('Feed'));

  it(
    'keeps the link when an edit changes no read',
    async () => {
      const { changed, falls } = await edit(files, 'One.ts', "const label = 'todo';", "const label = 'a todo';");
      expect(changed).toEqual([]);
      expect(falls).toEqual(['link:src/One.ts', 'output:src/One.ts', 'src/One.ts']);
    },
    compileLimit(4),
  );

  it(
    'drops the link when a query reads another field of the type the event carries',
    async () => {
      const { changed, falls } = await edit(files, 'One.ts', '?.text', '?.done');
      expect(changed).toEqual(['Feed_todoAddedSubscription', 'OneQuery']);
      expect(feedFrames(falls)).toEqual(['link:src/Feed.ts']);
    },
    compileLimit(4),
  );

  it(
    'drops the link when a query reads a field of that type with other arguments',
    async () => {
      const { falls } = await edit(
        { ...files, 'One.ts': one("note({ locale: 'en' })") },
        'One.ts',
        "locale: 'en'",
        "locale: 'fr'",
      );
      expect(feedFrames(falls)).toEqual(['link:src/Feed.ts']);
    },
    compileLimit(4),
  );

  it(
    'keeps the link when a query reads other fields of a type the event does not carry',
    async () => {
      const { changed, falls } = await edit(files, 'Viewer.ts', '?.name', '?.id');
      expect(changed).toEqual(['ViewerQuery']);
      expect(feedFrames(falls)).toEqual([]);
    },
    compileLimit(4),
  );

  it(
    'drops the link when a module that only imports the edited file reads another field (its declarations change)',
    async () => {
      const { changed, falls } = await edit(
        {
          'Feed.ts': feed,
          'Keys.ts': "export type TextKey = 'text';\n",
          'external.d.ts':
            "import type { Todo } from './graphql';\nimport type { TextKey } from './Keys';\n\nexport declare function show(todo: Pick<Todo, TextKey>): string;\n",
          'Consumer.ts':
            "import { startQuery } from './graphql';\nimport { show } from './external';\n\n" +
            "export function Consumer() {\n  return show(startQuery().todo({ id: '1' })!);\n}\n",
        },
        'Keys.ts',
        "'text'",
        "'text' | 'done'",
      );
      expect(changed).toEqual(['ConsumerQuery', 'Feed_todoAddedSubscription']);
      expect(feedFrames(falls)).toEqual(['link:src/Feed.ts']);
    },
    compileLimit(4),
  );
});

// Under urql's document cache a mutation's result carries what the project's queries need of the objects it returns
// (`carriedBy`): its link takes that answer, not every file, so an edit that leaves it as it was leaves the link
// standing. The frames are the compiler's own, not the checker's answers: one backend.
describe('what an edit makes fall of a mutation that carries what queries read', () => {
  const edit = editOn('typescript');
  const add =
    "import { startMutation } from './graphql';\n\n" +
    'export async function add(text: string) {\n  const todo = await startMutation().addTodo({ text });\n  return todo.id;\n}\n';
  const one = (read: string) =>
    "import { startQuery } from './graphql';\n\nconst label = 'todo';\n\n" +
    `export function One() {\n  return [label, startQuery().todo({ id: '1' })?.${read}];\n}\n`;
  const viewer =
    "import { startQuery } from './graphql';\n\nexport function Viewer() {\n  return startQuery().viewer?.name;\n}\n";
  const files = { 'Add.ts': add, 'One.ts': one('text'), 'Viewer.ts': viewer };
  const addFrames = (falls: readonly string[]) => falls.filter((id) => id.includes('Add'));

  it(
    'keeps the link when an edit changes no read',
    async () => {
      const { changed, falls } = await edit(files, 'One.ts', "const label = 'todo';", "const label = 'a todo';");
      expect(changed).toEqual([]);
      expect(falls).toEqual(['link:src/One.ts', 'output:src/One.ts', 'src/One.ts']);
    },
    compileLimit(4),
  );

  it(
    'drops the link when a query reads another field of what the mutation returns',
    async () => {
      const { changed, falls } = await edit(files, 'One.ts', '?.text', '?.done');
      expect(changed).toEqual(['Add_add_addTodoMutation', 'OneQuery']);
      expect(addFrames(falls)).toEqual(['link:src/Add.ts']);
    },
    compileLimit(4),
  );

  it(
    'keeps the link when a query reads other fields of a type the mutation does not return',
    async () => {
      const { changed, falls } = await edit(files, 'Viewer.ts', '?.name', '?.id');
      expect(changed).toEqual(['ViewerQuery']);
      expect(addFrames(falls)).toEqual([]);
    },
    compileLimit(4),
  );

  it(
    'drops the link when a query reads the same fields of that type, held by a list instead of by its id',
    async () => {
      const { changed, falls } = await edit(files, 'One.ts', "todo({ id: '1' })?.text", 'todos({ limit: 3 })[0]?.text');
      expect(changed).toEqual(['Add_add_addTodoMutation', 'OneQuery']);
      expect(addFrames(falls)).toEqual(['link:src/Add.ts']);
    },
    compileLimit(4),
  );

  it(
    'drops the link when a module that only imports the edited file reads another field (its declarations change)',
    async () => {
      const { changed, falls } = await edit(
        {
          'Add.ts': add,
          'Keys.ts': "export type TextKey = 'text';\n",
          'external.d.ts':
            "import type { Todo } from './graphql';\nimport type { TextKey } from './Keys';\n\nexport declare function show(todo: Pick<Todo, TextKey>): string;\n",
          'Consumer.ts':
            "import { startQuery } from './graphql';\nimport { show } from './external';\n\n" +
            "export function Consumer() {\n  return show(startQuery().todo({ id: '1' })!);\n}\n",
        },
        'Keys.ts',
        "'text'",
        "'text' | 'done'",
      );
      expect(changed).toEqual(['Add_add_addTodoMutation', 'ConsumerQuery']);
      expect(addFrames(falls)).toEqual(['link:src/Add.ts']);
    },
    compileLimit(4),
  );
});

describe.each<BackendName>(['typescript', 'tsrs'])('the edit record never stops an update, on %s', (backend) => {
  const list = (field: string, extra = '') =>
    `import { startQuery } from './graphql';\n${extra}\nexport function List() {\n  return startQuery().todos({ limit: 3 }).map((todo) => todo.${field});\n}\n`;
  // A helper outside the tsconfig's `include` (src): in the program only while a module imports it.
  const helper = 'export function shout(text: string) {\n  return text.toUpperCase();\n}\n';

  /** After a warm check, `update(options)` does not throw; then the record, and the documents against a cold compiler. */
  const updated = async (
    files: Record<string, string>,
    change: (root: string) => Parameters<Compiler['update']>[0],
    outside?: Record<string, string>,
  ) => {
    const root = project(files);
    for (const [name, text] of Object.entries(outside ?? {})) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    }
    const compiler = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', backend, mutationResults: 'shared' }),
    );
    try {
      compiler.check();
      const failures = compiler.editRecordFailures;
      const options = change(root);
      compiler.update(options);
      const effect = compiler.lastEdit();
      const after = documents(compiler);
      // What the update left on disk and in overlays, compiled cold.
      const cold = await Compiler.create(
        resolveConfig({ root, schema: 'schema.graphql', backend, mutationResults: 'shared' }),
      );
      try {
        if (options?.overlay) cold.update({ overlay: options.overlay });
        expect(after).toEqual(documents(cold));
      } finally {
        cold.close();
      }
      return { effect, failures: compiler.editRecordFailures - failures, root };
    } finally {
      compiler.close();
    }
  };

  it(
    'takes a file that leaves the program with the edit (a test module emptied, as test-modules.test.ts does) as everything',
    async () => {
      const { effect, failures, root } = await updated(
        { 'List.ts': list('text', "import { shout } from '../extra/helper';\nvoid shout;") },
        (root) => ({
          overlay: { [join(root, 'src', 'List.ts')]: list('done'), [join(root, 'extra', 'helper.ts')]: 'export {};\n' },
        }),
        { 'extra/helper.ts': helper },
      );
      expect(effect?.everything).toBe(`${join(root, 'extra', 'helper.ts')} left the program`);
      expect(failures).toBe(0);
    },
    compileLimit(4),
  );

  it(
    'takes a file that joins the program with the edit as everything',
    async () => {
      const { effect, root } = await updated(
        { 'List.ts': list('text') },
        (root) => ({
          overlay: {
            [join(root, 'src', 'List.ts')]: list('done', "import { shout } from '../extra/helper';\nvoid shout;"),
          },
        }),
        { 'extra/helper.ts': helper },
      );
      expect(effect?.everything).toBe(`${join(root, 'extra', 'helper.ts')} joined the program`);
    },
    compileLimit(4),
  );

  it(
    'takes an edit of a file outside the program as everything, without asking its declarations',
    async () => {
      const { effect, failures, root } = await updated(
        { 'List.ts': list('text') },
        (root) => ({
          overlay: { [join(root, 'extra', 'helper.ts')]: `${helper}// edited\n` },
        }),
        { 'extra/helper.ts': helper },
      );
      expect(effect?.everything).toBe(`${join(root, 'extra', 'helper.ts')} is no file of the program`);
      expect(failures).toBe(0);
    },
    compileLimit(4),
  );

  it(
    'takes a file deleted from disk that a watcher reports as changed as everything',
    async () => {
      const { effect, root } = await updated(
        { 'List.ts': list('text'), 'Other.ts': list('done').replace('List', 'Other') },
        (root) => {
          rmSync(join(root, 'src', 'Other.ts'));
          return { changed: [join(root, 'src', 'Other.ts')] };
        },
      );
      expect(effect?.everything).toBe(`${join(root, 'src', 'Other.ts')} left the program`);
    },
    compileLimit(4),
  );

  it(
    'takes a file deleted, and one created, in the same update as everything',
    async () => {
      const { effect } = await updated(
        { 'List.ts': list('text'), 'Other.ts': list('done').replace('List', 'Other') },
        (root) => {
          rmSync(join(root, 'src', 'Other.ts'));
          writeFileSync(join(root, 'src', 'New.ts'), list('tags').replace('List', 'New'));
          return { deleted: [join(root, 'src', 'Other.ts')], created: [join(root, 'src', 'New.ts')] };
        },
      );
      expect(effect?.everything).toBe("a file created or deleted: the program's files change");
    },
    compileLimit(4),
  );

  it(
    'records an update with nothing in it, and makes nothing fall',
    async () => {
      const { effect, failures } = await updated({ 'List.ts': list('text') }, () => ({}));
      expect(effect?.everything).toBeUndefined();
      expect(effect?.falls.size).toBe(0);
      expect(failures).toBe(0);
    },
    compileLimit(4),
  );
});
