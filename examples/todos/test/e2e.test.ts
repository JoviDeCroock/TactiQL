import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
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

interface Built {
  outDir: string;
  manifest: Record<string, string>;
}

/** Builds the example for Node through the Vite plugin: the server entry and the interaction script. */
async function buildApp(name: string, stripDocuments: boolean): Promise<Built> {
  const outDir = join(outRoot, name);
  const manifestFile = join(outRoot, `${name}.json`);
  // Build and run in the same mode; vitest would otherwise leave NODE_ENV as "test".
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  await build({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [
      nogql({ config: { schema: 'schema.graphql', persisted: { stripDocuments, manifest: manifestFile } } }),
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
  return { outDir, manifest: JSON.parse(readFileSync(manifestFile, 'utf8')) };
}

/** happy-dom's window as the global one, for code that runs in a browser. */
const DOM = `
  const { Window } = await import('happy-dom');
  const window = new Window({ url: 'http://localhost/' });
  for (const key of ['window', 'document', 'navigator', 'Event', 'FormData', 'HTMLElement', 'HTMLInputElement', 'Node']) {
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
    env: { ...process.env, NODE_ENV: 'production' },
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
    documents = await buildApp('documents', false);
    const { result: html, requests } = run<string>(documents, 'entry-server', 'render');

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

    expect(requests).toHaveLength(2);
    const todoList = requests.find((request) => request.query?.includes('query TodoListQuery'))!;
    expect(todoList.variables).toEqual({ limit: 3, showComments: false });
    expect(todoList.query).toContain('fragment TodoItem_todo on Todo');
    expect(Object.values(documents.manifest).map((document) => /^\w+ \w+/.exec(document)![0]).sort()).toEqual([
      'mutation AddTodo_onSubmit_addTodoMutation',
      'mutation TodoItem_toggleTodoMutation',
      'query SearchQuery',
      'query TodoListQuery',
      'subscription LatestTodo_todoAddedSubscription',
      'subscription LatestTodo_todoAddedSubscription2',
    ]);
  });

  it('runs mutations and subscriptions in the browser', () => {
    const { result, requests } = run<Record<string, string>>(documents, 'interact', 'interact', true);

    expect(result.loaded).toContain('Nothing added yet.');
    // The mutation's arguments were evaluated at the call, and its result read.
    expect(result.added).toContain('Added “Try mutations” for Ada');
    const [added] = find(requests, documents.manifest, 'mutation AddTodo_onSubmit_addTodoMutation');
    expect(added!.variables).toEqual({ text: 'Try mutations' });
    // Both subscriptions heard of it: the latest event, rendered by a fragment
    // component, and the reducer's count.
    expect(result.added).toMatch(/<p>1 added, latest: <label>.*Try mutations<\/label><\/p>/);
    expect(find(requests, documents.manifest, 'subscription LatestTodo_todoAddedSubscription')).toHaveLength(2);
    // Toggling refetched the list.
    expect(result.loaded).not.toContain('<s>Write the compiler</s>');
    expect(result.toggled).toContain('<s>Write the compiler</s>');
    const [toggled] = find(requests, documents.manifest, 'mutation TodoItem_toggleTodoMutation');
    expect(toggled!.variables).toEqual({ id: 't1' });
  });

  it('sends only ids when documents are stripped', async () => {
    persisted = await buildApp('persisted', true);
    const { result: html, requests } = run<string>(persisted, 'entry-server', 'render');

    expect(html).toContain('Write the compiler');
    expect(html).toContain('User: Ada');
    expect(requests).toHaveLength(2);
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
