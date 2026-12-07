/**
 * NOGQL1185 against what a Next.js server runs: one case per shape in which the server reaches
 * a hook (see `fixtures/server-shapes.ts`, which records what `next dev` does with each),
 * written into one project, checked on both backends. A hook the server would run is reported
 * where it is called; code only the browser runs, or nothing runs, is left alone.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Compiler, loadNextOptions, resolveConfig, type BackendName, type Diagnostic } from '../src/index.ts';
import { DECLARATIONS, hook as hookText, NEXT_CONFIG, QUERIES, shapes } from './fixtures/server-shapes.ts';

const here = dirname(fileURLToPath(import.meta.url));
/** Inside the package, so the project resolves what the fixture resolves. */
const root = join(here, '.scratch', `shapes-${process.pid}`);

beforeAll(() => {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  const fixture = join(here, 'fixtures', 'rsc');
  for (const file of ['schema.graphql', 'src/graphql.ts', 'src/react.ts', 'src/env.d.ts']) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    cpSync(join(fixture, file), join(root, file));
  }
  writeFileSync(join(root, 'src', 'shapes.d.ts'), DECLARATIONS);
  writeFileSync(join(root, 'src', 'queries.ts'), `${readFileSync(join(fixture, 'src', 'queries.ts'), 'utf8')}${QUERIES}`);
  writeFileSync(join(root, 'next.config.mjs'), NEXT_CONFIG);
  writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { strict: true, target: 'esnext', module: 'esnext', moduleResolution: 'bundler', jsx: 'preserve', noEmit: true, skipLibCheck: true, types: [] },
    // As Next.js writes it: the type files of the build directory are part of the program.
    include: ['src', 'build/types/**/*.ts'],
  }, null, 2));
  for (const shape of shapes) {
    for (const [file, text] of Object.entries(shape.files)) {
      const path = join(root, 'src', file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
  }
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Cases whose shape is not followed yet: no NOGQL1185 for them (each item that follows one takes it out). */
const PENDING = new Set([
  'c02', 'c03', 'c50', 'c51', 'c52', 'c53', // re-exports
  'c42', 'c42b', // 'use server' modules
  'c05', 'c06', 'c11', 'c57', // lazy loading
  'c07', 'c09', 'c09b', 'c10', 'c30', 'c36', 'c45', 'c59', 'c60', 'c61', 'c62', 'c63', 'c64', // values
]);

/** The NOGQL1185 of each case, as `file:line` under `src/`. */
function flaggedByCase(diagnostics: readonly Diagnostic[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const shape of shapes) {
    const files = new Set(Object.keys(shape.files).map((file) => join(root, 'src', file)));
    out[shape.id] = diagnostics
      .filter((diagnostic) => diagnostic.code === 'NOGQL1185' && files.has(diagnostic.file))
      .map((diagnostic) => `${diagnostic.file.slice(root.length + 5)}:${diagnostic.line}`)
      .sort();
  }
  return out;
}

describe.each<BackendName>(['typescript', 'tsrs'])('what a Next.js server runs, on %s', (backend) => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false, serverComponents: true }, root, await loadNextOptions(root)));
  });
  afterAll(() => compiler?.close());

  it('reports each hook the server runs, and none it does not', () => {
    const { diagnostics } = compiler.check();
    expect(diagnostics.filter((diagnostic) => diagnostic.code !== 'NOGQL1185').map((diagnostic) => `${diagnostic.code} ${diagnostic.file}: ${diagnostic.message}`)).toEqual([]);
    const expected = Object.fromEntries(shapes.map((shape) => [shape.id, PENDING.has(shape.id) ? [] : [...shape.flagged].sort()]));
    expect(flaggedByCase(diagnostics)).toEqual(expected);
  });

  it('agrees with the runtime: what it reports, the server runs', () => {
    // A case the server runs is flagged; code only the browser runs, or nothing runs, is not.
    for (const shape of shapes) expect({ id: shape.id, flagged: shape.flagged.length > 0 }).toEqual({ id: shape.id, flagged: shape.runtime === 'error' });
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
    for (const file of ['schema.graphql', 'src/graphql.ts', 'src/react.ts', 'src/env.d.ts']) cpSync(join(here, 'fixtures', 'rsc', file), join(other, file));
    writeFileSync(join(other, 'src', 'queries.ts'), `${readFileSync(join(here, 'fixtures', 'rsc', 'src', 'queries.ts'), 'utf8')}${QUERIES}`);
    writeFileSync(join(other, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { strict: true, target: 'esnext', module: 'esnext', moduleResolution: 'bundler', jsx: 'preserve', noEmit: true, skipLibCheck: true, types: [] },
      include: ['src'],
    }));
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(other, 'src', file)), { recursive: true });
      writeFileSync(join(other, 'src', file), text);
    }
  });
  afterAll(() => rmSync(other, { recursive: true, force: true }));

  const flagged = async (serverComponents: true | { entries: string[] }) => {
    const compiler = await Compiler.create(resolveConfig({ root: other, schema: 'schema.graphql', backend, keyFields: false, serverComponents }, other));
    try {
      expect(compiler.config.next).toBeUndefined();
      return compiler.check().diagnostics.map((diagnostic) => `${diagnostic.code} ${diagnostic.file.slice(other.length + 5)}:${diagnostic.line}`).sort();
    } finally {
      compiler.close();
    }
  };

  it('starts at the modules nothing imports but tests, and at the files entries names', async () => {
    expect(await flagged(true)).toEqual(['NOGQL1185 routes/home.tsx:4']);
    expect(await flagged({ entries: ['src/routes/*.tsx'] })).toEqual(['NOGQL1185 routes/about.tsx:4', 'NOGQL1185 routes/home.tsx:4']);
  });
});
