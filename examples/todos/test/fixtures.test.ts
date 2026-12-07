/**
 * Printed fixtures render the components they are printed for, in every example: for
 * each component that receives schema data, `nogql print --fixture` (`fixturesOf`) is
 * pasted into `mock()` and the component is rendered on it, built through the Vite
 * plugin with the argument check on and run with NODE_ENV=development, so the runtime
 * guard is on and reading a field the fixture lacks throws.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Compiler, fixtureCode, loadConfig } from '@nogql/compiler';
import nogql from '@nogql/vite-plugin';
import { build, type PluginOption } from 'vite';
import { afterAll, expect, it } from 'vitest';

const examples = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const outDirs: string[] = [];
afterAll(() => {
  for (const dir of outDirs) rmSync(dir, { recursive: true, force: true });
});

interface Case {
  component: string;
  module: string;
  props: Record<string, string>;
}

/** Each component of an example that receives schema data, with the fixture printed for each of its props. */
async function casesOf(root: string): Promise<{ cases: Case[]; preact: boolean }> {
  const config = await loadConfig(root);
  const compiler = await Compiler.create(config);
  const cases = new Map<string, Case>();
  try {
    for (const file of compiler.sourceFiles()) {
      const analysis = compiler.analyze(file);
      if (!analysis) continue;
      for (const fragment of analysis.fragments.values()) {
        const owner = analysis.ownerOf(fragment);
        // A callback's fragment is printed for the function it is written in, which gets it from its caller.
        if (fragment.consumer || !owner.function || owner.calledBy) continue;
        const module = basename(file).replace(/\.tsx?$/, '');
        const prop = fragment.name.slice(module.length + 1).replace(new RegExp(`^${owner.function}_`), '');
        const key = `${file}#${owner.function}`;
        const entry = cases.get(key) ?? { component: owner.function, module: file, props: {} };
        entry.props[prop] = fixtureCode(compiler, fragment);
        cases.set(key, entry);
      }
    }
  } finally {
    compiler.close();
  }
  return { cases: [...cases.values()], preact: config.runtime.includes('preact') };
}

/** The module the test builds: imports each component and renders it on its fixtures, one at a time. */
function entryOf(dir: string, cases: readonly Case[], preact: boolean): string {
  const imports = cases.map((entry, index) => `import * as m${index} from ${JSON.stringify(relative(dir, entry.module).replaceAll('\\', '/'))};`);
  const list = cases.map((entry, index) =>
    `  [${JSON.stringify(entry.component)}, () => m${index}[${JSON.stringify(entry.component)}], () => ({ ${
      Object.entries(entry.props).map(([prop, code]) => `${JSON.stringify(prop)}: ${code}`).join(', ')
    } })],`);
  const framework = preact
    ? [
        "import { h, render as mount } from 'preact';",
        "import { Provider } from '@nogql/runtime/preact';",
        'const draw = (component, props) => { const root = document.createElement("div"); mount(h(Provider, { value: client }, h(component, props)), root); return root.innerHTML; };',
      ]
    : [
        "import { createElement } from 'react';",
        "import { renderToString } from 'react-dom/server';",
        "import { Provider } from '@nogql/runtime/react';",
        'const draw = (component, props) => renderToString(createElement(Provider, { value: client }, createElement(component, props)));',
      ];
  // A component that takes the signal of its data is printed a fixture in a signal.
  const signals = cases.some((entry) => Object.values(entry.props).some((code) => code.startsWith('signal(')));
  return [
    "import { Client } from '@urql/core';",
    "import { mock } from '@nogql/runtime/testing';",
    ...(signals ? [`import { signal } from '${preact ? '@preact/signals' : '@preact/signals-react'}';`] : []),
    ...imports,
    // A client that sends nothing: a component given its data starts no query.
    "const client = new Client({ url: 'http://localhost/fixtures', exchanges: [] });",
    ...framework,
    `const cases = [\n${list.join('\n')}\n];`,
    'export function render() {',
    '  return cases.map(([name, component, props]) => {',
    // A component the module does not export is rendered by the one that does, on its fixture.
    '    if (!component()) return { name, unexported: true };',
    '    try { return { name, html: draw(component(), props()) }; }',
    '    catch (error) { return { name, error: String(error?.message ?? error) }; }',
    '  });',
    '}',
    '',
  ].join('\n');
}

const withComponents = readdirSync(examples).filter((name) => readdirSync(join(examples, name)).includes('vite.config.ts'));

it.each(withComponents)('renders each component of the %s example on the fixture printed for it', async (example) => {
  const root = join(examples, example);
  const { cases, preact } = await casesOf(root);
  if (!cases.length) return;
  const dir = join(root, 'node_modules', '.nogql-fixtures');
  const outDir = join(dir, 'out');
  outDirs.push(dir);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'entry.tsx'), entryOf(dir, cases, preact));
  const require = createRequire(join(root, 'package.json'));
  const framework = (await import(pathToFileURL(require.resolve(preact ? '@preact/preset-vite' : '@vitejs/plugin-react')).href)).default as () => PluginOption;

  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  await build({
    root,
    mode: 'development',
    configFile: false,
    logLevel: 'silent',
    plugins: [nogql({ verify: true }), framework()],
    build: { ssr: true, outDir, emptyOutDir: true, rollupOptions: { input: { entry: join(dir, 'entry.tsx') } } },
  }).finally(() => {
    process.env.NODE_ENV = previous;
  });

  const script = `
    ${preact ? `
    const { Window } = await import(${JSON.stringify(pathToFileURL(require.resolve('happy-dom')).href)});
    const window = new Window({ url: 'http://localhost/' });
    for (const key of ['window', 'document', 'navigator', 'Event', 'HTMLElement', 'Node']) {
      Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
    }` : ''}
    const entry = await import(${JSON.stringify(pathToFileURL(join(outDir, 'entry.js')).href)});
    console.log(JSON.stringify(entry.render()));
    process.exit(0);
  `;
  const results: { name: string; html?: string; error?: string; unexported?: true }[] = JSON.parse(
    execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, env: { ...process.env, NODE_ENV: 'development' }, encoding: 'utf8' }),
  );
  expect(results.filter((result) => result.error !== undefined)).toEqual([]);
  expect(results.map((result) => result.name).sort()).toEqual(cases.map((entry) => entry.component).sort());
  const rendered = results.filter((result) => !result.unexported);
  expect(rendered.length).toBeGreaterThan(0);
  for (const result of rendered) expect(result.html).not.toBe('');
});
