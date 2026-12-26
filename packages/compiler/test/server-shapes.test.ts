/**
 * TACTIQL1185 against what a Next.js server runs: one case per shape in which the server reaches
 * a hook (see `fixtures/server-shapes.ts`, which records what `next dev` does with each),
 * written into one project, checked on both backends. A hook the server would run is reported
 * where it is called; code only the browser runs, or nothing runs, is left alone.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Compiler,
  loadNextOptions,
  resolveConfig,
  writeSchemaModule,
  type BackendName,
  type Diagnostic,
} from '../src/index.ts';
import { DECLARATIONS, hook as hookText, NEXT_CONFIG, QUERIES, shapes } from './fixtures/server-shapes.ts';
import { runtimeStub } from './projectRuntime.ts';

const here = dirname(fileURLToPath(import.meta.url));
/** Inside the package, so the project resolves what the fixture resolves. */
const root = join(here, '.scratch', `shapes-${process.pid}`);

beforeAll(() => {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  const fixture = join(here, 'fixtures', 'rsc');
  for (const file of ['schema.graphql', 'src/react.ts', 'src/env.d.ts']) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    cpSync(join(fixture, file), join(root, file));
  }
  // The schema module is generated (and git-ignored in the fixture): written here, not copied,
  // so this file does not depend on another test having compiled the fixture first.
  writeSchemaModule(resolveConfig({ root, schema: 'schema.graphql', keyFields: false, serverComponents: true }));
  cpSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
  writeFileSync(join(root, 'src', 'shapes.d.ts'), DECLARATIONS);
  writeFileSync(
    join(root, 'src', 'queries.ts'),
    `${readFileSync(join(fixture, 'src', 'queries.ts'), 'utf8')}${QUERIES}`,
  );
  writeFileSync(join(root, 'next.config.mjs'), NEXT_CONFIG);
  writeFileSync(
    join(root, 'tsconfig.json'),
    JSON.stringify(
      {
        compilerOptions: {
          strict: true,
          target: 'esnext',
          module: 'esnext',
          moduleResolution: 'bundler',
          jsx: 'preserve',
          noEmit: true,
          skipLibCheck: true,
          types: [],
        },
        // As Next.js writes it: the type files of the build directory are part of the program.
        include: ['src', 'build/types/**/*.ts'],
      },
      null,
      2,
    ),
  );
  for (const shape of shapes) {
    for (const [file, text] of Object.entries(shape.files)) {
      const path = join(root, 'src', file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
  }
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The TACTIQL1185 of each case, as `file:line` under `src/`. */
function flaggedByCase(diagnostics: readonly Diagnostic[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const shape of shapes) {
    const files = new Set(Object.keys(shape.files).map((file) => join(root, 'src', file)));
    out[shape.id] = diagnostics
      .filter((diagnostic) => diagnostic.code === 'TACTIQL1185' && files.has(diagnostic.file))
      .map((diagnostic) => `${diagnostic.file.slice(root.length + 5)}:${diagnostic.line}`)
      .sort();
  }
  return out;
}

describe.each<BackendName>(['typescript', 'tsrs'])('what a Next.js server runs, on %s', (backend) => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(
      resolveConfig(
        { root, schema: 'schema.graphql', backend, keyFields: false, serverComponents: true },
        root,
        await loadNextOptions(root),
      ),
    );
  });
  afterAll(() => compiler?.close());

  it('reports each hook the server runs, and none it does not', () => {
    const { diagnostics } = compiler.check();
    expect(
      diagnostics
        .filter((diagnostic) => diagnostic.code !== 'TACTIQL1185')
        .map((diagnostic) => `${diagnostic.code} ${diagnostic.file}: ${diagnostic.message}`),
    ).toEqual([]);
    const expected = Object.fromEntries(shapes.map((shape) => [shape.id, [...shape.flagged].sort()]));
    expect(flaggedByCase(diagnostics)).toEqual(expected);
  });

  it('says what runs each hook: a server component, a route handler, a server action, the proxy, instrumentation', () => {
    const messages = new Map<string, string>();
    for (const diagnostic of compiler.check().diagnostics) {
      const shape = shapes.find((candidate) =>
        Object.keys(candidate.files).some((name) => join(root, 'src', name) === diagnostic.file),
      );
      if (shape) messages.set(shape.id, diagnostic.message);
    }
    const expected: Record<string, string[]> = {
      c01: [
        'Hook01 runs on the server: it is rendered at src/app/c01/page.tsx:2:',
        ', by the page src/app/c01/page.tsx, a server component',
        'Server components have no hooks',
      ],
      c06: [
        'Hook06 runs on the server: it is rendered at src/app/c06/page.tsx:2:',
        ', by the page src/app/c06/page.tsx, a server component',
      ],
      c24: [
        'Page24 runs on the server: it is the page src/app/c24/page.tsx, a server component.',
        'Server components have no hooks',
      ],
      c07: [
        'Hook07 runs on the server: it is rendered at src/app/c07/Shell.tsx:2:',
        ', in Shell, which runs for the page src/app/c07/page.tsx, a server component',
      ],
      c18: [
        'useTitles18 runs on the server: it is called at src/app/c18/page.tsx:2:',
        ', by generateMetadata of the page src/app/c18/page.tsx, which Next.js calls on the server.',
        'Hooks run in client components only',
      ],
      c20: [
        'useTitles20 runs on the server: it is called at src/proxy.ts:2:',
        ', by the proxy (middleware) src/proxy.ts.',
        'Hooks run in client components only. In the proxy,',
      ],
      c21: [
        'useTitles21 runs on the server: it is called at src/instrumentation.ts:2:',
        ', by register of src/instrumentation.ts, which Next.js runs when the server starts.',
      ],
      c22: [
        'useTitles22 runs on the server: it is called at src/app/c22/route.ts:2:',
        ', by the route handler GET of src/app/c22/route.ts.',
        'In a route handler, await the data',
      ],
      c03: ['GET runs on the server: it is the route handler GET of src/app/c03/route.ts.'],
      c42: [
        'useTitles42 runs on the server: it is called at src/app/c42/actions.ts:3:',
        ', by the server action save of src/app/c42/actions.ts.',
        'In a server action, await the data',
      ],
      c42b: ['save runs on the server: it is the server action save of src/app/c42b/actions.ts.'],
      c41: [', by the server action save of src/app/c41/page.tsx.'],
      c75: [', by the metadata file src/app/c75/opengraph-image.tsx, which Next.js runs on the server.'],
    };
    for (const [id, parts] of Object.entries(expected)) {
      for (const part of parts) expect(messages.get(id), id).toContain(part);
      // A route handler, an action, the proxy are no components: the message does not call them one.
      if (!['c01', 'c06', 'c24', 'c07'].includes(id)) expect(messages.get(id), id).not.toContain('server component');
    }
  });

  it('agrees with the runtime: what it reports, the server runs', () => {
    // A case the server runs is flagged; code only client components run, or nothing runs, is not.
    // A module Next.js refuses to compile is reported beside its error, as React would run it on the server.
    for (const shape of shapes) {
      expect({ id: shape.id, flagged: shape.flagged.length > 0 }).toEqual({
        id: shape.id,
        flagged: shape.runtime === 'error' || shape.runtime === 'refused',
      });
    }
  });
});

describe.each<BackendName>(['typescript', 'tsrs'])('what the server runs outside Next.js, on %s', (backend) => {
  /** Another framework: no next.config.*, no `next` dependency. */
  const other = join(here, '.scratch', `shapes-other-${process.pid}`);
  const files: Record<string, string> = {
    // Nothing imports it but its test: a route of its own.
    'routes/home.tsx': `${hookText('routes/home.tsx', 'Home')}`,
    'routes/home.test.tsx': `import { Home } from './home';\nexport const subject = Home;\n`,
    // A route the framework imports, and so does a module of the app: only `entries` says it is one.
    'routes/about.tsx': `${hookText('routes/about.tsx', 'About')}`,
    'menu.ts': `import { About } from './routes/about';\nexport const menu = [About.name];\n`,
  };
  beforeAll(() => {
    rmSync(other, { recursive: true, force: true });
    mkdirSync(join(other, 'src'), { recursive: true });
    for (const file of ['schema.graphql', 'src/react.ts', 'src/env.d.ts'])
      cpSync(join(here, 'fixtures', 'rsc', file), join(other, file));
    writeSchemaModule(
      resolveConfig({ root: other, schema: 'schema.graphql', keyFields: false, serverComponents: true }),
    );
    cpSync(runtimeStub, join(other, 'src', 'runtime.d.ts'));
    writeFileSync(
      join(other, 'src', 'queries.ts'),
      `${readFileSync(join(here, 'fixtures', 'rsc', 'src', 'queries.ts'), 'utf8')}${QUERIES}`,
    );
    writeFileSync(
      join(other, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          target: 'esnext',
          module: 'esnext',
          moduleResolution: 'bundler',
          jsx: 'preserve',
          noEmit: true,
          skipLibCheck: true,
          types: [],
        },
        include: ['src'],
      }),
    );
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(other, 'src', file)), { recursive: true });
      writeFileSync(join(other, 'src', file), text);
    }
  });
  afterAll(() => rmSync(other, { recursive: true, force: true }));

  const messages: string[] = [];
  const flagged = async (serverComponents: true | { entries: string[] }) => {
    const compiler = await Compiler.create(
      resolveConfig({ root: other, schema: 'schema.graphql', backend, keyFields: false, serverComponents }, other),
    );
    try {
      expect(compiler.config.next).toBeUndefined();
      const { diagnostics } = compiler.check();
      messages.push(...diagnostics.map((diagnostic) => diagnostic.message));
      return diagnostics
        .map((diagnostic) => `${diagnostic.code} ${diagnostic.file.slice(other.length + 5)}:${diagnostic.line}`)
        .sort();
    } finally {
      compiler.close();
    }
  };

  it('starts at the modules nothing imports but tests, and at the files entries names', async () => {
    expect(await flagged(true)).toEqual(['TACTIQL1185 routes/home.tsx:4']);
    expect(await flagged({ entries: ['src/routes/*.tsx'] })).toEqual([
      'TACTIQL1185 routes/about.tsx:4',
      'TACTIQL1185 routes/home.tsx:4',
    ]);
    expect(messages.find((message) => message.includes('About runs'))).toContain(
      'About runs on the server: it is the export About of src/routes/about.tsx, one of the files serverComponents.entries names.',
    );
    expect(messages.find((message) => message.includes('Home runs'))).toContain(
      'Home runs on the server: it is the export Home of src/routes/home.tsx, a route of its own (nothing in the project imports it).',
    );
  });
});
