/**
 * A module of definitions is plain data plus `connect`, the framework-free core's: run under
 * plain node (a worker, a server, a test) it must not load the view library the project's hooks
 * are bound to. The project here has `@tactiql/runtime` (its built `dist`), `@urql/core` and `wonka`
 * installed, and no `react`, so importing `@tactiql/runtime/react` fails.
 */
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures', 'app');
const runtime = join(here, '..', '..', 'runtime');

const FILES: Record<string, string> = {
  'definition.ts': `import { defineQuery } from './graphql.ts';
export const name = defineQuery((query) => query.viewer?.name);
`,
  'load.ts': `import { connect, type Client } from './graphql.ts';
import { name } from './definition.ts';
export const load = (client: Client) => connect(client).fetch(name);
`,
  // An argument the development check compares where it is read.
  'counted.ts': `import { defineQuery } from './graphql.ts';
export const counted = defineQuery((query, limit: number) => query.todos({ limit }).length);
`,
  // The generated module as a namespace: its definitions and connect, and a type.
  'namespace.ts': `import * as graphql from './graphql.ts';
export const viewer = graphql.defineQuery((query) => query.viewer?.name);
export const open = (client: graphql.Client) => graphql.connect(client).fetch(viewer);
`,
  // A feed definition and a loop over its pages: plain data and the core's api.pages.
  'feed.ts': `import { connect, definePages, type Client } from './graphql.ts';
export const feed = definePages(
  (query, after: string | null = null) => query.todoPages({ first: 2, after }),
  (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
);
export async function texts(client: Client) {
  const out: string[] = [];
  for await (const page of connect(client).pages(feed)) out.push(...page.edges.map((edge) => edge.node.text));
  return out;
}
`,
};

/** Runs `script` as an ES module in a plain node process started in `root`. */
const node = (root: string, script: string) =>
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], {
    cwd: root,
    encoding: 'utf8',
  }).trim();

describe.each<BackendName>(['typescript', 'tsrs'])('compiled definitions on %s', (backend) => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  it.each([
    ['@tactiql/runtime/react', false],
    ['@tactiql/runtime/preact', false],
    ['@tactiql/runtime/react', true],
    ['@tactiql/runtime/preact', true],
  ] as const)('load under plain node without the view library (%s, development check %s)', async (bound, verify) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-framework-')));
    roots.push(root);
    const modules = join(root, 'node_modules');
    mkdirSync(join(modules, '@tactiql', 'runtime'), { recursive: true });
    mkdirSync(join(modules, '@urql'));
    copyFileSync(join(runtime, 'package.json'), join(modules, '@tactiql', 'runtime', 'package.json'));
    cpSync(join(runtime, 'dist'), join(modules, '@tactiql', 'runtime', 'dist'), { recursive: true });
    symlinkSync(realpathSync(join(runtime, 'node_modules', '@urql', 'core')), join(modules, '@urql', 'core'));
    // The stream library urql's exchanges are made of (hydration's exchange is one).
    symlinkSync(realpathSync(join(runtime, 'node_modules', 'wonka')), join(modules, 'wonka'));
    copyFileSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
    copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
    mkdirSync(join(root, 'src'));
    for (const [file, text] of Object.entries(FILES)) writeFileSync(join(root, 'src', file), text);

    const config = resolveConfig({ root, schema: 'schema.graphql', runtime: bound, backend });
    const compiler = await Compiler.create(config);
    try {
      for (const file of Object.keys(FILES)) {
        const path = join(root, 'src', file);
        const result = compiler.transform(path, undefined, { verify })!;
        expect(result.diagnostics).toEqual([]);
        if (file === 'counted.ts') expect(result.code!.includes('verifyArguments')).toBe(verify);
        // A module with nothing to compile is left as written.
        if (result.code !== undefined) writeFileSync(path, result.code);
      }
    } finally {
      compiler.close();
    }

    // The view library is not there: its binding cannot be imported. Nor are signals, which
    // only `signals: true` builds on.
    for (const missing of [bound, '@preact/signals-core']) {
      expect(
        node(
          root,
          `await import(${JSON.stringify(missing)}).then(() => console.log('loaded'), (error) => console.log(error.code));`,
        ),
      ).toBe('ERR_MODULE_NOT_FOUND');
    }
    const imported = node(
      root,
      `const { name } = await import(${JSON.stringify(pathToFileURL(join(root, 'src', 'definition.ts')).href)});
       const { load } = await import(${JSON.stringify(pathToFileURL(join(root, 'src', 'load.ts')).href)});
       const { counted } = await import(${JSON.stringify(pathToFileURL(join(root, 'src', 'counted.ts')).href)});
       const { viewer, open } = await import(${JSON.stringify(pathToFileURL(join(root, 'src', 'namespace.ts')).href)});
       const { feed, texts } = await import(${JSON.stringify(pathToFileURL(join(root, 'src', 'feed.ts')).href)});
       console.log(JSON.stringify({ operation: name.artifact.kind, load: typeof load, counted: counted.artifact.kind, viewer: viewer.artifact.kind, open: typeof open, feed: feed.pages, texts: typeof texts }));`,
    );
    expect(JSON.parse(imported)).toEqual({
      operation: 'query',
      load: 'function',
      counted: 'query',
      viewer: 'query',
      open: 'function',
      feed: true,
      texts: 'function',
    });
  });
});

describe.each<BackendName>(['typescript', 'tsrs'])('live queries on %s', (backend) => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  it('a module of live queries loads signals and the core, without the view library', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-live-')));
    roots.push(root);
    const modules = join(root, 'node_modules');
    mkdirSync(join(modules, '@tactiql', 'runtime'), { recursive: true });
    mkdirSync(join(modules, '@urql'));
    mkdirSync(join(modules, '@preact'));
    copyFileSync(join(runtime, 'package.json'), join(modules, '@tactiql', 'runtime', 'package.json'));
    cpSync(join(runtime, 'dist'), join(modules, '@tactiql', 'runtime', 'dist'), { recursive: true });
    symlinkSync(realpathSync(join(runtime, 'node_modules', '@urql', 'core')), join(modules, '@urql', 'core'));
    // The stream library urql's exchanges are made of (hydration's exchange is one).
    symlinkSync(realpathSync(join(runtime, 'node_modules', 'wonka')), join(modules, 'wonka'));
    symlinkSync(
      realpathSync(join(runtime, 'node_modules', '@preact', 'signals-core')),
      join(modules, '@preact', 'signals-core'),
    );
    copyFileSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
    copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
    mkdirSync(join(root, 'src'));
    const files: Record<string, string> = {
      'live.ts': `import { Client } from '@urql/core';
import { connect, defineQuery } from './graphql.ts';
const client = new Client({ url: 'http://localhost/graphql', exchanges: [] });
export const viewerQuery = defineQuery((query) => query.viewer);
export const viewer = connect(client).live(viewerQuery);
export const name = () => viewer.data.peek()?.name;
`,
    };
    for (const [file, text] of Object.entries(files)) writeFileSync(join(root, 'src', file), text);

    const config = resolveConfig({
      root,
      schema: 'schema.graphql',
      runtime: '@tactiql/runtime/preact',
      signals: true,
      backend,
    });
    const compiler = await Compiler.create(config);
    try {
      compiler.update({ created: [config.output] });
      for (const file of Object.keys(files)) {
        const path = join(root, 'src', file);
        const result = compiler.transform(path)!;
        expect(result.diagnostics).toEqual([]);
        expect(result.code).toContain('"@tactiql/runtime/signals"');
        writeFileSync(path, result.code!);
      }
    } finally {
      compiler.close();
    }
    expect(
      node(
        root,
        `await import('@tactiql/runtime/preact').then(() => console.log('loaded'), (error) => console.log(error.code));`,
      ),
    ).toBe('ERR_MODULE_NOT_FOUND');
    const imported = node(
      root,
      `const { viewer, name } = await import(${JSON.stringify(pathToFileURL(join(root, 'src', 'live.ts')).href)});
       console.log(JSON.stringify({ loading: viewer.loading.peek(), name: name() ?? null, dispose: typeof viewer.dispose }));`,
    );
    // Read without a subscriber: nothing is sent, and the first value is loading.
    expect(JSON.parse(imported)).toEqual({ loading: true, name: null, dispose: 'function' });
  });
});
