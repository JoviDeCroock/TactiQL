/**
 * Real libraries, run: each component of `fixtures/oracle/src/probes/` hands the data of a query to a library (a
 * table, a virtual list, a form, a store, a select, lodash, a chart) as its docs show. The compiler compiles the
 * module; then the library's own code renders the component in jsdom (`render.mts`) on the second oracle's data (the
 * compiler's `test/oracleRecorder.ts`), once with every field and once with only the fields the component's documents
 * select, as a response holds them. A field read by name that no document selects is an under-fetch, and so is a
 * render that differs, unless the compiler said so for the component (`saidIn`): those rows are pinned with the code
 * and the fields (`SAID`). A row the compiler is silent about waits for a fix (`WAITING`), and fails when it turns
 * green, so that the list only shrinks. A library that enumerates the data (freezes it, spreads it, compares it) reads
 * every field it is given, so reads count only in the run on what is selected: such a library is judged by its render.
 *
 * Modules the renderer cannot run (`fixtures/oracle/src/compiled/`: a structured clone, which the recording data
 * cannot be, and a store set in one module and read in another) are compiled only: what they select and what the
 * compiler says are pinned (`COMPILED`).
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
import {
  Compiler,
  resolveConfig,
  writeSchemaModule,
  type BackendName,
  type Diagnostic,
} from '../../compiler/src/index.ts';
import { renderer, type Rendered } from './render.mts';

const root = join(import.meta.dirname, 'fixtures', 'oracle');
const schema = join(import.meta.dirname, '..', '..', 'compiler', 'test', 'fixtures', 'soundness', 'schema.graphql');
const probes = join(root, 'src', 'probes');
const files = readdirSync(probes)
  .filter((name) => name.endsWith('.tsx'))
  .sort();
const compiledOnly = join(root, 'src', 'compiled');

/** Rows the compiler is silent about that read fields no document selects: each with what it waits for. */
const WAITING: Record<string, string> = {};

/**
 * Rows that read fields no document selects, or render differently without them, and carry diagnostics (see `saidIn`):
 * every diagnostic carried (position and code), and the fields read by name; and, where a text was wrong for the library
 * once, what one of the diagnostics carried says (`says`).
 */
const SAID: Record<string, { said: string[]; unselected: string[]; says?: string[] }> = {
  'copies.tsx#JsonCopy': { said: ['15:42 TACTIQL1351', '16:14 TACTIQL1001'], unselected: [] },
  'copies.tsx#EntriesCopy': { said: ['24:50 TACTIQL1351', '25:14 TACTIQL1001'], unselected: [] },
  'copies.tsx#JsonCopyPassed': { said: ['29:52 TACTIQL1351'], unselected: [] },
  // getFieldProps('text') asks the hook's result for the value of a name typed string.
  'forms.tsx#UseFormik': { said: ['25:45 TACTIQL1352'], unselected: [] },
  'forms.tsx#FormikUseField': { said: ['36:33 TACTIQL1352'], unselected: ['todos.text'] },
  'getstate.tsx#GetStateOnly': { said: ['9:24 TACTIQL1001'], unselected: ['todos.done'] },
  'getstate.tsx#GetStateAction': { said: ['15:36 TACTIQL1001'], unselected: ['todos.text'] },
  'keys.tsx#RechartsFn': { said: ['147:52 TACTIQL1352'], unselected: ['samples.x', 'samples.y'] },
  'selects.tsx#DownshiftSelect': { said: ['41:67 TACTIQL1001'], unselected: ['todos.done'] },
  'state.tsx#Zustand': { said: ['18:27 TACTIQL1001'], unselected: ['todos.author'] },
  'state.tsx#ZustandList': { said: ['31:28 TACTIQL1001'], unselected: ['todos.text'] },
  'state.tsx#ZustandGetState': { said: ['18:27 TACTIQL1001'], unselected: ['todos.done'] },
  // The atom's reader and setter, components of the module that Jotai renders.
  // An atom keeps what is set in it across renders; it is not the data handed to the hook.
  'state.tsx#Jotai': {
    said: ['45:29 TACTIQL1001', '50:23 TACTIQL1007'],
    unselected: ['todos.text'],
    says: ['"todo" keeps a Todo across renders (useAtomValue)'],
  },
  'state.tsx#ImmerState': { said: ['66:36 TACTIQL1001'], unselected: ['todos.author'] },
  // immer's curried producer called with the data: refused with the data and the function in one call, the read selected.
  'state.tsx#ImmerCurried': {
    said: ['99:24 TACTIQL1007'],
    unselected: [],
    says: ['Hand "produce" the data and the function in one call'],
  },
  // A column helper's function reading the row by lodash's get with a path: said at the row (was silent, QA20a).
  'tableGets.tsx#V8HelperGet': {
    said: ['10:54 TACTIQL1001'],
    unselected: ['todos.author'],
    says: ['reads "author.name" of a Todo', 'author: row.author && { name: row.author.name }'],
  },
  'tableGets.tsx#V9HelperGet': { said: ['19:65 TACTIQL1001'], unselected: ['todos.author'] },
  // lodash's wrappers whose methods the compiler does not follow (a path, a method on what another gave back, one kept).
  'wrappers.tsx#WrappedGet': {
    said: ['11:23 TACTIQL1352'],
    unselected: ['todos.author'],
    says: ['Call "_.get" on "todo" itself'],
  },
  'wrappers.tsx#ChainGet': { said: ['15:29 TACTIQL1352'], unselected: ['todos.author'] },
  'wrappers.tsx#ChainGetTwice': { said: ['19:29 TACTIQL1352'], unselected: ['todos.author.name'] },
  'wrappers.tsx#ChainPickGet': { said: ['23:29 TACTIQL1352'], unselected: ['todos.author.name'] },
  'wrappers.tsx#HeldChain': { said: ['26:27 TACTIQL1352'], unselected: ['todos.text'] },
  'wrappers.tsx#BoxedChain': { said: ['30:34 TACTIQL1352'], unselected: ['todos.author'] },
  // The column helpers' accessors, at the module's top level.
  'tables.tsx#V8Helper': { said: ['16:30 TACTIQL1001'], unselected: ['todos.author'] },
  // The table gives back the rows it is handed each render, and keeps none of its own.
  'tables.tsx#V8InlineRows': {
    said: ['50:31 TACTIQL1001'],
    unselected: ['todos.text'],
    says: [
      '"table" holds Todo data that useReactTable gives back from what it was handed ("todos")',
      'the same result of useReactTable: "row.original"',
    ],
  },
  'tables.tsx#V9Helper': { said: ['59:28 TACTIQL1001'], unselected: ['todos.author'] },
  // Columns kept in state, not seen: their functions, and `field` first among their strings (not a list such as allowedAggFuncs).
  'tables.tsx#AgGrid': {
    said: ['91:90 TACTIQL1352'],
    unselected: ['todos.author', 'todos.done', 'todos.text'],
    says: [
      '"colDefs" may hold functions it calls with the data',
      'nor which fields the strings it holds name (field, ',
    ],
  },
};

/**
 * Rows that read nothing unselected by name and render differently only because a library copies every property it is
 * given onto its output: a field the code never names, which the compiled query never fetches, so the app renders the
 * same everywhere. Each with the text the render with every field has in addition.
 */
const COPIES_EVERY_PROPERTY: Record<string, { copies: string; extra: string }> = {
  'keys.tsx#RechartsKeys': { copies: 'recharts spreads each point onto its dot', extra: ' x="' },
};

/** The modules compiled only: each component's documents (whitespace collapsed, no __typename), and every diagnostic. */
const COMPILED: Record<string, { documents: Record<string, string[]>; said: string[] }> = {
  // A clone is followed as the data; handed to postMessage, a clone or the object itself is refused (typed any).
  'clones.tsx': {
    documents: {
      StructuredClone: ['query clones_StructuredCloneQuery { todos_e398fa63: todos(limit: 1) { id text } }'],
      StructuredClonePassed: [
        'query clones_StructuredClonePassedQuery { todos_e398fa63: todos(limit: 1) { id ...clones_ShowCopy_todo } } fragment clones_ShowCopy_todo on Todo { id tags }',
      ],
      ClonePosted: ['query clones_ClonePostedQuery { todos_e398fa63: todos(limit: 1) { done id } }'],
      Posted: ['query clones_PostedQuery { todos_e398fa63: todos(limit: 1) { id } }'],
    },
    said: ['18:22 TACTIQL1352', '23:22 TACTIQL1352'],
  },
  // The store is said where it is set and where it is read.
  'store.tsx': {
    documents: { Setter: ['query store_SetterQuery { todos_e398fa63: todos(limit: 1) { id } }'] },
    said: ['8:27 TACTIQL1001'],
  },
  'storeReader.tsx': {
    documents: { Reader: [], HookReader: [] },
    said: ['5:14 TACTIQL1001'],
  },
};

// Both checker backends, as the analysis is what is tested: what a probe selects and says follows the checker's answers
// about real libraries' declarations (their generics, overloads and mapped types), where the two may differ. Each probe
// is compiled once per backend; the type check and the renders (one per module and documents) are shared.
// `pnpm test:changed` runs one backend, the quick one; `pnpm test` runs both.
const changed = process.env.TACTIQL_TESTS === 'changed';
const backends: BackendName[] = changed ? ['tsrs'] : ['typescript', 'tsrs'];
console.log(
  `library oracle: compiled on ${backends.join(' and ')}, ${changed ? 'TACTIQL_TESTS=changed (pnpm test:changed); pnpm test runs typescript too' : 'as pnpm test runs it; pnpm test:changed runs tsrs only'}`,
);

/** Renders are the same for the same documents: one per module and documents, whatever compiled them. */
const renders = new Map<string, Rendered>();
const scratch = mkdtempSync(join(tmpdir(), 'tactiql-library-oracle-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function render(file: string, components: { name: string; documents: string[] }[]) {
  const request = JSON.stringify({ file, schema, components });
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
 * What is said for a component (`line:column code`, sorted by line): a diagnostic, or one of its related locations, in its lines or in those of a
 * top-level declaration it names (its columns, a component it renders, an atom), and what those name in turn.
 */
function saidIn(
  file: string,
  diagnostics: readonly Diagnostic[],
  declarations: ReturnType<typeof declarationsOf>,
  component: string,
): string[] {
  const reached = new Set([component]);
  for (const name of reached) {
    const text = declarations.find((d) => d.name === name)!.text;
    for (const other of declarations)
      if (!reached.has(other.name) && new RegExp(`\\b${other.name}\\b`).test(text)) reached.add(other.name);
  }
  const inside = (line: number) => declarations.some((d) => reached.has(d.name) && line >= d.first && line <= d.last);
  const carried = diagnostics.filter(
    (d) => (d.file === file && inside(d.line)) || d.related?.some((r) => r.file === file && inside(r.line)),
  );
  return [
    ...new Set(
      carried.sort((a, b) => a.line - b.line || a.column - b.column).map((d) => `${d.line}:${d.column} ${d.code}`),
    ),
  ];
}

it(
  "type checks the probes against the packages' declarations",
  () => {
    writeSchemaModule(resolveConfig({ root, schema }));
    const tsc = join(import.meta.dirname, '../../../node_modules/typescript/bin/tsc');
    execFileSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.json')], { stdio: 'inherit' });
  },
  compileLimit(3),
);

it('pins every module compiled only', () => {
  expect(Object.keys(COMPILED).sort()).toEqual(
    readdirSync(compiledOnly)
      .filter((name) => name.endsWith('.tsx'))
      .sort(),
  );
});

describe.each(backends)("real libraries run on the oracle's data, compiled on %s", (backend) => {
  let compiler: Compiler;
  beforeAll(async () => {
    writeSchemaModule(resolveConfig({ root, schema }));
    compiler = await Compiler.create(resolveConfig({ root, schema, backend }));
  }, compileLimit(3));
  afterAll(() => compiler?.close());

  it.each(files)(
    '%s reads only what its documents select, or says so',
    (name) => {
      const file = join(probes, name);
      const result = compiler.transform(file)!;
      const base = name.replace(/\.tsx$/, '');
      const declarations = declarationsOf(readFileSync(file, 'utf8'));
      const components = declarations.filter((d) => d.component);
      const ofComponent = (component: string) =>
        result.operations.filter((o) => o.name.startsWith(`${base}_${component}Query`)).map((o) => o.document);
      const { results, network } = render(
        file,
        components.map((c) => ({ name: c.name, documents: ofComponent(c.name) })),
      );
      expect(network, 'requests the renderer stopped').toEqual([]);

      const wrong: string[] = [];
      for (const component of components) {
        const key = `${name}#${component.name}`;
        const row = results.find((r) => r.name === component.name)!;
        const said = saidIn(file, result.diagnostics, declarations, component.name);
        const red = row.unselected.length > 0 || row.differs.length > 0;
        const shown = `${key}: unselected [${row.unselected.join(', ')}], said [${said.join(', ')}]${row.differs.length ? `, renders differently: ${row.differs.join('; ')}` : ''}${row.errors.length ? `, errors: ${row.errors.join('; ')}` : ''}`;
        if (row.read.length === 0) wrong.push(`${shown}: read no field (the probe does not run)`);
        if (row.errors.some((e) => e.startsWith('every field')))
          wrong.push(`${shown}: fails with every field (the probe does not run)`);
        if (key in WAITING) {
          if (!red || said.length) wrong.push(`${shown}: listed in WAITING (${WAITING[key]}), take it off the list`);
        } else if (key in SAID) {
          const pinned = SAID[key]!;
          if (said.join(',') !== pinned.said.join(',') || row.unselected.join(',') !== pinned.unselected.join(','))
            wrong.push(`${shown}: pinned as [${pinned.said.join(', ')}] with [${pinned.unselected.join(', ')}]`);
          const texts = result.diagnostics
            .filter((d) => said.includes(`${d.line}:${d.column} ${d.code}`))
            .flatMap((d) => [d.message, ...(d.related ?? []).map((r) => r.message)]);
          for (const text of pinned.says ?? [])
            if (!texts.some((each) => each.includes(text)))
              wrong.push(`${shown}: says no "${text}" in [${texts.join(' / ')}]`);
        } else if (key in COPIES_EVERY_PROPERTY) {
          const { copies, extra } = COPIES_EVERY_PROPERTY[key]!;
          if (
            row.unselected.length ||
            said.length ||
            row.differs.length === 0 ||
            !row.differs.every((d) => d.includes(extra))
          )
            wrong.push(`${shown}: listed in COPIES_EVERY_PROPERTY (${copies}, "${extra}")`);
        } else if (red || row.errors.length) {
          wrong.push(`${shown}${said.length ? ': pin it in SAID' : ''}`);
        }
      }
      // The slowest probe file (keys.tsx) takes 7.7 s per backend alone on a quiet machine.
      expect(wrong.join('\n')).toBe('');
    },
    compileLimit(8),
  );

  it.each(Object.keys(COMPILED))(
    '%s, compiled only, selects and says what is pinned',
    (name) => {
      const file = join(compiledOnly, name);
      const result = compiler.transform(file)!;
      const base = name.replace(/\.tsx$/, '');
      const documents: Record<string, string[]> = {};
      for (const component of declarationsOf(readFileSync(file, 'utf8')).filter((d) => d.component)) {
        documents[component.name] = result.operations
          .filter((o) => o.name.startsWith(`${base}_${component.name}Query`))
          .map((o) =>
            o.document
              .replace(/__typename/g, '')
              .replace(/\s+/g, ' ')
              .trim(),
          );
      }
      expect({ documents, said: result.diagnostics.map((d) => `${d.line}:${d.column} ${d.code}`) }).toEqual(
        COMPILED[name],
      );
    },
    compileLimit(3),
  );
});
