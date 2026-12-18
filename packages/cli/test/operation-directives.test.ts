/**
 * The config's `operationDirectives` at the command line: `tactiql print` says each directive
 * variable and where its value comes from (the client's `directives`), `--json` lists them apart
 * from the operation's own variables, the snapshot's signature shows them, and a config the
 * schema does not fit stops `tactiql check` with what the schema has.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'tactiql.js');
const app = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'app');
const fixture = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'directives');
const scratchRoot = join(here, '.scratch');
mkdirSync(scratchRoot, { recursive: true });
const scratch = realpathSync(mkdtempSync(join(scratchRoot, 'directives-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function project(name: string, operationDirectives: Record<string, string[]>): string {
  const root = join(scratch, name);
  mkdirSync(join(root, 'src'), { recursive: true });
  copyFileSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
  copyFileSync(join(app, 'tsconfig.json'), join(root, 'tsconfig.json'));
  for (const file of ['jsx.d.ts', 'modules.d.ts']) copyFileSync(join(app, 'src', file), join(root, 'src', file));
  copyFileSync(join(fixture, 'src', 'directives', 'writes.tsx'), join(root, 'src', 'writes.tsx'));
  writeFileSync(join(root, 'src', 'writes.tsx'), readFileSync(join(root, 'src', 'writes.tsx'), 'utf8').replace("'../graphql'", "'./graphql'"));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name, private: true }));
  // The runtime, which the generated module imports its types from (without it: TACTIQL1353).
  mkdirSync(join(root, 'node_modules', '@tactiql'), { recursive: true });
  symlinkSync(join(here, '..', '..', 'runtime'), join(root, 'node_modules', '@tactiql', 'runtime'), 'dir');
  writeFileSync(join(root, 'tactiql.config.json'), JSON.stringify({ schema: 'schema.graphql', operationDirectives }));
  return root;
}

function tactiql(cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', TACTIQL_DEBUG: '' } });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe('operation directives at the command line', () => {
  it('print says each directive variable and where its value comes from; the snapshot shows them', () => {
    const root = project('print', { inContext: ['country'], shop: ['id'] });
    expect(tactiql(root, 'codegen').status).toBe(0);
    const print = tactiql(root, 'print', 'renameMutation');
    expect(print.status).toBe(0);
    expect(print.stdout).toContain(
      '# $id: ID! = id\n' +
      '# $inContext_country: CountryCode = directives.inContext.country, from connect({ directives }) (the config\'s operationDirectives)\n' +
      '# $shop_id: ID! = directives.shop.id, from connect({ directives }) (the config\'s operationDirectives)\n');
    expect(print.stdout).toContain('mutation writes_rename_renameMutation($id: ID!, $inContext_country: CountryCode, $shop_id: ID!) @inContext(country: $inContext_country) @shop(id: $shop_id) {');
    // A subscription: only the directive declared on SUBSCRIPTION.
    expect(tactiql(root, 'print', 'priceChangedSubscription').stdout).toContain(
      '# $id: ID! = id\n# $shop_id: ID! = directives.shop.id, from connect({ directives }) (the config\'s operationDirectives)\n# typenames: Money, Product\n' +
      'subscription writes_Rename_priceChangedSubscription($id: ID!, $shop_id: ID!) @shop(id: $shop_id) {');

    const json = JSON.parse(tactiql(root, 'print', 'renameMutation', '--json').stdout);
    expect(json.operations[0].variables.map((variable: { name: string }) => variable.name)).toEqual(['id']);
    expect(json.operations[0].directiveVariables).toEqual([
      { name: 'inContext_country', directive: 'inContext', argument: 'country', type: 'CountryCode', from: 'directives.inContext.country' },
      { name: 'shop_id', directive: 'shop', argument: 'id', type: 'ID!', from: 'directives.shop.id' },
    ]);

    expect(tactiql(root, 'codegen', '--snapshot').status).toBe(0);
    expect(readFileSync(join(root, 'tactiql.operations.graphql'), 'utf8')).toContain(
      'mutation writes_rename_renameMutation($id: ID!, $inContext_country: CountryCode, $shop_id: ID!) @inContext(country: $inContext_country) @shop(id: $shop_id) {');
  });

  it('a config the schema does not fit stops the command, saying what the schema has', () => {
    const root = project('unfit', { inContxt: ['country'] });
    const check = tactiql(root, 'check');
    expect(check.status).not.toBe(0);
    expect(check.stderr).toContain(
      'tactiql: the config\'s operationDirectives names @inContxt, which the schema does not declare (the nearest is "inContext"). ' +
      'The schema\'s operation directives: @inContext (QUERY, MUTATION), @shop (QUERY, MUTATION, SUBSCRIPTION).');
    const missing = project('missing', { shop: [] });
    const result = tactiql(missing, 'codegen');
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(
      'tactiql: @shop requires id (ID!), which the config\'s operationDirectives.shop does not name: an operation without it is invalid. Name it: operationDirectives: { shop: [\'id\'] }.');
  });
});
