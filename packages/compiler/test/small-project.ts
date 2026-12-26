/** A project of a schema and a few modules in a directory of its own, compiled once. */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Compiler, resolveConfig, type BackendName, type CheckResult, type TactiqlConfig } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');

/**
 * What a whole check of the project says and makes. `modules` are written in `src`, beside the generated module
 * `./graphql` (a package's types at `../node_modules/<name>/index.d.ts`). `inspect` is given the compiler after the first check, before it closes.
 */
export async function checkProject(
  schema: string,
  modules: Readonly<Record<string, string>>,
  backend: BackendName,
  inspect?: (compiler: Compiler, result: CheckResult) => void,
  options?: Partial<TactiqlConfig>,
): Promise<CheckResult> {
  return (await checkEdits(schema, modules, [], backend, inspect, options))[0]!;
}

/** The same, then after each edit of the modules (`undefined` deletes one), by the same compiler. */
export async function checkEdits(
  schema: string,
  modules: Readonly<Record<string, string>>,
  edits: readonly Readonly<Record<string, string | undefined>>[],
  backend: BackendName,
  inspect?: (compiler: Compiler, result: CheckResult) => void,
  options: Partial<TactiqlConfig> = {},
): Promise<CheckResult[]> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-small-')));
  try {
    writeFileSync(join(root, 'schema.graphql'), schema);
    copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
    mkdirSync(join(root, 'src'));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    for (const [name, code] of Object.entries(modules)) {
      mkdirSync(dirname(join(root, 'src', name)), { recursive: true });
      writeFileSync(join(root, 'src', name), code);
    }
    if (Object.values(modules).some((code) => code.includes("from 'react'"))) {
      mkdirSync(join(root, 'node_modules', '@types'), { recursive: true });
      symlinkSync(
        join(import.meta.dirname, '..', 'node_modules', '@types', 'react'),
        join(root, 'node_modules', '@types', 'react'),
      );
    }
    const config = resolveConfig({ root, schema: 'schema.graphql', backend, ...options });
    const compiler = await Compiler.create(config);
    try {
      compiler.writeSchemaModule();
      compiler.update({ created: [config.output] });
      const results = [compiler.check()];
      inspect?.(compiler, results[0]!);
      for (const edit of edits) {
        const files = { created: [] as string[], changed: [] as string[], deleted: [] as string[] };
        for (const [name, code] of Object.entries(edit)) {
          const file = join(root, 'src', name);
          files[code === undefined ? 'deleted' : existsSync(file) ? 'changed' : 'created'].push(file);
          if (code === undefined) rmSync(file);
          else writeFileSync(file, code);
        }
        compiler.update(files);
        results.push(compiler.check());
      }
      return results;
    } finally {
      compiler.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
