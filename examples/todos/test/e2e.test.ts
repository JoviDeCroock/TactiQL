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

interface Rendered {
  html: string;
  requests: { query?: string; documentId?: string; variables?: Record<string, unknown> }[];
  manifest: Record<string, string>;
}

/** Builds the example for SSR through the Vite plugin, then renders it in a fresh process. */
async function buildAndRender(name: string, stripDocuments: boolean): Promise<Rendered> {
  const outDir = join(outRoot, name);
  const manifestFile = join(outRoot, `${name}.json`);
  // Build and render in the same mode; vitest would otherwise leave NODE_ENV as "test".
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
    build: { ssr: 'src/entry-server.tsx', outDir, emptyOutDir: true },
  }).finally(() => {
    process.env.NODE_ENV = previous;
  });

  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
  const script = `
    const app = await import(${JSON.stringify(pathToFileURL(join(outDir, 'entry-server.js')).href)});
    app.setPersistedOperations(${JSON.stringify(manifest)});
    const html = await app.render();
    console.log(JSON.stringify({ html, requests: app.requests }));
  `;
  const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: root,
    env: { ...process.env, NODE_ENV: 'production' },
    encoding: 'utf8',
  });
  return { ...JSON.parse(stdout), manifest };
}

afterAll(() => rmSync(outRoot, { recursive: true, force: true }));

describe('example app, compiled by the vite plugin', () => {
  it('renders with data fetched through the compiled queries', async () => {
    const { html, requests, manifest } = await buildAndRender('documents', false);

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

    expect(requests).toHaveLength(2);
    const todoList = requests.find((request) => request.query?.includes('query TodoListQuery'))!;
    expect(todoList.variables).toEqual({ limit: 3, showComments: false });
    expect(todoList.query).toContain('fragment TodoItem_todo on Todo');
    expect(Object.keys(manifest)).toHaveLength(2);
  });

  it('sends only ids when documents are stripped', async () => {
    const { html, requests, manifest } = await buildAndRender('persisted', true);

    expect(html).toContain('Write the compiler');
    expect(html).toContain('User: Ada');
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.query).toBeUndefined();
      expect(manifest[request.documentId!]).toMatch(/^query /);
    }
    const bundle = readFileSync(join(outRoot, 'persisted', 'entry-server.js'), 'utf8');
    expect(bundle).not.toContain('query TodoListQuery');
  });
});
