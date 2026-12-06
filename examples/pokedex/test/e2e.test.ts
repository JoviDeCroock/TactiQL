import { execFileSync } from 'node:child_process';
import { realpathSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import nogql from '@nogql/vite-plugin';
import react from '@vitejs/plugin-react';
import { build } from 'vite';
import { afterAll, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'node_modules', '.nogql-e2e');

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
    plugins: [nogql({ verify: true }), react()],
    build: { ssr: true, outDir, emptyOutDir: true, rollupOptions: { input: { interact: join(root, 'test/interact.tsx') } } },
  }).finally(() => {
    process.env.NODE_ENV = previous;
  });
  // As in the Countries example: React renders a retry after a Suspense ping in 5ms slices,
  // and on a loaded machine the render in which the failed first load throws can yield
  // before React retries it synchronously, after urql's Suspense cache has let the failure
  // go: the retry asks again, succeeds, and the error boundary never shows. Slices of a
  // second keep each render in one piece here, so the run does not depend on the load.
  const reactDom = realpathSync(join(root, 'node_modules', 'react-dom', 'index.js'));
  const script = `
    const { createRequire } = await import('node:module');
    createRequire(${JSON.stringify(reactDom)})('scheduler').unstable_forceFrameRate(1);
    const { Window } = await import('happy-dom');
    const window = new Window({ url: 'http://localhost/' });
    for (const key of ['window', 'document', 'navigator', 'Event', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'FormData', 'Node']) {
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

it('scrolls, searches, filters by type, opens a Pokémon and builds a team, against recorded responses', async () => {
  const result = await interact();

  expect(result.offline).toContain('Could not load');
  expect(result.cards).toBe(24);
  expect(result.types).toEqual(['Any type', 'normal (131)', 'fighting (73)', 'flying (109)']);
  expect(result.twoPages).toBe(48);
  expect(result.fire).toEqual(['#4 charmander', '#5 charmeleon', '#6 charizard', '#390 chimchar', '#935 charcadet']);
  expect(result.details).toContain('#4 charmander');
  expect(result.details).toContain('blaze, solar-power (hidden)');
  expect(result.team).toContain('Team (1/6)');
  expect(result.team).toContain('#4 charmander');
  expect(result.evolved).toBe('#5 charmeleon');
  expect(result.requests).toEqual([
    // The first request failed (offline); Retry asked for it again, and only for it.
    'TypeFilterQuery {}',
    'usePokedexPagesQuery {"_ilike":"%%","limit":25,"offset":0,"pokemontypes":{}}',
    'TypeFilterQuery {}',
    'usePokedexPagesQuery {"_ilike":"%%","limit":25,"offset":24,"pokemontypes":{}}',
    'usePokedexPagesQuery {"_ilike":"%char%","limit":25,"offset":0,"pokemontypes":{}}',
    'usePokedexPagesQuery {"_ilike":"%char%","limit":25,"offset":0,"pokemontypes":{"type":{"name":{"_eq":"fire"}}}}',
    'PokemonDetailsQuery {"_eq":4}',
    'TeamQuery {"_in":[4]}',
    'PokemonDetailsQuery {"_eq":5}',
  ]);
});
