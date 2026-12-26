/**
 * The production build of the Next.js example (`next build and next start`): the build, with the
 * operations of server and client components in its persisted manifest and one compiler process
 * for Turbopack's workers, then `next start` and a tab that the describe's other tests share
 * (`App`); and the build again over its cache, after a client component reads more and after a
 * route is added, which must send the new documents.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Browser } from 'happy-dom';
import { isCall } from '@tactiql/next/loader';
import { expect, it } from 'vitest';
import { newBrowser } from './browser';
import { addRoute, AUTHOR, AVATAR_48, BIGGER } from './fixtures';
import { alive, build, type Bundler, edit, JOURNAL, leftoversIn, root, serve, type Server, tactiqlBin, temporaryDir, traced, until, visit } from './harness';

/** The server and the tab of a `next build and next start` describe: its first test starts them, and the tests that build again replace the server. */
export interface App {
  server: Server;
  browser: Browser;
}

/** The build directory of a bundler's production build. */
export const distOf = (bundler: Bundler) => `.next-e2e-${bundler}`;

/** The first test of the describe: builds, and starts the server and the tab the others share. */
export function builtAndStarted(bundler: Bundler): App {
  const distDir = distOf(bundler);
  const app = {} as App;

  it('builds, with the operations of server and client components in the manifest', async () => {
    const trace = join(JOURNAL, `build-trace-${bundler}.jsonl`);
    rmSync(trace, { force: true });
    const temporary = temporaryDir();
    try {
      await build(bundler, distDir, { TACTIQL_NEXT_LOADER_TRACE: trace, TMPDIR: temporary });
      if (bundler === 'turbopack') {
        // Turbopack runs the loader in a worker process per core: they all ask one compiler
        // process, so the build runs one type checker (counted by the ids the loader's trace
        // gives, never by name).
        const calls = traced(trace).filter(isCall);
        expect(calls.length).toBeGreaterThan(0);
        const checkers = [...new Set(calls.map((call) => call.checker))];
        expect(checkers, 'the checkers of the build').toHaveLength(1);
        const compilers = [...new Set(calls.map((call) => call.pid))];
        expect(compilers, 'the compiler processes of the build').toHaveLength(1);
        // Gone with the build: the compiler process, its checker, its socket and withTactiql's
        // directory; and no worker made this user's directory (tactiql-<uid>): every one of them
        // found withTactiql's, which Turbopack's workers inherit.
        await until(() => ![...compilers, ...(checkers as number[])].some(alive), 15_000, () => 'the compiler process or its checker outlived the build');
        expect(leftoversIn(temporary)).toEqual([]);
      }
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
    const written = readFileSync(join(root, 'persisted-operations.json'), 'utf8');
    // The same file as tactiql persist writes, byte for byte, and the build's own copy (process.env.TACTIQL_MANIFEST).
    const persist = spawnSync(process.execPath, [tactiqlBin, 'persist', join(root, distDir, 'persist.json')], { cwd: root, encoding: 'utf8' });
    expect(persist.status, persist.stderr).toBe(0);
    expect(written).toBe(readFileSync(join(root, distDir, 'persist.json'), 'utf8'));
    expect(readFileSync(join(root, distDir, 'tactiql', 'persisted-operations.json'), 'utf8')).toBe(written);
    const manifest: Record<string, string> = JSON.parse(written);
    const operations = Object.values(manifest).map((document) => /^(?:query|mutation) (\w+)/.exec(document)?.[1]);
    expect(operations.sort()).toEqual([
      'Compose_onSubmit_addTodoMutation',
      'LiveStatus_toggleTodoMutation',
      'RowQuery',
      'Shell_DetailQuery',
      // Routes of the test (see FIXTURES): e2e_faces_page_lead, e2e_nested_page_Later, viewer_me. A module that shares
      // its file name with others takes the directories that tell it apart, and the one nearest the root keeps its name
      // (src/queries.ts, src/app/actions.ts, e2e/Live.tsx; e2e/action/actions.ts beside later/action/actions.ts).
      'action_actions_toggleMissing_toggleTodoMutation',
      'actions_toggleOnServer_toggleTodoMutation',
      'again_queries_againTodosQuery',
      'e2e_faces_page_leadQuery',
      'e2e_later_action_page_LaterActionPage_Acted_retry',
      'e2e_later_after_page_toggleRead_toggleTodoMutation',
      'e2e_later_edge_page_LaterEdgePage_Comments_retry',
      'e2e_later_gone_page_LaterGonePage_Comments_retry',
      'e2e_later_loading_page_LaterLoadingPage_Comments_retry',
      'e2e_later_server_page_LaterServerPage_Comments_retry',
      'e2e_later_throws_page_LaterThrowsPage_Comments_retry',
      'e2e_laterbuilt_page_Cached_Comments_retry',
      'e2e_latercached_page_Cached_Comments_retry',
      'e2e_latercachedfails_page_Cached_Comments_retry',
      'e2e_laterprivate_page_Private_Comments_retry',
      'e2e_nested_page_Later_toggleTodoMutation',
      'keyed_queries_keyedLeadQuery',
      // A <Later>'s retry of one part, persisted with its query (the part's object is asked by its key).
      'later_Live_Comments_retry',
      'later_action_actions_toggleLater_toggleTodoMutation',
      'later_queries_laterActedQuery',
      'later_queries_laterLiveQuery',
      'later_queries_laterTodoQuery',
      'later_queries_slowTodoQuery',
      'member_actions_addAsMember_addTodoMutation',
      'member_actions_addAsMember_deleteTodoMutation',
      'member_todos_actions_addKept_addTodoMutation',
      'queries_allTodosQuery',
      'queries_commentsOfQuery',
      'queries_inboxPagesQuery',
      'queries_searchForQuery',
      'queries_slowOpenTodosQuery',
      'queries_todoByIdQuery',
      'viewer_meQuery',
    ]);
    // What the client component Author reads of the server's snapshot is in the server's query.
    expect(Object.values(manifest).find((document) => document.includes('queries_todoByIdQuery'))).toMatch(/avatar_\w+: avatar\(size: 32\)/);
    // A page prerendered at build time with an api that runs the schema in process (no server listens then).
    expect(readFileSync(join(root, distDir, 'server', 'app', 'e2e', 'built.html'), 'utf8')).toContain('<p id="server">Take a nap</p>');
    app.server = await serve('start', bundler, distDir);
    app.browser = newBrowser();
  });
  return app;
}

/** The last tests of the describe: the build again over its cache, after a change that reads more. */
export function builtAgain(bundler: Bundler, app: App): void {
  const distDir = distOf(bundler);

  it('builds again with the cache after a client component reads more: no stale document', async () => {
    await app.browser?.close();
    await app.server?.stop();
    const change = edit(AUTHOR, ...BIGGER);
    try {
      await build(bundler, distDir);
      app.server = await serve('start', bundler, distDir);
      const html = await (await fetch(`${app.server.url}/todos/t1`)).text();
      expect(html).toContain('<img id="big" src="https://i.pravatar.cc/64?u=ada"');
    } finally {
      change.restore();
      await app.server.stop();
    }
  });

  it('builds again with the cache after a route is added that reads more of a definition: every route sends the new document', async () => {
    const route = addRoute();
    try {
      await build(bundler, distDir);
      app.server = await serve('start', bundler, distDir);
      const added = await visit(app.server, '/added');
      expect(added.html).toContain('<p id="added">https://i.pravatar.cc/48?u=ada</p>');
      expect(added.document).toContain(AVATAR_48);
      expect((await visit(app.server, '/todos/t1')).document).toContain(AVATAR_48);
    } finally {
      route.remove();
      await app.server.stop();
    }
  });
}
