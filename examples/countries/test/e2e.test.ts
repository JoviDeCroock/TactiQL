import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import tactiql from '@tactiql/vite-plugin';
import react from '@vitejs/plugin-react';
import { build } from 'vite';
import { afterAll, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'node_modules', '.tactiql-e2e');

afterAll(() => rmSync(outDir, { recursive: true, force: true }));

/**
 * Builds the app through the Vite plugin in development (the runtime guard on: a read of
 * a field that is not in a response throws) and runs it in happy-dom, in a fresh process,
 * against the recorded responses.
 */
async function interact(): Promise<Record<string, any>> {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  await build({
    root,
    mode: 'development',
    configFile: false,
    logLevel: 'silent',
    plugins: [tactiql({ verify: true }), react()],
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
  const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: root,
    env: { ...process.env, NODE_ENV: 'development' },
    encoding: 'utf8',
  });
  return JSON.parse(stdout);
}

it('browses continents, searches, and opens a country, against recorded responses', async () => {
  const result = await interact();

  expect(result.offline).toContain('Could not load');
  expect(result.loaded).toContain('<button disabled="">Europe</button>');
  expect(result.loaded).toContain('🇧🇪 Belgium');
  expect(result.searched).toContain('Belgium');
  expect(result.searched).toContain('Belarus');
  expect(result.searched).not.toContain('France');
  expect(result.details).toContain('Brussels');
  expect(result.details).toContain('EUR');
  expect(result.oceania).toContain('Fiji');
  expect(result.requests).toEqual([
    // The first request failed (offline); Retry asked for it again, and only for it.
    'App_ContinentsQuery {}',
    'useCountriesQuery {"continent":"EU","namePattern":""}',
    'App_ContinentsQuery {}',
    'useCountriesQuery {"continent":"EU","namePattern":"^Bel"}',
    'CountryDetailsQuery {"code":"BE","code_2":true}',
    'useCountriesQuery {"continent":"OC","namePattern":""}',
  ]);
});
