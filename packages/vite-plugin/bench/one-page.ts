/**
 * What a person waits for after a save in a Vite dev server: the compiler's bench app (`--features`
 * features of five modules, and `shared/Label.tsx`, which every feature renders) served by a real dev
 * server with the plugin, `--pages` pages opened the way a browser opens them (each page, then every
 * module it imports, transformed), then each edit of the bench (`packages/compiler/bench/app.ts`,
 * `EDITS`) saved and undone. Per save: the time to `hotUpdate`, its time and the modules it reports,
 * the time to answer `Label.tsx` and `Page0.tsx` again (over HTTP, as the HMR client asks), the checker
 * requests, the modules analysed since the save. With `--snapshot`, the snapshot write that follows:
 * its steps (the server answers requests between two), the longest, and a request for `Page0.tsx`
 * sent over HTTP while it is under way, timed to its answer; `--whole` makes the write in one piece, as
 * before it was made in steps (the request then sent as it begins). `--subscription` opens a page with
 * a subscription too, whose event selects what every query reads on its type
 * (`subscriptionResults: 'shared'`): the save is answered without it, and its module is compiled after
 * in steps and sent as an update of its own (`BuildSession.followUp`); its line says when that came.
 * `--now` compiles it before the save is answered, as before. `--shared-mutations` makes each page's
 * mutation carry what every query reads (`mutationResults: 'shared'`): its module is left behind the same
 * way, and compiling it links every query of the project.
 *
 *   pnpm build && node packages/vite-plugin/bench/one-page.ts [--features 100] [--pages 1] [--edits widelyMarkup,widely,component]
 *     [--subscription] [--shared-mutations] [--now] [--snapshot [--whole]] [--backend typescript|tsrs]
 *
 * Times are wall clock on this machine: compare runs made under the same load. Requests and modules
 * analysed are the same on every run.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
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
    'shared-mutations': { type: 'boolean', default: false },
    snapshot: { type: 'boolean', default: false },
    whole: { type: 'boolean', default: false },
    now: { type: 'boolean', default: false },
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
const analysed = () =>
  [...(session?.compiler as unknown as { analyses: Map<string, { ran?: boolean } | null> }).analyses.values()].filter(
    (analysis) => analysis?.ran,
  ).length;
/** Each write of the snapshot: its steps' times, its wall time from the first step to the last, its requests and analyses. */
interface Write {
  steps: number[];
  /** The most modules one step analysed, and the most requests one step sent. */
  most: { analysed: number; requests: number };
  wall: number;
  requests: number;
  analysed: number;
}
const writes: Write[] = [];
let writing: (Write & { began: number }) | undefined;
/** Every request the session's compiler sends, from the start. */
let requests: Map<string, number> | undefined;
const sent = () => (requests ? total(requests) : 0);
/** With `--whole`: what to do as the write begins (send the request that waits for it). */
let beforeWhole: (() => void) | undefined;
const step = (session: BuildSession, run: () => void, whole: boolean) => {
  requests ??= countRequests(session.compiler as Compiler);
  if (whole) {
    beforeWhole?.();
    beforeWhole = undefined;
  }
  const before = { requests: sent(), analysed: analysed() };
  const begin = performance.now();
  run();
  const ms = performance.now() - begin;
  writing ??= { steps: [], most: { analysed: 0, requests: 0 }, wall: 0, requests: 0, analysed: 0, began: begin };
  writing.steps.push(ms);
  writing.requests += sent() - before.requests;
  writing.analysed += analysed() - before.analysed;
  writing.most.requests = Math.max(writing.most.requests, sent() - before.requests);
  writing.most.analysed = Math.max(writing.most.analysed, analysed() - before.analysed);
  if (whole || !session.snapshotPending) {
    const { began, ...write } = writing;
    writes.push({ ...write, wall: performance.now() - began });
    writing = undefined;
  }
};
const prototype = BuildSession.prototype as unknown as {
  slice(): void;
  behindSlice(): void;
  scheduleSnapshot: BuildSession['scheduleSnapshot'];
};
const slice = prototype.slice;
prototype.slice = function (this: BuildSession) {
  // A step of the compile of the modules a save left behind is not the write's.
  if ((this as unknown as { behindRun?: unknown }).behindRun) return slice.call(this);
  step(this, () => slice.call(this), false);
};
/** The compile of the modules the save under way left behind: its steps, the longest (and its requests), and when it sent them. */
let behind: {
  steps: number;
  longest: number;
  most: number;
  sentAt?: number;
  requests?: number;
  analysed?: number;
  ids?: number;
} = { steps: 0, longest: 0, most: 0 };
/** The requests of the save under way. */
let saveCounts: Map<string, number> | undefined;
const behindSlice = prototype.behindSlice;
prototype.behindSlice = function (this: BuildSession) {
  const asked = saveCounts ? total(saveCounts) : 0;
  const begin = performance.now();
  behindSlice.call(this);
  const ms = performance.now() - begin;
  behind.steps++;
  if (ms > behind.longest) Object.assign(behind, { longest: ms, most: (saveCounts ? total(saveCounts) : 0) - asked });
};
if (values.whole) {
  // The write as it was made before steps: the whole of it once the delay passes.
  prototype.scheduleSnapshot = function (this: BuildSession, delay = 300) {
    const timer = setTimeout(() => step(this, () => this.writeSnapshot(), true), delay);
    timer.unref();
    return true;
  };
}
const describeWrite = (write: Write | undefined) => {
  if (!write) return 'none';
  const longest = Math.max(...write.steps);
  const inSteps = write.steps.reduce((sum, ms) => sum + ms, 0);
  return (
    `${write.steps.length} step(s) over ${Math.round(write.wall)} ms (${Math.round(inSteps)} ms in them), the longest ${Math.round(longest)} ms; ` +
    `${write.requests} requests, ${write.analysed} more modules analysed (in one step at most ${write.most.analysed} modules, ${write.most.requests} requests)`
  );
};

const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-one-page-')));
try {
  generate(root, features);
  // Only compiled, never run: the runtime the output imports is a stub.
  writeFileSync(join(root, 'runtime-stub.js'), 'export {};\n');
  if (values.subscription) {
    writeFileSync(
      join(root, 'src', 'f0', 'Live0.tsx'),
      `import { startSubscription } from '../graphql';
import { Item0 } from './Item0';
export function Live0(props: { authorId: string }) {
  const latest = startSubscription().todoAdded({ authorId: props.authorId });
  return <div>{latest && <Item0 todo={latest} details />}</div>;
}
`,
    );
  }
  const plugin = tactiql({
    config: {
      schema: 'schema.graphql',
      backend: values.backend as BackendName,
      ...(values.snapshot ? { snapshot: true } : {}),
      ...(values['shared-mutations'] ? { mutationResults: 'shared' as const } : {}),
    },
  }) as Plugin;
  let hot: { start: number; end: number; reported: number; requests: number; analysed: number } | undefined;
  /** The requests the save under way has sent. */
  let counts: Map<string, number> | undefined;
  /** When the edit being measured was saved (`Date.now()`, as Vite stamps a change). */
  let savedAt = 0;
  /** The file the edit being measured saves: a late event of another (the snapshot's own write) is not the save. */
  let editing = '';
  const hotUpdate = plugin.hotUpdate as (this: unknown, options: HotUpdateOptions) => EnvironmentModuleNode[] | void;
  // Once per environment: the first call does the work, the others are told what it found. A call for an earlier
  // save (an environment's, late behind a snapshot write) is not this save's.
  plugin.hotUpdate = function (this: unknown, options: HotUpdateOptions) {
    if (options.timestamp < savedAt || options.file !== editing) return hotUpdate.call(this, options);
    const begin = performance.now();
    const result = hotUpdate.call(this, options);
    const reported = Array.isArray(result) ? result.length : 0;
    hot = {
      start: hot?.start ?? begin,
      end: performance.now(),
      reported: Math.max(hot?.reported ?? 0, reported),
      // What the first call sent: the one that compiles.
      requests: hot?.requests ?? (counts ? total(counts) : 0),
      analysed: hot?.analysed ?? analysed(),
    };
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
  // The dev server's requests over HTTP, as a browser sends them.
  const http = createHttpServer(server.middlewares);
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const port = (http.address() as AddressInfo).port;
  /**
   * Asks for Page0 over HTTP once the snapshot write is under way (three steps in; with `--whole`, as it begins), and
   * times the answer.
   */
  let asks = 0;
  const duringWrite = (): Promise<string> =>
    new Promise((resolve, reject) => {
      const ask = () => {
        const into = writing?.steps.length ?? 0;
        const begin = performance.now();
        fetch(`http://127.0.0.1:${port}/src/f0/Page0.tsx?ask=${++asks}`)
          .then((response) => response.text())
          .then(() => {
            resolve(
              `a request for Page0 sent ${values.whole ? 'as it began' : `${into} step(s) into it`} answered in ${Math.round(performance.now() - begin)} ms`,
            );
          }, reject);
      };
      if (values.whole) beforeWhole = ask;
      else
        void (async () => {
          for (
            const waited = performance.now();
            !(writing && writing.steps.length >= 3) && !writes.length && performance.now() - waited < 10_000;
          ) {
            await new Promise((next) => setImmediate(next));
          }
          ask();
        })();
    });
  try {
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
    for (let page = 0; page < pages; page++) await open(`/src/f${page}/Page${page}.tsx`);
    if (values.subscription) await open('/src/f0/Live0.tsx');
    const followUp = session!.followUp;
    session!.followUp = values.now
      ? undefined
      : (ids) => {
          Object.assign(behind, {
            sentAt: performance.now(),
            requests: counts ? total(counts) : 0,
            analysed: analysed(),
            ids: ids.length,
          });
          followUp?.(ids);
        };
    console.log(
      `${features * 5} modules, ${values.backend}; ${pages} page(s)${values.subscription ? ' and a subscription' : ''}${values['shared-mutations'] ? ', mutations shared' : ''} open: ${served.size} modules served, ${analysed()} analysed; start and open ${Math.round(performance.now() - opened)} ms`,
    );
    if (values.snapshot) {
      for (const waited = performance.now(); !writes.length && performance.now() - waited < 60_000;) await sleep(20);
      for (const write of writes.splice(0)) console.log(`  the first snapshot write: ${describeWrite(write)}`);
    }
    for (const name of values.edits.split(',')) {
      const edit = EDITS[name as keyof typeof EDITS];
      if (!edit) throw new Error(`--edits are of ${Object.keys(EDITS).join(', ')}`);
      const path = join(root, 'src', edit.file);
      const text = readFileSync(path, 'utf8');
      for (const [label, next] of [
        [name, edit.from ? text.replace(edit.from, edit.to) : text + edit.to],
        [`${name} undone`, text],
      ] as const) {
        hot = undefined;
        writes.length = 0;
        counts = saveCounts = countRequests(session!.compiler as Compiler);
        behind = { steps: 0, longest: 0, most: 0 };
        const saved = performance.now();
        savedAt = Date.now();
        editing = path;
        const during = values.snapshot ? duringWrite() : undefined;
        writeFileSync(path, next);
        while (!hot) await sleep(5);
        // The other environments' calls.
        await sleep(50);
        const heard = hot as { start: number; end: number; reported: number };
        const asked = performance.now();
        // As the HMR client asks for them again: over HTTP, stamped with the save. Not Page0 when the save left it
        // behind (a page whose mutation carries what every query reads): its update comes after.
        const later = session!.behindModules().includes(join(root, 'src', 'f0', 'Page0.tsx'));
        const urls = ['/src/shared/Label.tsx', ...(later ? [] : ['/src/f0/Page0.tsx'])];
        for (const url of urls) await (await fetch(`http://127.0.0.1:${port}${url}?t=${savedAt}`)).text();
        const answered = performance.now();
        console.log(
          `${label.padEnd(20)} watcher ${Math.round(heard.start - saved)} ms, hotUpdate ${Math.round(heard.end - heard.start)} ms (${heard.reported} modules, ` +
            `${heard.requests} requests, ${heard.analysed} analysed), ${later ? 'Label (Page0 behind)' : 'Label and Page0'} ${Math.round(answered - asked)} ms; save to page ${Math.round(answered - saved)} ms; ` +
            `${total(counts)} requests, ${analysed()} modules analysed`,
        );
        if (values.subscription || values['shared-mutations']) {
          for (const waited = performance.now(); session!.behindPending && performance.now() - waited < 60_000;)
            await sleep(5);
          console.log(
            behind.sentAt === undefined
              ? `  then the modules left behind: ${behind.steps} step(s), the longest ${Math.round(behind.longest)} ms (${behind.most} requests); none changed`
              : `  then the modules left behind: ${behind.ids} sent ${Math.round(behind.sentAt - saved)} ms after the save, ${behind.steps} step(s), ` +
                  `the longest ${Math.round(behind.longest)} ms (${behind.most} requests); ` +
                  `${behind.requests} requests, ${behind.analysed} modules analysed by then`,
          );
        }
        if (values.snapshot) {
          const asked = await during;
          for (const waited = performance.now(); !writes.length && performance.now() - waited < 60_000;)
            await sleep(20);
          console.log(`  then the snapshot write: ${describeWrite(writes[0])}; ${asked}`);
        }
      }
    }
  } finally {
    await new Promise((resolve) => http.close(resolve));
    await server.close();
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
