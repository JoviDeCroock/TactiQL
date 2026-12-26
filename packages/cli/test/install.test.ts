/**
 * The packages as they would be published (`pnpm pack`), installed with npm into an app on
 * TypeScript 5.9 that already uses urql: npm resolves them next to typescript 5.x, `tactiql init`
 * sets the app up, and the app's own tsc, CLI and Vite build run on the component init writes.
 * The server renders it with production dependencies alone. The app's other packages need npm.
 * Offline runs skip this unless TACTIQL_REQUIRE_INSTALL=1, as in CI.
 */
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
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
    expect(plan({ next: '^16', react: '^19' }, ['vite.config.ts'])).toContain(
      '@tactiql/unplugin, @tactiql/next, @tactiql/vite-plugin',
    );
    expect(plan({ react: '^19' }, ['vite.config.mts'])).toContain('@tactiql/vite-plugin');
  });

  it('rejects output from deleted modules before writing to the app', () => {
    const checkout = mkdtempSync(join(scratch, 'checkout-'));
    const app = mkdtempSync(join(scratch, 'app-'));
    for (const file of [
      'package.json',
      'pnpm-workspace.yaml',
      'LICENSE',
      'scripts',
      'skills',
      'packages/runtime',
      'packages/compiler',
      'packages/cli',
      'packages/unplugin',
    ]) {
      cpSync(join(repo, file), join(checkout, file), {
        recursive: true,
        filter: (path) => !['test', 'node_modules'].includes(basename(path)),
      });
    }
    writeFileSync(join(checkout, 'packages/runtime/dist/removed.d.ts'), 'export type Old = true;');
    writeFileSync(join(app, 'package.json'), '{}');
    const result = spawnSync(process.execPath, [join(checkout, 'scripts/install.mjs'), '--built'], {
      cwd: app,
      encoding: 'utf8',
      env: { ...process.env, npm_config_offline: 'true' },
    });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain('@tactiql/runtime has unexpected build output: dist/removed.d.ts');
    expect(readdirSync(app)).toEqual(['package.json']);
    expect(readFileSync(join(app, 'package.json'), 'utf8')).toBe('{}');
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
  return result.status === 0 && result.stdout.trim() === '5.9.3'
    ? undefined
    : `the npm registry cannot be reached (${(result.stderr || result.error?.message || '').trim().split('\n')[0]})`;
}

const unreachable = registry();
if (unreachable && process.env.TACTIQL_REQUIRE_INSTALL === '1')
  throw new Error(`The packed install is required: ${unreachable}`);
if (unreachable) console.warn(`install.test.ts skipped: ${unreachable}`);

describe.skipIf(!!unreachable)('the packed packages in an app on TypeScript 5.9 that uses urql (npm)', () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-install-')));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));
  const app = join(scratch, 'app');
  // An install asks the registry which versions there are: with `prefer-offline` npm mixes a package's cached versions with
  // another's new ones for hours after a release, and writes a lock file `npm ci` refuses. `npm ci` itself may use the cache.
  const run = (command: string, args: string[], cwd = app, env = {}) =>
    spawnSync(command, args, {
      cwd,
      encoding: 'utf8',
      timeout: 300_000,
      env: { ...process.env, NO_COLOR: '1', npm_config_audit: 'false', npm_config_fund: 'false', ...env },
    });

  it('restores the app and workspace lock after a failed npm install without removing a previous build', () => {
    const workspace = join(scratch, 'workspace');
    const root = join(workspace, 'rollback');
    const vendor = join(root, 'vendor/tactiql');
    mkdirSync(vendor, { recursive: true });
    writeFileSync(join(vendor, 'earlier.tgz'), 'existing build');
    const before = JSON.stringify({ name: 'rollback', private: true, scripts: { postinstall: 'node fail.cjs' } });
    const lock = JSON.stringify({ name: 'workspace', lockfileVersion: 3, packages: {} });
    writeFileSync(
      join(workspace, 'package.json'),
      JSON.stringify({ name: 'workspace', private: true, workspaces: ['rollback'] }),
    );
    writeFileSync(join(root, 'package.json'), before);
    writeFileSync(join(workspace, 'package-lock.json'), lock);
    writeFileSync(
      join(root, 'fail.cjs'),
      "require('node:fs').writeFileSync('../package-lock.json', '{}'); throw new Error('test postinstall failed');",
    );
    const install = run(process.execPath, [installer, '--built'], root, { npm_config_ignore_scripts: 'false' });
    expect(install.status).toBe(1);
    expect(install.stderr).toContain('test postinstall failed');
    expect(readFileSync(join(root, 'package.json'), 'utf8')).toBe(before);
    expect(readFileSync(join(workspace, 'package-lock.json'), 'utf8')).toBe(lock);
    expect(readdirSync(vendor)).toEqual(['earlier.tgz']);
  });

  it('loads the Next.js config when npm omits development packages', () => {
    const root = join(scratch, 'next-app');
    mkdirSync(root);
    const { next } = JSON.parse(readFileSync(join(repo, 'examples/next/package.json'), 'utf8')).dependencies;
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        name: 'next-app',
        private: true,
        type: 'module',
        dependencies: { next, react: '^19.0.0', 'react-dom': '^19.0.0' },
        devDependencies: { '@tactiql/next': 'file:missing-previous-next.tgz' },
      }),
    );
    writeFileSync(
      join(root, 'next.config.mjs'),
      "import { withTactiql } from '@tactiql/next';\nexport default withTactiql({});\n",
    );
    const install = run(process.execPath, [installer, '--built'], root, {
      npm_config_omit: 'dev',
      npm_config_ignore_scripts: 'true',
    });
    expect(install.status, install.stderr).toBe(0);
    // next start evaluates this file again on the production server.
    const config = run(process.execPath, ['next.config.mjs'], root, { NODE_ENV: 'production' });
    expect(config.status, config.stderr).toBe(0);
  });

  it('installs, checks, builds with Vite and renders after npm ci --omit=dev', () => {
    const files: Record<string, string> = {
      'package.json': JSON.stringify(
        {
          name: 'library-app',
          private: true,
          type: 'module',
          dependencies: { '@urql/core': '^6.0.4', react: '^19.0.0', 'react-dom': '^19.0.0' },
          devDependencies: {
            '@tactiql/runtime': 'file:missing-previous-build.tgz',
            urql: '^5.0.5',
            '@tactiql/unplugin': 'file:missing-old-adapter.tgz',
            esbuild: '^0.28.2',
            '@types/node': '^22.0.0',
            '@types/react': '^19.0.0',
            '@types/react-dom': '^19.0.0',
            '@vitejs/plugin-react': '^6.0.0',
            typescript: '~5.9.3',
            vite: '^8.0.0',
          },
        },
        null,
        2,
      ),
      'schema.graphql':
        'type Query {\n  books: [Book!]!\n  book(id: ID!): Book\n}\n\ntype Book {\n  id: ID!\n  title: String!\n  year: Int\n}\n',
      'tsconfig.json':
        '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }, { "path": "./tsconfig.node.json" }] }\n',
      'tsconfig.app.json': JSON.stringify(
        {
          compilerOptions: {
            tsBuildInfoFile: './node_modules/.tmp/app.tsbuildinfo',
            target: 'ES2022',
            lib: ['ES2022', 'DOM', 'DOM.Iterable'],
            module: 'ESNext',
            moduleResolution: 'bundler',
            jsx: 'react-jsx',
            strict: true,
            noEmit: true,
            skipLibCheck: false,
            verbatimModuleSyntax: true,
            types: ['vite/client'],
          },
          include: ['src'],
        },
        null,
        2,
      ),
      'tsconfig.node.json': JSON.stringify(
        {
          compilerOptions: {
            tsBuildInfoFile: './node_modules/.tmp/node.tsbuildinfo',
            target: 'ES2023',
            module: 'ESNext',
            moduleResolution: 'bundler',
            strict: true,
            noEmit: true,
            skipLibCheck: false,
          },
          include: ['vite.config.ts', 'tactiql.config.ts', 'build.ts'],
        },
        null,
        2,
      ),
      // The app also builds a worker with esbuild. No types for webpack, Rspack, Rollup or Bun are installed.
      'build.ts': [
        "import type { Plugin } from 'esbuild';",
        "import tactiql, { type TactiqlUnpluginOptions, type BuildOptions } from '@tactiql/unplugin/esbuild';",
        "const base: BuildOptions = { config: 'tactiql.config.ts' };",
        'const options: TactiqlUnpluginOptions = { ...base, production: true };',
        'export const plugins: Plugin[] = [tactiql(options)];',
        '',
      ].join('\n'),
      'vite.config.ts':
        "import react from '@vitejs/plugin-react';\nimport { defineConfig } from 'vite';\n\nexport default defineConfig({\n  plugins: [react()],\n});\n",
      'src/client.ts':
        "import { cacheExchange, Client, fetchExchange } from 'urql';\n\nexport const client = new Client({ url: '/graphql', exchanges: [cacheExchange, fetchExchange] });\n",
      'src/main.tsx':
        "import { createRoot } from 'react-dom/client';\nimport { Provider } from 'urql';\nimport { client } from './client';\n\ncreateRoot(document.getElementById('root')!).render(<Provider value={client}><p /></Provider>);\n",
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
    expect(pkg.devDependencies).not.toHaveProperty('@tactiql/runtime');
    expect(pkg.devDependencies).not.toHaveProperty('urql');
    for (const name of ['cli', 'compiler', 'vite-plugin', 'unplugin'])
      expect(pkg.devDependencies['@tactiql/' + name]).toContain('file:vendor/tactiql/');
    expect(readdirSync(join(app, 'vendor/tactiql'))).toHaveLength(5);
    // A fresh install uses only the app's own committed files.
    const ci = run('npm', ['ci', '--no-audit', '--no-fund', '--prefer-offline']);
    expect(ci.status, `${ci.stdout}\n${ci.stderr}`).toBe(0);
    // The app kept its TypeScript.
    expect(JSON.parse(readFileSync(join(app, 'node_modules/typescript/package.json'), 'utf8')).version).toMatch(
      /^5\.9\./,
    );

    const init = run(process.execPath, [
      join(app, 'node_modules/@tactiql/cli/bin/tactiql.js'),
      'init',
      '--skills',
      '--json',
    ]);
    expect(init.status, init.stderr).toBe(0);
    const json = JSON.parse(init.stdout);
    expect(json.decisions).toContain(
      'tsconfig: tsconfig.app.json (tsconfig.json only references it; it includes src/graphql.ts).',
    );
    expect(json.edited).toEqual(['vite.config.ts']);
    expect(readFileSync(join(app, 'vite.config.ts'), 'utf8')).toContain('plugins: [tactiql(), react()]');
    // The first component, and what the CLI's package carries for agents.
    expect(json.created).toEqual(
      expect.arrayContaining([json.component.file, 'AGENTS.md', '.claude/skills/tactiql-query/SKILL.md']),
    );

    const check = run(process.execPath, [join(app, 'node_modules/@tactiql/cli/bin/tactiql.js'), 'check']);
    expect(check.stdout, check.stderr).toContain('1 operation(s) OK');
    expect(check.status).toBe(0);
    const tsc = run(process.execPath, [join(app, 'node_modules/typescript/bin/tsc'), '-b']);
    expect(`${tsc.stdout}${tsc.stderr}`).toBe('');
    expect(tsc.status).toBe(0);

    const name = basename(json.component.file, '.tsx');
    // Both halves of the smoke test must use production React, even under Vitest's NODE_ENV=test.
    const build = run(
      process.execPath,
      [join(app, 'node_modules/vite/bin/vite.js'), 'build', '--ssr', json.component.file],
      app,
      { NODE_ENV: 'production' },
    );
    expect(build.status, `${build.stdout}\n${build.stderr}`).toBe(0);
    const production = run('npm', ['ci', '--omit=dev', '--prefer-offline']);
    expect(production.status, `${production.stdout}\n${production.stderr}`).toBe(0);
    const render = run(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { createElement as h } from 'react';
      import { renderToReadableStream } from 'react-dom/server';
      import { Client, Provider, cacheExchange, fetchExchange } from 'urql';
      import { ${name} } from './dist/${name}.js';
      const client = new Client({
        url: 'http://localhost/graphql', preferGetMethod: false, exchanges: [cacheExchange, fetchExchange],
        fetch: async (_, { body }) => {
          const { query } = JSON.parse(body);
          if (!query.includes('title')) throw new Error(query);
          return Response.json({ data: { books: [{ id: 'b1', __typename: 'Book', title: 'The Left Hand of Darkness' }] } });
        },
      });
      const html = await renderToReadableStream(h(Provider, { value: client }, h(${name})));
      console.log(await new Response(html).text());
    `,
      ],
      app,
      { NODE_ENV: 'production' },
    );
    expect(render.status, `${render.stdout}\n${render.stderr}`).toBe(0);
    expect(render.stdout).toContain('<li>The Left Hand of Darkness</li>');
  });
});
