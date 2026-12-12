/**
 * Vite's dev server with the operating system's file events, as an app runs it: one edit,
 * and its watcher reports it. Every other watch test polls (see `watching.ts`); this is the
 * only place the Vite plugin's tests depend on fseventsd, which other processes on the
 * machine can keep busy for seconds: the edit is saved again each second until it is
 * reported, and the limit is long.
 */
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import tactiql from '../src/index.ts';
import { depsProject, scratch } from './deps.ts';

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('the dev server with the OS file events', () => {
  it('reports an edit', { timeout: compileLimit(30) }, async () => {
    const root = depsProject('os-events-vite');
    const file = join(root, 'src', 'edited.ts');
    writeFileSync(file, 'export const edited = -1;\n');
    const server = await createServer({
      root,
      configFile: false,
      logLevel: 'silent',
      appType: 'custom',
      plugins: [tactiql()],
      server: { middlewareMode: true, ws: false },
      optimizeDeps: { noDiscovery: true, include: [] },
    });
    try {
      let reported = false;
      server.watcher.on('change', (changed) => (reported ||= changed === file));
      await server.transformRequest('/src/edited.ts');
      for (let second = 0; !reported && second < 600; second++) {
        writeFileSync(file, `export const edited = ${second};\n`);
        for (let tick = 0; tick < 20 && !reported; tick++) await sleep(50);
      }
      expect(reported).toBe(true);
    } finally {
      await server.close();
    }
  });
});
