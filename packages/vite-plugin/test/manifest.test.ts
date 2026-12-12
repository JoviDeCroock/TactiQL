/**
 * The manifest a Vite build writes is the one `tactiql persist` writes, byte for byte; and a
 * dev server that compiles edited sources leaves it as the build wrote it.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, createServer } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import tactiql from '../src/index.ts';
import { AVATAR, makeProject, scratch, write } from './served.ts';
import { viteWatch, watched } from './watching.ts';

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, '..', '..', 'cli', 'bin', 'tactiql.js');
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('the persisted manifest of a Vite build', () => {
  it('is what tactiql persist writes, and a dev server never writes it', { timeout: compileLimit(2) }, async () => {
    const root = makeProject('vite-manifest', 'typescript');
    const out = join(root, 'persist', 'operations.json');
    const persist = spawnSync(process.execPath, [cli, 'persist', out], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
    expect(persist.status, persist.stderr).toBe(0);

    await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [tactiql()],
      build: { outDir: join(root, 'dist'), write: true, rollupOptions: { input: join(root, 'src', 'main.tsx'), external: [/^react/, /^@tactiql\/runtime/, /^@urql/, /^graphql/] } },
    });
    const manifest = join(root, 'persisted-operations.json');
    const built = readFileSync(manifest, 'utf8');
    expect(built).toBe(readFileSync(out, 'utf8'));

    // A dev server compiles the project, then edited sources: the build's manifest stays.
    const server = await createServer({
      root,
      configFile: false,
      logLevel: 'silent',
      appType: 'custom',
      plugins: [tactiql()],
      server: { middlewareMode: true, ws: false, watch: viteWatch },
      optimizeDeps: { noDiscovery: true, include: [] },
    });
    try {
      await server.transformRequest('/src/pages/TodosPage.tsx');
      // The watcher has the module it edits, and the directory it creates one in.
      expect(await watched(server.watcher, [join(root, 'src/users/avatar/Avatar.tsx'), join(root, 'src')])).toBe(true);
      write(root, 'src/users/avatar/Avatar.tsx', AVATAR('user.email'));
      write(root, 'src/Unused.tsx', "import { startQuery } from './graphql';\n\nexport function Unused() {\n  return <p>{startQuery().viewer.bio}</p>;\n}\n");
      // Served once the watcher reports the edit (within its polling interval).
      const deadline = Date.now() + 60_000;
      let code = '';
      while (!code.includes('email') && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        code = (await server.transformRequest('/src/pages/TodosPage.tsx'))!.code;
      }
      expect(code).toContain('email');
      expect(readFileSync(manifest, 'utf8')).toBe(built);
    } finally {
      await server.close();
    }
  });
});
