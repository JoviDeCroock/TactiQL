/**
 * The schema as an introspection result: the config's `schema` and `tactiql init --schema` take
 * the `.json` in both shapes, and it generates the module its SDL does. A schema file or a
 * config that does not parse is the user's to fix: the error names the file and the line.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { runCli } from './in-process.ts';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-schema-files-')));
const SDL = readFileSync(join(here, '..', '..', '..', 'examples', 'todos', 'schema.graphql'), 'utf8');

const graphql = createRequire(join(here, '..', '..', 'compiler', 'package.json'))('graphql') as {
  buildSchema(source: string): unknown;
  introspectionFromSchema(schema: unknown): { __schema: unknown };
};
const INTROSPECTION = graphql.introspectionFromSchema(graphql.buildSchema(SDL));

function project(name: string, files: Record<string, string>): string {
  const dir = join(scratch, name);
  const all: Record<string, string> = {
    'package.json': JSON.stringify({ name, private: true, type: 'module' }),
    'tsconfig.json': JSON.stringify({
      compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', noEmit: true },
      include: ['src'],
    }),
    ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

/** `tactiql ...args` in `dir`, in this process (`runCli`). */
function tactiql(dir: string, ...args: string[]) {
  return runCli(dir, args);
}

/**
 * `tactiql ...args` in `dir`, in a Node process of its own: for a config module, which Node loads (and says where it
 * does not parse), where in this process Vitest's module runner would.
 */
function tactiqlInNode(dir: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [join(here, '..', 'bin', 'tactiql.js'), ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
  return { status: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
}

function generated(dir: string): string[] {
  return ['src/graphql.ts', 'src/graphql.testing.ts'].map((file) => readFileSync(join(dir, file), 'utf8'));
}

function configured(name: string, schema: string | string[], files: Record<string, string>): string {
  return project(name, { 'tactiql.config.json': JSON.stringify({ schema, output: 'src/graphql.ts' }), ...files });
}

describe('an introspection result as the schema', () => {
  const sdl = configured('sdl', 'schema.graphql', { 'schema.graphql': SDL });
  beforeAll(async () => expect((await tactiql(sdl, 'codegen')).status).toBe(0));

  it('generates the module its SDL does, in both shapes', async () => {
    for (const [name, json] of [
      ['bare', INTROSPECTION],
      ['response', { data: INTROSPECTION }],
    ] as const) {
      const dir = configured(name, 'schema.json', { 'schema.json': JSON.stringify(json) });
      const { status, stderr } = await tactiql(dir, 'codegen');
      expect(stderr).toBe('');
      expect(status).toBe(0);
      expect(generated(dir)).toEqual(generated(sdl));
      expect((await tactiql(dir, 'check')).status).toBe(0);
    }
  });

  it('SDL files beside it extend its types', async () => {
    const dir = configured('extended', ['schema.json', 'local.graphql'], {
      'schema.json': JSON.stringify(INTROSPECTION),
      'local.graphql': 'extend type Todo {\n  pinned: Boolean!\n}\n',
    });
    expect((await tactiql(dir, 'codegen')).status).toBe(0);
    expect(generated(dir)[0]).toMatch(
      /export type Todo = \{\n  readonly __typename: 'Todo';\n(  .*\n)*  readonly pinned: boolean;\n\};/,
    );
  });

  it('tactiql init --schema takes it, and the config names it', async () => {
    const dir = project('init', { 'schema.json': JSON.stringify({ data: INTROSPECTION }) });
    const modules = join(dir, 'node_modules', '@tactiql');
    mkdirSync(modules, { recursive: true });
    spawnSync('ln', ['-s', join(here, '..', '..', 'compiler'), join(modules, 'compiler')]);
    const { status, stdout, stderr } = await tactiql(dir, 'init', '--schema', 'schema.json');
    expect(stderr).toBe('');
    expect(status).toBe(0);
    expect(stdout).toContain('- Schema: schema.json (--schema).');
    expect(readFileSync(join(dir, 'tactiql.config.ts'), 'utf8')).toContain("schema: 'schema.json'");
    expect(generated(dir)).toEqual(generated(sdl));
  });
});

it(
  'persist leaves an open reader its whole manifest and a new reader the replacement',
  async () => {
    const dir = configured('open-manifest', 'schema.graphql', { 'schema.graphql': SDL });
    const target = join(dir, 'deployed.json');
    const file = join(dir, 'operations.json');
    const old = '{"old":"query Old { name }"}\n';
    writeFileSync(target, old, { mode: 0o600 });
    if (process.platform !== 'win32') {
      // The deploy group can update the file even when the builder's umask is 022.
      chmodSync(target, 0o660);
      symlinkSync('deployed.json', file);
    }
    const reader = openSync(target, 'r');
    try {
      const output = process.platform === 'win32' ? target : file;
      expect((await tactiql(dir, 'persist', output)).status).toBe(0);
      expect(readFileSync(reader, 'utf8')).toBe(old);
      expect(readFileSync(output, 'utf8')).toBe('{}\n');
      expect(realpathSync(output)).toBe(target);
      if (process.platform !== 'win32') expect(statSync(target).mode & 0o777).toBe(0o660);
      const inode = statSync(target).ino;
      expect((await tactiql(dir, 'persist', output)).status).toBe(0);
      expect(statSync(target).ino).toBe(inode);
    } finally {
      closeSync(reader);
    }
  },
  compileLimit(1),
);

describe('a schema file or config that does not parse', () => {
  const stderrOf = ({ status, stderr }: { status: number; stderr: string }) => {
    expect(status).toBe(2);
    expect(stderr).not.toContain('bug in tactiql');
    return stderr.trim();
  };
  const said = async (dir: string, ...args: string[]) => stderrOf(await tactiql(dir, ...args));
  const saidInNode = (dir: string, ...args: string[]) => stderrOf(tactiqlInNode(dir, ...args));

  it('names the schema file and the line', async () => {
    expect(
      await said(
        configured('bad-sdl', 'schema.graphql', { 'schema.graphql': 'type Query {\n  a: Int\n  b:\n}\n' }),
        'check',
      ),
    ).toBe(
      'tactiql: schema.graphql:4:1 is not GraphQL SDL: Syntax Error: Expected Name, found "}". A schema file is SDL (.graphql), or an introspection result (.json).',
    );
    expect(await said(configured('sdl-as-json', 'schema.json', { 'schema.json': SDL }), 'check')).toMatch(
      /^tactiql: schema\.json:1:1 is not JSON: unexpected "t"\./,
    );
    expect(
      await said(
        configured('bad-json', 'schema.json', { 'schema.json': '{\n  "__schema": {\n    "types": [,]\n  }\n}\n' }),
        'check',
      ),
    ).toMatch(/^tactiql: schema\.json:3:15 is not JSON: unexpected ","\./);
    expect(await said(configured('cut-json', 'schema.json', { 'schema.json': '{\n  "data": {' }), 'check')).toMatch(
      /^tactiql: schema\.json:2:12 is not JSON: it ends early\./,
    );
    // A no-break space, as pasted text has them, is no space of JSON: said where it is, not at the end of the file.
    expect(
      await said(configured('nbsp-json', 'schema.json', { 'schema.json': '{\n\u00a0\u00a0"data": 1\n}\n' }), 'check'),
    ).toMatch(/^tactiql: schema\.json:2:1 is not JSON: unexpected "\u00a0" \(U\+00A0\)\./);
    expect(
      await said(configured('no-schema', 'schema.json', { 'schema.json': '{ "data": { "viewer": null } }' }), 'check'),
    ).toMatch(/^tactiql: schema\.json is JSON but no introspection result: it has no "__schema"/);
    expect(
      await said(project('init-bad', { 'schema.json': '{ "__schema": ' }), 'init', '--schema', 'schema.json'),
    ).toMatch(/^tactiql: schema\.json:1:15 is not JSON: it ends early\./);
  });

  it('names the config file and the line', async () => {
    expect(
      await said(
        project('config-json', { 'tactiql.config.json': '{ "schema": "schema.graphql",\n  "output": }\n' }),
        'check',
      ),
    ).toBe(
      'tactiql: the config tactiql.config.json could not be loaded (tactiql.config.json:2:13): it is not JSON, unexpected "}".',
    );
    expect(
      saidInNode(
        project('config-ts', {
          'tactiql.config.ts': "export default {\n  schema: 'schema.graphql'\n  output: 'src/graphql.ts',\n};\n",
        }),
        'check',
      ),
    ).toMatch(/^tactiql: the config tactiql\.config\.ts could not be loaded \(tactiql\.config\.ts:3\): /);
    expect(
      saidInNode(
        project('config-mjs', { 'tactiql.config.mjs': "export default {\n  schema: 'schema.graphql',\n}};\n" }),
        'check',
      ),
    ).toMatch(/^tactiql: the config tactiql\.config\.mjs could not be loaded \(tactiql\.config\.mjs:3\): /);
  });

  it("persist to a directory is the command line's mistake", async () => {
    const dir = configured('persist-dir', 'schema.graphql', { 'schema.graphql': SDL });
    mkdirSync(join(dir, 'dist'));
    expect(await said(dir, 'persist', 'dist')).toBe(
      'Cannot write the manifest to dist: it is a directory. Give the file to write, like dist/persisted-operations.json.',
    );
  });
});
