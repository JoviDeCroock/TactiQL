#!/usr/bin/env node
// Run from the app. Only the checkout needs pnpm, and only while building and packing.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const repo = dirname(import.meta.dirname);
const app = process.cwd();
const usage = 'From your npm app, run node ../TactiQL/scripts/install.mjs [--dry-run] [--built].';

function plan() {
  if (app === repo || !existsSync('package.json')) throw new Error(usage);
  const before = readFileSync('package.json', 'utf8');
  const pkg = JSON.parse(before);
  if (pkg.packageManager && !pkg.packageManager.startsWith('npm@')) {
    throw new Error(`The app uses ${pkg.packageManager}. This installer is for npm. See Manual installation in docs/guide/setup.md.`);
  }
  for (let dir = app; ; dir = dirname(dir)) {
    const other = ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'].find(file => existsSync(join(dir, file)));
    if (other) throw new Error(`Found ${join(dir, other)}. This installer uses npm. Keep your package manager and follow the manual setup in docs/guide/setup.md.`);
    if (existsSync(join(dir, 'package-lock.json')) || dirname(dir) === dir) break;
  }

  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const packages = ['runtime', 'compiler', 'cli'];
  // init edits the first Vite config it finds, even when Next.js runs the app.
  const vite = deps.vite || ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'].some(ext => existsSync('vite.config.' + ext));
  if (deps.next || !vite) packages.push('unplugin');
  if (deps.next) packages.push('next');
  if (vite) packages.push('vite-plugin');

  const { peerDependencies } = JSON.parse(readFileSync(join(repo, 'packages/runtime/package.json'), 'utf8'));
  const needed = ['@urql/core'];
  if (deps.preact && !deps.react) needed.push('@urql/preact');
  else if (deps.react) needed.push('urql');
  const peers = Object.fromEntries(needed.filter(name => !deps[name]).map(name => [name, peerDependencies[name]]));
  return { packages, peers, before };
}

function run(command, args, cwd) {
  if (process.platform === 'win32') {
    // npm, npx and pnpm are .cmd shims. Quote each argument for cmd.exe so
    // ranges keep their ^ and the temporary directory can contain spaces.
    const line = [command, ...args.map(arg => `"${arg}"`)].join(' ');
    execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
      cwd, stdio: 'inherit', windowsVerbatimArguments: true,
    });
  } else execFileSync(command, args, { cwd, stdio: 'inherit' });
}

function install(args) {
  if (args.some(arg => !['--built', '--dry-run'].includes(arg))) throw new Error(usage);
  const { packages, peers, before } = plan();
  console.log(`Packages for ${app}\n  ${[...packages.map(name => '@tactiql/' + name), ...Object.keys(peers)].join(', ')}`);
  if (args.includes('--dry-run')) return;

  const { packageManager } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  const built = args.includes('--built');
  if (!built) {
    run('npx', ['--yes', packageManager, 'install', '--frozen-lockfile'], repo);
    run('npx', ['--yes', packageManager, 'build'], repo);
  }

  // A new build still has version 0.0.0. Give changed packages new paths so npm
  // refreshes both the installed files and the integrity hashes in the lockfile.
  const scratch = mkdtempSync(join(tmpdir(), 'tactiql-pack-'));
  const settings = Object.entries(peers).map(([name, range]) => `dependencies.${name}=${range}`);
  try {
    const pack = ['--silent', ...packages.flatMap(name => ['--filter', '@tactiql/' + name]), 'pack', '--out', join(scratch, '%s.tgz')];
    if (built) run('pnpm', pack, repo);
    else run('npx', ['--yes', packageManager, ...pack], repo);
    if (readFileSync('package.json', 'utf8') !== before) throw new Error('The app’s package.json changed during the build. Rerun the installer.');
    mkdirSync('vendor/tactiql', { recursive: true });
    for (const name of packages) {
      const archive = readFileSync(join(scratch, `tactiql-${name}.tgz`));
      const hash = createHash('sha256').update(archive).digest('hex').slice(0, 12);
      const path = `vendor/tactiql/tactiql-${name}-${hash}.tgz`;
      if (!existsSync(path)) writeFileSync(path, archive, { flag: 'wx' });
      else if (!readFileSync(path).equals(archive)) throw new Error(`A different file already exists at ${path}.`);
      settings.push(`${name === 'runtime' ? 'dependencies' : 'devDependencies'}.@tactiql/${name}=file:${path}`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  // Set all file: references together so npm can resolve the compiler locally
  // when installing the CLI and the bundler plugin.
  run('npm', ['pkg', 'set', ...settings], app);
  const changed = readFileSync('package.json', 'utf8');
  try {
    run('npm', ['install'], app);
  } catch (error) {
    if (readFileSync('package.json', 'utf8') === changed) writeFileSync('package.json', before);
    throw error;
  }
  console.log('Keep vendor/tactiql with your lockfile. With your schema in place, run npx --no -- tactiql init.');
}

try {
  install(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
