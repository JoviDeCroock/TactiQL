import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  applyFixes,
  Compiler,
  loadConfig,
  resolveConfig,
  signalsFix,
  type BackendName,
  type Diagnostic,
  type TactiqlConfig,
} from '../src/index.ts';

const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const show = (diagnostics: readonly Diagnostic[]) =>
  diagnostics.map(
    (diagnostic) => `${diagnostic.file.split('/src/')[1]}:${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`,
  );

describe.each<BackendName>(['typescript', 'tsrs'])('machine fixes on %s', (backend) => {
  const projects: string[] = [];
  afterAll(() => {
    for (const project of projects) rmSync(project, { recursive: true, force: true });
  });
  /** A copy of a fixture, its fixes of `code` applied once, and the checks before and after. */
  const fixIn = async (
    fixture: string,
    code: string,
    config: Omit<TactiqlConfig, 'schema'>,
    change?: (root: string) => void,
  ) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), `tactiql-fixes-${fixture}-`)));
    projects.push(root);
    const source = join(fixtures, fixture);
    // The export fixes need just the importing module, its dependencies and the fixture declarations.
    const include =
      fixture === 'app' ? 'src/ambient/' : fixture === 'soundness' ? 'src/soundness/moduleClassHidden' : undefined;
    cpSync(source, root, {
      recursive: true,
      filter(path) {
        const name = relative(source, path).replaceAll('\\', '/');
        return (
          !include ||
          !name.startsWith('src/') ||
          name.endsWith('.d.ts') ||
          name.startsWith(include) ||
          include.startsWith(name + '/')
        );
      },
    });
    change?.(root);
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, ...config }));
    try {
      const before = compiler.check();
      const fixable = before.diagnostics.filter((diagnostic) => diagnostic.code === code && diagnostic.fix);
      const files = applyFixes(fixable, (file) => readFileSync(file, 'utf8'));
      for (const { file, text } of files) writeFileSync(file, text);
      compiler.update({ changed: files.map(({ file }) => file) });
      const after = compiler.check();
      return { root, before, fixable, files, after };
    } finally {
      compiler.close();
    }
  };
  const fieldsOf = (operations: readonly { name: string; document: string }[]) =>
    Object.fromEntries(operations.map((operation) => [operation.name, operation.document]));

  it('TACTIQL1135: exports the value a query of another module computes its argument from', async () => {
    const { root, before, fixable, files, after } = await fixIn('app', 'TACTIQL1135', {});
    expect(show(fixable)).toEqual(['ambient/Themed.tsx:8:34 TACTIQL1135']);
    expect(files.map(({ file }) => file.slice(root.length)).sort()).toEqual(['/src/ambient/Themed.tsx']);
    expect(readFileSync(join(root, 'src', 'ambient', 'Themed.tsx'), 'utf8')).toContain(
      "\nexport const theme = signal('dark');\n",
    );
    expect(show(after.diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1135'))).toEqual([]);
    // A class whose static is read (the soundness tests' own fixtures): the class is exported.
    const classes = await fixIn('soundness', 'TACTIQL1135', {});
    expect(show(classes.fixable)).toEqual(['soundness/moduleClassHidden.ts:9:30 TACTIQL1135']);
    expect(readFileSync(join(classes.root, 'src', 'soundness', 'moduleClassHidden.ts'), 'utf8')).toContain(
      '\nexport class Sizes {\n',
    );
    expect(show(classes.after.diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1135'))).toEqual([]);
    // Nothing new: the errors left are the fixture's others.
    const errors = (diagnostics: readonly Diagnostic[]) =>
      show(
        diagnostics.filter((diagnostic) => diagnostic.severity === 'error' && diagnostic.code !== 'TACTIQL1135'),
      ).sort();
    expect(errors(after.diagnostics)).toEqual(errors(before.diagnostics));
    expect(errors(classes.after.diagnostics)).toEqual(errors(classes.before.diagnostics));
    const other = after.operations.find((operation) => operation.name.endsWith('_OtherModuleQuery'));
    expect(other?.document).toContain('note(locale: $theme)');
    expect(classes.after.operations.find((operation) => operation.name.endsWith('_HiddenQuery'))?.document).toContain(
      'avatar(size: $',
    );
  });

  it('TACTIQL1186: makes a client per request with cache(), and calls it where it is used', async () => {
    const { root, before, fixable, after } = await fixIn(
      'rsc',
      'TACTIQL1186',
      { keyFields: false, serverComponents: true },
      (root) => {
        // A use of the api in another module, imported under another name.
        writeFileSync(
          join(root, 'src', 'app', 'bad', 'Use.tsx'),
          "import { api as shared } from './page';\nimport { todoById } from '../../queries';\n\n" +
            'export async function Use({ id }: { id: string }) {\n  return <p>{(await shared.fetch(todoById, id))?.text}</p>;\n}\n',
        );
        // One that is given another name where it is exported, and imported by that, or as a default.
        writeFileSync(
          join(root, 'src', 'app', 'bad', 'renamed.ts'),
          "import { api as shared } from './page';\nexport { shared as client, shared as default };\n",
        );
        writeFileSync(
          join(root, 'src', 'app', 'bad', 'Again.tsx'),
          "import standard, { client } from './renamed';\nimport { todoById } from '../../queries';\n\n" +
            'export async function Again({ id }: { id: string }) {\n  return <p>{(await client.fetch(todoById, id))?.text}{(await standard.fetch(todoById, id))?.text}</p>;\n}\n',
        );
        // A module of server actions: its directive stays the first statement.
        writeFileSync(
          join(root, 'src', 'app', 'bad', 'actions.ts'),
          "// Saves.\n'use server';\nimport { connect } from '../../graphql';\nimport { todoById } from '../../queries';\n\n" +
            "const own = connect({ url: 'http://localhost/graphql' });\n" +
            'export async function save(id: string) {\n  return (await own.fetch(todoById, id))?.text;\n}\n',
        );
      },
    );
    expect(show(fixable).sort()).toEqual(['app/bad/actions.ts:6:13 TACTIQL1186', 'app/bad/page.tsx:7:20 TACTIQL1186']);
    expect(readFileSync(join(root, 'src', 'app', 'bad', 'actions.ts'), 'utf8')).toMatch(
      /^\/\/ Saves\.\n'use server';\nimport \{ cache \} from 'react';\nimport \{ connect \}/,
    );
    const page = readFileSync(join(root, 'src', 'app', 'bad', 'page.tsx'), 'utf8');
    expect(page).toMatch(/^import \{ cache \} from 'react';\n/);
    expect(page).toContain("export const api = cache(() => connect({ url: 'http://localhost/graphql' }));");
    expect(readFileSync(join(root, 'src', 'app', 'bad', 'Use.tsx'), 'utf8')).toContain(
      '(await shared().fetch(todoById, id))?.text',
    );
    expect(readFileSync(join(root, 'src', 'app', 'bad', 'Again.tsx'), 'utf8')).toContain(
      '{(await client().fetch(todoById, id))?.text}{(await standard().fetch(todoById, id))?.text}',
    );
    // What is left is the fixture's connect(signal) of a browser session, which has no fix: cache() would not make it the server's.
    expect(show(after.diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1186'))).toEqual([
      'app/session/page.tsx:13:20 TACTIQL1186',
    ]);
    const errors = (diagnostics: readonly Diagnostic[]) =>
      show(diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).sort();
    expect(errors(after.diagnostics)).toEqual(errors(before.diagnostics));
    // What Use reads of the todo is still selected through the api it now calls.
    expect(
      Object.values(fieldsOf(after.operations)).some(
        (document) => document.includes('todo(') && /\btext\b/.test(document),
      ),
    ).toBe(true);
  });

  it('TACTIQL1120: calls each method held off a module-level api on it, a round at a time', async () => {
    const program = `import { connect, defineQuery } from './graphql';
const api = connect({ url: 'http://localhost/graphql' });
const todos = defineQuery((query, limit: number) => query.todos({ limit }));
const { fetch, preload } = api;
const run = api.fetch;
export async function load() {
  preload(todos, 2);
  return [(await run(todos, 1))[0]?.text, (await fetch(todos, 1))[0]?.tags];
}
`;
    const file = (root: string) => join(root, 'src', 'held.tsx');
    const { root, fixable, after } = await fixIn('rsc', 'TACTIQL1120', { keyFields: false }, (root) =>
      writeFileSync(file(root), program),
    );
    // fetch and preload are taken off one pattern: their edits overlap, so one of them waits a round.
    expect(show(fixable).sort()).toEqual([
      'held.tsx:4:16 TACTIQL1120',
      'held.tsx:4:9 TACTIQL1120',
      'held.tsx:5:13 TACTIQL1120',
    ]);
    expect(
      show(
        after.diagnostics.filter((diagnostic) => diagnostic.file === file(root) && diagnostic.code === 'TACTIQL1120'),
      ),
    ).toEqual(['held.tsx:4:9 TACTIQL1120']);
    const second = after.diagnostics.filter(
      (diagnostic) => diagnostic.file === file(root) && diagnostic.code === 'TACTIQL1120' && diagnostic.fix,
    );
    const [fixed] = applyFixes(second, (path) => readFileSync(path, 'utf8'));
    expect(fixed!.text).toBe(`import { connect, defineQuery } from './graphql';
const api = connect({ url: 'http://localhost/graphql' });
const todos = defineQuery((query, limit: number) => query.todos({ limit }));
export async function load() {
  api.preload(todos, 2);
  return [(await api.fetch(todos, 1))[0]?.text, (await api.fetch(todos, 1))[0]?.tags];
}
`);
    const compiler = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false }),
    );
    try {
      const result = compiler.transform(file(root), fixed!.text, { verify: true })!;
      expect(show(result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error'))).toEqual([]);
      const documents = result.operations.map((operation) => operation.document).join('\n');
      expect(documents).toMatch(/\btext\b/);
      expect(documents).toMatch(/\btags\b/);
    } finally {
      compiler.close();
    }
  });

  it('TACTIQL1120: offers no fix when a held method is used as a value, or the api is not one name of the module', async () => {
    const program = `import { connect } from './graphql';
import { todoById as todo } from './queries';
const api = connect({ url: 'http://localhost/graphql' });
const { fetch } = api;
const again = fetch;
export async function load(url: string) {
  const { preload } = connect({ url });
  preload(todo, '2');
  return [(await fetch(todo, '1'))?.text, again];
}
`;
    const file = (root: string) => join(root, 'src', 'held.tsx');
    const { root, before } = await fixIn('rsc', 'TACTIQL1120', { keyFields: false }, (root) =>
      writeFileSync(file(root), program),
    );
    const mine = before.diagnostics.filter(
      (diagnostic) => diagnostic.file === file(root) && diagnostic.code === 'TACTIQL1120',
    );
    expect(show(mine).sort()).toEqual(['held.tsx:4:9 TACTIQL1120', 'held.tsx:7:11 TACTIQL1120']);
    expect(mine.map((diagnostic) => diagnostic.fix)).toEqual([undefined, undefined]);
  });
});

const apply = (text: string, fix: ReturnType<typeof signalsFix>) =>
  [...fix.edits]
    .sort((a, b) => b.start - a.start)
    .reduce((out, edit) => out.slice(0, edit.start) + edit.text + out.slice(edit.end), text);

describe('TACTIQL1147: signals: true written into the config', () => {
  it.each([
    [
      'tactiql.config.json',
      '{\n  "schema": "schema.graphql",\n  "keyFields": false\n}\n',
      '{\n  "signals": true,\n  "schema": "schema.graphql",\n  "keyFields": false\n}\n',
    ],
    ['tactiql.config.json', '{}', '{ "signals": true }'],
    [
      'tactiql.config.json',
      '{ "schema": "schema.graphql", "signals": false }',
      '{ "schema": "schema.graphql", "signals": true }',
    ],
    [
      'tactiql.config.ts',
      "import { defineConfig } from '@tactiql/compiler';\n\nexport default defineConfig({\n  schema: './schema.graphql',\n});\n",
      "import { defineConfig } from '@tactiql/compiler';\n\nexport default defineConfig({\n  signals: true,\n  schema: './schema.graphql',\n});\n",
    ],
    [
      'tactiql.config.ts',
      "export default defineConfig({ schema: './schema.graphql' });",
      "export default defineConfig({ signals: true, schema: './schema.graphql' });",
    ],
    [
      'tactiql.config.mjs',
      "export default { schema: './schema.graphql', signals: false };",
      "export default { schema: './schema.graphql', signals: true };",
    ],
  ])('%s: %j', (name, text, fixed) => {
    const fix = signalsFix(`/project/${name}`, text);
    expect(fix.description).toBe(`Set signals: true in ${name}`);
    expect(apply(text, fix)).toBe(fixed);
  });

  it.each([
    // A spread may set signals after the edit, a variable is defined elsewhere, a computed value is the author's.
    [
      'tactiql.config.ts',
      "import base from './base';\n\nexport default defineConfig({ ...base, schema: './schema.graphql' });\n",
      'tactiql.config.ts:3',
    ],
    [
      'tactiql.config.ts',
      "const config = { schema: './schema.graphql' };\nexport default config;\n",
      'tactiql.config.ts:2',
    ],
    [
      'tactiql.config.ts',
      "export default defineConfig({ schema: './schema.graphql', signals: process.env.LIVE === '1' });",
      'tactiql.config.ts:1',
    ],
    ['tactiql.config.json', '{ "schema": "schema.graphql", "signals": "no" }', 'tactiql.config.json:1'],
  ])('%s: names the line when it cannot edit %j', (name, text, where) => {
    const fix = signalsFix(`/project/${name}`, text);
    expect(fix).toEqual({ description: `Set signals: true in the config ${where} exports`, edits: [] });
  });

  it.each<BackendName>(['typescript', 'tsrs'])('applied to a project, api.live() compiles (%s)', async (backend) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-fixes-signals-')));
    try {
      cpSync(join(fixtures, 'rsc'), root, { recursive: true });
      const config = join(root, 'tactiql.config.json');
      writeFileSync(config, '{\n  "schema": "schema.graphql",\n  "keyFields": false\n}\n');
      const live = join(root, 'src', 'live.ts');
      writeFileSync(
        live,
        "import { connect } from './graphql';\nimport { todoById } from './queries';\n\n" +
          "// @ts-expect-error: live() is on the api only with signals: true\nexport const current = connect({ url: 'http://localhost/graphql' }).live(todoById, '1');\n" +
          'export function Text() {\n  return current.data.value?.text;\n}\n',
      );
      const before = await Compiler.create({ ...(await loadConfig(root)), backend });
      let fixable: Diagnostic[];
      try {
        fixable = before.check().diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1147');
      } finally {
        before.close();
      }
      expect(show(fixable)).toEqual(['live.ts:5:24 TACTIQL1147']);
      expect(fixable[0]!.message).toContain('api.live() needs signals: true in tactiql.config.ts');
      const files = applyFixes(fixable, (file) => readFileSync(file, 'utf8'));
      expect(files.map(({ file }) => file)).toEqual([config]);
      for (const { file, text } of files) writeFileSync(file, text);
      writeFileSync(live, readFileSync(live, 'utf8').replace(/\/\/ @ts-expect-error.*\n/, ''));
      const after = await Compiler.create({ ...(await loadConfig(root)), backend });
      try {
        after.writeSchemaModule();
        after.update({ changed: [after.config.output] });
        const diagnostics = after.check().diagnostics.filter((diagnostic) => diagnostic.file === live);
        expect(show(diagnostics)).toEqual([]);
      } finally {
        after.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
