/** What a project needs before a query compiles: the config the CLI finds, the schema, `tactiql init`, and `graphql.cache.ts`. */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { linkRuntime } from '../../compiler/test/projectRuntime.ts';
import { project, scratch, tactiqlIn } from './cli-run.ts';

describe('config problems', () => {
  it('say where tactiql looked for a config and how to point at one, in the JSON envelope too', async () => {
    const empty = mkdtempSync(join(scratch, 'empty-'));
    const { status, json, stderr } = await tactiqlIn(empty, 'check', '--json');
    expect(status).toBe(2);
    expect(json).toMatchObject({
      version: 1,
      ok: false,
      operations: [],
      diagnostics: [{ code: 'config', severity: 'error', file: null }],
    });
    const message: string = json.diagnostics[0].message;
    expect(message).toContain(
      `No tactiql config in ${empty} (looked for tactiql.config.ts, tactiql.config.mts, tactiql.config.mjs, tactiql.config.js, tactiql.config.json)`,
    );
    expect(message).toContain('Run tactiql in the package that has the config and depends on @tactiql/cli');
    expect(message).toContain('--config <file>');
    expect(stderr).toContain('No tactiql config in');
  });

  it('name the directories below that have a config: a monorepo root, where the app package has it', async () => {
    const workspace = mkdtempSync(join(scratch, 'workspace-'));
    mkdirSync(join(workspace, 'apps', 'web'), { recursive: true });
    writeFileSync(join(workspace, 'apps', 'web', 'tactiql.config.ts'), 'export default { schema: "schema.graphql" };');
    // A pnpm workspace: the command it prints is pnpm's (see runner.test.ts for the others).
    writeFileSync(join(workspace, 'pnpm-workspace.yaml'), "packages:\n  - 'apps/*'\n");
    // Not in dependencies or build output.
    mkdirSync(join(workspace, 'node_modules', 'some-package'), { recursive: true });
    writeFileSync(join(workspace, 'node_modules', 'some-package', 'tactiql.config.ts'), '');
    const { status, json } = await tactiqlIn(workspace, 'check', '--json');
    expect(status).toBe(2);
    expect(json.diagnostics[0].message).toContain(
      'The project below it is in apps/web: run tactiql in that package, which has the config and depends on @tactiql/cli ' +
        '(cd apps/web && pnpm exec tactiql check), or pass --cwd apps/web.',
    );
  });

  it('--config: paths in the config resolve against its directory', async () => {
    const root = project('alternate');
    mkdirSync(join(root, '.tactiql'));
    writeFileSync(
      join(root, '.tactiql', 'probe.json'),
      JSON.stringify({ schema: '../schema.graphql', output: '../src/graphql.ts', tsconfig: '../tsconfig.json' }),
    );
    const { status, json } = await tactiqlIn(root, 'check', '--config', '.tactiql/probe.json', '--json');
    expect(status).toBe(0);
    expect(json.operations).toHaveLength(2);
  });

  it('a runtime entry that does not exist is a config error that lists the entries', async () => {
    const root = project('runtime', { schema: 'schema.graphql', runtime: '@tactiql/runtime/standalon' });
    const { status, json } = await tactiqlIn(root, 'codegen', '--json');
    expect(status).toBe(2);
    expect(json.diagnostics[0]).toMatchObject({ code: 'config', file: 'tactiql.config.json' });
    expect(json.diagnostics[0].message).toContain(
      'Set "runtime" to "@tactiql/runtime/react" (React; the default), "@tactiql/runtime/preact" (Preact)',
    );
    expect(existsSync(join(root, 'src', 'graphql.ts'))).toBe(false);
  });
});

describe("the server's schema, as it is", () => {
  it('check compiles against a schema graphql-js calls invalid and says what graphql-js reports once, as a note', async () => {
    const root = project('schema-as-is');
    // GitHub's shape: an implementation deprecates its id where Node's is not.
    appendFileSync(
      join(root, 'schema.graphql'),
      '\ninterface Node {\n  id: ID!\n}\n\ntype Project implements Node {\n  id: ID! @deprecated\n}\n',
    );
    const note =
      "the server's schema has 1 problem graphql-js reports; TactiQL compiles against it as it is: " +
      'Interface field Node.id is not deprecated, so implementation field Project.id must not be deprecated.';
    const { status, json } = await tactiqlIn(root, 'check', '--json');
    expect(json.diagnostics).toEqual([]);
    expect(status).toBe(0);
    expect(json.notes).toContain(note);
    const text = await tactiqlIn(root, 'check');
    expect(text.stdout + text.stderr).toContain(`Note: ${note}\n`);
  });

  it('a field of a type the schema does not define is TACTIQL2006, at the field in the schema file', async () => {
    const root = project('schema-untypeable');
    appendFileSync(join(root, 'schema.graphql'), '\nextend type Todo {\n  owner: Owner\n}\n');
    // Relative to the project, which the command is run in (`--cwd`), not to this process's working directory.
    const { status, json } = await tactiqlIn(root, 'check', '--json');
    expect(status).toBe(2);
    expect(json.diagnostics[0].message).toContain(
      'TACTIQL2006 the schema refers to a type it does not define:\n  schema.graphql:18:10 - Todo.owner has type Owner',
    );
  });
});

describe('tactiql init', () => {
  it('writes a config for the schema it finds and generates the schema module', async () => {
    const dir = mkdtempSync(join(scratch, 'init-'));
    writeFileSync(join(dir, 'api.graphql'), 'type Query { hello: String }');
    const result = await tactiqlIn(dir, 'init', '--no-agents', '--json');
    expect(result.status).toBe(0);
    expect(result.json).toMatchObject({
      version: 1,
      ok: true,
      created: ['tactiql.config.ts', 'src/graphql.ts', 'src/graphql.testing.ts', 'src/QueryRoot.tsx', 'src/Hello.tsx'],
    });
    expect(readFileSync(join(dir, 'tactiql.config.ts'), 'utf8')).toContain("schema: 'api.graphql'");
    expect(readFileSync(join(dir, 'src', 'graphql.ts'), 'utf8')).toContain('export type Query = {');
    // A root QueryBoundary, written once.
    expect(readFileSync(join(dir, 'src', 'QueryRoot.tsx'), 'utf8')).toContain(
      "import { QueryBoundary } from './graphql';",
    );
    writeFileSync(join(dir, 'src', 'QueryRoot.tsx'), '// mine\n');
    const again = await tactiqlIn(dir, 'init', '--no-agents', '--json');
    expect(again.json.created).toEqual([]);
    expect(readFileSync(join(dir, 'src', 'QueryRoot.tsx'), 'utf8')).toBe('// mine\n');
  });

  it('gives Preact hints in a Preact project, and names the custom scalars that need a type', async () => {
    const dir = mkdtempSync(join(scratch, 'init-preact-'));
    writeFileSync(join(dir, 'schema.graphql'), 'scalar DateTime\nscalar JSON\ntype Query { now: DateTime }');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { preact: '^10.0.0' } }));
    const result = await tactiqlIn(dir, 'init');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('plugins: [tactiql(), preact()]');
    expect(result.stdout).toContain('<Suspense> (from preact/compat)');
    expect(result.stdout).not.toMatch(/\breact\(\)/);
    const hint =
      'Custom scalars typed unknown: DateTime, JSON. Give them TypeScript types with "scalars" in the tactiql config: ' +
      "scalars: { DateTime: 'string' }.";
    expect(result.stdout).toContain(hint);
    const codegen = await tactiqlIn(dir, 'codegen');
    expect(codegen.stdout).toBe(`Up to date: src/graphql.ts\nUp to date: src/graphql.testing.ts\n${hint}\n`);
    expect(readFileSync(join(dir, 'tactiql.config.ts'), 'utf8')).not.toContain('signals');
  });

  it('codegen, check and print --fixture note a scalar typed as a Date, which no server sends', async () => {
    const dir = mkdtempSync(join(scratch, 'scalar-date-'));
    const typed = (type: string) =>
      writeFileSync(
        join(dir, 'tactiql.config.json'),
        JSON.stringify({ schema: 'schema.graphql', output: 'src/graphql.ts', scalars: { DateTime: type } }),
      );
    typed('Date');
    writeFileSync(join(dir, 'schema.graphql'), 'scalar DateTime\ntype Query { now: DateTime }');
    writeFileSync(
      join(dir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: { module: 'esnext', moduleResolution: 'bundler', strict: true },
        include: ['src'],
      }),
    );
    mkdirSync(join(dir, 'src'));
    linkRuntime(dir);
    writeFileSync(
      join(dir, 'src', 'Now.ts'),
      "import { startQuery } from './graphql';\nexport function Now() {\n  return startQuery().now?.getTime();\n}\n",
    );
    const note = /"scalars" types DateTime as Date, which JSON does not have/;
    expect((await tactiqlIn(dir, 'codegen')).stderr).toMatch(note);
    expect((await tactiqlIn(dir, 'check')).stderr).toMatch(note);
    expect((await tactiqlIn(dir, 'check', '--json')).json.notes).toContainEqual(expect.stringMatching(note));
    expect((await tactiqlIn(dir, 'print', '--fixture', 'Now')).stdout).toMatch(
      /now: new Date\(\)[^]*\n\/\/ "scalars" types DateTime as Date/,
    );
    typed('string');
    expect((await tactiqlIn(dir, 'check')).stderr).not.toMatch(note);
  });

  it('turns on queries as signals when a signals package is installed', async () => {
    const dir = mkdtempSync(join(scratch, 'init-signals-'));
    writeFileSync(join(dir, 'schema.graphql'), 'type Query { hello: String }');
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ dependencies: { preact: '^10.0.0', '@preact/signals': '^2.0.0' } }),
    );
    expect((await tactiqlIn(dir, 'init')).status).toBe(0);
    expect(readFileSync(join(dir, 'tactiql.config.ts'), 'utf8')).toContain('  signals: true,\n');
    expect(readFileSync(join(dir, 'src', 'graphql.ts'), 'utf8')).toContain(
      'import { connect as $connect } from "@tactiql/runtime/signals";',
    );
  });
});

describe('graphql.cache.ts', () => {
  const graphcacheProject = (version: string) => {
    const dir = mkdtempSync(join(scratch, 'graphcache-'));
    writeFileSync(
      join(dir, 'schema.graphql'),
      'type Query { a: A } type A { name: String } type B { id: ID! } union U = A | B',
    );
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ dependencies: { '@urql/exchange-graphcache': `^${version}` } }, null, 2),
    );
    mkdirSync(join(dir, 'node_modules', '@urql', 'exchange-graphcache'), { recursive: true });
    writeFileSync(
      join(dir, 'node_modules', '@urql', 'exchange-graphcache', 'package.json'),
      JSON.stringify({ version }),
    );
    return dir;
  };

  it('init keeps to the document cache, says so where Graphcache is installed, and writes nothing for it', async () => {
    const dir = graphcacheProject('9.0.3');
    const { status, json } = await tactiqlIn(dir, 'init', '--no-agents', '--json');
    expect(status).toBe(0);
    expect(json.created).toEqual([
      'tactiql.config.ts',
      'src/graphql.ts',
      'src/graphql.testing.ts',
      'src/QueryRoot.tsx',
      'src/AView.tsx',
    ]);
    expect(readFileSync(join(dir, 'tactiql.config.ts'), 'utf8')).not.toContain('graphcache');
    expect(json.decisions).toContainEqual(
      expect.stringContaining(
        "Cache: urql's document cache, the default. @urql/exchange-graphcache is installed and no module uses it",
      ),
    );
  });

  it('init writes it with graphcache: true in the config, and a client module with the generated options spread in', async () => {
    const dir = graphcacheProject('9.0.3');
    writeFileSync(join(dir, 'tactiql.config.ts'), "export default { schema: 'schema.graphql', graphcache: true };\n");
    const result = await tactiqlIn(dir, 'init', '--no-agents', '--json');
    expect(result.status).toBe(0);
    const json = result.json;
    expect(json.created).toEqual([
      'src/graphql.ts',
      'src/graphql.cache.ts',
      'src/graphql.testing.ts',
      'src/QueryRoot.tsx',
      'src/client.ts',
    ]);
    // No urql client in the project: init writes one, with the generated options spread in.
    expect(json.decisions).toContain(
      'urql: no client found; wrote src/client.ts with Graphcache and the generated keys.',
    );
    expect(readFileSync(join(dir, 'src', 'graphql.cache.ts'), 'utf8')).toContain("U: ['A', 'B'],");
    const client = readFileSync(join(dir, 'src', 'client.ts'), 'utf8');
    expect(client).toContain("import { graphcache } from './graphql.cache';");
    // Graphcache as tactiql uses it: tactiql sees what it forwards (a query Graphcache drops its own ask of is asked once).
    expect(client).toContain("import { normalizedCache } from '@tactiql/runtime/graphcache';");
    expect(client).toContain('exchanges: [normalizedCache({ ...graphcache, updates: {} }), fetchExchange]');
    expect(json.decisions.join('\n')).not.toContain('write normalizedCache()');
    // A has no id (B has): Graphcache keeps an A inside what holds it, and the config's keys is where to say otherwise.
    expect(json.next).toContainEqual(
      'Graphcache keeps an object without a key inside the one that holds it: A has no id. When "npx --no -- tactiql check" notes one a screen ' +
        "selects, give it key fields in the config, keys: { A: ['<field>'] }, when they tell it apart from every other one anywhere in the data; " +
        'where they are embedded on purpose, embedKeyless: true in the config ends the note (the keys and embedKeyless rows of the table ' +
        "in the guide's configuration.md).",
    );
  });

  it("init says which line to add to the app's own Graphcache client, and edits nothing", async () => {
    const dir = graphcacheProject('9.0.3');
    mkdirSync(join(dir, 'src'), { recursive: true });
    const own =
      "import { Client, fetchExchange } from '@urql/core';\nimport { cacheExchange } from '@urql/exchange-graphcache';\n\nexport const client = new Client({ url: '/graphql', exchanges: [cacheExchange({}), fetchExchange] });\n";
    writeFileSync(join(dir, 'src', 'client.ts'), own);
    const result = await tactiqlIn(dir, 'init', '--json');
    expect(result.status).toBe(0);
    const json = result.json;
    expect(json.decisions).toContainEqual(
      expect.stringContaining(
        "Graphcache: in src/client.ts, write normalizedCache() from '@tactiql/runtime/graphcache' in place of Graphcache's cacheExchange(), with the same options",
      ),
    );
    // The app runs on Graphcache: the config it writes says so.
    expect(readFileSync(join(dir, 'tactiql.config.ts'), 'utf8')).toContain('  graphcache: true,\n');
    expect(json.created).toContain('src/graphql.cache.ts');
    expect(readFileSync(join(dir, 'src', 'client.ts'), 'utf8')).toBe(own);
  });

  it('check warns about a Graphcache older than 8.1, at its dependency', async () => {
    const root = project('graphcache-check', { schema: 'schema.graphql', graphcache: true });
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ name: 'app', dependencies: { '@urql/exchange-graphcache': '^8.0.0' } }, null, 2),
    );
    mkdirSync(join(root, 'node_modules', '@urql', 'exchange-graphcache'), { recursive: true });
    writeFileSync(
      join(root, 'node_modules', '@urql', 'exchange-graphcache', 'package.json'),
      JSON.stringify({ version: '8.0.0' }),
    );
    const { status, json } = await tactiqlIn(root, 'check', '--json');
    expect(status).toBe(0);
    expect(json.diagnostics).toEqual([
      expect.objectContaining({
        code: 'TACTIQL1250',
        severity: 'warning',
        file: 'package.json',
        range: expect.objectContaining({ start: expect.objectContaining({ line: 4, column: 5 }) }),
      }),
    ]);
    expect(existsSync(join(root, 'src', 'graphql.cache.ts'))).toBe(true);
  });

  it('codegen --check fails on a stale file and writes nothing; codegen warns about an old Graphcache', async () => {
    const dir = graphcacheProject('7.1.0');
    writeFileSync(join(dir, 'tactiql.config.json'), JSON.stringify({ schema: 'schema.graphql', graphcache: true }));
    const run = (...args: string[]) => tactiqlIn(dir, 'codegen', ...args);
    const check = await run('--check', '--json');
    expect(check.status).toBe(1);
    expect(check.json).toMatchObject({
      ok: false,
      stale: ['src/graphql.ts', 'src/graphql.cache.ts', 'src/graphql.testing.ts'],
      changed: false,
    });
    expect(existsSync(join(dir, 'src', 'graphql.cache.ts'))).toBe(false);
    const write = await run();
    expect(write.status).toBe(0);
    expect(write.stdout).toContain('Wrote src/graphql.cache.ts');
    expect(write.stderr).toContain(
      'warning TACTIQL1250: @urql/exchange-graphcache 7.1.0 is installed, which ignores the generated possibleTypes',
    );
    expect((await run('--check')).status).toBe(0);
    writeFileSync(join(dir, 'src', 'graphql.cache.ts'), '// edited\n');
    const stale = await run('--check');
    expect(stale.status).toBe(1);
    expect(stale.stdout).toContain('Out of date: src/graphql.cache.ts');
    expect(readFileSync(join(dir, 'src', 'graphql.cache.ts'), 'utf8')).toBe('// edited\n');
  });
});
