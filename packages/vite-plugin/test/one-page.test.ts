/**
 * A dev server with one page open answers an edit of a component every page renders from that page's
 * modules: no module the browser did not load is analysed again (a page's output that depended on every
 * module of the project made each such save cost a whole check). Counts the modules analysed, not time.
 * `bench/one-page.ts` measures the same server at 500 modules.
 */
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BuildSession, type BackendName } from '@tactiql/compiler';
import { createServer, type EnvironmentModuleNode, type HotUpdateOptions, type Plugin } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit, lookUntil } from '../../../vitest.shared.ts';
import { EDITS, generate } from '../../compiler/bench/app.ts';
import tactiql from '../src/index.ts';
import { projectFiles, unwatched, viteWatch, watched } from './watching.ts';

const here = dirname(fileURLToPath(import.meta.url));
// Inside the package, so the project resolves the runtime.
const scratch = join(here, '.scratch', `one-page-${process.pid}`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The documents a module's output embeds. */
const documents = (code: string): string =>
  [...code.matchAll(/"document":\s*"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1]).join('\n');

/**
 * A dev server on the bench's app of four features, with `pages` open as a browser loads them (the page, then every
 * module of the project it imports). `save` waits for the hot update of a save of Label, and says which modules
 * outside f0 and Label were analysed when it was answered. With `vitest`, the plugin runs as under Vitest, which takes the
 * modules a change changes (`configureVitest`, after the server's set up as Vitest does).
 */
async function serve(root: string, backend: BackendName, pages: readonly string[], vitest?: (file: string) => void) {
  let session: BuildSession | undefined;
  const start = BuildSession.prototype.start;
  BuildSession.prototype.start = function (this: BuildSession, ...args: Parameters<BuildSession['start']>) {
    session = this;
    return start.apply(this, args);
  };
  const plugin = tactiql({ config: { schema: 'schema.graphql', backend } }) as Plugin;
  /** The modules analysed since the last update (an analysis is made on demand, and runs when it is asked something). */
  const analysed = () =>
    [
      ...(
        session!.compiler as unknown as { analyses: Map<string, { ran?: boolean; file: string } | null> }
      ).analyses.values(),
    ]
      .filter((analysis) => analysis?.ran)
      .map((analysis) => relative(join(root, 'src'), analysis!.file))
      .sort();
  const elsewhere = () => analysed().filter((file) => !file.startsWith('f0/') && file !== 'shared/Label.tsx');
  let heard = 0;
  let answeredAfter: string[] = [];
  /** When the edit under way was saved (`Date.now()`, as Vite stamps a change): a call for an earlier save is not its. */
  let savedAt = 0;
  const hotUpdate = plugin.hotUpdate as (this: unknown, options: HotUpdateOptions) => EnvironmentModuleNode[] | void;
  plugin.hotUpdate = function (this: unknown, options: HotUpdateOptions) {
    const result = hotUpdate.call(this, options);
    // The first environment's call is the one that compiles; what it analysed, before anything runs after it.
    if (options.file.endsWith('Label.tsx') && options.timestamp >= savedAt && !heard++) answeredAfter = elsewhere();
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
  if (vitest) {
    (plugin as unknown as { configureVitest(context: unknown): void }).configureVitest({
      vitest: { watcher: { onFileChange: vitest } },
      project: { vite: { watcher: server.watcher } },
    });
  }
  expect(
    await watched(server.watcher, projectFiles(root), 20_000),
    `not watched: ${unwatched(server.watcher, projectFiles(root)).join(', ')}`,
  ).toBe(true);
  const client = server.environments.client;
  const served = new Set<string>();
  const open = async (url: string): Promise<void> => {
    if (served.has(url)) return;
    served.add(url);
    await client.transformRequest(url);
    const module = await client.moduleGraph.getModuleByUrl(url);
    await Promise.all(
      [...(module?.importedModules ?? [])]
        .filter((each) => each.file?.startsWith(join(root, 'src')))
        .map((each) => open(each.url)),
    );
  };
  for (const page of pages) await open(page);
  const label = join(root, 'src', EDITS.widely.file);
  return {
    server,
    client,
    served,
    session: () => session!,
    elsewhere,
    label,
    /** Saves Label with `text` and waits for its hot update: the modules outside f0 and Label its answer analysed. */
    async save(text: string): Promise<string[]> {
      heard = 0;
      savedAt = Date.now();
      writeFileSync(label, text);
      await lookUntil(
        () => heard,
        (count) => count > 0,
        { timeout: 60_000, every: 20 },
      );
      return answeredAfter;
    },
  };
}

// One backend: which modules are analysed is the session's bookkeeping, the same on either checker.
it(
  "answers an edit of a component every page renders from the open page's modules alone",
  { timeout: compileLimit(3) },
  async () => {
    const root = join(scratch, 'page');
    mkdirSync(root, { recursive: true });
    generate(root, 4);
    const dev = await serve(realpathSync(root), 'typescript', ['/src/f0/Page0.tsx']);
    try {
      expect([...dev.served].sort()).toEqual([
        '/src/f0/Author0.tsx',
        '/src/f0/Item0.tsx',
        '/src/f0/Page0.tsx',
        '/src/f0/use0.ts',
        '/src/f0/util0.ts',
        '/src/graphql.ts',
        '/src/shared/Label.tsx',
      ]);
      const text = readFileSync(dev.label, 'utf8');
      // The documents the page's output embeds (Vite stamps its imports after a hot update).
      const page = async () => documents((await dev.client.transformRequest('/src/f0/Page0.tsx'))!.code);
      const first = await page();
      expect(first).toContain('query Page0');
      for (const [name, next, changes] of [
        // Its markup: no document changes.
        ['markup', text.replace(EDITS.widelyMarkup.from, EDITS.widelyMarkup.to), false],
        // A field more: every page's document changes, the open one's too.
        ['a read', text.replace(EDITS.widely.from, EDITS.widely.to), true],
        ['undone', text, false],
      ] as const) {
        await dev.save(next);
        await dev.client.transformRequest('/src/shared/Label.tsx');
        expect((await page()) !== first, name).toBe(changes);
        expect(dev.elsewhere(), name).toEqual([]);
      }
    } finally {
      await dev.server.close();
    }
  },
);

/** The bench's app with `f0/Live0.tsx`, a page with a subscription: its path. */
function withSubscription(root: string): string {
  generate(root, 4);
  const live = join(realpathSync(root), 'src', 'f0', 'Live0.tsx');
  writeFileSync(
    live,
    `import { startSubscription } from '../graphql';
import { Item0 } from './Item0';
export function Live0(props: { authorId: string }) {
  const latest = startSubscription().todoAdded({ authorId: props.authorId });
  return <div>{latest && <Item0 todo={latest} details />}</div>;
}
`,
  );
  return live;
}

/**
 * A page with a subscription whose event selects what every query reads on its type (`subscriptionResults: 'shared'`):
 * finding what that is after a save of Label analyses every module Label reaches. The save is answered without it, and
 * the subscription's module comes after as an update of its own, compiled as a cold start compiles it. Both backends:
 * the module that comes is an incremental compile's.
 */
describe.each<BackendName>(['typescript', 'tsrs'])('a page with a subscription on %s', (backend) => {
  it(
    "answers a save of Label from the open page's modules, then sends the subscription's module as a cold start compiles it",
    { timeout: compileLimit(4) },
    async () => {
      const root = join(scratch, `live-${backend}`);
      mkdirSync(root, { recursive: true });
      const live = withSubscription(root);
      const dev = await serve(realpathSync(root), backend, ['/src/f0/Page0.tsx', '/src/f0/Live0.tsx']);
      const reloaded: string[] = [];
      const reloadModule = dev.client.reloadModule.bind(dev.client);
      dev.client.reloadModule = (module) => {
        reloaded.push(module.file!);
        return reloadModule(module);
      };
      const subscription = async () => documents((await dev.client.transformRequest('/src/f0/Live0.tsx'))!.code);
      const cold = async () => {
        const fresh = new BuildSession({ config: { schema: 'schema.graphql', backend } });
        await fresh.start(root, { serve: true, production: false, hot: true });
        try {
          return documents(fresh.transform(live, readFileSync(live, 'utf8'))!.code!);
        } finally {
          fresh.close();
        }
      };
      try {
        const text = readFileSync(dev.label, 'utf8');
        const first = await subscription();
        expect(first).toContain('subscription Live0');
        for (const [name, next] of [
          ['a read', text.replace(EDITS.widely.from, EDITS.widely.to)],
          ['undone', text],
        ] as const) {
          reloaded.length = 0;
          expect(await dev.save(next), name).toEqual([]);
          // Then the subscription's module comes, compiled again with what every module reads now.
          await lookUntil(
            () => reloaded.length,
            (count) => count > 0,
            { timeout: 60_000, every: 20 },
          );
          expect(reloaded, name).toEqual([live]);
          expect(dev.session().behindPending, name).toBe(false);
          const now = await subscription();
          expect(now.includes('avatar(size: 16)'), name).toBe(name === 'a read');
          expect(now, name).toBe(await cold());
        }
      } finally {
        await dev.server.close();
      }
    },
  );
});

// One backend: what is checked is which modules the plugin hands Vitest, not what they compile to.
it(
  "under Vitest, hands Vitest the subscription's module with the save that changes it: Vitest hears of no module after",
  { timeout: compileLimit(3) },
  async () => {
    const root = join(scratch, 'vitest');
    mkdirSync(root, { recursive: true });
    const live = withSubscription(root);
    const handed: string[] = [];
    const dev = await serve(realpathSync(root), 'typescript', ['/src/f0/Live0.tsx'], (file) => handed.push(file));
    try {
      const text = readFileSync(dev.label, 'utf8');
      await dev.save(text.replace(EDITS.widely.from, EDITS.widely.to));
      await lookUntil(
        () => handed.includes(live),
        (found) => found,
        { timeout: 30_000, every: 20 },
      );
      expect(handed).toContain(live);
      expect(dev.session().behindPending).toBe(false);
    } finally {
      await dev.server.close();
    }
  },
);
