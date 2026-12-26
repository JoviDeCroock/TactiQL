/**
 * `next dev` of the example (`next dev`): the tests that only read pages share one server (`on
 * one server`) and leave the example server as they found it; each test that edits files or needs
 * a cold start has a cold `next dev` of its own, started before it (`coldDev`). A client component
 * that reads more, reads the compiler cannot follow, hooks that become server modules, routes
 * added and removed while it runs, and Cache Components' development validation.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../../vitest.shared';
import { addIsland, addRoute, addShelled, addUnchecked, AUTHOR, AVATAR_48, BIGGER, FIXTURES_DIR, UNCHECKED_WAYS } from './fixtures';
import { type Bundler, clear, compiled, COMPILING, edit, log, names, releaseParts, root, serve, type Server, type ServerState, stateOf, step, toggleBack, until, untilProgress, visit } from './harness';
import { failedPartShows, laterInPayloads, navigationStreams, rowsAskAgain, streamsTheFirstPartFirst } from './later';
import { inbox } from './pages';
import { eachSeesItsOwn, nothingOfTheServersOptions, PAGES, signedIn } from './visitors';

/** The describe of a case with a cold `next dev` of its own (`coldDev`). */
const COLD_DEV = 'with a cold next dev of its own';

/**
 * A cold `next dev` (`serve`: "Ready in", then /graphql compiled) alone on a quiet machine,
 * with webpack, the slower bundler: the limit of the hook that starts a case's own server.
 */
const COLD_DEV_LIMIT = compileLimit(30);

/**
 * A case's own cold `next dev`, started in a `beforeAll` of the case's describe with the limit
 * of a cold start, not inside the case: under load webpack's start alone took most of a case's
 * limit before anything was checked. `prepare` writes what must exist before the server starts
 * (webpack's next dev can miss a route directory created while it starts) and its `remove()`
 * runs after the case; the top-level afterEach stops the server once the case ran.
 */
function coldDev<T extends { remove(): void } | undefined = undefined>(bundler: Bundler, distDir: string, prepare?: () => T): { server: () => Server; prepared: () => T } {
  let server: Server | undefined;
  let made: T | undefined;
  beforeAll(async () => {
    made = prepare?.();
    server = await serve('dev', bundler, distDir);
  }, COLD_DEV_LIMIT);
  afterAll(() => made?.remove());
  return { server: () => server!, prepared: () => made as T };
}

/** The tests of the describe 'next dev (%s)', for one bundler. */
export function nextDev(bundler: Bundler): void {
  it("with Cache Components, a signed-in visitor's hole asks once, as the visitor: the development validation's HTML passes of the page ask nothing, and nothing is refused as seen in two requests", async () => {
    const server = await serve('dev', bundler, `.next-e2e-cc-dev-${bundler}`);
    try {
      for (const member of ['alice', 'bob', 'alice']) {
        await clear(server);
        const html = await (await fetch(`${server.url}/e2e/member-hole`, { headers: { cookie: `member=${member}` } })).text();
        expect(/id="member">(\w+)</.exec(html)?.[1], member).toBe(member);
        // Next.js validates the page after the response, rendering its HTML again from the
        // request's payload (\`validation-client\`, \`prerender-client\`): those asked a second
        // and third time, anonymously.
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        expect((await log(server)).map((entry) => [entry.operation, entry.member]), member).toEqual([['viewer_meQuery', member]]);
      }
      expect(server.output()).not.toMatch(/in two requests|tactiql:/);
    } finally {
      await server.stop();
    }
  });

  // The tests that only read pages share one next dev (a start of webpack's takes half a minute
  // and more, and compiles each page again): each leaves the example server as it found it, which
  // the afterEach below checks of the test that just ran. A test that needs a cold start or edits
  // files has a server of its own (below).
  // Turbopack, Next.js's default: these read pages, whose HTML and payloads come from the runtime, not the bundler. What
  // webpack compiles is read by the same checks under next start (start.ts), and its next dev by the cold starts below.
  describe.runIf(bundler === 'turbopack')('on one server', () => {
    let started: Promise<Server> | undefined;
    let found: ServerState | undefined;
    /** The group's next dev, in a build directory of its own: started by the first test that asks for it. */
    const shared = (): Promise<Server> =>
      (started ??= serve('dev', bundler, `.next-e2e-dev-shared-${bundler}`, { shared: true }).then(
        async (server) => {
          found = await stateOf(server);
          return server;
        },
        (error: unknown) => {
          started = undefined;
          throw error;
        },
      ));

    // A test that left the comments held or failing, or the todos changed, fails here, not the
    // next one; the server is put back (held or failing released; changed todos: a new server).
    afterEach(async () => {
      const server = await started?.catch(() => undefined);
      if (!server || !found) return;
      const now = await stateOf(server);
      if (JSON.stringify(now) === JSON.stringify(found)) return;
      await releaseParts(server);
      if (JSON.stringify(now.todos) !== JSON.stringify(found.todos)) {
        started = undefined;
        await server.stop();
      }
      expect(now, 'the example server after this test (held or failing comments, the todos), against before it').toEqual(found);
    });

    afterAll(async () => {
      const server = await started?.catch(() => undefined);
      started = undefined;
      await server?.stop();
    });

    // Next.js streams: a server api's query in parts answers with its first part (later-rules.md, "Next.js streams by default").
    it('<Later> streamed: the HTML streams the first part, then the part (a server component\'s api.fetch, a client component\'s preload, and the HTML pass)', async () => {
      await streamsTheFirstPartFirst(await shared());
    });

    it('startQuery(todo) in each row of a server component\'s list: the HTML pass asks once per row, all at once', async () => {
      await rowsAskAgain(await shared());
    });

    it('<Later> streamed: a navigation\'s payload streams the first part, then the part', async () => {
      await navigationStreams(await shared());
    });

    it('<Later>: a part that fails shows the <Later> fallback in the HTML', async () => {
      await failedPartShows(await shared());
    });

    it('<Later>: once the stream has finished, the HTML and a navigation\'s payload have the part, asked once', async () => {
      await laterInPayloads(await shared());
    });

    it.each(['network-only', 'cache-and-network'])('renders what <Hydrate> sent under %s in the HTML, without asking again', async (policy) => {
      const server = await shared();
      await fetch(`${server.url}/e2e/policy?policy=${policy}`);
      await clear(server);
      const html = await (await fetch(`${server.url}/e2e/policy?policy=${policy}`)).text();
      const value = (id: string) => new RegExp(`id="${id}">([A-Z]+)<`).exec(html)?.[1];
      expect(value('server')).toBeDefined();
      expect([value('live'), value('bounded')]).toEqual([value('server'), value('server')]);
      expect(/id="live-count">(\d+)</.exec(html)?.[1]).toBe(/id="server-count">(\d+)</.exec(html)?.[1]);
      expect(names(await log(server)).sort()).toEqual(['queries_allTodosQuery', 'queries_todoByIdQuery']);
    });

    it("the inbox's page one is in the HTML, fetched once by the page's server component", async () => {
      await inbox(await shared());
    });

    it('passes a fetched list of union members to a client component: React reads its development probes of the data', async () => {
      const server = await shared();
      const response = await fetch(`${server.url}/search?q=a`);
      const html = await response.text();
      expect(response.status, server.output()).toBe(200);
      expect(html).toContain('<ul id="results"><li>Ship persisted operations<!-- --> (<!-- -->OPEN<!-- -->)</li>');
      expect(html).toContain('<li>Ada</li><li>Grace</li></ul>');
    });

    // Development prints the HTML pass's note once per query and process: this test is the first of
    // the group to render /e2e/member, and reads only what the server printed while it ran.
    it("a signed-in visitor's client components are rendered as the visitor by the HTML pass (clientComponentsAsVisitor); without the flag development names the query and the flag", async () => {
      const server = await shared();
      const from = server.output().length;
      await signedIn(server);
      expect(server.output().slice(from)).toContain("tactiql: viewer_meQuery was sent by the server's HTML pass");
      expect(server.output().slice(from)).toContain('add clientComponentsAsVisitor: true');
    });

    // Last in the group: most of its pages are compiled by then. A test per page: a page webpack
    // has not compiled yet takes it half a minute at a load of 20 (the HTML's compile, then the
    // client's, which the Flight request waits for), twelve of them longer than one test's limit.
    // Each page is compiled (a step that ends when it answered, or when the server printed nothing
    // for a minute), then read.
    describe("puts nothing of the server's connect() options in any page, HTML or Flight (React's development payload included), and serves two users each their own data", () => {
      it.each(PAGES)('%s', async (path) => {
        const server = await shared();
        const before = await stateOf(server);
        try {
          await step(`${path} compiled`, () => compiled(server, path));
          await step(`${path} holds none of the options`, () => nothingOfTheServersOptions(server, [path]));
        } finally {
          // /e2e/nested toggles t3 at each render: the todos go back to how the test found them.
          await toggleBack(server, before);
        }
      });

      it('serves two users at once each their own data', async () => {
        await step('two users at once', async () => eachSeesItsOwn(await shared()));
      });
    });
  });

  describe(COLD_DEV, () => {
    const dev = coldDev(bundler, `.next-e2e-dev-${bundler}`);
    it('compiles the server query again when a client component it renders reads more, into its own manifest: a production build\'s stays as it was', async () => {
      const production = join(root, 'persisted-operations.json');
      const read = (file: string) => {
        try {
          return readFileSync(file, 'utf8');
        } catch {
          return undefined;
        }
      };
      const before = read(production);
      const distDir = `.next-e2e-dev-${bundler}`;
      const server = dev.server();
      const page = () => fetch(`${server.url}/todos/t1`).then((response) => response.text());
      try {
        expect(await page()).toContain('by <!-- -->Ada');
        expect(await page()).not.toContain('id="big"');
        const change = edit(AUTHOR, ...BIGGER);
        try {
          await untilProgress(async () => (await page()).includes('<img id="big" src="https://i.pravatar.cc/64?u=ada"'), () => server.output(), COMPILING);
          // The dev server's manifest, which the route handler reads (process.env.TACTIQL_MANIFEST), has the new document.
          await untilProgress(() => !!read(join(root, distDir, 'tactiql', 'persisted-operations.json'))?.includes('avatar(size: 64)'), () => server.output(), COMPILING);
          expect(read(production)).toBe(before);
        } finally {
          change.restore();
        }
        await untilProgress(async () => !(await page()).includes('id="big"'), () => server.output(), COMPILING);
        expect(server.output()).not.toMatch(/TACTIQL\d+/);
      } finally {
        await server.stop();
      }
    });
  });

  describe(COLD_DEV, () => {
    const dev = coldDev(bundler, `.next-e2e-dev-${bundler}`, addUnchecked);
    it('checks what client components read of server data, however it arrives: a field the document lacks throws, naming it', async () => {
      const routes = dev.prepared();
      const server = dev.server();
      try {
        for (const way of UNCHECKED_WAYS) {
          const before = server.output().length;
          const response = await fetch(`${server.url}/unchecked/${way}`);
          const html = await response.text();
          await until(() => /"secret" was read from the data of \w+ \(props from a server component\)/.test(server.output().slice(before)), 20_000, () => `${way}: ${response.status}\n${server.output().slice(before)}`);
          // Never the page with the field silently empty.
          expect(html, way).not.toMatch(/<p>Write the compiler<\/p>/);
        }
        // Two sizes on one user across the boundary, with the development checks on: each site reads its own key.
        const faces = await (await fetch(`${server.url}/e2e/faces`)).text();
        const sizes = [...(/<p id="faces">(.*?)<\/p>/.exec(faces)?.[1] ?? '').matchAll(/src="[^"?]*\/(\d+)\?u=ada" width="(\d+)"/g)].map((match) => [match[1], match[2]]);
        expect(sizes).toEqual([['24', '24'], ['96', '96']]);
        // The same read through a parameter typed object never reaches the guard: it does not compile.
        const before = server.output().length;
        const refused = await fetch(`${server.url}/unchecked/refused`);
        await refused.text();
        await untilProgress(() => server.output().slice(before).includes('TACTIQL1352'), () => server.output(), COMPILING);
        expect(refused.status).toBe(500);
      } finally {
        routes.remove();
        await server.stop();
      }
    });
  });

  describe(COLD_DEV, () => {
    const dev = coldDev(bundler, `.next-e2e-dev-${bundler}`, addIsland);
    it('reports TACTIQL1185 without a restart when a module with a hook becomes a server module through a new import', async () => {
      // Written before the server started (coldDev): webpack's next dev can miss a route directory
      // created while it is starting (see `serve`). The change the test is about comes after.
      const island = dev.prepared();
      let server: Server | undefined;
      try {
        server = dev.server();
        let html = '';
        await untilProgress(async () => (html = await (await fetch(`${server!.url}/island`)).text()).includes('<p id="island">'), () => server!.output(), COMPILING);
        expect(html).toContain('<p id="island">5</p>');
        expect(server.output()).not.toContain('TACTIQL1185');
        island.serverImports();
        await untilProgress(async () => {
          await fetch(`${server!.url}/island`);
          return server!.output().includes('TACTIQL1185');
        }, () => server!.output(), COMPILING);
      } finally {
        island.remove();
        await server?.stop();
      }
    });
  });

  // Each edit starts with the same empty shell on a running server. Check the first page
  // before making the edit so that both cases exercise invalidation of an existing build.
  async function emptyShell(server: Server): Promise<void> {
    let html = '';
    await step(`${bundler} served the empty shell`, () => untilProgress(async () => {
      const response = await fetch(`${server.url}/shelled`);
      html = await response.text();
      return response.status === 200 && html.includes('<div id="shell">');
    }, server.output, COMPILING));
    expect(html).toContain('<div id="shell">empty</div>');
    expect(server.output()).not.toContain('TACTIQL1185');
  }

  describe(COLD_DEV, () => {
    const dev = coldDev(bundler, `.next-e2e-dev-${bundler}`, addShelled);
    it('reports TACTIQL1185 without a restart when a shell renders the hook component a page hands it', async () => {
      const server = dev.server();
      const shelled = dev.prepared();
      await emptyShell(server);
      // The shell does not import the module with the hook. Its render now runs that module on the server.
      const status = async () => (await fetch(`${server.url}/shelled`)).status;
      shelled.render(true);
      try {
        await step(`${bundler} rejected the hook in Shell`, () => untilProgress(async () => (await status()) === 500 && server.output().includes('TACTIQL1185'), server.output, COMPILING));
        expect(server.output()).toMatch(/Island runs on the server: it is rendered at src\/app\/shelled\/Shell\.tsx:\d+:\d+, in Shell, which runs for the page src\/app\/shelled\/page\.tsx/);
      } finally {
        shelled.render(false);
      }
      await step(`${bundler} recovered after the shell edit`, () => untilProgress(async () => (await status()) === 200, server.output, COMPILING));
    });
  });

  describe(COLD_DEV, () => {
    const dev = coldDev(bundler, `.next-e2e-dev-${bundler}`, addShelled);
    it('reports TACTIQL1185 without a restart when a new route re-exports a hook component as its page', async () => {
      const server = dev.server();
      await emptyShell(server);
      const before = server.output().length;
      const output = () => server.output().slice(before);
      dev.prepared().reexport();
      await step(`${bundler} rejected the re-exported hook`, () => untilProgress(async () =>
        (await fetch(`${server.url}/shelled/again`)).status === 500 && output().includes('TACTIQL1185'), output, COMPILING));
      expect(output()).toContain('Island runs on the server: it is the page src/app/shelled/again/page.tsx, a server component.');
    });
  });

  describe(COLD_DEV, () => {
    const dev = coldDev(bundler, `.next-e2e-dev-${bundler}`);
    it('serves a route added while it runs with the current documents, and drops a removed reader', async () => {
      const server = dev.server();
      const route = addRoute();
      try {
        route.remove();
        const before = await visit(server, '/todos/t1');
        expect(before.document).toBeDefined();
        expect(before.document).not.toContain(AVATAR_48);
        addRoute();
        // Each answer is the new field or an error naming it; never the page without it.
        let added = await visit(server, '/added');
        await untilProgress(async () => (added = await visit(server, '/added')).status !== 404, () => server.output(), COMPILING);
        expect({ status: added.status, document: added.document?.includes(AVATAR_48) }).toEqual({ status: 200, document: true });
        expect(added.html).toContain('<p id="added">https://i.pravatar.cc/48?u=ada</p>');
        // The route that was there first sends the same document.
        expect((await visit(server, '/todos/t1')).document).toContain(AVATAR_48);
        route.remove();
        await untilProgress(async () => !(await visit(server, '/todos/t1')).document?.includes(AVATAR_48), () => server.output(), COMPILING);
        expect(server.output()).not.toMatch(/TACTIQL\d+/);
      } finally {
        route.remove();
        await server.stop();
      }
    });
  });

  // A cold build reports TACTIQL1002 in keyed/field.ts once a page hands it 'avatar'. The running server must too: a route
  // no existing file imports changes none of the helper's files, so the helper compiles again only because a module a
  // file it was not told of can change compiles again at every change (before that, Turbopack kept the helper's old
  // output: no error, and the page failed at run time on the read its document left out).
  describe(COLD_DEV, () => {
    const dev = coldDev(bundler, `.next-e2e-dev-${bundler}`);
    it('reports the error of a keyed helper when a route added while it runs hands it a key whose field takes arguments, and drops it when the route goes', async () => {
      const added = join(root, FIXTURES_DIR, 'keyed', 'added');
      const addKeyed = () => {
        mkdirSync(added, { recursive: true });
        writeFileSync(
          join(added, 'page.tsx'),
          `import { getApi } from '../../../../api';
  import { field } from '../field';
  import { keyedLead } from '../queries';

  export const dynamic = 'force-dynamic';

  export default async function KeyedAdded() {
    const todo = await getApi().fetch(keyedLead);
    return todo && <p id="keyed-added">{String(field(todo.author, 'avatar'))}</p>;
  }
  `,
        );
      };
      const server = dev.server();
      const page = async (path: string) => {
        const response = await fetch(server.url + path);
        return { status: response.status, html: await response.text() };
      };
      const ERROR = /field\.ts[^]{0,200}TACTIQL1002|TACTIQL1002[^]{0,200}"avatar" takes arguments/;
      try {
        await step('the helper\'s page before', async () => {
          const before = await page('/e2e/keyed');
          expect(before.html).toContain('<p id="keyed">Ada</p>');
          expect(server.output()).not.toMatch(/TACTIQL1002/);
        });
        const from = server.output().length;
        addKeyed();
        let answer = { status: 404, html: '' };
        await step('the added route compiled', () =>
          untilProgress(async () => (answer = await page('/e2e/keyed/added')).status !== 404, server.output, { quiet: 60_000, cap: 180_000 }));
        // Its output reaches the terminal by the next answer.
        await page('/e2e/keyed/added');
        // What the server said about the added route, for a run that fails.
        writeFileSync(join(root, '.next-e2e-journal', `keyed-${bundler}.txt`), server.output().slice(from));
        await step('the helper\'s error reported', async () => {
          expect({ status: answer.status, error: ERROR.test(server.output().slice(from)) }, `${answer.html.slice(0, 300)}\n${server.output().slice(from)}`).toEqual({ status: 500, error: true });
        });
        rmSync(added, { recursive: true, force: true });
        await step('the helper\'s page after the route went', () =>
          untilProgress(async () => (await page('/e2e/keyed')).html.includes('<p id="keyed">Ada</p>'), server.output, { quiet: 60_000, cap: 180_000 }));
        const after = server.output().length;
        await page('/e2e/keyed');
        expect(server.output().slice(after)).not.toMatch(/TACTIQL1002/);
      } finally {
        rmSync(added, { recursive: true, force: true });
        await server.stop();
      }
    });
  });
}
