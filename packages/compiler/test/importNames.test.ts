import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { countRequests } from '../bench/app.ts';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

/** A list of functions the page calls: every module that can name it is asked whether it changes it. */
const LIST = {
  'list.ts': `import type { Todo } from './graphql';
export const columns = [(todo: Todo) => todo.text];`,
  'page.ts': `import { startQuery } from './graphql';
import { columns } from './list';
export function page() {
  const todo = startQuery().todo({ id: 'x' })!;
  return columns.map((column) => column(todo)).join();
}`,
};

describe.each<BackendName>(['typescript', 'tsrs'])('who can name a variable of another module, on %s', (backend) => {
  let compiler: Compiler | undefined;
  const roots: string[] = [];
  afterEach(() => {
    compiler?.close();
    compiler = undefined;
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  async function project(files: Record<string, string>) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-names-')));
    roots.push(root);
    mkdirSync(join(root, 'src'));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    for (const name of ['schema.graphql', 'tsconfig.json'])
      copyFileSync(join(import.meta.dirname, 'fixtures', 'app', name), join(root, name));
    const write = (name: string, text: string) => writeFileSync(join(root, 'src', name), text);
    for (const [name, text] of Object.entries(files)) write(name, text);
    const created = (compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend })));
    return {
      compiler: created,
      errors: () => created.check().diagnostics.map((diagnostic) => diagnostic.code),
      edit: (name: string, text: string) => {
        write(name, text);
        created.update({ changed: [join(root, 'src', name)] });
      },
    };
  }

  // One module that imports the list and changes it, each way an import can name it.
  const WRITERS: Record<string, Record<string, string>> = {
    'its name': { 'writer.ts': `import { columns } from './list';\ncolumns.push(() => '');` },
    'another name': { 'writer.ts': `import { columns as mine } from './list';\nmine.push(() => '');` },
    'a namespace': { 'writer.ts': `import * as list from './list';\nlist.columns.push(() => '');` },
    'a barrel': {
      'barrel.ts': `export * from './list';`,
      'writer.ts': `import { columns } from './barrel';\ncolumns.push(() => '');`,
    },
    'the name a barrel gives it': {
      'barrel.ts': `export { columns as cells } from './list';`,
      'writer.ts': `import { cells } from './barrel';\ncells.push(() => '');`,
    },
    'names two barrels give it': {
      'barrel.ts': `import { columns as own } from './list';\nexport { own as cells };`,
      'outer.ts': `export { cells as shown } from './barrel';`,
      'writer.ts': `import { shown as mine } from './outer';\nmine.push(() => '');`,
    },
    'a default export': {
      'barrel.ts': `export { columns as default } from './list';`,
      'writer.ts': `import mine from './barrel';\nmine.push(() => '');`,
    },
    '`default as`': {
      'barrel.ts': `export { columns as default } from './list';`,
      'writer.ts': `import { default as mine } from './barrel';\nmine.push(() => '');`,
    },
    'a name that is a string': {
      'barrel.ts': `export { columns as 'all-cells' } from './list';`,
      'writer.ts': `import { 'all-cells' as mine } from './barrel';\nmine.push(() => '');`,
    },
  };
  it.each(Object.entries(WRITERS))(
    'reports a list another module changes, imported by %s',
    async (_, files) => {
      const { errors } = await project({ ...LIST, ...files });
      expect(errors()).toEqual(['TACTIQL1055']);
    },
    compileLimit(1),
  );

  it(
    'sees a change through a name a later edit exports the list under',
    async () => {
      const { errors, edit } = await project({
        ...LIST,
        'barrel.ts': `export const cells: ((todo: never) => string)[] = [];\nexport { columns as other } from './list';`,
        'writer.ts': `import { cells } from './barrel';\n// It writes the word columns, and imports them under no name yet.\ncells.push(() => '');`,
      });
      expect(errors()).toEqual([]);
      edit('barrel.ts', `export { columns as cells } from './list';`);
      expect(errors()).toEqual(['TACTIQL1055']);
      edit(
        'barrel.ts',
        `export const cells: ((todo: never) => string)[] = [];\nexport { columns as other } from './list';`,
      );
      expect(errors()).toEqual([]);
      edit('writer.ts', `import { other } from './barrel';\nother.push(() => '');`);
      expect(errors()).toEqual(['TACTIQL1055']);
    },
    compileLimit(2),
  );

  it(
    'resolves no import of a module that writes the name of the list and does not import it',
    async () => {
      const requests = async (modules: number) => {
        const names = Array.from({ length: 20 }, (_, i) => `helper${i}`);
        const { compiler } = await project({
          ...LIST,
          'helpers.ts': names.map((name) => `export const ${name} = () => 1;`).join('\n'),
          ...Object.fromEntries(
            Array.from({ length: modules }, (_, i) => [
              `table${i}.ts`,
              `import { ${names.join(', ')} } from './helpers';\nexport function table${i}() { const columns = [${names.join(', ')}]; return columns.length; }`,
            ]),
          ),
        });
        const counts = countRequests(compiler);
        expect(compiler.check().diagnostics).toEqual([]);
        const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
        compiler.close();
        return total;
      };
      const [few, many] = [await requests(2), await requests(12)];
      expect(many - few).toBeLessThanOrEqual(20);
    },
    compileLimit(2),
  );

  it(
    'names the topics of the modules schema data can be in, and analyses no other',
    async () => {
      const { compiler } = await project({ ...LIST, 'alone.ts': `export const alone = () => 1;` });
      compiler.check();
      const analysed: string[] = [];
      const host = compiler as unknown as { compiledTopics(file: string): unknown };
      const compiledTopics = host.compiledTopics.bind(compiler);
      host.compiledTopics = (file) => {
        analysed.push(file.slice(file.lastIndexOf('/') + 1));
        return compiledTopics(file);
      };
      compiler.topics();
      expect(analysed).toContain('page.ts');
      expect(analysed).not.toContain('alone.ts');
      const alone = compiler.sourceFiles().filter((file) => file.endsWith('/alone.ts'));
      compiler.topics(alone);
      expect(analysed).toContain('alone.ts');
    },
    compileLimit(1),
  );
});
