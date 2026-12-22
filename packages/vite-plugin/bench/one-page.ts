/**
 * What a person waits for after a save in a Vite dev server: the compiler's bench app (`--features`
 * features of five modules, and `shared/Label.tsx`, which every feature renders) served by a real dev
 * server with the plugin, `--pages` pages opened the way a browser opens them (each page, then every
 * module it imports, transformed), then each edit of the bench (`packages/compiler/bench/app.ts`,
 * `EDITS`) saved and undone. Per save: the time to `hotUpdate`, its time and the modules it reports,
 * the time to answer `Label.tsx` and `Page0.tsx` again, the checker requests, the modules analysed since
 * the save; with `--snapshot`, the snapshot write that follows (one block: the server answers nothing
 * meanwhile). `--subscription` opens a page with a subscription too, whose event selects what every
 * query reads on its type (`subscriptionResults: 'shared'`).
 *
 *   pnpm build && node packages/vite-plugin/bench/one-page.ts [--features 100] [--pages 1] [--edits widelyMarkup,widely,component]
 *     [--subscription] [--snapshot] [--backend typescript|tsrs]
 *
 * Times are wall clock on this machine: compare runs made under the same load. Requests and modules
 * analysed are the same on every run.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { BuildSession, type BackendName, type Compiler } from '@tactiql/compiler';
import { createServer, type EnvironmentModuleNode, type HotUpdateOptions, type Plugin } from 'vite';
import { countRequests, EDITS, generate } from '../../compiler/bench/app.ts';
import tactiql from '../src/index.ts';

const { values } = parseArgs({
  options: {
    features: { type: 'string', default: '100' },
    pages: { type: 'string', default: '1' },
    edits: { type: 'string', default: 'widelyMarkup,widely,component' },
    subscription: { type: 'boolean', default: false },
    snapshot: { type: 'boolean', default: false },
    backend: { type: 'string', default: 'typescript' },
  },
});
const features = Number(values.features);
const pages = Math.min(Number(values.pages), features);
const total = (counts: Map<string, number>) => [...counts.values()].reduce((sum, count) => sum + count, 0);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// The plugin's session, for its compiler: the requests it sends and the analyses it holds.
let session: BuildSession | undefined;
const start = BuildSession.prototype.start;
BuildSession.prototype.start = function (this: BuildSession, ...args: Parameters<BuildSession['start']>) {
  session = this;
  return start.apply(this, args);
};
/** The modules analysed since the last update (an analysis is made on demand, and runs when it is asked something). */
const analysed = () => [...(session?.compiler as unknown as { analyses: Map<string, { ran?: boolean } | null> }).analyses.values()].filter((analysis) => analysis?.ran).length;
const writes: { ms: number; requests: number; analysed: number }[] = [];
const writeSnapshot = BuildSession.prototype.writeSnapshot;
BuildSession.prototype.writeSnapshot = function (this: BuildSession) {
  const counts = countRequests(this.compiler as Compiler);
  const before = analysed();
  const begin = performance.now();
  try {
    return writeSnapshot.call(this);
  } finally {
    writes.push({ ms: performance.now() - begin, requests: total(counts), analysed: analysed() - before });
  }
};

const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-one-page-')));
try {
  generate(root, features);
  // Only compiled, never run: the runtime the output imports is a stub.
  writeFileSync(join(root, 'runtime-stub.js'), 'export {};\n');
  if (values.subscription) {
    writeFileSync(join(root, 'src', 'f0', 'Live0.tsx'), `import { startSubscription } from '../graphql';
import { Item0 } from './Item0';
export function Live0(props: { authorId: string }) {
  const latest = startSubscription().todoAdded({ authorId: props.authorId });
  return <div>{latest && <Item0 todo={latest} details />}</div>;
}
`);
  }
  const plugin = tactiql({ config: { schema: 'schema.graphql', backend: values.backend as BackendName, ...(values.snapshot ? { snapshot: true } : {}) } }) as Plugin;
  let hot: { start: number; end: number; reported: number } | undefined;
  /** When the edit being measured was saved (`Date.now()`, as Vite stamps a change). */
  let savedAt = 0;
  const hotUpdate = plugin.hotUpdate as (this: unknown, options: HotUpdateOptions) => EnvironmentModuleNode[] | void;
  // Once per environment: the first call does the work, the others are told what it found. A call for an earlier
  // save (an environment's, late behind a snapshot write) is not this save's.
  plugin.hotUpdate = function (this: unknown, options: HotUpdateOptions) {
    if (options.timestamp < savedAt) return hotUpdate.call(this, options);
    const begin = performance.now();
    const result = hotUpdate.call(this, options);
    const reported = Array.isArray(result) ? result.length : 0;
    hot = { start: hot?.start ?? begin, end: performance.now(), reported: Math.max(hot?.reported ?? 0, reported) };
    return result;
  };
  const opened = performance.now();
  const server = await createServer({
    root,
    configFile: false,
    logLevel: 'error',
    appType: 'custom',
    plugins: [plugin],
    // The fixture's tsconfig keeps JSX as written.
    oxc: { jsx: { runtime: 'classic' } },
    resolve: { alias: [{ find: /^@tactiql\/runtime.*$/, replacement: join(root, 'runtime-stub.js') }] },
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const client = server.environments.client;
    const served = new Set<string>();
    const open = async (url: string): Promise<void> => {
      if (served.has(url)) return;
      served.add(url);
      await client.transformRequest(url);
      const module = await client.moduleGraph.getModuleByUrl(url);
      await Promise.all([...(module?.importedModules ?? [])].filter((each) => each.file?.startsWith(join(root, 'src'))).map((each) => open(each.url)));
    };
    for (let page = 0; page < pages; page++) await open(`/src/f${page}/Page${page}.tsx`);
    if (values.subscription) await open('/src/f0/Live0.tsx');
    console.log(`${features * 5} modules, ${values.backend}; ${pages} page(s)${values.subscription ? ' and a subscription' : ''} open: ${served.size} modules served, ${analysed()} analysed; start and open ${Math.round(performance.now() - opened)} ms`);
    if (values.snapshot) {
      for (const waited = performance.now(); !writes.length && performance.now() - waited < 10_000; ) await sleep(20);
      for (const write of writes.splice(0)) console.log(`  the first snapshot write: ${Math.round(write.ms)} ms in one block, ${write.requests} requests`);
    }
    for (const name of values.edits.split(',')) {
      const edit = EDITS[name as keyof typeof EDITS];
      if (!edit) throw new Error(`--edits are of ${Object.keys(EDITS).join(', ')}`);
      const path = join(root, 'src', edit.file);
      const text = readFileSync(path, 'utf8');
      for (const [label, next] of [[name, edit.from ? text.replace(edit.from, edit.to) : text + edit.to], [`${name} undone`, text]] as const) {
        hot = undefined;
        writes.length = 0;
        const counts = countRequests(session!.compiler as Compiler);
        const saved = performance.now();
        savedAt = Date.now();
        writeFileSync(path, next);
        while (!hot) await sleep(5);
        // The other environments' calls.
        await sleep(50);
        const heard = hot as { start: number; end: number; reported: number };
        const asked = performance.now();
        await client.transformRequest('/src/shared/Label.tsx');
        await client.transformRequest('/src/f0/Page0.tsx');
        const answered = performance.now();
        console.log(`${label.padEnd(20)} watcher ${Math.round(heard.start - saved)} ms, hotUpdate ${Math.round(heard.end - heard.start)} ms (${heard.reported} modules), ` +
          `Label and Page0 ${Math.round(answered - asked)} ms; save to page ${Math.round(answered - saved)} ms; ${total(counts)} requests, ${analysed()} modules analysed`);
        if (values.snapshot) {
          for (const waited = performance.now(); !writes.length && performance.now() - waited < 10_000; ) await sleep(20);
          const write = writes[0];
          console.log(write ? `  then the snapshot write: ${Math.round(write.ms)} ms in one block, ${write.requests} requests, ${write.analysed} more modules analysed` : '  no snapshot write');
        }
      }
    }
  } finally {
    await server.close();
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
