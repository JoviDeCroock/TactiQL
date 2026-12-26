/** What the parts of `compiler.test.ts` share: the compilers of the fixture app, and how a part reads their output. */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect } from 'vitest';
import { Compiler, resolveConfig, type BackendName } from '../../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
export const root = join(here, '..', 'fixtures', 'app');
export const file = (name: string) => join(root, 'src', name);

/** The shared app, compiled once per checker, with inline and with native fragment arguments, for every part of `compiler.test.ts`. */
export function createSuite(backend: BackendName) {
  const suite = { backend } as { readonly backend: BackendName; compiler: Compiler; native: Compiler };

  beforeAll(async () => {
    // Key fields (`id`) are covered in keys.test.ts; here documents show only what the code reads.
    suite.compiler = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false }),
    );
    suite.native = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false, fragmentArguments: 'native' }),
    );
  });
  afterAll(() => {
    suite.compiler.close();
    suite.native.close();
  });

  let checked: ReturnType<Compiler['check']> | undefined;
  const checkProject = () => (checked ??= suite.compiler.check());

  const documents = (name: string) => {
    const result = suite.compiler.transform(file(name))!;
    expect(result.diagnostics).toEqual([]);
    return result.operations.map((operation) => operation.document).join('\n');
  };

  /** The linked operation of a fixture, in inline or native mode, without diagnostics. */
  const operation = (name: string, operationName: string, mode: 'inline' | 'native' = 'inline') => {
    const result = (mode === 'native' ? suite.native : suite.compiler).transform(file(name))!;
    const found = result.operations.find((candidate) => candidate.name === operationName)!;
    expect(found.diagnostics).toEqual([]);
    return found;
  };

  /** The compiled module without the artifact declarations on its first line. */
  const body = (name: string) => suite.compiler.transform(file(name))!.code!.split('\n').slice(1).join('\n');

  return Object.assign(suite, { checkProject, documents, operation, body });
}

export type Suite = ReturnType<typeof createSuite>;
