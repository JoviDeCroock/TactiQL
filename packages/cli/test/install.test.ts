/**
 * The packages as they would be published (`pnpm pack`), installed with npm into an app on
 * TypeScript 5.9 that already uses urql: npm resolves them next to typescript 5.x, `tactiql init`
 * sets the app up, and the app's own `tsc` (5.9, skipLibCheck off) and `tactiql check` pass on
 * the component init prints. Needs the npm registry for the app's other packages: skipped,
 * and says so, when it cannot be reached (or with TACTIQL_SKIP_INSTALL=1).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..');

const installer = join(repo, 'scripts', 'install.mjs');

describe('source installer', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'tactiql-plan-'));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));
  const plan = (dependencies: Record<string, string>, files: string[] = []) => {
    const app = mkdtempSync(join(scratch, 'app-'));
    for (const file of files) writeFileSync(join(app, file), '');
    const manifest = JSON.stringify({ dependencies });
    writeFileSync(join(app, 'package.json'), manifest);
    const result = spawnSync(process.execPath, [installer, '--dry-run'], { cwd: app, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(readdirSync(app).sort()).toEqual(['package.json', ...files].sort());
    expect(readFileSync(join(app, 'package.json'), 'utf8')).toBe(manifest);
    return result.stdout.split('\n')[1]!.trim();
  };

  it('chooses the app’s integration without installing anything', () => {
    const preact = plan({ preact: '^11', vite: '^8' });
    expect(preact).toContain('@tactiql/vite-plugin, @urql/core, @urql/preact');
    const next = plan({ react: '^19', next: '^16', urql: '^5', '@urql/core': '^6' });
    expect(next).toContain('@tactiql/unplugin, @tactiql/next');
    expect(next).not.toContain('urql');
    expect(plan({ react: '^19', vite: '^8' })).toContain('@tactiql/vite-plugin, @urql/core, urql');
  });

  it('includes the Vite plugin whenever init can edit a Vite config, even with Next or a hoisted Vite', () => {
    expect(plan({ next: '^16', react: '^19' }, ['vite.config.ts'])).toContain('@tactiql/unplugin, @tactiql/next, @tactiql/vite-plugin');
    expect(plan({ react: '^19' }, ['vite.config.mts'])).toContain('@tactiql/vite-plugin');
  });

  it('leaves other package managers alone', () => {
    const app = mkdtempSync(join(scratch, 'app-'));
    writeFileSync(join(app, 'package.json'), '{}');
    writeFileSync(join(app, 'pnpm-lock.yaml'), '');
    const result = spawnSync(process.execPath, [installer], { cwd: app, encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('pnpm-lock.yaml');
    expect(readdirSync(app)).toEqual(['package.json', 'pnpm-lock.yaml']);
  });
});

function registry(): string | undefined {
  if (process.env.TACTIQL_SKIP_INSTALL === '1') return 'TACTIQL_SKIP_INSTALL=1';
  const result = spawnSync('npm', ['view', 'typescript@5.9.3', 'version'], { encoding: 'utf8', timeout: 30_000 });
  return result.status === 0 && result.stdout.trim() === '5.9.3' ? undefined : `the npm registry cannot be reached (${(result.stderr || result.error?.message || '').trim().split('\n')[0]})`;
}

const unreachable = registry();
if (unreachable) console.warn(`install.test.ts skipped: ${unreachable}`);

describe.skipIf(!!unreachable)('the packed packages in an app on TypeScript 5.9 that uses urql (npm)', () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-install-')));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));
  const app = join(scratch, 'app');
  const run = (command: string, args: string[]) => spawnSync(command, args, { cwd: app, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' }, timeout: 300_000 });

  it('installs, sets up with tactiql init, and passes the app\'s tsc and tactiql check', () => {
    const files: Record<string, string> = {
      'package.json': JSON.stringify({
        name: 'library-app',
        private: true,
        type: 'module',
        dependencies: { '@urql/core': '^6.0.4', urql: '^5.0.5', react: '^19.0.0', 'react-dom': '^19.0.0' },
        devDependencies: {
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

    const install = run(process.execPath, [installer, '--built']);
    expect(install.status, `${install.stdout}\n${install.stderr}`).toBe(0);
    const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'));
    expect(pkg.dependencies.urql).toBe('^5.0.5');
    expect(pkg.dependencies['@tactiql/runtime']).toMatch(/^file:vendor\/tactiql\/tactiql-runtime-/);
    for (const name of ['cli', 'compiler', 'vite-plugin']) expect(pkg.devDependencies['@tactiql/' + name]).toContain('file:vendor/tactiql/');
    expect(readdirSync(join(app, 'vendor/tactiql'))).toHaveLength(4);
    // A fresh install uses only the app's own committed files.
    const ci = run('npm', ['ci', '--no-audit', '--no-fund', '--prefer-offline']);
    expect(ci.status, `${ci.stdout}\n${ci.stderr}`).toBe(0);
    // The app kept its TypeScript.
    expect(JSON.parse(readFileSync(join(app, 'node_modules/typescript/package.json'), 'utf8')).version).toMatch(/^5\.9\./);

    const init = run(process.execPath, [join(app, 'node_modules/@tactiql/cli/bin/tactiql.js'), 'init', '--json']);
    expect(init.status, init.stderr).toBe(0);
    const json = JSON.parse(init.stdout);
    expect(json.decisions).toContain('tsconfig: tsconfig.app.json (tsconfig.json only references it; it includes src/graphql.ts).');
    expect(json.edited).toEqual(['vite.config.ts']);
    expect(readFileSync(join(app, 'vite.config.ts'), 'utf8')).toContain('plugins: [tactiql(), react()]');
    writeFileSync(join(app, json.component.file), json.component.code);

    const check = run(process.execPath, [join(app, 'node_modules/@tactiql/cli/bin/tactiql.js'), 'check']);
    expect(check.stdout, check.stderr).toContain('1 operation(s) OK');
    expect(check.status).toBe(0);
    const tsc = run(process.execPath, [join(app, 'node_modules/typescript/bin/tsc'), '-b']);
    expect(`${tsc.stdout}${tsc.stderr}`).toBe('');
    expect(tsc.status).toBe(0);
  });
});
