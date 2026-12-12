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
    plugins: [tactiql({ verify: true }), preact()],
    // The runtime (a workspace package) is bundled with the @preact/signals-core it imports: so is
    // @preact/signals, so that components and the live queries share one copy and see each other's reads.
    ssr: { noExternal: ['@preact/signals'] },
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

it('pages through characters, filters them, preloads a character on hover and navigates between entities, against recorded responses', async () => {
  const result = await interact();

  expect(result.offline).toContain('Could not load');
  expect(result.loaded).toContain('826 characters');
  expect(result.loaded).toContain('Rick Sanchez');
  expect(result.twoPages).toBe(40);
  expect(result.dead).toContain('Adjudicator Rick');
  expect(result.character).toContain('Rick Sanchez');
  expect(result.character).toContain('From Earth (C-137), last seen on Citadel of Ricks.');
  expect(result.episode).toContain('S01E01 Pilot');
  expect(result.location).toContain('Citadel of Ricks');
  // The character page's details, from a fixture of mock() in a signal.
  expect(result.fixture).toBe('Fixture RickAlive Human, MaleFrom unknown, last seen on Citadel of Ricks.EpisodesS01E01 Pilot');
  expect(result.requests).toEqual([
    // The first request failed (offline); Retry asked for it again, and only for it.
    'queries_characterListPagesQuery {"filter":{"name":"","species":"","status":""},"page":1}',
    'queries_characterListPagesQuery {"filter":{"name":"","species":"","status":""},"page":1}',
    // Hovering Rick's card preloads his page: opening it later sends nothing.
    'queries_characterDetailsQuery {"id":"1"}',
    'queries_characterListPagesQuery {"filter":{"name":"","species":"","status":""},"page":2}',
    'queries_characterListPagesQuery {"filter":{"name":"","species":"","status":"Dead"},"page":1}',
    'EpisodePageQuery {"id":"1"}',
    'LocationPageQuery {"id":"3"}',
  ]);
});
