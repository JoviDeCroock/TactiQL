/**
 * Real libraries, run: each component of `fixtures/oracle/src/probes/` hands the data of a query to a library (a
 * table, a virtual list, a form, a store, a select, lodash, a chart) as its docs show. The compiler compiles the
 * module; then the library's own code renders the component in jsdom (`render.mts`) on the second oracle's data (the
 * compiler's `test/oracleRecorder.ts`), once with every field and once with only the fields the component's documents
 * select, as a response holds them. A field read by name that no document selects is an under-fetch, and so is a
 * render that differs, unless the compiler said so for the component (`saidIn`): those rows are pinned with the code
 * and the fields (`SAID`). A row the compiler is silent about waits for a fix (`WAITING`), and fails when it turns
 * green, so that the list only shrinks.
 *
 * The packages are pinned exactly in this package's manifest. No request leaves the renderer: it replaces fetch,
 * jsdom's resource loading and socket connects, and the test expects them unused.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig, writeSchemaModule, type BackendName, type Diagnostic } from '../../compiler/src/index.ts';
import { renderer, type Rendered } from './render.mts';

const root = join(import.meta.dirname, 'fixtures', 'oracle');
const probes = join(root, 'src', 'probes');
const files = readdirSync(probes).filter((name) => name.endsWith('.tsx')).sort();

/** Rows the compiler is silent about that read fields no document selects: each with what it waits for. */
const WAITING: Record<string, string> = {
  'forms.tsx#UseFormik': "formik's getFieldProps('text') reads the field by name from initialValues",
};

/**
 * Rows that read fields no document selects, or render differently without them, and carry a diagnostic (see
 * `saidIn`): the code, and the fields read by name.
 */
const SAID: Record<string, { code: string; unselected: string[] }> = {
  'copies.tsx#JsonCopy': { code: 'TACTIQL1351', unselected: [] },
  'copies.tsx#EntriesCopy': { code: 'TACTIQL1351', unselected: [] },
  'copies.tsx#JsonCopyPassed': { code: 'TACTIQL1351', unselected: [] },
  'forms.tsx#FormikUseField': { code: 'TACTIQL1352', unselected: ['todos.text'] },
  'getstate.tsx#GetStateOnly': { code: 'TACTIQL1001', unselected: ['todos.done'] },
  'getstate.tsx#GetStateAction': { code: 'TACTIQL1001', unselected: ['todos.text'] },
  'keys.tsx#RechartsFn': { code: 'TACTIQL1352', unselected: ['samples.x', 'samples.y'] },
  'selects.tsx#DownshiftSelect': { code: 'TACTIQL1001', unselected: ['todos.done'] },
  'state.tsx#Zustand': { code: 'TACTIQL1001', unselected: ['todos.author'] },
  'state.tsx#ZustandList': { code: 'TACTIQL1001', unselected: ['todos.text'] },
  'state.tsx#ZustandGetState': { code: 'TACTIQL1001', unselected: ['todos.done'] },
  'state.tsx#Jotai': { code: 'TACTIQL1001', unselected: ['todos.text'] },
  'state.tsx#ImmerState': { code: 'TACTIQL1001', unselected: ['todos.author'] },
  'tables.tsx#V8Helper': { code: 'TACTIQL1001', unselected: ['todos.author'] },
  'tables.tsx#V8InlineRows': { code: 'TACTIQL1001', unselected: ['todos.text'] },
  'tables.tsx#V9Helper': { code: 'TACTIQL1001', unselected: ['todos.author'] },
  'tables.tsx#AgGrid': { code: 'TACTIQL1352', unselected: ['todos.author', 'todos.done', 'todos.text'] },
};

/**
 * Rows that read nothing unselected by name and render differently only by what a library copies whole from the data
 * onto an element: a field the code never names. Each with the text the render with every field has in addition.
 */
const WHOLE: Record<string, { copies: string; extra: string }> = {
  'keys.tsx#RechartsKeys': { copies: 'recharts spreads each point onto its dot', extra: ' x="' },
};

// `pnpm test:changed` runs one backend, the quick one; `pnpm test` runs both.
const changed = process.env.TACTIQL_TESTS === 'changed';
const backends: BackendName[] = changed ? ['tsrs'] : ['typescript', 'tsrs'];
console.log(`library oracle: compiled on ${backends.join(' and ')}, ${changed ? 'TACTIQL_TESTS=changed (pnpm test:changed); pnpm test runs typescript too' : 'as pnpm test runs it; pnpm test:changed runs tsrs only'}`);

/** Renders are the same for the same documents: one per module and documents, whatever compiled them. */
const renders = new Map<string, Rendered>();
const scratch = mkdtempSync(join(tmpdir(), 'tactiql-library-oracle-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function render(file: string, components: { name: string; documents: string[] }[]) {
  const request = JSON.stringify({ file, schema: join(root, 'schema.graphql'), components });
  const known = renders.get(request);
  if (known) return known;
  const path = join(scratch, `${renders.size}.json`);
  writeFileSync(path, request);
  const run = spawnSync(process.execPath, [renderer, path], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (run.status !== 0) throw new Error(`render.mts ${file} exited with ${run.status}:\n${run.stderr}`);
  const result = JSON.parse(run.stdout.trim().split('\n').at(-1)!) as Rendered;
  renders.set(request, result);
  return result;
}

/**
 * A probe module's top-level declarations, each with its lines (from the line that declares it to the line before the
 * next declaration), and its exported components among them.
 */
function declarationsOf(text: string) {
  const lines = text.split('\n');
  const starts = lines.flatMap((line, at) => {
    const name = /^(?:export )?(?:function|const|let|class|type|interface) (\w+)/.exec(line)?.[1];
    return name ? [{ name, first: at + 1, component: line.startsWith('export function ') }] : [];
  });
  return starts.map((start, index) => {
    const last = (starts[index + 1]?.first ?? lines.length + 1) - 1;
    return { ...start, last, text: lines.slice(start.first - 1, last).join('\n') };
  });
}

/**
 * The codes said for a component: of a diagnostic, or one of its related locations, in its lines or in those of a
 * top-level declaration it names (its columns, a component it renders, an atom), and what those name in turn.
 */
function saidIn(file: string, diagnostics: readonly Diagnostic[], declarations: ReturnType<typeof declarationsOf>, component: string): string[] {
  const reached = new Set([component]);
  for (const name of reached) {
    const text = declarations.find((d) => d.name === name)!.text;
    for (const other of declarations) if (!reached.has(other.name) && new RegExp(`\\b${other.name}\\b`).test(text)) reached.add(other.name);
  }
  const inside = (line: number) => declarations.some((d) => reached.has(d.name) && line >= d.first && line <= d.last);
  return [...new Set(diagnostics.filter((d) => (d.file === file && inside(d.line)) || d.related?.some((r) => r.file === file && inside(r.line))).map((d) => d.code))].sort();
}

it('type checks the probes against the packages\' declarations', () => {
  writeSchemaModule(resolveConfig({ root, schema: 'schema.graphql' }));
  const tsc = join(import.meta.dirname, '../../../node_modules/typescript/bin/tsc');
  execFileSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.json')], { stdio: 'inherit' });
}, compileLimit(3));

describe.each(backends)('real libraries run on the oracle\'s data, compiled on %s', (backend) => {
  let compiler: Compiler;
  beforeAll(async () => {
    writeSchemaModule(resolveConfig({ root, schema: 'schema.graphql' }));
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
  }, compileLimit(3));
  afterAll(() => compiler?.close());

  it.each(files)('%s reads only what its documents select, or says so', (name) => {
    const file = join(probes, name);
    const result = compiler.transform(file)!;
    const base = name.replace(/\.tsx$/, '');
    const declarations = declarationsOf(readFileSync(file, 'utf8'));
    const components = declarations.filter((d) => d.component);
    const ofComponent = (component: string) => result.operations.filter((o) => o.name.startsWith(`${base}_${component}Query`)).map((o) => o.document);
    const { results, network } = render(file, components.map((c) => ({ name: c.name, documents: ofComponent(c.name) })));
    expect(network, 'requests the renderer stopped').toEqual([]);

    const wrong: string[] = [];
    for (const component of components) {
      const key = `${name}#${component.name}`;
      const row = results.find((r) => r.name === component.name)!;
      const said = saidIn(file, result.diagnostics, declarations, component.name);
      const red = row.unselected.length > 0 || row.differs.length > 0;
      const shown = `${key}: unselected [${row.unselected.join(', ')}], said [${said.join(', ')}]${row.differs.length ? `, renders differently: ${row.differs.join('; ')}` : ''}${row.errors.length ? `, errors: ${row.errors.join('; ')}` : ''}`;
      if (row.read.length === 0) wrong.push(`${shown}: read no field (the probe does not run)`);
      if (row.errors.some((e) => e.startsWith('every field'))) wrong.push(`${shown}: fails with every field (the probe does not run)`);
      if (key in WAITING) {
        if (!red || said.length) wrong.push(`${shown}: listed in WAITING (${WAITING[key]}), take it off the list`);
      } else if (key in SAID) {
        const pinned = SAID[key]!;
        if (!said.includes(pinned.code) || row.unselected.join(',') !== pinned.unselected.join(',')) wrong.push(`${shown}: pinned as ${pinned.code} with [${pinned.unselected.join(', ')}]`);
      } else if (key in WHOLE) {
        const { copies, extra } = WHOLE[key]!;
        if (row.unselected.length || said.length || row.differs.length === 0 || !row.differs.every((d) => d.includes(extra))) wrong.push(`${shown}: listed in WHOLE (${copies}, "${extra}")`);
      } else if (red || row.errors.length) {
        wrong.push(`${shown}${said.length ? ': pin it in SAID' : ''}`);
      }
    }
    expect(wrong.join('\n')).toBe('');
  }, compileLimit(6));
});
