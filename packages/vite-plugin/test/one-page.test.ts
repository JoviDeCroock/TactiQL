/**
 * A dev server with one page open answers an edit of a component every page renders from that page's
 * modules: no module the browser did not load is analysed again (a page's output that depended on every
 * module of the project made each such save cost a whole check). Counts the modules analysed, not time.
 * `bench/one-page.ts` measures the same server at 500 modules.
 */
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BuildSession } from '@tactiql/compiler';
import { createServer, type EnvironmentModuleNode, type HotUpdateOptions, type Plugin } from 'vite';
import { afterAll, expect, it } from 'vitest';
import { compileLimit, lookUntil } from '../../../vitest.shared.ts';
import { EDITS, generate } from '../../compiler/bench/app.ts';
import tactiql from '../src/index.ts';
import { projectFiles, unwatched, viteWatch, watched } from './watching.ts';

const here = dirname(fileURLToPath(import.meta.url));
// Inside the package, so the project resolves the runtime.
const scratch = join(here, '.scratch', `one-page-${process.pid}`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

// One backend: which modules are analysed is the session's bookkeeping, the same on either checker.
it('answers an edit of a component every page renders from the open page\'s modules alone', { timeout: compileLimit(3) }, async () => {
  mkdirSync(scratch, { recursive: true });
  const root = realpathSync(scratch);
  generate(root, 4);
  let session: BuildSession | undefined;
  const start = BuildSession.prototype.start;
  BuildSession.prototype.start = function (this: BuildSession, ...args: Parameters<BuildSession['start']>) {
    session = this;
    return start.apply(this, args);
  };
  const plugin = tactiql({ config: { schema: 'schema.graphql', backend: 'typescript' } }) as Plugin;
  let heard = 0;
  /** When the edit under way was saved (`Date.now()`, as Vite stamps a change): a call for an earlier save is not its. */
  let savedAt = 0;
  const hotUpdate = plugin.hotUpdate as (this: unknown, options: HotUpdateOptions) => EnvironmentModuleNode[] | void;
  plugin.hotUpdate = function (this: unknown, options: HotUpdateOptions) {
    const result = hotUpdate.call(this, options);
    if (options.file.endsWith('Label.tsx') && options.timestamp >= savedAt) heard++;
    return result;
  };
  const server = await createServer({
    root,
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    plugins: [plugin],
    // The fixture's tsconfig keeps JSX as written.
    oxc: { jsx: { runtime: 'classic' } },
    server: { middlewareMode: true, ws: false, watch: viteWatch },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  BuildSession.prototype.start = start;
  try {
    expect(await watched(server.watcher, projectFiles(root), 20_000), `not watched: ${unwatched(server.watcher, projectFiles(root)).join(', ')}`).toBe(true);
    const client = server.environments.client;
    // The page, then every module of the project it imports, as a browser loads them.
    const served = new Set<string>();
    const open = async (url: string): Promise<void> => {
      if (served.has(url)) return;
      served.add(url);
      await client.transformRequest(url);
      const module = await client.moduleGraph.getModuleByUrl(url);
      await Promise.all([...(module?.importedModules ?? [])].filter((each) => each.file?.startsWith(join(root, 'src'))).map((each) => open(each.url)));
    };
    await open('/src/f0/Page0.tsx');
    expect([...served].sort()).toEqual(['/src/f0/Author0.tsx', '/src/f0/Item0.tsx', '/src/f0/Page0.tsx', '/src/f0/use0.ts', '/src/f0/util0.ts', '/src/graphql.ts', '/src/shared/Label.tsx']);
    /** The modules analysed since the last update (an analysis is made on demand, and runs when it is asked something). */
    const analysed = () => [...(session!.compiler as unknown as { analyses: Map<string, { ran?: boolean; file: string } | null> }).analyses.values()]
      .filter((analysis) => analysis?.ran).map((analysis) => relative(join(root, 'src'), analysis!.file)).sort();
    const label = join(root, 'src', EDITS.widely.file);
    const text = readFileSync(label, 'utf8');
    // The documents the page's output embeds (Vite stamps its imports after a hot update).
    const page = async () => [...(await client.transformRequest('/src/f0/Page0.tsx'))!.code.matchAll(/"document":\s*"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1]).join('\n');
    const first = await page();
    expect(first).toContain('query Page0');
    for (const [name, next, changes] of [
      // Its markup: no document changes.
      ['markup', text.replace(EDITS.widelyMarkup.from, EDITS.widelyMarkup.to), false],
      // A field more: every page's document changes, the open one's too.
      ['a read', text.replace(EDITS.widely.from, EDITS.widely.to), true],
      ['undone', text, false],
    ] as const) {
      const before = heard;
      savedAt = Date.now();
      writeFileSync(label, next);
      await lookUntil(async () => heard, (count) => count > before, { timeout: 60_000, every: 20 });
      await client.transformRequest('/src/shared/Label.tsx');
      expect((await page()) !== first, name).toBe(changes);
      expect(analysed().filter((file) => !file.startsWith('f0/') && file !== 'shared/Label.tsx'), name).toEqual([]);
    }
  } finally {
    await server.close();
  }
});
