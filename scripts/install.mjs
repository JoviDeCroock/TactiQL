#!/usr/bin/env node
// Run from the app. Only the checkout needs pnpm, and only while building and packing.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { withCliSkills } from './cli-skills.mjs';
import { verifyPackage } from './verify-package.mjs';

const repo = dirname(import.meta.dirname);
const app = process.cwd();
const usage = 'From your npm app, run node ../TactiQL/scripts/install.mjs [--dry-run] [--built].';

function plan() {
  if (app === repo || !existsSync('package.json')) throw new Error(usage);
  const before = readFileSync('package.json', 'utf8');
  const pkg = JSON.parse(before);
  if (pkg.packageManager && !pkg.packageManager.startsWith('npm@')) {
    throw new Error(
      `The app uses ${pkg.packageManager}. This installer is for npm. See Manual installation in docs/guide/bundlers.md.`,
    );
  }
  for (let dir = app; ; dir = dirname(dir)) {
    const other = ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'].find((file) =>
      existsSync(join(dir, file)),
    );
    if (other)
      throw new Error(
        `Found ${join(dir, other)}. This installer uses npm. Keep your package manager and follow Manual installation in docs/guide/bundlers.md.`,
      );
    if (existsSync(join(dir, 'package-lock.json')) || dirname(dir) === dir) break;
  }

  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const packages = ['runtime', 'compiler', 'cli'];
  // init edits the first Vite config it finds, even when Next.js runs the app.
  const vite = deps.vite || ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'].some((ext) => existsSync('vite.config.' + ext));
  // Keep other installed adapters in sync with the compiler when the app adds a second bundler.
  const next = deps.next || deps['@tactiql/next'];
  if (next || !vite || deps['@tactiql/unplugin']) packages.push('unplugin');
  if (next) packages.push('next');
  if (vite || deps['@tactiql/vite-plugin']) packages.push('vite-plugin');

  const { peerDependencies } = JSON.parse(readFileSync(join(repo, 'packages/runtime/package.json'), 'utf8'));
  const needed = ['@urql/core'];
  if (deps.preact && !deps.react) needed.push('@urql/preact');
  else if (deps.react) needed.push('urql');
  const peers = Object.fromEntries(
    needed
      .filter((name) => !pkg.dependencies?.[name] || pkg.devDependencies?.[name])
      .map((name) => [name, pkg.dependencies?.[name] ?? deps[name] ?? peerDependencies[name]]),
  );
  return { packages, peers, before, pkg };
}

function run(command, args, cwd, capture = false) {
  const options = { cwd, encoding: 'utf8', stdio: capture ? ['inherit', 'pipe', 'inherit'] : 'inherit' };
  if (process.platform === 'win32') {
    // npm, npx and pnpm are .cmd shims. Quote each argument for cmd.exe so
    // ranges keep their ^ and the temporary directory can contain spaces.
    const line = [command, ...args.map((arg) => `"${arg}"`)].join(' ');
    return execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
      ...options,
      windowsVerbatimArguments: true,
    });
  }
  return execFileSync(command, args, options);
}

function install(args) {
  if (args.some((arg) => !['--built', '--dry-run'].includes(arg))) throw new Error(usage);
  const { packages, peers, before, pkg } = plan();
  console.log(
    `Packages for ${app}\n  ${[...packages.map((name) => '@tactiql/' + name), ...Object.keys(peers)].join(', ')}`,
  );
  if (args.includes('--dry-run')) return;

  const { packageManager } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  const built = args.includes('--built');
  if (!built) {
    run('npx', ['--yes', packageManager, 'install', '--frozen-lockfile'], repo);
    // The checkout may have build output from a different revision.
    run('npx', ['--yes', packageManager, 'build', '--force'], repo);
  }

  // Source builds can have the same version. New paths make npm refresh the files and integrity hashes.
  const scratch = mkdtempSync(join(tmpdir(), 'tactiql-pack-'));
  const added = new Map();
  try {
    const pack = [
      '--silent',
      ...packages.flatMap((name) => ['--filter', '@tactiql/' + name]),
      'pack',
      '--out',
      join(scratch, '%s.tgz'),
    ];
    withCliSkills(() => (built ? run('pnpm', pack, repo) : run('npx', ['--yes', packageManager, ...pack], repo)));
    // Validate the entire set before changing the app. A forced build can
    // still leave declarations and JavaScript from a module that was removed.
    const { version } = JSON.parse(readFileSync(join(repo, 'packages/compiler/package.json'), 'utf8'));
    const selected = new Set(packages.map((name) => '@tactiql/' + name));
    for (const name of packages) {
      verifyPackage(join(scratch, `tactiql-${name}.tgz`), { name: '@tactiql/' + name, version, packages: selected });
    }
    if (readFileSync('package.json', 'utf8') !== before)
      throw new Error('The app’s package.json changed during the build. Rerun the installer.');

    // A package in both sections resolves from devDependencies even when npm omits dev packages.
    // Keep an existing production dependency there. next start loads the adapter
    // from next.config again, even after npm ci --omit=dev.
    const put = (name, value, production) => {
      if (production || pkg.dependencies?.[name]) {
        (pkg.dependencies ??= {})[name] = value;
        delete pkg.devDependencies?.[name];
      } else (pkg.devDependencies ??= {})[name] = value;
    };
    for (const [name, range] of Object.entries(peers)) put(name, range, true);
    mkdirSync('vendor/tactiql', { recursive: true });
    for (const name of packages) {
      const archive = readFileSync(join(scratch, `tactiql-${name}.tgz`));
      const hash = createHash('sha256').update(archive).digest('hex').slice(0, 12);
      const path = `vendor/tactiql/tactiql-${name}-${hash}.tgz`;
      if (!existsSync(path)) {
        writeFileSync(path, archive, { flag: 'wx' });
        added.set(path, archive);
      } else if (!readFileSync(path).equals(archive)) throw new Error(`A different file already exists at ${path}.`);
      put('@tactiql/' + name, 'file:' + path, name === 'runtime' || name === 'next');
    }
    installApp(pkg, before);
  } catch (error) {
    // An app script may have changed the manifest or replaced a file. Leave its work intact.
    if (existsSync('package.json') && readFileSync('package.json', 'utf8') === before) {
      for (const [file, archive] of added) {
        if (existsSync(file) && readFileSync(file).equals(archive)) rmSync(file);
      }
    }
    throw error;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  console.log('Keep vendor/tactiql with your lockfile. With your schema in place, run npx --no -- tactiql init.');
}

// Set all file: references together so npm can resolve the compiler locally. A lifecycle script
// can fail after npm has rewritten the lock. Restore both inputs to npm ci in that case.
function installApp(pkg, before) {
  // npm workspaces share a lockfile at the workspace root.
  const prefix = run('npm', ['prefix'], app, true).trim();
  if (app !== prefix && !app.startsWith(prefix + sep)) throw new Error(`Unexpected npm prefix for ${app}: ${prefix}`);
  const shrinkwrap = join(prefix, 'npm-shrinkwrap.json');
  const lock = existsSync(shrinkwrap) ? shrinkwrap : join(prefix, 'package-lock.json');
  const original = existsSync(lock) ? readFileSync(lock) : undefined;
  const indent = before.match(/^[ \t]+(?=")/m)?.[0] ?? (before.includes('\n') ? '  ' : '');
  const eol = before.includes('\r\n') ? '\r\n' : '\n';
  const changed = JSON.stringify(pkg, null, indent).replaceAll('\n', eol) + (before.endsWith('\n') ? eol : '');
  if (readFileSync('package.json', 'utf8') !== before)
    throw new Error('The app’s package.json changed during the build. Rerun the installer.');
  writeFileSync('package.json', changed);
  try {
    run('npm', ['install'], app);
  } catch (error) {
    if (existsSync('package.json') && readFileSync('package.json', 'utf8') === changed) {
      writeFileSync('package.json', before);
      if (original) writeFileSync(lock, original);
      else rmSync(lock, { force: true });
    } else
      console.warn(
        'The app changed package.json during npm install. Review the manifest, lockfile and vendor/tactiql before retrying.',
      );
    throw error;
  }
}

try {
  install(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
