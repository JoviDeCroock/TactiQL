/**
 * The packages as they would be published (`pnpm pack`), installed with npm into an app on
 * TypeScript 5.9 that already uses urql: npm resolves them next to typescript 5.x, `nogql init`
 * sets the app up, and the app's own `tsc` (5.9, skipLibCheck off) and `nogql check` pass on
 * the component init prints. Needs the npm registry for the app's other packages: skipped,
 * and says so, when it cannot be reached (or with NOGQL_SKIP_INSTALL=1).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..');

function registry(): string | undefined {
  if (process.env.NOGQL_SKIP_INSTALL === '1') return 'NOGQL_SKIP_INSTALL=1';
  const result = spawnSync('npm', ['view', 'typescript@5.9.3', 'version'], { encoding: 'utf8', timeout: 30_000 });
  return result.status === 0 && result.stdout.trim() === '5.9.3' ? undefined : `the npm registry cannot be reached (${(result.stderr || result.error?.message || '').trim().split('\n')[0]})`;
}

const unreachable = registry();
if (unreachable) console.warn(`install.test.ts skipped: ${unreachable}`);

describe.skipIf(!!unreachable)('the packed packages in an app on TypeScript 5.9 that uses urql (npm)', () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'nogql-install-')));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));
  const app = join(scratch, 'app');
  const run = (command: string, args: string[]) => spawnSync(command, args, { cwd: app, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' }, timeout: 300_000 });

  it('installs, sets up with nogql init, and passes the app\'s tsc and nogql check', () => {
    const packs = join(scratch, 'packs');
    const pack = spawnSync('pnpm', ['--filter', '@nogql/*', 'pack', '--out', `${packs}/%s.tgz`], { cwd: repo, encoding: 'utf8' });
    expect(pack.status, pack.stderr).toBe(0);
    const tgz = (name: string) => `file:${join(packs, `nogql-${name}.tgz`)}`;
    const files: Record<string, string> = {
      'package.json': JSON.stringify({
        name: 'library-app',
        private: true,
        type: 'module',
        dependencies: { '@nogql/runtime': tgz('runtime'), '@urql/core': '^6.0.4', urql: '^5.0.5', react: '^19.0.0', 'react-dom': '^19.0.0' },
        devDependencies: {
          '@nogql/cli': tgz('cli'), '@nogql/compiler': tgz('compiler'), '@nogql/vite-plugin': tgz('vite-plugin'),
          '@types/react': '^19.0.0', '@types/react-dom': '^19.0.0', '@vitejs/plugin-react': '^6.0.0', typescript: '~5.9.3', vite: '^8.0.0',
        },
      }, null, 2),
      'schema.graphql': 'type Query {\n  books: [Book!]!\n  book(id: ID!): Book\n}\n\ntype Book {\n  id: ID!\n  title: String!\n  year: Int\n}\n',
      'tsconfig.json': '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }, { "path": "./tsconfig.node.json" }] }\n',
      'tsconfig.app.json': JSON.stringify({
        compilerOptions: {
          tsBuildInfoFile: './node_modules/.tmp/app.tsbuildinfo', target: 'ES2022', lib: ['ES2022', 'DOM', 'DOM.Iterable'], module: 'ESNext',
          moduleResolution: 'bundler', jsx: 'react-jsx', strict: true, noEmit: true, skipLibCheck: false, verbatimModuleSyntax: true, types: ['vite/client'],
        },
        include: ['src'],
      }, null, 2),
      'tsconfig.node.json': JSON.stringify({
        compilerOptions: { tsBuildInfoFile: './node_modules/.tmp/node.tsbuildinfo', target: 'ES2023', module: 'ESNext', moduleResolution: 'bundler', strict: true, noEmit: true, skipLibCheck: true },
        include: ['vite.config.ts'],
      }, null, 2),
      'vite.config.ts': "import react from '@vitejs/plugin-react';\nimport { defineConfig } from 'vite';\n\nexport default defineConfig({\n  plugins: [react()],\n});\n",
      'src/client.ts': "import { cacheExchange, Client, fetchExchange } from 'urql';\n\nexport const client = new Client({ url: '/graphql', exchanges: [cacheExchange, fetchExchange] });\n",
      'src/main.tsx': "import { createRoot } from 'react-dom/client';\nimport { Provider } from 'urql';\nimport { client } from './client';\n\ncreateRoot(document.getElementById('root')!).render(<Provider value={client}><p /></Provider>);\n",
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(app, path)), { recursive: true });
      writeFileSync(join(app, path), text);
    }

    const install = run('npm', ['install', '--no-audit', '--no-fund', '--prefer-offline']);
    expect(install.status, `${install.stdout}\n${install.stderr}`).toBe(0);
    // The app kept its TypeScript.
    expect(JSON.parse(readFileSync(join(app, 'node_modules/typescript/package.json'), 'utf8')).version).toMatch(/^5\.9\./);

    const init = run(process.execPath, [join(app, 'node_modules/@nogql/cli/bin/nogql.js'), 'init', '--json']);
    expect(init.status, init.stderr).toBe(0);
    const json = JSON.parse(init.stdout);
    expect(json.decisions).toContain('tsconfig: tsconfig.app.json (tsconfig.json only references it; it includes src/graphql.ts).');
    expect(json.edited).toEqual(['vite.config.ts']);
    expect(readFileSync(join(app, 'vite.config.ts'), 'utf8')).toContain('plugins: [nogql(), react()]');
    writeFileSync(join(app, json.component.file), json.component.code);

    const check = run(process.execPath, [join(app, 'node_modules/@nogql/cli/bin/nogql.js'), 'check']);
    expect(check.stdout, check.stderr).toContain('1 operation(s) OK');
    expect(check.status).toBe(0);
    const tsc = run(process.execPath, [join(app, 'node_modules/typescript/bin/tsc'), '-b']);
    expect(`${tsc.stdout}${tsc.stderr}`).toBe('');
    expect(tsc.status).toBe(0);
  });
});
