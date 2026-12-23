/**
 * The data flows of the L4 review (`test/flows/src/c`, copied as the review wrote them:
 * `fl_*` through built-ins, `fill*` through lists and collections the code fills). Each
 * form the compiler follows compiles, and each one it does not is an error that names
 * the step that stops it, never the bare "Cannot tell where … comes from".
 */
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Compiler, resolveConfig, writeSchemaModule, type BackendName } from '@tactiql/compiler';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), 'flows');
const cases = readdirSync(join(root, 'src', 'c')).sort();

/** The forms not followed, by the code of their errors: each hands its container to code that may put other data in, or keeps it out of a function. */
const REJECTED: Record<string, string[]> = {
  // A context provider's value filled and handed on.
  fill2_E: ['TACTIQL1139'],
  // A list exported from another module, kept across renders: said at each put too, as any module may read it.
  fill3a: ['TACTIQL1001', 'TACTIQL1007', 'TACTIQL1007', 'TACTIQL1007'],
  // A field of a class instance.
  fill3d: ['TACTIQL1001', 'TACTIQL1001'],
  // Handed to a project component, into another list or kept, after or before it is filled (a function of the module
  // that reads it, or puts in only what it is given, is followed: fill_E, fill_F, fill_H).
  fill4_A: ['TACTIQL1001'],
  fill_K: ['TACTIQL1001'],
  // Filled through a function that returns the list (Q) and `Array.prototype.push.call` (R): the put is said too.
  fill_Q: ['TACTIQL1001', 'TACTIQL1007'],
  fill_R: ['TACTIQL1001', 'TACTIQL1007'],
  fill_T: ['TACTIQL1001', 'TACTIQL1001'],
};

/** A reason that says only that the value is lost, not where or what to write instead. */
const BARE = [/comes from\. Schema data/, /may be the value here, and it cannot be traced/];

describe.each<BackendName>(['typescript', 'tsrs'])('the flows of the review on %s', (backend) => {
  let compiler: Compiler;
  beforeAll(async () => {
    const config = resolveConfig({
      root,
      schema: 'schema.graphql',
      output: 'src/graphql.ts',
      scalars: { DateTime: 'string', JSON: 'unknown', Money: 'number', BigInt: 'bigint', URL: 'URL' },
      backend,
    }, root);
    writeSchemaModule(config);
    compiler = await Compiler.create(config);
  });
  afterAll(() => compiler?.close());

  it('compiles each form it follows, and names the step that stops it in every other', () => {
    const rejected: Record<string, string[]> = {};
    const bare: string[] = [];
    for (const name of cases) {
      const errors = compiler.transform(join(root, 'src', 'c', name, 'main.tsx'), undefined, { verify: true })!.diagnostics
        .filter((diagnostic) => diagnostic.severity === 'error');
      if (errors.length) rejected[name] = errors.map((diagnostic) => diagnostic.code);
      for (const error of errors) if (BARE.some((pattern) => pattern.test(error.message))) bare.push(`${name}: ${error.message}`);
    }
    expect(bare).toEqual([]);
    expect(rejected).toEqual(REJECTED);
  });
});
