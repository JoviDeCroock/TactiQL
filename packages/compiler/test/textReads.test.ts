// What an analysis or a link read of other files' text (`Compiler.textReads`, text-reads.ts),
// which a kept result must be dropped for when one of them changes. The recording is fail-safe
// only if nothing hands out a node of another file without it: every per-snapshot cache that
// `bind()` empties either replays what computing an entry read (`ReadingCache`) or says here why
// a hit reads nothing a frame would not record; a function an analysis makes for later is
// `Lazy` (made by `framed`, run under its maker's frame); and a full check, a scoped check and
// a transform of the todos example read nothing outside a frame.
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, loadConfig, readIndex, resolveConfig, type BackendName } from '../src/index.ts';

const src = join(import.meta.dirname, '../src');
const read = (file: string) => readFileSync(join(src, file), 'utf8');

/**
 * The fields `bind()` empties that are no `ReadingCache`, and why a hit reads no text the frame
 * asking would not record anyway.
 */
const PLAIN: Readonly<Record<string, string>> = {
  analyses: 'each analysis is a frame: `analyze` runs it (`run`), which enters it',
  analysisUses: 'the records themselves',
  linkUses: 'the records themselves',
  diagnosticUses: 'the records themselves',
  links: 'a link is a frame (`link`), which the frame asking enters',
  unattributed: 'the reads with no frame, emptied with the snapshot',
  serverGraph: 'its reads go to its own frame (`ServerGraph.frame`); whoever takes it owes every file (`WHOLE_PROJECT`)',
  planReads: 'file names from analyses, recorded as used analyses on every hit (`recordKeyPlan`)',
  testFiles: 'whether only tests import a file: from the import index, by file name',
  testModules: "whether a file is a test: the config's globs",
  closures: 'import closures: from the import index, by file name (the importers clause)',
  reverseImports: 'the importers of each module: from the import index, by file name',
  keyFields: 'from the schema and the config',
  keyFragments: 'from the schema and the config',
  tsconfigs: 'file names of tsconfigs',
  moduleNames: 'module names by file name (`names` and `baseNames` of the uses)',
  naming: 'module names by file name (`names` and `baseNames` of the uses)',
  baseNameKeys: 'module names by file name (`names` and `baseNames` of the uses)',
  strangerNames: 'module names by file name (`names` and `baseNames` of the uses)',
  packageDirs: 'whether a directory is a package: the file system',
  manifests: "which files TactiQL's own packages publish: package.json files, read again with each snapshot; a change of one is a change of the options (`manifestFiles`)",
  manifestsInSnapshot: "the package.json files nearest the program's files: the file system, by file name",
  filesInSnapshot: "the program's file names",
  snapshotData: "plain data built from analyses and links (fieldReads' index, the modules by path why takes declarations to), no nodes; each analysis and link records its reads in its own frame",
  sourcesInSnapshot: "the program's source file names, by path",
};

describe('text reads', () => {
  it('every cache bind() empties replays what its entries read, or says why it reads none', () => {
    const text = read('compiler.ts');
    const start = text.indexOf('  private bind(): void {');
    const body = text.slice(start, text.indexOf('\n  }\n', start));
    const emptied = new Set([...body.matchAll(/this\.(\w+)(?:\.clear\(\)| = undefined;)/g)].map((match) => match[1]!));
    const caches = new Set([...text.matchAll(/^ {2}(?:private |readonly )*(\w+) = new ReadingCache</gm)].map((match) => match[1]!));
    const unexplained = [...emptied].filter((name) => !caches.has(name) && !Object.hasOwn(PLAIN, name));
    expect(unexplained, 'a new per-snapshot cache: a ReadingCache, or a row of PLAIN with why a hit reads no text').toEqual([]);
    expect(Object.keys(PLAIN).filter((name) => !emptied.has(name) || caches.has(name)), 'rows of PLAIN bind() no longer empties as a plain cache').toEqual([]);
    expect(caches.size).toBeGreaterThan(10);
  });

  it("every function in an analysis's results is Lazy: made by framed, run under its maker's frame", () => {
    // A field typed as a function of no arguments in the types other modules take from an analysis.
    const files = ['ir.ts', 'analysis-types.ts', 'analysis-results.ts', 'optimistic.ts'];
    const bare = files.flatMap((file) =>
      [...read(file).matchAll(/^\s+(?:readonly )?(\w+)\??: (?:\(\) => [^;]+|ReadonlyMap<string, \(\) => [^;]+>|readonly \(\(\) => [^;]+\)\[\]);/gm)].map((match) => `${file}: ${match[1]}`));
    expect(bare, 'type it Lazy<T> and make it with framed (or lazyValue)').toEqual([]);
    expect(read('ir.ts')).toMatch(/sources: Lazy</);
  });
});

const example = realpathSync(join(import.meta.dirname, '../../../examples/todos'));
const settings = { schema: 'schema.graphql', output: 'src/graphql.ts', persisted: true } as const;
const projects: string[] = [];
afterAll(() => {
  for (const root of projects) rmSync(root, { recursive: true, force: true });
});

function copy(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-text-reads-')));
  projects.push(root);
  cpSync(example, root, { recursive: true, filter: (path) => !relative(example, path).startsWith('node_modules') });
  symlinkSync(join(example, 'node_modules'), join(root, 'node_modules'));
  return root;
}

describe.each<BackendName>(['typescript', 'tsrs'])('text reads of the todos example on %s', (backend) => {
  it('records the components another one reads through, and nothing outside a frame', async () => {
    const root = copy();
    const file = (name: string) => join(root, 'src', name);
    const compiler = await Compiler.create(resolveConfig({ root, backend, ...settings }));
    try {
      compiler.check();
      const { analyses, unattributed } = compiler.textReads();
      expect([...unattributed.keys()], 'read with no frame after a full check').toEqual([]);
      // TodoList reads the body of the component it renders a list of; AllTodos the declaration it reaches it by.
      const owes = (module: string) => {
        const reads = analyses.get(file(module));
        return new Set([...(reads?.texts ?? []), ...(reads?.entered ?? [])]);
      };
      expect(owes('TodoList.tsx')).toContain(file('TodoItem.tsx'));
      expect(owes('AllTodos.tsx')).toContain(file('TodoItem.tsx'));
      for (const [module, reads] of analyses) expect(reads.texts.has(module), `${module} records its own text`).toBe(false);

      const item = readFileSync(file('TodoItem.tsx'), 'utf8');
      compiler.update({ overlay: { [file('TodoItem.tsx')]: item + '\n' } });
      compiler.check([file('TodoItem.tsx')]);
      expect([...compiler.textReads().unattributed.keys()], 'read with no frame after a scoped check').toEqual([]);

      compiler.update({ overlay: { [file('TodoItem.tsx')]: item } });
      for (const module of ['TodoList.tsx', 'TodoItem.tsx', 'AllTodos.tsx']) compiler.transform(file(module));
      expect([...compiler.textReads().unattributed.keys()], 'read with no frame by transforms').toEqual([]);
    } finally {
      compiler.close();
    }
  }, compileLimit(6));
});

describe.each<BackendName>(['typescript', 'tsrs'])('text reads of print --fields asked first, on %s', (backend) => {
  it('reads nothing outside a frame when the caller index finds the importers for it', async () => {
    // The countries example hands data to structural types: why looks for their callers before any check ran.
    const compiler = await Compiler.create({ ...(await loadConfig(join(import.meta.dirname, '..', '..', '..', 'examples', 'countries'))), backend });
    try {
      readIndex(compiler);
      expect([...compiler.textReads().unattributed.keys()], 'read with no frame').toEqual([]);
    } finally {
      compiler.close();
    }
  }, compileLimit(3));
});
