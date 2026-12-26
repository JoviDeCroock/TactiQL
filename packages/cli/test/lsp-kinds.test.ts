/**
 * The kinds the language server gives diagnostics, held to the compiler: after the whole project
 * is checked, a stage that checks one module (its own analysis, or `check([module])`) with nothing
 * changed must leave every module's diagnostics as they are. A diagnostic of the whole check that
 * the module's stage cannot find must not be removed by it, and one it finds must not be added
 * twice. Over the shared app fixture (every kind of diagnostic) and the examples, on one backend.
 */
import { spawnSync } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Compiler, loadConfig, resolveConfig, type ResolvedConfig } from '@tactiql/compiler';
import { compileLimit } from '../../../vitest.shared.ts';
import { runJob } from '../src/lsp/jobs.ts';
import { keyOf, merged, type Stage } from '../src/lsp/stages.ts';
import type { JobResult, WireDiagnostic } from '../src/lsp/wire.ts';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
/** The examples the repository tracks (the workspace's packages under examples/), not whatever directory is there. */
const examples = spawnSync('git', ['ls-files', '--', ':(glob)examples/*/package.json'], { cwd: repo, encoding: 'utf8' })
  .stdout.split('\n')
  .filter(Boolean)
  .map((path) => path.split('/')[1]!)
  .sort();

const byFile = (result: JobResult) => {
  const out = new Map<string, WireDiagnostic[]>();
  for (const wire of result.diagnostics)
    out.set(wire.diagnostic.file, [...(out.get(wire.diagnostic.file) ?? []), wire]);
  return out;
};
const keys = (list: readonly WireDiagnostic[]) => list.map((wire) => `${wire.kind} ${keyOf(wire.diagnostic)}`).sort();

/** What each one-module stage would change of what the whole check published, by stage, code and module. */
async function changedByStages(config: ResolvedConfig): Promise<string[]> {
  const compiler = await Compiler.create(config, undefined, { writes: false });
  try {
    const job = (stage: Stage, files: string[] = []) =>
      runJob(compiler, {
        type: 'job',
        stage,
        files,
        generation: 0,
        overlay: {},
        asOnDisk: {},
        restored: [],
        changed: [],
        created: [],
        deleted: [],
      });
    const full = byFile(job('full'));
    const changed: string[] = [];
    for (const file of compiler.sourceFiles()) {
      const module = compiler.analyze(file)?.file;
      if (!module) continue;
      const before = full.get(module) ?? [];
      for (const stage of ['module', 'file'] as const) {
        const found = job(stage, [module]).diagnostics.filter((wire) => wire.diagnostic.file === module);
        const after = keys(merged(before, found, stage, (wire) => keyOf(wire.diagnostic)));
        const was = keys(before);
        for (const key of was)
          if (!after.includes(key))
            changed.push(`${stage} removes ${key.split('\u0000')[0]} in ${relative(config.root, module)}`);
        for (const key of after)
          if (!was.includes(key))
            changed.push(`${stage} adds ${key.split('\u0000')[0]} in ${relative(config.root, module)}`);
      }
    }
    return changed;
  } finally {
    compiler.close();
  }
}

describe('the kinds of the language server', () => {
  it(
    'let no one-module stage remove or add what the whole check found: the app fixture',
    { timeout: compileLimit(30) },
    async () => {
      const root = join(repo, 'packages', 'compiler', 'test', 'fixtures', 'app');
      expect(await changedByStages(resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript' }))).toEqual(
        [],
      );
    },
  );

  it.each(examples)(
    'let no one-module stage remove or add what the whole check found: examples/%s',
    { timeout: compileLimit(10) },
    async (name) => {
      const config = await loadConfig(join(repo, 'examples', name));
      expect(await changedByStages({ ...config, backend: 'typescript' })).toEqual([]);
    },
  );
});
