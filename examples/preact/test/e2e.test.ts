import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import tactiql from '@tactiql/vite-plugin';
import preact from '@preact/preset-vite';
import { build } from 'vite';
import { afterAll, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'node_modules', '.tactiql-e2e');

afterAll(() => rmSync(outDir, { recursive: true, force: true }));

it('shows an optimistic toggle before the server answers, then the server value', async () => {
  // A development build, run with NODE_ENV=development: the runtime guard is on.
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  await build({
    root,
    mode: 'development',
    configFile: false,
    logLevel: 'silent',
    plugins: [tactiql(), preact()],
    build: { ssr: true, outDir, emptyOutDir: true, rollupOptions: { input: { interact: join(root, 'test/interact.tsx') } } },
  }).finally(() => {
    process.env.NODE_ENV = previous;
  });

  const script = `
    const { Window } = await import('happy-dom');
    const window = new Window({ url: 'http://localhost/' });
    for (const key of ['window', 'document', 'navigator', 'Event', 'HTMLElement', 'HTMLInputElement', 'Node']) {
      Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
    }
    const app = await import(${JSON.stringify(pathToFileURL(join(outDir, 'interact.js')).href)});
    console.log(JSON.stringify(await app.interact()));
    process.exit(0);
  `;
  const result: Record<string, string> = JSON.parse(
    execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, env: { ...process.env, NODE_ENV: 'development' }, encoding: 'utf8' }),
  );

  // One definition, read by two components (through a hook) and a plain function: one request.
  expect(result.title).toBe('Todos of Ada');
  expect(result.viewerRequests).toBe('1');
  expect(result.loaded).toContain('<p>Hello, Ada.</p>');
  expect(result.loaded).not.toContain('<s>Write the compiler</s>');
  // Checked while the mutation's response was still held back: toggleTodo returns a
  // payload wrapper, and the optimistic value is the path to the todo inside it.
  expect(result.optimistic).toContain('<s>Write the compiler</s>');
  expect(result.heldWhileShown).toBe('1');
  // The server agreed, and the refetched list shows the same.
  expect(result.toggled).toContain('<s>Write the compiler</s>');
});
