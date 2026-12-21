/**
 * Printed fixtures render the components they are printed for, in every example and in
 * `test/printed` (custom scalars configured as object types and classes, list props, a
 * callback written inline, a union handed to children): for each component that
 * receives schema data, what `tactiql print --fixture` prints (`fixtureOf`) is pasted as
 * it is into a module that
 * - type-checks, the fixture given as the prop it is printed for (one `tsc` for all), and
 * - renders the component on it, pasted as the prop it is printed for
 *   (`<TodoList todos={[mock<Todo>({ ... })]} />`) in a module the compiler compiles, as
 *   the Vite plugin does a test's, built with the argument check on and run with
 *   NODE_ENV=development, so the runtime guard is on and reading a field the fixture
 *   lacks throws (one process for all).
 *
 * Each project is a copy (`copyProject`): the entry goes into its `src`, where its config sees it,
 * and other test files compile the examples themselves meanwhile.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Compiler, fixtureOf, loadConfig, writeSchemaModule } from '@tactiql/compiler';
import tactiql from '@tactiql/vite-plugin';
import { build, type PluginOption } from 'vite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { copyProject } from './project-copy.ts';

const here = dirname(fileURLToPath(import.meta.url));
const examples = join(here, '..', '..');
const printed = join(here, 'printed');
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-fixtures-')));

interface Case {
  component: string;
  module: string;
  exported: boolean;
  props: Record<string, string>;
}

interface Project {
  name: string;
  /** The copy the test compiles and writes in. */
  root: string;
  /** The project in the repository. */
  source: string;
  /** Where the framework's packages resolve from. */
  packages: string;
  preact: boolean;
  generated: string;
  cases: Case[];
  dir: string;
}

const projects: Project[] = [
  ...readdirSync(examples)
    .filter((name) => readdirSync(join(examples, name)).includes('vite.config.ts'))
    .map((name) => ({ name, source: join(examples, name), packages: join(examples, name) })),
  { name: 'printed', source: printed, packages: join(examples, 'todos') },
].map((project) => {
  const root = join(scratch, project.name);
  // In the sources the tsconfig names, as a test of the project is (`src/TodoCard.test.tsx`): the plugin compiles it.
  return { ...project, root, preact: false, generated: '', cases: [], dir: join(root, 'src', 'tactiql-fixtures') };
});

/** Whether a module exports a binding of this name. */
const exports = (source: string, name: string) =>
  new RegExp(`export\\s+(?:default\\s+)?(?:async\\s+)?(?:function|const|let|class)\\s+${name}\\b`).test(source) ||
  [...source.matchAll(/export\s*\{([^}]*)\}/g)].some((match) => match[1]!.split(',').some((item) => item.trim().split(/\s+as\s+/).at(-1) === name));

/** Each component of a project that receives schema data, with the fixture printed for each of its props. */
async function load(project: Project): Promise<void> {
  const config = await loadConfig(project.root);
  if (project.source === printed) writeSchemaModule(config);
  project.preact = config.runtime.includes('preact');
  project.generated = config.output;
  const compiler = await Compiler.create(config);
  const cases = new Map<string, Case>();
  try {
    for (const file of compiler.sourceFiles()) {
      const analysis = compiler.analyze(file);
      if (!analysis) continue;
      for (const fragment of analysis.fragments.values()) {
        const owner = analysis.ownerOf(fragment);
        // A callback's reads are part of the fixture of what it is called with.
        if (fragment.consumer || !owner.function || owner.calledBy) continue;
        const fixture = fixtureOf(compiler, fragment);
        const prop = fixture.parameter?.property;
        if (prop === undefined || fixture.parameter?.index !== 0) continue;
        const key = `${file}#${owner.function}`;
        const entry = cases.get(key) ?? { component: owner.function, module: file, exported: exports(readFileSync(file, 'utf8'), owner.function), props: {} };
        entry.props[prop] = fixture.code;
        cases.set(key, entry);
      }
    }
  } finally {
    compiler.close();
  }
  project.cases = [...cases.values()];
}

/**
 * The module of a project the test type-checks and builds: imports each component and
 * renders it on its fixtures as printed, one at a time. An exported component's
 * fixtures must be props it takes.
 */
function entryOf(project: Project): string {
  const { dir, cases, preact } = project;
  const path = (file: string) => JSON.stringify(relative(dir, file).replaceAll('\\', '/').replace(/\.tsx?$/, ''));
  const types = new Set(cases.flatMap((entry) => Object.values(entry.props).flatMap((code) => [...code.matchAll(/mock<(\w+)>/g)].map((match) => match[1]!))));
  const imports = cases.map((entry, index) => `import * as m${index} from ${path(entry.module)};`);
  const list = cases.map((entry, index) => {
    const props = `{ ${Object.entries(entry.props).map(([prop, code]) => `${JSON.stringify(prop)}: ${code}`).join(', ')} }`;
    const component = entry.exported ? `m${index}[${JSON.stringify(entry.component)}]` : `(m${index} as Record<string, any>)[${JSON.stringify(entry.component)}]`;
    const typed = entry.exported ? `${props} satisfies Partial<PropsOf<typeof ${component}>>` : props;
    // As a test pastes it: each fixture as the prop it is printed for (other props it takes left out).
    const attributes = Object.entries(entry.props).map(([prop, code]) => (/^[A-Za-z_$][\w$]*$/.test(prop) ? `${prop}={${code}}` : `{...{ ${JSON.stringify(prop)}: ${code} }}`));
    const element = entry.exported ? `() => <m${index}.${entry.component} {...rest} ${attributes.join(' ')} />` : 'undefined';
    return `  [${JSON.stringify(entry.component)}, ${element}, () => (${typed})],`;
  });
  const framework = preact
    ? [
        "import { h, render as mount } from 'preact';",
        "import { Provider } from '@tactiql/runtime/preact';",
        'const draw = (element: any) => { const root = document.createElement("div"); mount(h(Provider, { value: client }, element), root); return root.innerHTML; };',
      ]
    : [
        "import { createElement } from 'react';",
        "import { renderToString } from 'react-dom/server';",
        "import { Provider } from '@tactiql/runtime/react';",
        'const draw = (element: any) => renderToString(createElement(Provider, { value: client }, element));',
      ];
  // A component that takes the signal of its data is printed a fixture in a signal.
  const signals = cases.some((entry) => Object.values(entry.props).some((code) => code.startsWith('signal(')));
  return [
    '// Generated by fixtures.test.ts.',
    "import { Client } from '@urql/core';",
    "import { mock } from '@tactiql/runtime/testing';",
    ...(signals ? [`import { signal } from '${preact ? '@preact/signals' : '@preact/signals-react'}';`] : []),
    ...(types.size ? [`import type { ${[...types].sort().join(', ')} } from ${path(project.generated)};`] : []),
    ...imports,
    'type PropsOf<C> = C extends (props: infer P, ...rest: any[]) => any ? P : never;',
    // A client that sends nothing: a component given its data starts no query.
    "const client = new Client({ url: 'http://localhost/fixtures', exchanges: [] });",
    ...framework,
    // The props a fixture is not printed for (callbacks, say): a test passes its own.
    'const rest: any = {};',
    `const cases: [string, (() => any) | undefined, () => object][] = [\n${list.join('\n')}\n];`,
    'export function render() {',
    '  return cases.map(([name, element]) => {',
    // A component the module does not export is rendered by the one that does, on its fixture.
    '    if (!element) return { name, unexported: true };',
    '    try { return { name, html: draw(element()) }; }',
    '    catch (error: any) { return { name, error: String(error?.message ?? error) }; }',
    '  });',
    '}',
    '',
  ].join('\n');
}

/** What type-checking each project's entry reported, and what rendering it gave. */
const checked = new Map<string, string[]>();
const rendered = new Map<string, { name: string; html?: string; error?: string; unexported?: true }[]>();

beforeAll(async () => {
  for (const project of projects) {
    copyProject(project.source, project.root, project.packages);
    await load(project);
    mkdirSync(project.dir, { recursive: true });
    writeFileSync(join(project.dir, 'entry.tsx'), entryOf(project));
    writeFileSync(
      join(project.dir, 'tsconfig.json'),
      JSON.stringify({ extends: '../../tsconfig.json', compilerOptions: { noEmit: true, noUnusedLocals: false }, include: ['entry.tsx'] }),
    );
  }

  // One type-checker for every project: each entry must type-check as printed.
  const tsc = join(dirname(createRequire(join(examples, 'todos', 'package.json')).resolve('typescript/package.json')), 'bin', 'tsc');
  let output = '';
  try {
    output = execFileSync(process.execPath, [tsc, '-b', ...projects.map((project) => join(project.dir, 'tsconfig.json'))], { cwd: scratch, encoding: 'utf8' });
  } catch (error) {
    output = String((error as { stdout?: string }).stdout ?? error);
  }
  const lines = output.split('\n').filter((line) => / error TS\d+/.test(line));
  for (const project of projects) checked.set(project.name, lines.filter((line) => line.startsWith(relative(scratch, project.dir))));
  // An error of no project's entry (a broken config, say) fails them all.
  const elsewhere = lines.filter((line) => !projects.some((project) => line.startsWith(relative(scratch, project.dir))));
  if (elsewhere.length) for (const project of projects) checked.get(project.name)!.push(...elsewhere);

  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  try {
    for (const project of projects) {
      if (!project.cases.length) continue;
      const require = createRequire(join(project.packages, 'package.json'));
      const framework = (await import(pathToFileURL(require.resolve(project.preact ? '@preact/preset-vite' : '@vitejs/plugin-react')).href)).default as () => PluginOption;
      await build({
        root: project.root,
        mode: 'development',
        configFile: false,
        logLevel: 'silent',
        plugins: [tactiql({ verify: true }), framework()],
        build: { ssr: true, outDir: join(project.dir, 'out'), emptyOutDir: true, rollupOptions: { input: { entry: join(project.dir, 'entry.tsx') } } },
      });
    }
  } finally {
    process.env.NODE_ENV = previous;
  }

  // One process renders every project, with a DOM for Preact.
  const happyDom = createRequire(join(examples, 'preact', 'package.json')).resolve('happy-dom');
  const script = `
    const { Window } = await import(${JSON.stringify(pathToFileURL(happyDom).href)});
    const window = new Window({ url: 'http://localhost/' });
    for (const key of ['window', 'document', 'navigator', 'Event', 'HTMLElement', 'Node']) {
      Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
    }
    const out = {};
    for (const [name, file] of ${JSON.stringify(projects.filter((project) => project.cases.length).map((project) => [project.name, pathToFileURL(join(project.dir, 'out', 'entry.js')).href]))}) {
      out[name] = (await import(file)).render();
    }
    console.log(JSON.stringify(out));
    process.exit(0);
  `;
  const results = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: examples, env: { ...process.env, NODE_ENV: 'development' }, encoding: 'utf8' }));
  for (const [name, list] of Object.entries(results)) rendered.set(name, list as never);
  // (29 s of CPU alone, tsc and the builds included: every Vite example is loaded, type-checked and built here.)
}, compileLimit(29));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

it.each(projects.map((project) => project.name))('renders each component of %s on the fixture printed for it, which type-checks as printed', (name) => {
  const project = projects.find((candidate) => candidate.name === name)!;
  expect(checked.get(name)).toEqual([]);
  if (!project.cases.length) return;
  const results = rendered.get(name)!;
  expect(results.filter((result) => result.error !== undefined)).toEqual([]);
  expect(results.map((result) => result.name).sort()).toEqual(project.cases.map((entry) => entry.component).sort());
  const shown = results.filter((result) => !result.unexported);
  expect(shown.length).toBeGreaterThan(0);
  for (const result of shown) expect(result.html).not.toBe('');
});

it('prints list props as lists, custom scalars as values of their configured type, and inline callbacks as part of the data', () => {
  const project = projects.find((candidate) => candidate.name === 'printed')!;
  const props = (component: string) => project.cases.find((entry) => entry.component === component)?.props;
  expect(props('TodoList')).toEqual({ todos: "[mock<Todo>({ id: '1', text: 'text', author: { name: 'name' }, comments: [{ id: '1', body: 'body' }] })]" });
  expect(props('Grid')).toEqual({ rows: "[[mock<Todo>({ id: '1', text: 'text' })]]" });
  expect(props('SelectList')).toEqual({ todos: "[mock<Todo>({ id: '1', text: 'text', author: { joined: new Date() } })]" });
  expect(props('Price')!.product).toContain("price: { amount: 0, currency: 'currency' }");
  expect(props('Price')!.product).toContain("{ scalars: ['price', 'prices', 'attributes'] }");
  expect(props('Links')!.item).toContain("url: new URL('https://example.com/')");
  // The first type Feed narrows to is the one a child reads, also through FeedList.
  expect(props('Feed')!.item).toContain("__typename: 'Todo'");
  expect(props('FeedList')!.items).toContain("__typename: 'Todo'");
  // An inline callback is not a component of its own.
  expect(project.cases.map((entry) => entry.component)).not.toContain('onSelect');
});
