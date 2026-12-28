/**
 * A dev server compiles the modules no type of the schema can be in from their text (see `TextModules` in
 * build/text-modules.ts). One that data gets into all the same is compiled whole from the moment a module that hands it the
 * data is compiled, and sent again when it was served before: whatever the order they are asked for in, and after any save,
 * each module says what a server that compiles every module whole says of it.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BuildSession } from '../src/index.ts';
import { compileLimit, lookUntil } from '../../../vitest.shared.ts';

const runtime = fileURLToPath(new URL('./fixtures/app/src/runtime.d.ts', import.meta.url));

/** `Screen` hands `run` of `outside` a function that returns a todo, which it reads by a type of its own; `limits` is handed nothing. */
const FILES = {
  'outside.ts':
    'export function run(get: () => { secret: string }) {\n  const todo = get();\n  return todo.secret;\n}\n',
  'limits.ts': 'export const limit = 3;\nexport const twice = (n: number) => {\n  return n * 2;\n};\n',
  'kinds.ts': 'export type Item = { title: string };\n',
  'label.ts': "import type { Item } from './kinds';\nexport const label = (item: Item) => item.title;\n",
  'screen.ts':
    "import { startQuery } from './graphql';\nimport { run } from './outside';\nexport function Screen() {\n  const todos = startQuery().todos;\n  return run(() => todos[0]!);\n}\n",
  'quiet.ts':
    "import { startQuery } from './graphql';\nexport function Quiet() { return startQuery().todos.map((todo) => todo.title); }\n",
};

describe.each(['typescript', 'tsrs'] as const)('modules served from their text on %s', (backend) => {
  let root = '';
  const open: BuildSession[] = [];
  afterEach(() => {
    for (const session of open.splice(0)) session.close();
    rmSync(root, { recursive: true, force: true });
  });
  const path = (name: string) => join(root, 'src', name);
  const write = (name: string, text: string) => writeFileSync(path(name), text);
  const project = (files: Record<string, string> = FILES) => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-text-modules-')));
    mkdirSync(join(root, 'src'));
    writeFileSync(
      join(root, 'schema.graphql'),
      'type Query { todos: [Todo!]! }\ntype Todo { id: ID! title: String! secret: String! }\n',
    );
    writeFileSync(
      join(root, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'es2022',
          module: 'esnext',
          moduleResolution: 'bundler',
          strict: true,
          noEmit: true,
        },
        include: ['src'],
      }),
    );
    copyFileSync(runtime, path('runtime.d.ts'));
    for (const [name, text] of Object.entries(files)) write(name, text);
  };
  /** A dev server's session: `follow` is one that sends modules again, with what each module last said and which were sent. */
  const serve = async (follow: boolean) => {
    const session = new BuildSession({ config: { root, schema: 'schema.graphql', backend }, snapshot: false });
    open.push(session);
    await session.start(root, { serve: true, production: false, hot: true });
    const said = new Map<string, unknown>();
    const sent: string[] = [];
    const fromText = new Set<string>();
    const ask = (name: string) => {
      const result = session.transform(path(name), readFileSync(path(name), 'utf8'))!;
      if (result.fromText) fromText.add(name);
      else fromText.delete(name);
      said.set(name, { code: result.code, diagnostics: result.diagnostics });
      return result.errors.map((error) => error.code);
    };
    const nameOf = (file: string) => file.slice(root.length + 5);
    if (follow)
      session.followUp = (modules) => {
        for (const file of modules.keys()) {
          sent.push(nameOf(file));
          ask(nameOf(file));
        }
      };
    const settled = () =>
      lookUntil(
        () => session.behindPending,
        (pending) => !pending,
        { timeout: 30_000, every: 5 },
      );
    const save = async (name: string, text: string) => {
      sent.length = 0;
      write(name, text);
      const again = session.changed([{ file: path(name), event: 'update' }]).map(nameOf);
      for (const each of new Set([name, ...again])) ask(each);
      await settled();
    };
    return { session, ask, said, sent, fromText, settled, save };
  };
  /** What a server that compiles every module whole says of each now. */
  const whole = async (names: Iterable<string>) => {
    const server = await serve(false);
    for (const name of names) server.ask(name);
    expect(server.fromText).toEqual(new Set());
    return server.said;
  };

  const errorsOf = (said: ReadonlyMap<string, unknown>, name: string) =>
    (said.get(name) as { diagnostics: { severity: string }[] }).diagnostics.filter((each) => each.severity === 'error');

  it(
    'sends a module served before the one that hands it data, with what it says then',
    async () => {
      project();
      const server = await serve(true);
      expect(server.ask('outside.ts')).toEqual([]);
      expect(server.ask('limits.ts')).toEqual([]);
      expect(server.fromText).toEqual(new Set(['outside.ts', 'limits.ts']));
      server.ask('screen.ts');
      expect(server.session.behindModules()).toEqual([path('outside.ts'), path('limits.ts')]);
      await server.settled();
      // `limits` says the same compiled whole: it is not sent.
      expect(server.sent).toEqual(['outside.ts']);
      expect(errorsOf(server.said, 'outside.ts')).toHaveLength(1);
      expect(server.said).toEqual(await whole(server.said.keys()));
    },
    compileLimit(3),
  );

  it(
    'compiles it whole at once when the one that hands it data came first',
    async () => {
      project();
      const server = await serve(true);
      server.ask('screen.ts');
      expect(server.ask('outside.ts')).toHaveLength(1);
      server.ask('limits.ts');
      await server.settled();
      expect(server.fromText).toEqual(new Set());
      expect(server.sent).toEqual([]);
      expect(server.said).toEqual(await whole(server.said.keys()));
    },
    compileLimit(3),
  );

  it(
    'follows saves: of a module with no data, of one that starts and one that stops handing it on, and of a type that becomes one of the schema',
    async () => {
      project({ ...FILES, 'screen.ts': FILES['quiet.ts'] });
      const server = await serve(true);
      const names = Object.keys(FILES);
      for (const name of names) server.ask(name);
      await server.settled();
      expect(server.fromText).toEqual(new Set(['outside.ts', 'limits.ts', 'kinds.ts', 'label.ts']));

      const analyze = vi.spyOn(server.session.compiler!, 'analyze');
      await server.save('limits.ts', FILES['limits.ts'].replace('n * 2', 'n + n'));
      expect(analyze.mock.calls.flat()).not.toContain(path('limits.ts'));
      expect(server.said).toEqual(await whole(names));

      // `label` names the type of `kinds`, which is one of the schema's now.
      await server.save('kinds.ts', "export type { Todo as Item } from './graphql';\n");
      server.ask('label.ts');
      expect(server.fromText.has('label.ts')).toBe(false);
      expect(server.said).toEqual(await whole(names));

      await server.save('screen.ts', FILES['screen.ts']);
      expect(errorsOf(server.said, 'outside.ts')).toHaveLength(1);
      expect(server.said).toEqual(await whole(names));

      await server.save('screen.ts', FILES['quiet.ts']);
      expect(errorsOf(server.said, 'outside.ts')).toEqual([]);
      expect(server.said).toEqual(await whole(names));
    },
    compileLimit(6),
  );

  it(
    'compiles whole, not as the save left it, a module that keeps a function which returns data again',
    async () => {
      const screen = (value: string) =>
        `import { startQuery } from './graphql';\nimport { hold, shown } from './keep';\nexport function Screen() {\n  const todo = startQuery().todos[0]!;\n  const plain = { id: todo.id };\n  hold(() => ${value});\n  return [plain.id, shown()];\n}\n`;
      project({
        'keep.ts':
          'let held: (() => unknown) | undefined;\nexport const hold = (get: () => unknown) => {\n  held = get;\n};\nexport const shown = () => (held!() as { secret: string }).secret;\n',
        'screen.ts': screen('todo'),
      });
      const server = await serve(true);
      const names = ['screen.ts', 'keep.ts'];
      for (const name of names) server.ask(name);
      await server.settled();
      // Each save compiles `keep` before `screen`, which tells whether data can get into it.
      for (const [value, errors] of [
        ['plain', 0],
        ['todo', 1],
        ['plain', 0],
        ['todo', 1],
      ] as const) {
        await server.save('screen.ts', screen(value));
        expect(errorsOf(server.said, 'keep.ts'), value).toHaveLength(errors);
        expect(server.said).toEqual(await whole(names));
      }
    },
    compileLimit(6),
  );

  it(
    'follows a save of a function another module hands on, which returns data from then on',
    async () => {
      const helper = (type: string, value: string) =>
        `${type}export const box: { now: Kept | undefined } = { now: undefined };\nexport const get = () => ${value};\n`;
      project({
        ...FILES,
        'helper.ts': helper('type Kept = { secret: string };\n', "({ secret: 'none' })"),
        'screen.ts':
          "import { run } from './outside';\nimport { get } from './helper';\nimport { startQuery } from './graphql';\nexport function Screen() {\n  const titles = startQuery().todos.map((todo) => todo.title);\n  return [run(get), titles];\n}\n",
      });
      const server = await serve(true);
      const names = ['outside.ts', 'limits.ts', 'helper.ts', 'screen.ts'];
      for (const name of names) server.ask(name);
      await server.settled();
      expect(server.fromText).toEqual(new Set(['outside.ts', 'limits.ts', 'helper.ts']));
      await server.save('helper.ts', helper("import type { Todo as Kept } from './graphql';\n", 'box.now!'));
      server.ask('limits.ts');
      expect(server.fromText).toEqual(new Set());
      expect(server.said).toEqual(await whole(names));
    },
    compileLimit(3),
  );

  it(
    'compiles whole a module that hands an object on where the compiler cannot follow it, and one the analyses found data in',
    async () => {
      project({ ...FILES, 'thrown.ts': 'export const give = (todo: any) => {\n  throw { todo };\n};\n' });
      const server = await serve(true);
      for (const name of ['thrown.ts', 'outside.ts', 'limits.ts']) server.ask(name);
      expect(server.fromText).toEqual(new Set(['outside.ts', 'limits.ts']));
      vi.spyOn(server.session.compiler!, 'dataLandedIn').mockReturnValue([path('outside.ts')]);
      server.ask('quiet.ts');
      expect(server.session.behindModules()).toEqual([path('outside.ts')]);
      await server.settled();
      server.ask('outside.ts');
      server.ask('limits.ts');
      expect(server.fromText).toEqual(new Set(['limits.ts']));
      expect(server.said).toEqual(await whole(server.said.keys()));
    },
    compileLimit(3),
  );
});
