/**
 * How often a module's output is recorded as depending on the whole project (`anything`:
 * any change compiles it again), against the modules whose operations read the shared
 * fields of a type instead (compiled again only when that list changes: `sharedReads`) and those that
 * looked up members by name (`names`: compiled again when a module starts writing one),
 * for a project on disk or the bench's generated app.
 *
 *   node packages/compiler/bench/wide.ts [project directory] [--features 40] [--backend typescript|tsrs]
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { BuildSession, type BackendName } from '../src/index.ts';
import { generate } from './app.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { features: { type: 'string', default: '40' }, backend: { type: 'string' } },
});
const generated = positionals[0] === undefined;
const root = generated ? mkdtempSync(join(tmpdir(), 'tactiql-wide-')) : resolve(positionals[0]!);
try {
  if (generated) generate(root, Number(values.features));
  const configured = [
    'tactiql.config.ts',
    'tactiql.config.mts',
    'tactiql.config.js',
    'tactiql.config.mjs',
    'tactiql.config.json',
  ].some((name) => existsSync(join(root, name)));
  const backend = values.backend as BackendName | undefined;
  const session = new BuildSession(
    configured ? {} : { config: { root, schema: 'schema.graphql', ...(backend ? { backend } : {}) } },
  );
  await session.start(root, { serve: true, production: false });
  try {
    const compiler = session.compiler!;
    let modules = 0;
    const anything: string[] = [];
    const shared: string[] = [];
    let named = 0;
    for (const file of compiler.sourceFiles()) {
      const result = session.transform(file, readFileSync(file, 'utf8'));
      if (!result) continue;
      modules++;
      if (result.depends.anything) anything.push(relative(root, file));
      else if (result.operations.some((operation) => compiler.readsSharedFields(operation)))
        shared.push(relative(root, file));
      if (result.depends.names.length) named++;
    }
    console.log(
      `${generated ? `the bench app (${values.features} features)` : relative(process.cwd(), root) || '.'}: ${modules} modules, ${anything.length} depend on anything, ${shared.length} on the shared fields of a type, ${named} looked up members by name`,
    );
    for (const file of anything) console.log(`  anything: ${file}`);
  } finally {
    session.close();
  }
} finally {
  if (generated) rmSync(root, { recursive: true, force: true });
}
