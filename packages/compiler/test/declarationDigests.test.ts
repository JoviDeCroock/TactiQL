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
