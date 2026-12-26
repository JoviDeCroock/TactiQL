/**
 * One manifest: `tactiql persist`, a Rollup build, an esbuild build and webpack's hooks write
 * the same bytes for the same sources: every operation of the project (those of modules the
 * bundle does not import included), ordered by name. (Vite: the Vite plugin's
 * `manifest.test.ts`; both `next build` bundlers: `examples/next`'s end-to-end test.)
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { rolldown } from 'rolldown';
import { rollup } from 'rollup';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import tactiqlEsbuild from '../src/esbuild.ts';
import { tactiql } from '../src/index.ts';
import tactiqlRolldown from '../src/rolldown.ts';
import tactiqlRollup from '../src/rollup.ts';
import { addManifestConflict } from '../../compiler/test/manifestConflict.ts';
import { makeProject, scratch, sources, write } from '../../vite-plugin/test/served.ts';

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, '..', '..', 'cli', 'bin', 'tactiql.js');
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** What `tactiql persist` writes. */
function persisted(root: string): string {
  const out = join(root, 'persist', 'operations.json');
  const result = spawnSync(process.execPath, [cli, 'persist', out], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
  expect(result.status, result.stderr).toBe(0);
  return readFileSync(out, 'utf8');
}

const manifest = (root: string) => readFileSync(join(root, 'persisted-operations.json'), 'utf8');
const external = (id: string) => !id.startsWith('.') && !id.startsWith('/') && !id.startsWith('\0');

describe('the persisted manifest', () => {
  for (const tool of ['Rollup', 'Rolldown'] as const) {
    it(
      `${tool} keeps a manifest conflict in unbundled modules after closing the compiler`,
      async () => {
        const root = makeProject(`conflict-${tool}`, 'typescript');
        const input = join(root, 'src', 'entry.ts');
        write(root, 'src/entry.ts', 'export const entry = true;');
        const previous = '{"old":"query Old { viewer { id } }"}\n';
        write(root, 'persisted-operations.json', previous);
        addManifestConflict(root);
        const bundle =
          tool === 'Rollup'
            ? await rollup({ input, plugins: [tactiqlRollup({ root })] })
            : await rolldown({ input, plugins: [tactiqlRolldown({ root })] });
        try {
          await expect(bundle.write({ dir: join(root, 'dist'), format: 'esm' })).rejects.toThrow('a_list_PageQuery');
          expect(manifest(root)).toBe(previous);
        } finally {
          await bundle.close();
        }
      },
      compileLimit(1),
    );
  }

  it('is the same file from tactiql persist, Rollup, esbuild and webpack', { timeout: compileLimit(2) }, async () => {
    const root = makeProject('manifest', 'typescript');
    // A module no bundle imports: its operation is the project's too.
    write(
      root,
      'src/Unused.tsx',
      "import { startQuery } from './graphql';\n\nexport function Unused() {\n  return <p>{startQuery().viewer.bio}</p>;\n}\n",
    );
    const expected = persisted(root);
    expect(expected).toContain('query UnusedQuery');
    // Ordered by operation name.
    const names = Object.values(JSON.parse(expected) as Record<string, string>).map(
      (document) => /^\w+ (\w+)/.exec(document)![1]!,
    );
    expect(names).toEqual([...names].sort());

    // Rollup, with esbuild for TypeScript.
    rmSync(join(root, 'persisted-operations.json'), { force: true });
    const bundle = await rollup({
      input: join(root, 'src', 'main.tsx'),
      external,
      plugins: [
        tactiqlRollup({ root }),
        {
          name: 'typescript',
          async resolveId(source, importer) {
            if (!importer || !source.startsWith('.')) return null;
            const base = join(dirname(importer), source);
            for (const candidate of ['.ts', '.tsx'].map((extension) => base + extension)) {
              try {
                readFileSync(candidate);
                return candidate;
              } catch {}
            }
            return null;
          },
          transform(code, id) {
            if (!/\.tsx?$/.test(id)) return null;
            return esbuild.transformSync(code, {
              loader: id.endsWith('.tsx') ? 'tsx' : 'ts',
              jsx: 'automatic',
              format: 'esm',
            }).code;
          },
        },
      ],
    });
    await bundle.write({ dir: join(root, 'dist'), format: 'esm' });
    await bundle.close();
    expect(manifest(root)).toBe(expected);

    // esbuild.
    rmSync(join(root, 'persisted-operations.json'), { force: true });
    await esbuild.build({
      absWorkingDir: root,
      entryPoints: ['src/main.tsx'],
      bundle: true,
      write: false,
      format: 'esm',
      jsx: 'automatic',
      packages: 'external',
      logLevel: 'silent',
      plugins: [tactiqlEsbuild()],
    });
    expect(manifest(root)).toBe(expected);

    // webpack: its loader compiles two modules, then the build emits.
    rmSync(join(root, 'persisted-operations.json'), { force: true });
    const plugin = tactiql.raw({ root }, { framework: 'webpack' }) as unknown as {
      buildStart(this: object): Promise<void>;
      transform: { handler(this: object, code: string, id: string): unknown };
      webpack(compiler: object): void;
    };
    const taps = new Map<string, () => void>();
    const hook = (name: string) => ({ tap: (_: string, fn: () => void) => void taps.set(name, fn) });
    plugin.webpack({
      context: root,
      options: { mode: 'production' },
      hooks: { afterEmit: hook('afterEmit'), done: hook('done'), watchClose: hook('watchClose') },
    });
    await plugin.buildStart.call({ addWatchFile() {} });
    const context = {
      addWatchFile() {},
      getNativeBuildContext: () => ({ framework: 'webpack', loaderContext: { cacheable() {} } }),
      error: (error: unknown) => {
        throw error;
      },
      warn() {},
    };
    for (const file of sources(root).filter((file) => /TodosPage|queries/.test(file))) {
      plugin.transform.handler.call(context, readFileSync(join(root, file), 'utf8'), join(root, file));
    }
    taps.get('afterEmit')!();
    taps.get('done')!();
    expect(manifest(root)).toBe(expected);
  });
});
