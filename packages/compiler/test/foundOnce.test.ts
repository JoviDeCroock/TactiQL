/**
 * `foundOnce`: what is found in a package's file is kept for every compiler of the process, and found again as soon as
 * the file is another one.
 */
import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { foundOnce } from '../src/shared/files-on-disk.ts';
import { resolveConfig, Compiler } from '../src/index.ts';

const root = mkdtempSync(join(tmpdir(), 'tactiql-found-once-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

it('looks into a file once, and again when it is written, replaced, deleted or made again', () => {
  const file = join(root, 'index.d.ts');
  let looks = 0;
  const words = foundOnce((_file, text) => (looks++, text?.split(' ') ?? []));
  writeFileSync(file, 'one two');
  expect([words(file), words(file), words(file)]).toEqual([
    ['one', 'two'],
    ['one', 'two'],
    ['one', 'two'],
  ]);
  expect(looks).toBe(1);
  // As long as before, with the time it had: an install that restores times.
  const { atime, mtime } = statSync(file);
  writeFileSync(file, 'six ten');
  utimesSync(file, atime, mtime);
  expect(words(file)).toEqual(['six', 'ten']);
  writeFileSync(`${file}.new`, 'two one');
  utimesSync(`${file}.new`, atime, mtime);
  renameSync(`${file}.new`, file);
  expect(words(file)).toEqual(['two', 'one']);
  rmSync(file);
  expect(words(file)).toEqual([]);
  writeFileSync(file, 'one two');
  expect(words(file)).toEqual(['one', 'two']);
  expect(looks).toBe(5);
});

it('sees a package that starts to depend on the project between two compilers of one process', async () => {
  const app = join(root, 'app');
  const kit = join(app, 'node_modules', 'kit');
  for (const directory of [join(app, 'src'), kit]) mkdirSync(directory, { recursive: true });
  const write = (name: string, text: string) => writeFileSync(join(app, name), text);
  write('schema.graphql', 'type Query { name: String! }\n');
  write('package.json', JSON.stringify({ name: 'the-app' }));
  write(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: { module: 'esnext', moduleResolution: 'bundler', strict: true, noEmit: true, types: [] },
      include: ['src'],
    }),
  );
  write('src/plain.ts', "import { size } from 'kit';\nexport const plain = size;\n");
  write('node_modules/kit/package.json', JSON.stringify({ name: 'kit', types: 'index.d.ts' }));
  write('node_modules/kit/index.d.ts', 'export declare const size: number;\n');
  const looksInto = async () => {
    const compiler = await Compiler.create(resolveConfig({ root: app, schema: 'schema.graphql' }));
    try {
      return compiler.schemaModules().some((file) => file.endsWith('plain.ts'));
    } finally {
      compiler.close();
    }
  };
  expect(await looksInto()).toBe(false);
  // Its types can hold the schema's now: a module that imports it can have data.
  write(
    'node_modules/kit/package.json',
    JSON.stringify({ name: 'kit', types: 'index.d.ts', dependencies: { '@tactiql/runtime': '*' } }),
  );
  expect(await looksInto()).toBe(true);
  write('node_modules/kit/package.json', JSON.stringify({ name: 'kit', types: 'index.d.ts' }));
  expect(await looksInto()).toBe(false);
  // It names a file of the project by its path: imports do not tell then, and every module is looked into.
  write(
    'node_modules/kit/index.d.ts',
    "export declare const size: number;\nexport type { plain } from '../../src/plain';\n",
  );
  expect(await looksInto()).toBe(true);
});
