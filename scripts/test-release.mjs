// Run after pack:release. The app lives outside the workspace so it cannot pick up
// a missing dependency or a type from this checkout.
import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const repo = dirname(import.meta.dirname);
const manifest = (dir) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
const packages = join(repo, 'packages');
const version = manifest(join(packages, 'compiler')).version;
const release = join(repo, 'dist', 'release', version);
const app = mkdtempSync(join(tmpdir(), 'tactiql-consumer-'));
const production = { stdio: 'inherit', env: { ...process.env, NODE_ENV: 'production' } };
const dependencies = { typescript: '5.9.3' };
const entries = [];

function checkApp(cwd, manager) {
  const runner = manager === 'npm' ? 'npx --no --' : 'pnpm exec';
  const reported = execSync(`${runner} tactiql --version`, { cwd, encoding: 'utf8' }).trim();
  assert.equal(reported, version);

  // Native ESM catches imports a bundler would resolve by guessing a file extension or index.js.
  const imports = entries.map((name, i) => `import * as p${i} from ${JSON.stringify(name)};`);
  execFileSync(process.execPath, ['--input-type=module', '-e', imports.join('\n')], { ...production, cwd });
  // The aggregate unplugin instance includes types for every third-party unplugin target.
  // Test the dedicated adapters against just their own bundlers.
  const ofNext = (name) => /^@tactiql\/next(\/|$)/.test(name);
  typecheck(cwd, imports.filter((_, i) => entries[i] !== '@tactiql/unplugin' && !ofNext(entries[i])).join('\n'), [
    '--types',
    'node',
  ]);
  // Next.js's own types need the options its apps have. The config is the one create-next-app writes.
  typecheck(
    cwd,
    [
      ...imports.filter((_, i) => ofNext(entries[i])),
      "import type { NextConfig } from 'next';",
      "import { withTactiql } from '@tactiql/next';",
      'const nextConfig: NextConfig = { reactStrictMode: true };',
      'export default withTactiql(nextConfig);',
    ].join('\n'),
    ['--types', 'node', '--skipLibCheck', '--lib', 'dom,dom.iterable,esnext'],
  );

  // React's loader turns the 'use client' modules into client references.
  copyFileSync(join(packages, 'runtime/test/flight/register.mjs'), join(cwd, 'register.mjs'));
  execFileSync(
    process.execPath,
    [
      '--conditions=react-server',
      '--import',
      './register.mjs',
      '--input-type=module',
      '-e',
      `
    import assert from 'node:assert/strict';
    import { startQuery } from '@tactiql/runtime/react';
    assert.throws(() => startQuery(), /runs in a client component/);
  `,
    ],
    { ...production, cwd },
  );
  console.log(
    `Loaded ${entries.length} entry points installed by ${manager} at ${version} and checked the React server entry.`,
  );
}

// npm can hoist an undeclared dependency into reach of another package. Test
// the same archives with pnpm's isolated node_modules and local overrides.
function checkPnpm() {
  const cwd = mkdtempSync(join(tmpdir(), 'tactiql-pnpm-'));
  try {
    for (const archive of readdirSync(app)) {
      if (archive.endsWith('.tgz')) copyFileSync(join(app, archive), join(cwd, archive));
    }
    writeFileSync(
      join(cwd, 'package.json'),
      JSON.stringify({
        name: 'tactiql-consumer',
        private: true,
        type: 'module',
        dependencies,
        packageManager: manifest(repo).packageManager,
      }),
    );
    const overrides = ['@tactiql/compiler', '@tactiql/unplugin'].map((name) => `  '${name}': ${dependencies[name]}`);
    writeFileSync(
      join(cwd, 'pnpm-workspace.yaml'),
      ['nodeLinker: isolated', 'overrides:', ...overrides, ''].join('\n'),
    );
    execSync('pnpm install --ignore-scripts --prefer-offline', { cwd, stdio: 'inherit' });
    checkApp(cwd, 'pnpm');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

function install(cwd, dependencies) {
  writeFileSync(
    join(cwd, 'package.json'),
    JSON.stringify({ name: 'tactiql-consumer', private: true, type: 'module', dependencies }),
  );
  execSync('npm install --ignore-scripts --prefer-offline --no-audit --no-fund', { cwd, stdio: 'inherit' });
}

function typecheck(cwd, source, options = []) {
  writeFileSync(join(cwd, 'entries.ts'), source);
  execFileSync(
    process.execPath,
    [
      'node_modules/typescript/bin/tsc',
      '--strict',
      '--noEmit',
      '--target',
      'es2023',
      '--module',
      'esnext',
      '--moduleResolution',
      'bundler',
      ...options,
      'entries.ts',
    ],
    { cwd, stdio: 'inherit' },
  );
}

// Install each binding at its lowest supported peer versions. The compiler and
// the other bindings cannot supply a missing import in these smaller apps.
function checkRuntime(binding, peers, exercise = '') {
  const cwd = mkdtempSync(join(tmpdir(), 'tactiql-' + binding + '-'));
  try {
    copyFileSync(join(app, `tactiql-runtime-${version}.tgz`), join(cwd, 'runtime.tgz'));
    install(cwd, {
      '@tactiql/runtime': 'file:./runtime.tgz',
      '@urql/core': '6.0.3',
      typescript: dependencies.typescript,
      ...peers,
    });
    const source = `
      import { connect } from '@tactiql/runtime/${binding}';
      import { mock } from '@tactiql/runtime/testing';
      if (typeof connect !== 'function' || typeof mock !== 'function') throw new Error('Missing runtime exports');
      ${exercise}
    `;
    execFileSync(process.execPath, ['--input-type=module', '-e', source], { ...production, cwd });
    typecheck(cwd, source);
    console.log(`Checked the ${binding} runtime on its own.`);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

// Use the peer versions of the frozen workspace install. No new ranges to maintain.
function use(dir, name) {
  const resolved = manifest(join(dir, 'node_modules', name)).version;
  if (name in dependencies) assert.equal(dependencies[name], resolved, `Conflicting versions of ${name}`);
  dependencies[name] = resolved;
}

try {
  const checksums = readFileSync(join(release, 'SHA256SUMS'), 'utf8').trim().split('\n');
  const info = readFileSync(join(release, 'tactiql-build.json'));
  assert(
    checksums.includes(createHash('sha256').update(info).digest('hex') + '  tactiql-build.json'),
    'Build record checksum mismatch',
  );
  const build = JSON.parse(info);
  assert.equal(build.version, version);
  assert.equal(build.node, process.version);
  if (process.env.GITHUB_ACTIONS === 'true') assert.equal(build.commit, process.env.GITHUB_SHA);
  for (const dir of readdirSync(packages, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const root = join(packages, dir.name);
    const pkg = manifest(root);
    if (pkg.private) continue;
    const archive = `tactiql-${dir.name}-${version}.tgz`;
    copyFileSync(join(release, archive), join(app, archive));
    const hash = createHash('sha256')
      .update(readFileSync(join(app, archive)))
      .digest('hex');
    assert(checksums.includes(hash + '  ' + archive), `Checksum mismatch for ${archive}`);
    dependencies[pkg.name] = 'file:./' + archive;
    for (const name of Object.keys(pkg.peerDependencies ?? {})) use(root, name);
    for (const key of Object.keys(pkg.exports)) {
      if (key !== './package.json') entries.push(pkg.name + key.slice(1));
    }
  }
  for (const name of ['react-dom', 'react-server-dom-webpack', '@types/react', '@types/react-dom'])
    use(join(packages, 'runtime'), name);
  use(repo, '@types/node');
  install(app, dependencies);
  checkApp(app, 'npm');
  checkPnpm();
  checkRuntime(
    'react',
    {
      react: '18.0.0',
      'react-dom': '18.0.0',
      '@types/react': '18.3.33',
      '@types/react-dom': '18.3.7',
      urql: '5.0.0',
    },
    `
    import { createElement } from 'react';
    import { renderToString } from 'react-dom/server';
    import { Later, hydrationStream } from '@tactiql/runtime/react';
    const row = createElement(Later, { fallback: 'error' }, createElement('b', null, 'loaded'));
    const html = renderToString(hydrationStream().wrap(row));
    if (!html.includes('<b>loaded</b>')) throw new Error(html);
  `,
  );
  checkRuntime(
    'preact',
    {
      preact: '10.7.2',
      '@urql/preact': '5.0.0',
      'preact-render-to-string': manifest(join(packages, 'runtime/node_modules/preact-render-to-string')).version,
      // urql's document types also need to work when the app has graphql installed.
      graphql: manifest(join(packages, 'compiler/node_modules/graphql')).version,
    },
    `
    import { h } from 'preact';
    import { renderToString } from 'preact-render-to-string';
    import { Later } from '@tactiql/runtime/preact';
    const row = h(Later, { fallback: 'error' }, h('b', null, 'loaded'));
    const html = renderToString(row);
    if (!html.includes('<b>loaded</b>')) throw new Error(html);
  `,
  );
  checkRuntime('signals', { '@preact/signals-core': '1.9.0' });
} finally {
  rmSync(app, { recursive: true, force: true });
}
