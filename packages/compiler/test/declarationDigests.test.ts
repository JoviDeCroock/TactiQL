/**
 * What an edit makes fall (`Compiler.lastEdit`): besides the frames that read the edited file's text, every frame of a
 * module importing, at any depth and through re-exports, a file whose declarations changed. The checker hands a module
 * types made from files whose nodes it never resolves (a key union two imports away, a re-export retargeted): only the
 * declaration output of the edited file says so. Each case first shows the edit changes what the module compiles to,
 * then that its frames fall; a control edit that leaves the declarations as they are makes them stay.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
const documents = (compiler: Compiler) => Object.fromEntries(compiler.check().operations.map((operation) => [operation.name, operation.document]));

describe.each<BackendName>(['typescript', 'tsrs'])('what an edit makes fall, on %s', (backend) => {
  /**
   * After a warm check, overlays `file` with `from` replaced by `to`: what changed in the documents, and the effect.
   * The overlay is undone after.
   */
  const edit = async (files: Record<string, string>, file: string, from: string, to: string) => {
    const root = project(files);
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
    try {
      const before = documents(compiler);
      const path = join(root, 'src', file);
      const text = readFileSync(path, 'utf8');
      expect(text).toContain(from);
      compiler.update({ overlay: { [path]: text.replace(from, to) } });
      const effect = compiler.lastEdit()!;
      const after = documents(compiler);
      const changed = Object.keys(after).filter((name) => after[name] !== before[name]).sort();
      return { root, effect, changed, falls: [...effect.falls].map((id) => id.replace(`${root}/`, '')).sort() };
    } finally {
      compiler.close();
    }
  };

  // QA16 finding 9, its type alias: Consumer.ts imports external.d.ts, which imports Keys.ts.
  const keys = {
    'Keys.ts': "export type TextKey = 'text';\nexport interface Selection {\n  key: 'text';\n}\nconst unused = 1;\nexport const size = unused + 1;\n",
    'external.d.ts': "import type { Todo } from './graphql';\nimport type { Selection, TextKey } from './Keys';\n\n" +
      'export declare function show(todo: Pick<Todo, TextKey>): string;\nexport declare function pick(todo: Pick<Todo, Selection[\'key\']>): string;\n',
    'Consumer.ts': "import { startQuery } from './graphql';\nimport { pick, show } from './external';\n\n" +
      "export function AliasUse() {\n  return show(startQuery().todo({ id: '1' })!);\n}\n\nexport function InterfaceUse() {\n  return pick(startQuery().todo({ id: '2' })!);\n}\n",
  };

  it("drops a module whose argument's type a declaration two imports away spells, when the declaration changes (QA16 #9, a type alias)", async () => {
    const { effect, changed, falls } = await edit(keys, 'Keys.ts', "export type TextKey = 'text';", "export type TextKey = 'text' | 'done';");
    expect(changed).toEqual(['Consumer_AliasUseQuery']);
    expect(effect.declarations.map((file) => file.split('/').pop())).toEqual(['Keys.ts']);
    expect(falls).toEqual(expect.arrayContaining(['src/Consumer.ts', 'link:src/Consumer.ts', 'output:src/Consumer.ts']));
  }, compileLimit(4));

  it('drops it when an interface the declaration names changes (QA16 #9, an interface)', async () => {
    const { changed, falls } = await edit(keys, 'Keys.ts', "  key: 'text';", "  key: 'text' | 'done';");
    expect(changed).toEqual(['Consumer_InterfaceUseQuery']);
    expect(falls).toEqual(expect.arrayContaining(['src/Consumer.ts', 'link:src/Consumer.ts', 'output:src/Consumer.ts']));
  }, compileLimit(4));

  it('keeps it when the edit leaves the declarations as they are', async () => {
    const { effect, changed, falls } = await edit(keys, 'Keys.ts', 'const unused = 1;', 'const unused = 2;');
    expect(changed).toEqual([]);
    expect(effect.declarations).toEqual([]);
    expect(falls.filter((id) => id.includes('Consumer'))).toEqual([]);
  }, compileLimit(4));

  // QA16 finding 10: App.tsx renders Row through a barrel that re-exports it; the barrel's path is retargeted.
  const row = (name: string, field: string) =>
    "import { fragment } from './graphql';\nimport type { Todo } from './graphql';\n\n" +
    `export function ${name}({ todo }: { todo: Todo }) {\n  return <p>{todo.${field}}</p>;\n}\n`;
  const barrel = {
    'Row.tsx': row('Row', 'text'),
    'AltRow.tsx': row('Row', 'tags.length'),
    'barrel.ts': "export { Row } from './Row';\n",
    'App.tsx': "import { startQuery } from './graphql';\nimport { Row } from './barrel';\n\n" +
      "export function App() {\n  return <div>{startQuery().todos({ limit: 3 }).map((todo) => <Row key={todo.id} todo={todo} />)}</div>;\n}\n",
  };

  it("drops a module that imports a barrel whose re-export is retargeted, though its analysis never read the barrel's nodes (QA16 #10)", async () => {
    const { effect, changed, falls } = await edit(barrel, 'barrel.ts', "from './Row'", "from './AltRow'");
    expect(changed).toEqual(['AppQuery']);
    expect(effect.declarations.map((file) => file.split('/').pop())).toEqual(['barrel.ts']);
    expect(falls).toEqual(expect.arrayContaining(['src/App.tsx', 'link:src/App.tsx', 'output:src/App.tsx']));
  }, compileLimit(4));

  it('drops every frame for a file that is no file of the program', async () => {
    const root = project(keys);
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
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
  }, compileLimit(4));
});

describe.each<BackendName>(['typescript', 'tsrs'])('the edit record never stops an update, on %s', (backend) => {
  const list = (field: string, extra = '') =>
    `import { startQuery } from './graphql';\n${extra}\nexport function List() {\n  return startQuery().todos({ limit: 3 }).map((todo) => todo.${field});\n}\n`;
  // A helper outside the tsconfig's `include` (src): in the program only while a module imports it.
  const helper = "export function shout(text: string) {\n  return text.toUpperCase();\n}\n";

  /** After a warm check, `update(options)` does not throw; then the record, and the documents against a cold compiler. */
  const updated = async (files: Record<string, string>, change: (root: string) => Parameters<Compiler['update']>[0], outside?: Record<string, string>) => {
    const root = project(files);
    for (const [name, text] of Object.entries(outside ?? {})) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    }
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
    try {
      compiler.check();
      const failures = compiler.editRecordFailures;
      const options = change(root);
      compiler.update(options);
      const effect = compiler.lastEdit();
      const after = documents(compiler);
      // What the update left on disk and in overlays, compiled cold.
      const cold = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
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

  it('takes a file that leaves the program with the edit (a test module emptied, as test-modules.test.ts does) as everything', async () => {
    const { effect, failures, root } = await updated({ 'List.ts': list('text', "import { shout } from '../extra/helper';\nvoid shout;") }, (root) => ({
      overlay: { [join(root, 'src', 'List.ts')]: list('done'), [join(root, 'extra', 'helper.ts')]: 'export {};\n' },
    }), { 'extra/helper.ts': helper });
    expect(effect?.everything).toBe(`${join(root, 'extra', 'helper.ts')} left the program`);
    expect(failures).toBe(0);
  }, compileLimit(4));

  it('takes a file that joins the program with the edit as everything', async () => {
    const { effect, root } = await updated({ 'List.ts': list('text') }, (root) => ({
      overlay: { [join(root, 'src', 'List.ts')]: list('done', "import { shout } from '../extra/helper';\nvoid shout;") },
    }), { 'extra/helper.ts': helper });
    expect(effect?.everything).toBe(`${join(root, 'extra', 'helper.ts')} joined the program`);
  }, compileLimit(4));

  it('takes an edit of a file outside the program as everything, without asking its declarations', async () => {
    const { effect, failures, root } = await updated({ 'List.ts': list('text') }, (root) => ({
      overlay: { [join(root, 'extra', 'helper.ts')]: `${helper}// edited\n` },
    }), { 'extra/helper.ts': helper });
    expect(effect?.everything).toBe(`${join(root, 'extra', 'helper.ts')} is no file of the program`);
    expect(failures).toBe(0);
  }, compileLimit(4));

  it('takes a file deleted from disk that a watcher reports as changed as everything', async () => {
    const { effect, root } = await updated({ 'List.ts': list('text'), 'Other.ts': list('done').replace('List', 'Other') }, (root) => {
      rmSync(join(root, 'src', 'Other.ts'));
      return { changed: [join(root, 'src', 'Other.ts')] };
    });
    expect(effect?.everything).toBe(`${join(root, 'src', 'Other.ts')} left the program`);
  }, compileLimit(4));

  it('takes a file deleted, and one created, in the same update as everything', async () => {
    const { effect } = await updated({ 'List.ts': list('text'), 'Other.ts': list('done').replace('List', 'Other') }, (root) => {
      rmSync(join(root, 'src', 'Other.ts'));
      writeFileSync(join(root, 'src', 'New.ts'), list('tags').replace('List', 'New'));
      return { deleted: [join(root, 'src', 'Other.ts')], created: [join(root, 'src', 'New.ts')] };
    });
    expect(effect?.everything).toBe("a file created or deleted: the program's files change");
  }, compileLimit(4));

  it("records a file named by its real path, which the program knows by the root's (a symlinked directory), as the program's file", async () => {
    // The program knows a file by the path its root was given, here through a symlink to the project.
    const root = project({ 'List.ts': list('text') });
    const linked = `${root}-linked`;
    symlinkSync(root, linked, 'dir');
    roots.push(linked);
    const known = join(linked, 'src', 'List.ts');
    const compiler = await Compiler.create(resolveConfig({ root: linked, schema: 'schema.graphql', backend }));
    try {
      compiler.check();
      expect(compiler.sourceFiles()).toContain(known);
      compiler.update({ overlay: { [join(root, 'src', 'List.ts')]: list('tags') } });
      expect(compiler.lastEdit()?.changed).toEqual([known]);
      expect(compiler.lastEdit()?.everything).toBeUndefined();
      expect(compiler.lastEdit()?.falls).toContain(known);
    } finally {
      compiler.close();
    }
  }, compileLimit(6));

  it('records a file named in another case than the program knows it by as the program\'s file where the file system ignores case, else as no file of the program', async () => {
    const { effect, root } = await updated({ 'List.ts': list('text') }, (root) => ({ overlay: { [join(root, 'src', 'list.ts')]: list('done') } }));
    const known = join(root, 'src', 'List.ts');
    if (existsSync(join(root, 'src', 'list.ts'))) {
      expect(effect?.changed).toEqual([known]);
      expect(effect?.everything).toBeUndefined();
      expect(effect?.falls).toContain(known);
    } else {
      // Two files: one the program has, and one only in the overlay.
      expect(effect?.everything).toBe(`${join(root, 'src', 'list.ts')} is no file of the program`);
    }
  }, compileLimit(4));

  it('records an update with nothing in it, and makes nothing fall', async () => {
    const { effect, failures } = await updated({ 'List.ts': list('text') }, () => ({}));
    expect(effect?.everything).toBeUndefined();
    expect(effect?.falls.size).toBe(0);
    expect(failures).toBe(0);
  }, compileLimit(4));
});
