/** A project of a schema and a few modules in a directory of its own, compiled once. */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Compiler, resolveConfig, type BackendName, type CheckResult } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');

/** What a whole check of the project says and makes. `modules` are written in `src`, beside the generated module `./graphql`. */
export async function checkProject(
  schema: string,
  modules: Readonly<Record<string, string>>,
  backend: BackendName,
): Promise<CheckResult> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-small-')));
  try {
    writeFileSync(join(root, 'schema.graphql'), schema);
    copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
    mkdirSync(join(root, 'src'));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    for (const [name, code] of Object.entries(modules)) writeFileSync(join(root, 'src', name), code);
    const config = resolveConfig({ root, schema: 'schema.graphql', backend });
    const compiler = await Compiler.create(config);
    try {
      compiler.writeSchemaModule();
      compiler.update({ created: [config.output] });
      return compiler.check();
    } finally {
      compiler.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
