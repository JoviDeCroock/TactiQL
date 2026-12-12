/**
 * The schema as an introspection result: the config's `schema` and `tactiql init --schema` take
 * the `.json` in both shapes, and it generates the module its SDL does. A schema file or a
 * config that does not parse is the user's to fix: the error names the file and the line.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'tactiql.js');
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
    'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', noEmit: true }, include: ['src'] }),
    ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

function tactiql(dir: string, ...args: string[]) {
  return spawnSync(process.execPath, [bin, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
}

function generated(dir: string): string[] {
  return ['src/graphql.ts', 'src/graphql.testing.ts'].map((file) => readFileSync(join(dir, file), 'utf8'));
}

function configured(name: string, schema: string | string[], files: Record<string, string>): string {
  return project(name, { 'tactiql.config.json': JSON.stringify({ schema, output: 'src/graphql.ts' }), ...files });
}

describe('an introspection result as the schema', () => {
  const sdl = configured('sdl', 'schema.graphql', { 'schema.graphql': SDL });
  beforeAll(() => expect(tactiql(sdl, 'codegen').status).toBe(0));

  it('generates the module its SDL does, in both shapes', () => {
    for (const [name, json] of [['bare', INTROSPECTION], ['response', { data: INTROSPECTION }]] as const) {
      const dir = configured(name, 'schema.json', { 'schema.json': JSON.stringify(json) });
      const { status, stderr } = tactiql(dir, 'codegen');
      expect(stderr).toBe('');
      expect(status).toBe(0);
      expect(generated(dir)).toEqual(generated(sdl));
      expect(tactiql(dir, 'check').status).toBe(0);
    }
  });

  it('SDL files beside it extend its types', () => {
    const dir = configured('extended', ['schema.json', 'local.graphql'], {
      'schema.json': JSON.stringify(INTROSPECTION),
      'local.graphql': 'extend type Todo {\n  pinned: Boolean!\n}\n',
    });
    expect(tactiql(dir, 'codegen').status).toBe(0);
    expect(generated(dir)[0]).toMatch(/export interface Todo \{\n  readonly __typename: 'Todo';\n(  .*\n)*  readonly pinned: boolean;\n\}/);
  });

  it('tactiql init --schema takes it, and the config names it', () => {
    const dir = project('init', { 'schema.json': JSON.stringify({ data: INTROSPECTION }) });
    const modules = join(dir, 'node_modules', '@tactiql');
    mkdirSync(modules, { recursive: true });
    spawnSync('ln', ['-s', join(here, '..', '..', 'compiler'), join(modules, 'compiler')]);
    const { status, stdout, stderr } = tactiql(dir, 'init', '--schema', 'schema.json');
    expect(stderr).toBe('');
    expect(status).toBe(0);
    expect(stdout).toContain('- Schema: schema.json (--schema).');
    expect(readFileSync(join(dir, 'tactiql.config.ts'), 'utf8')).toContain("schema: 'schema.json'");
    expect(generated(dir)).toEqual(generated(sdl));
  });
});

describe('a schema file or config that does not parse', () => {
  const said = (dir: string, ...args: string[]) => {
    const { status, stderr } = tactiql(dir, ...args);
    expect(status).toBe(2);
    expect(stderr).not.toContain('bug in tactiql');
    return stderr.trim();
  };

  it('names the schema file and the line', () => {
    expect(said(configured('bad-sdl', 'schema.graphql', { 'schema.graphql': 'type Query {\n  a: Int\n  b:\n}\n' }), 'check'))
      .toBe('tactiql: schema.graphql:4:1 is not GraphQL SDL: Syntax Error: Expected Name, found "}". A schema file is SDL (.graphql), or an introspection result (.json).');
    expect(said(configured('sdl-as-json', 'schema.json', { 'schema.json': SDL }), 'check'))
      .toMatch(/^tactiql: schema\.json:1:1 is not JSON: unexpected "t"\./);
    expect(said(configured('bad-json', 'schema.json', { 'schema.json': '{\n  "__schema": {\n    "types": [,]\n  }\n}\n' }), 'check'))
      .toMatch(/^tactiql: schema\.json:3:15 is not JSON: unexpected ","\./);
    expect(said(configured('cut-json', 'schema.json', { 'schema.json': '{\n  "data": {' }), 'check'))
      .toMatch(/^tactiql: schema\.json:2:12 is not JSON: it ends early\./);
    expect(said(configured('no-schema', 'schema.json', { 'schema.json': '{ "data": { "viewer": null } }' }), 'check'))
      .toMatch(/^tactiql: schema\.json is JSON but no introspection result: it has no "__schema"/);
    expect(said(project('init-bad', { 'schema.json': '{ "__schema": ' }), 'init', '--schema', 'schema.json'))
      .toMatch(/^tactiql: schema\.json:1:15 is not JSON: it ends early\./);
  });

  it('names the config file and the line', () => {
    expect(said(project('config-json', { 'tactiql.config.json': '{ "schema": "schema.graphql",\n  "output": }\n' }), 'check'))
      .toBe('tactiql: the config tactiql.config.json could not be loaded (tactiql.config.json:2:13): it is not JSON, unexpected "}".');
    expect(said(project('config-ts', { 'tactiql.config.ts': "export default {\n  schema: 'schema.graphql'\n  output: 'src/graphql.ts',\n};\n" }), 'check'))
      .toMatch(/^tactiql: the config tactiql\.config\.ts could not be loaded \(tactiql\.config\.ts:3\): /);
    expect(said(project('config-mjs', { 'tactiql.config.mjs': "export default {\n  schema: 'schema.graphql',\n}};\n" }), 'check'))
      .toMatch(/^tactiql: the config tactiql\.config\.mjs could not be loaded \(tactiql\.config\.mjs:3\): /);
  });

  it('persist to a directory is the command line\'s mistake', () => {
    const dir = configured('persist-dir', 'schema.graphql', { 'schema.graphql': SDL });
    mkdirSync(join(dir, 'dist'));
    expect(said(dir, 'persist', 'dist')).toBe('Cannot write the manifest to dist: it is a directory. Give the file to write, like dist/persisted-operations.json.');
  });
});
