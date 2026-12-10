import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import nogql from '@nogql/vite-plugin';
import react from '@vitejs/plugin-react';
import { build } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outRoot = join(root, 'node_modules', '.nogql-e2e');

interface Request {
  query?: string;
  documentId?: string;
  variables?: Record<string, unknown>;
}

type Mode = 'development' | 'production';

interface Built {
  outDir: string;
  manifest: Record<string, string>;
  mode: Mode;
}

/**
 * Builds the example for Node through the Vite plugin: the server entry and the
 * interaction script. In development the runtime guard is on: reading a field that is
 * not in a response throws.
 */
async function buildApp(name: string, stripDocuments: boolean, mode: Mode): Promise<Built> {
  const outDir = join(outRoot, name);
  const manifestFile = join(outRoot, `${name}.json`);
  // Build and run in the same mode; vitest would otherwise leave NODE_ENV as "test".
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = mode;
  await build({
    root,
    mode,
    configFile: false,
    logLevel: 'silent',
    plugins: [
      // Development builds check hoisted arguments at their reads, as `serve` does.
      nogql({ config: { schema: 'schema.graphql', persisted: { stripDocuments, manifest: manifestFile } }, verify: mode === 'development' }),
      react(),
    ],
    build: {
      ssr: true,
      outDir,
      emptyOutDir: true,
      rollupOptions: {
        input: { 'entry-server': join(root, 'src/entry-server.tsx'), interact: join(root, 'test/interact.tsx') },
      },
    },
  }).finally(() => {
    process.env.NODE_ENV = previous;
  });
  return { outDir, manifest: JSON.parse(readFileSync(manifestFile, 'utf8')), mode };
}

/** happy-dom's window as the global one, for code that runs in a browser. */
const DOM = `
  const { Window } = await import('happy-dom');
  const window = new Window({ url: 'http://localhost/' });
  for (const key of ['window', 'document', 'navigator', 'Event', 'MouseEvent', 'FormData', 'HTMLElement', 'HTMLInputElement', 'Node']) {
    Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
  }
`;

/** Runs an export of a built entry in a fresh process, against a fresh in-page server. */
function run<T>(built: Built, entry: string, call: string, dom = false): { result: T; requests: Request[] } {
  const script = `
    ${dom ? DOM : ''}
    const app = await import(${JSON.stringify(pathToFileURL(join(built.outDir, `${entry}.js`)).href)});
    app.setPersistedOperations(${JSON.stringify(built.manifest)});
    const result = await app.${call}();
    console.log(JSON.stringify({ result, requests: app.requests }));
    process.exit(0);
  `;
  const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: root,
    env: { ...process.env, NODE_ENV: built.mode },
    encoding: 'utf8',
  });
  return JSON.parse(stdout);
}

const find = (requests: Request[], manifest: Record<string, string>, operation: string) =>
  requests.filter((request) => (request.query ?? manifest[request.documentId!])?.includes(operation));

afterAll(() => rmSync(outRoot, { recursive: true, force: true }));

describe('example app, compiled by the vite plugin', () => {
  let documents: Built;
  let persisted: Built;

  it('renders with data fetched through the compiled queries', async () => {
    documents = await buildApp('documents', false, 'development');
    const { result: html, requests } = run<string>(documents, 'entry-server', 'render');
    // A development build, run with NODE_ENV=development: the runtime guard is on, and
    // every read of the app is in the response.
    const chunks = readdirSync(join(documents.outDir, 'assets')).map((file) => readFileSync(join(documents.outDir, 'assets', file), 'utf8'));
    expect(chunks.some((chunk) => chunk.includes('was read from the data of'))).toBe(true);
    // Hoisted arguments are checked where they are read.
    const app = [readFileSync(join(documents.outDir, 'entry-server.js'), 'utf8'), ...chunks].join('\n');
    expect(app).toMatch(/\[verifyArguments\(\w+, "todos_[0-9a-f]{8}"/);

    // Root fields, and a variable hoisted from props.
    expect(html).toContain('Signed in as <!-- -->Ada');
    expect(html).toContain('Write the compiler');
    expect(html).toContain('Ship persisted operations');
    expect(html).toContain('3<!-- --> todos'); // limit: 3
    expect(html).not.toContain('<s>Delete the .graphql files</s>');
    // A field with arguments, read inside a child component's fragment.
    expect(html).toContain('https://i.pravatar.cc/24?u=ada');
    // Narrowing on __typename.
    expect(html).toContain('Todo: Take a nap');
    expect(html).toContain('User: Ada');
    // Comments are behind @include and were not asked for.
    expect(html).not.toContain('Looks good');
    // Subscriptions start in the browser, not while rendering on the server.
    expect(html).toContain('Nothing added yet.');

    // A context: TodoItem reads the viewer TodoList provides, and its fields are in TodoList's query.
    expect(html).toContain(' (yours)');
    expect(requests.find((request) => request.query?.includes('query TodoListQuery'))!.query).toMatch(/viewer \{[^}]*\bid\b[^}]*\bname\b/);

    // A custom hook with its own query: the fields its caller reads are fetched by the hook.
    expect(html).toContain('Hello, <!-- -->Ada');
    const viewer = requests.find((request) => request.query?.includes('query useViewerQuery'))!;
    // What Header reads of the hook's data is merged into the hook's query.
    expect(viewer.query).not.toContain('fragment Header_useViewer');
    expect(viewer.query).toMatch(/viewer \{[^}]*\bname\b/);

    // Every todo shows on request: the server renders the button that preloads them.
    expect(html).toContain('<h2>All todos</h2><button>Show all todos</button>');

    // A status that failed: the rest of the list shows, and errorsOf says which field.
    expect(html).toMatch(/<li>Grace<!-- -->: <!-- -->status unknown<\/li>/);
    expect(html).toContain('<p role="status">Could not load <!-- -->todos.1.author.status, todos.3.author.status</p>');

    expect(requests).toHaveLength(4);
    const todoList = requests.find((request) => request.query?.includes('query TodoListQuery'))!;
    expect(todoList.variables).toEqual({ limit: 3, showComments: false });
    expect(todoList.query).toContain('fragment TodoItem_todo on Todo');
    // Every operation of the project, as nogql persist writes it: TodoPage's two queries
    // too, though no entry of this build renders it.
    expect(Object.values(documents.manifest).map((document) => /^\w+ \w+/.exec(document)![0]).sort()).toEqual([
      'mutation AllTodos_deleteTodoMutation',
      'mutation AllTodos_onSubmit_addTodoMutation',
      'mutation TodoItem_toggleTodoMutation',
      'mutation TodoList_deleteTodoMutation',
      'mutation TodoList_markDoneMutation',
      'mutation TodoList_onSubmit_addTodoMutation',
      'query SearchQuery',
      'query TeamQuery',
      'query TodoDetails_AuthorTodos_feedPagesQuery',
      'query TodoListQuery',
      'query details_todoDetailsQuery',
      'query feeds_allTodosPagesQuery',
      'query pageQueries_todoCommentsQuery',
      'query pageQueries_todoHeaderQuery',
      'query report_allTexts_pageQuery',
      'query useViewerQuery',
      'subscription LatestTodo_todoAddedSubscription',
      'subscription LatestTodo_todoAddedSubscription2',
    ]);
  });

  it('runs mutations and subscriptions in the browser', () => {
    const { result, requests } = run<Record<string, string>>(documents, 'interact', 'interact', true);

    expect(result.loaded).toContain('Nothing added yet.');
    // An empty list refetched after a mutation created what it lists: the query's
    // typenames reach urql's cache as additionalTypenames.
    expect(result.searched).not.toContain('Todo: Try mutations');
    expect(result.added).toContain('<li>Todo: Try mutations</li>');
    // Once searched, once refetched after the toggle (it changed a Todo), once after the add.
    expect(result.searchRequests).toBe('3');
    // The mutation's arguments were evaluated at the call, and its result read.
    expect(result.added).toContain('Added “Try mutations” for Ada');
    const [added] = find(requests, documents.manifest, 'mutation TodoList_onSubmit_addTodoMutation');
    expect(added!.variables).toEqual({ text: 'Try mutations' });
    // Both subscriptions heard of it: the latest event, rendered by a fragment
    // component, and the reducer's count.
    expect(result.added).toMatch(/<p>1 added, latest: <label>.*Try mutations<\/label><\/p>/);
    expect(find(requests, documents.manifest, 'subscription LatestTodo_todoAddedSubscription')).toHaveLength(2);
    // Toggling showed the optimistic value while the server's answer was held back,
    // then refetched the list.
    expect(result.loaded).not.toContain('<s>Write the compiler</s>');
    expect(result.optimistic).toContain('<s>Write the compiler</s>');
    expect(result.heldWhileShown).toBe('1');
    expect(result.toggled).toContain('<s>Write the compiler</s>');
    // TodoItem passed the todo itself to the list's callback, which read it.
    expect(result.toggled).toContain('<p>Marked “Write the compiler” done</p>');
    const [toggled] = find(requests, documents.manifest, 'mutation TodoItem_toggleTodoMutation');
    expect(toggled!.variables).toEqual({ id: 't1' });

    // Hovering "Show all todos" preloaded the feed's first page: the click showed it
    // without a fallback or a second request.
    expect(result.allFallback).toBe('false');
    expect(result.allFirstPages).toBe('1');
    // startPages(): the next page is requested after the cursor of the last one.
    expect(result.paged.match(/<li>/g)).toHaveLength(4);
    const pages = find(requests, documents.manifest, 'query feeds_allTodosPagesQuery').map((request) => request.variables);
    expect(pages).toContainEqual({ after: null });
    expect(pages).toContainEqual({ after: 't2' });
    // refetch() fetched what changed on the server, without showing a fallback.
    // A todo's details, preloaded on hover: shown on click without a fallback or a second request.
    // "you": the viewer, read from the context TodoList provides, fetched by TodoList's query.
    // With the first page of the author's todos, a list that belongs to the author.
    expect(result.details).toBe(
      '<h3>Ship persisted operations</h3><p>By you, open</p><ul><li>Looks good</li><li>Ship it</li></ul>' +
        '<ol><li>Write the compiler</li><li>Ship persisted operations</li></ol><button>More by Ada</button>',
    );
    expect(result.detailsFallback).toBe('false');
    expect(result.detailsRequests).toBe('1');
    // One request through first paint (the preload), then one per loadMore(). (Later, a
    // mutation that returns a Todo refetches the details, and with them the pages after page one.)
    expect(result.authorPagesAtFirstPaint).toBe('0');
    expect(result.authorMore).toBe('<li>Write the compiler</li><li>Ship persisted operations</li><li>Take a nap</li>');
    expect(JSON.parse(result.authorPages)).toEqual([{ id: 'u1', after: 't3' }]);
    const detailsQuery = find(requests, documents.manifest, 'query details_todoDetailsQuery')[0]!;
    expect(detailsQuery.variables).toEqual({ id: 't3' });
    expect(result.refreshed).toContain('Wire up urql, twice');
    expect(result.fallback).toBe('false');

    // insert: the new todo showed on top of the list while the server's answer was held
    // back, then the refetched list had the server's todo in its place.
    expect(result.inserted).toMatch(/^<p>Signed in as Ada, 4 todos/);
    expect(result.inserted.indexOf('Try mutations')).toBeLessThan(result.inserted.indexOf('Write the compiler'));
    expect(result.added).toContain('Signed in as Ada, 3 todos');
    // remove: deleting it took it off the list before the server answered, and the
    // refetched list agrees.
    expect(result.removed).not.toContain('Try mutations');
    const [deleted] = find(requests, documents.manifest, 'mutation TodoList_deleteTodoMutation');
    expect(deleted!.variables).toEqual({ id: 't6' });
    expect(result.deleted).toContain('Signed in as Ada, 3 todos');
    expect(result.deleted).toContain('Write the compiler');
    expect(result.deletedItems).not.toContain('Try mutations');
  });

  it('reads every page of the feed definition on the server', () => {
    // api.pages() in a loop (src/report.ts, run by the server entry): every page, each after
    // the cursor of the one before, with what the loop reads.
    const { result, requests } = run<string>(documents, 'entry-server', 'report');
    expect(result).toBe('Write the compiler | Wire up urql | Ship persisted operations | Delete the .graphql files | Take a nap');
    expect(requests.map((request) => request.variables)).toEqual([{ after: null }, { after: 't2' }, { after: 't4' }]);
    expect(requests[0]!.query).toMatch(/^query feeds_allTodosPagesQuery/);
  });

  it('sends only ids when documents are stripped', async () => {
    persisted = await buildApp('persisted', true, 'production');
    const { result: html, requests } = run<string>(persisted, 'entry-server', 'render');

    expect(html).toContain('Write the compiler');
    expect(html).toContain('User: Ada');
    expect(requests).toHaveLength(4);
    for (const request of requests) {
      expect(request.query).toBeUndefined();
      expect(persisted.manifest[request.documentId!]).toMatch(/^query /);
    }
    const bundle = readFileSync(join(persisted.outDir, 'entry-server.js'), 'utf8');
    expect(bundle).not.toContain('query TodoListQuery');
  });

  it('runs mutations and subscriptions by id when documents are stripped', () => {
    const { result, requests } = run<Record<string, string>>(persisted, 'interact', 'interact', true);

    expect(result.added).toContain('Added “Try mutations” for Ada');
    expect(result.added).toMatch(/<p>1 added, latest: <label>.*Try mutations<\/label><\/p>/);
    expect(result.toggled).toContain('<s>Write the compiler</s>');
    const kinds = requests.map((request) => {
      expect(request.query).toBeUndefined();
      return persisted.manifest[request.documentId!]!.split(' ', 1)[0];
    });
    expect(new Set(kinds)).toEqual(new Set(['query', 'mutation', 'subscription']));
  });
});
