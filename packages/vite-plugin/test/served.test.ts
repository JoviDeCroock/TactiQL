/**
 * The Vite dev server against a cold build: after each edit of each scenario (`served-scenarios.ts`),
 * every module a browser would load is what a new session compiles it to, and the operations
 * snapshot the dev server keeps (`snapshot: true`) is what a check of the project makes.
 */
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { SNAPSHOT_FILE } from '@tactiql/compiler';
import { createServer } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import tactiql from '../src/index.ts';
import { play, type Live } from './served-play.ts';
import { errorText } from './served-reference.ts';
import { backendFor, scenarios } from './served-scenarios.ts';
import { makeProject, replace, scratch, sources } from './served.ts';
import { viteWatch, watched } from './watching.ts';

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/**
 * `TACTIQL_SERVED_ORDER`, a hunt for orders of events the server must handle: its watcher sees
 * no file of the project, and after each step the test reports the files the step changed
 * itself. `reverse`: in the reverse of their order by name. `late`: each step's files, then
 * the previous step's again (a late event of a file reported before). Unset: the watcher
 * reports them as they come.
 */
const order = process.env.TACTIQL_SERVED_ORDER as 'reverse' | 'late' | undefined;

/** A dev server on a project, and what tactiql last compiled each module to. */
async function devServer(root: string): Promise<Live> {
  const compiled = new Map<string, string>();
  /** Files its watcher does not see (`Live.hide`). */
  const hidden = new Set<string>();
  const ignored = (path: string) => hidden.has(path) || (!!order && (path === root || path.startsWith(`${root}/`)));
  const plugin = tactiql();
  const server = await createServer({
    root,
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    plugins: [
      plugin,
      {
        name: 'record',
        enforce: 'pre',
        transform(code, id) {
          if (id.startsWith(`${root}/`) && !id.includes('/node_modules/') && !id.includes('?'))
            compiled.set(relative(root, id), code);
        },
      },
    ],
    // The project's `paths` (scenarios that map an import through the tsconfig).
    resolve: { tsconfigPaths: true },
    // Polling (see watching.ts), and the files a step hides (`Live.hide`) ignored.
    server: { middlewareMode: true, ws: false, watch: { ...viteWatch, ignored: [ignored] } },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  /** A forced order (`order`): the files there now, and the last step's files. */
  const known = new Set(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && !/\/(node_modules|dist)(\/|$)/.test(entry.parentPath))
      .map((entry) => join(entry.parentPath, entry.name)),
  );
  let previous: string[] = [];
  const report = (file: string) => {
    const path = join(root, file);
    const event = !existsSync(path) ? 'unlink' : known.has(path) ? 'change' : 'add';
    if (event === 'unlink') known.delete(path);
    else known.add(path);
    server.watcher.emit(event, path);
  };
  let reports = 0;
  for (const event of ['add', 'change', 'unlink'] as const) server.watcher.on(event, () => reports++);
  return {
    reports: () => reports,
    /** The modules a browser loads, from the entry: as the server hands them out now. */
    async served() {
      const served = new Map<string, string>();
      const queue = ['/src/main.tsx'];
      const seen = new Set(queue);
      while (queue.length) {
        const url = queue.shift()!;
        const file = url.slice(1);
        try {
          await server.transformRequest(url);
          const text = compiled.get(file);
          if (text !== undefined) served.set(file, text);
        } catch (error) {
          // A tactiql error, or a later plugin's (an import that does not resolve yet): then
          // what tactiql compiled is what would be served once it does.
          const text = errorText(error);
          served.set(file, text.startsWith('ERROR') ? text : (compiled.get(file) ?? text));
        }
        const module = await server.moduleGraph.getModuleByUrl(url);
        for (const imported of module?.importedModules ?? []) {
          if (!imported.file?.startsWith(`${root}/`) || imported.file.includes('/node_modules/')) continue;
          const next = `/${relative(root, imported.file)}`;
          if (!seen.has(next)) {
            seen.add(next);
            queue.push(next);
          }
        }
      }
      served.delete('src/graphql.ts');
      return served;
    },
    hide(files) {
      for (const file of files) hidden.add(file);
    },
    // An edit before the watcher has the file is never reported (see `watched`). The generated
    // testing module is tactiql's own, which no step edits.
    async ready() {
      if (order) return;
      expect(
        await watched(
          server.watcher,
          sources(root)
            .filter((file) => file !== 'src/graphql.testing.ts')
            .map((file) => join(root, file))
            .filter((file) => !hidden.has(file)),
        ),
      ).toBe(true);
    },
    async after(files) {
      if (!order) return;
      // What the watcher would report: not node_modules (Vite ignores it), not a file a step hides.
      const reported = files.filter((file) => !file.startsWith('node_modules/') && !hidden.has(join(root, file)));
      for (const file of order === 'reverse' ? [...reported].sort().reverse() : reported) report(file);
      if (order === 'late') for (const file of previous) report(file);
      previous = reported;
    },
    snapshot() {
      const file = join(root, SNAPSHOT_FILE);
      return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
    },
    async close() {
      try {
        await server.close();
      } finally {
        // Middleware mode closes the bundle but never calls the watcher's teardown.
        (plugin.closeWatcher as () => void)();
      }
    },
  };
}

// Each scenario runs once, on the backend `backendFor` gives it: the other one runs it on the
// unplugin tools (unplugin's served.test.ts).
describe('what the Vite dev server serves', () => {
  it.each(
    scenarios
      .filter((scenario) => !scenario.tools || scenario.tools.includes('vite'))
      .map((scenario) => [scenario.name, backendFor(scenario, 'vite'), scenario] as const),
  )(
    '%s, on %s',
    // At most 9 s each, three runs of the file on a busy machine (load 6 to 22).
    { timeout: compileLimit(9) },
    async (_, backend, scenario) => {
      const root = makeProject(join(`vite-${backend}`, scenario.name.replace(/\W+/g, '-')), backend);
      // The dev server keeps the operations snapshot current: each step compares it too.
      replace(root, 'tactiql.config.ts', '  persisted:', '  snapshot: true,\n  persisted:');
      const live = await devServer(root);
      try {
        expect(await play(scenario, root, live, { serve: true, production: false })).toEqual([]);
      } finally {
        await live.close();
      }
    },
  );
});
