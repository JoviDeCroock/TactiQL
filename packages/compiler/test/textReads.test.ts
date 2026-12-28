// What an analysis or a link read of other files' text (`Compiler.textReads`, text-reads.ts),
// which a kept result must be dropped for when one of them changes. The recording is fail-safe
// only if nothing hands out a node of another file without it: every per-snapshot cache that
// `bind()` empties either replays what computing an entry read (`ReadingCache`) or says here why
// a hit reads nothing a frame would not record; a function an analysis makes for later is
// `Lazy` (made by `framed`, run under its maker's frame); and a full check, a scoped check and
// a transform of the todos example read nothing outside a frame.
import { cpSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit, MEASURES } from '../../../vitest.shared.ts';
import { countRequests } from '../bench/app.ts';
import { ModuleAnalysis } from '../src/analysis/module/module-analysis.ts';
import {
  BuildSession,
  Compiler,
  loadConfig,
  readIndex,
  resolveConfig,
  type BackendName,
  type BuildMode,
} from '../src/index.ts';
import {
  currentFrame,
  framed,
  OwedMap,
  OwedSet,
  oweFields,
  ReadingCache,
  readText,
  underMaker,
  within,
  type ReadFrame,
} from '../src/checker/text-reads.ts';
import { analysisFiles, chainOf } from './chain.ts';
import { withinMeasure } from './measures.ts';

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
  questionFrames: 'the records themselves',
  carriedInSnapshot:
    'records for `lastEdit`: what each link frame carried, which the frame recorded as `CARRIED` when it linked',
  outputUses: 'the records themselves',
  links: 'a link is a frame (`link`), which the frame asking enters',
  unattributed: 'the reads with no frame, emptied with the snapshot',
  programNames: "the program's file names, which only `update` reads, before any frame runs",
  onDiskLinks: "where the program's files are on disk: the file system, by file name",
  serverGraph:
    'its reads go to its own frame (`ServerGraph.frame`); whoever takes it owes every file (`WHOLE_PROJECT`)',
  planReads: 'file names from analyses, recorded as used analyses on every hit (`recordKeyPlan`)',
  testFiles: 'whether only tests import a file: from the import index, by file name',
  testModules: "whether a file is a test: the config's globs",
  closures: 'import closures: from the import index, by file name (the importers clause)',
  unresolved: 'imports that resolve nowhere: from the import index, by file name (the importers clause)',
  reverseImports: 'the importers of each module: from the import index, by file name',
  keyFields: 'from the schema and the config',
  keyFragments: 'from the schema and the config',
  tsconfigs: 'file names of tsconfigs',
  moduleNames: 'module names by file name (`names` and `baseNames` of the uses)',
  naming: 'module names by file name (`names` and `baseNames` of the uses)',
  baseNameKeys: 'module names by file name (`names` and `baseNames` of the uses)',
  strangerNames: 'module names by file name (`names` and `baseNames` of the uses)',
  packageDirs: 'whether a directory is a package: the file system',
  manifests:
    "which files TactiQL's own packages publish: package.json files, read again with each snapshot; a change of one is a change of the options (`manifestFiles`)",
  packageClones:
    'what installed packages set on elements: their JavaScript, which an install changes, and so the program',
  manifestsInSnapshot: "the package.json files nearest the program's files: the file system, by file name",
  filesInSnapshot: "the program's file names",
  wrapsRuntime: "whether the runtime's package is in the program: the program's file names",
  snapshotData:
    "plain data built from analyses and links (fieldReads' index, the modules by path why takes declarations to), no nodes; each analysis and link records its reads in its own frame",
  sourcesInSnapshot: "the program's source file names, by path",
};

/** Modules whose class fields belong to one frame: filled and read only under it. */
const OWN_FRAME: Readonly<Record<string, string>> = {
  ...Object.fromEntries(
    analysisFiles().map((file) => [
      file,
      "a ModuleAnalysis's own, which owes what it finds in them (OwedMap, oweFields): its ways in from outside are framed (analysis-frames.ts)",
    ]),
  ),
  ...Object.fromEntries(
    chainOf('link/operation/operation-link.ts').map((file) => [
      file,
      "an OperationLink's own: one link, under the link's frame",
    ]),
  ),
  'analysis/callbacks/key-call.ts': "one call's, made and dropped by the ModuleAnalysis that walks it, under its frame",
};

/**
 * Every other long-lived map or set of the compiler that is no ReadingCache, with why a frame
 * that takes an entry reads no text it does not record: the fields of shared objects (and of
 * the compiler outside `bind()`), and module-level maps.
 */
const SHARED: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'project/config.ts': {
    imported:
      'digests of the config modules Node imported, checked against disk before opening a compiler. No analysis frame reads them.',
  },
  'project/package-clones.ts': { scripts: 'the JavaScript of installed packages, read again when a file has changed' },
  'shared/own-packages.ts': Object.fromEntries(
    ['byDir', 'byFile'].map((name) => [
      name,
      "package.json files read from the file system, emptied with each snapshot (the compiler's `manifests`); a change of one is a change of the options",
    ]),
  ),
  'compiler/compiler-state.ts': {
    baseNamesOfChanged: 'file names',
    contributionReads: 'file names, and names searched for: what an entry of `queryFields` was made from',
    declaredAt: 'the snapshot of an edit, by file name',
    editedAt: 'the snapshot of an edit, by file name',
    importedAt: 'the snapshot of an edit, by file name',
    linkBindings: 'keyed by a linked operation, which its taker had from `link`, which enters the link',
    emptied: 'IR made from the key, which its taker had from an analysis it entered',
    standIns: 'IR made from the key, which its taker had from an analysis it entered',
    overlay: 'the texts an editor gave: what an update reads, not a frame',
    shadowed: 'file names: of files an update gives the checker again from disk, not a frame',
    generatedInMemory: 'file names: of generated files the checker has from memory, not a frame',
    miscased: 'file names',
    sharedReads:
      'keyed by a linked operation, which its taker had from `link`; made from `projectQueries` (WHOLE_PROJECT)',
    carried:
      'keyed by a linked operation, which its taker had from `link`; made from `projectQueries`, which the link owes as `CARRIED`',
    callerNames: 'names (the `names` dependency)',
    watchesImporters: 'file names (the `importers` dependency)',
    searchedMembers: 'member names (the `names` dependency)',
    staleQueries: 'file names',
    searchingKeys: 'a cycle guard',
    noted: 'keyed by a linked operation, which its taker had from `link`',
    notesOf: 'keyed by a linked operation, which its taker had from `link`',
  },
  'checker/property-names.ts': Object.fromEntries(
    ['own', 'deep'].map((name) => [name, 'names and types of the checker, by type id: no node']),
  ),
  'checker/facts.ts': Object.fromEntries(
    [
      'declaredSignatures',
      'propertyTypes',
      'assignables',
      'propertySymbols',
      'callSignatures',
      'signaturesIn',
      'constraints',
      'argumentsByType',
      'childrenByType',
      'objectNames',
      'carriedNames',
      'dataReaches',
      'hiddenInMembers',
      'heldIn',
      'typesElsewhere',
      'signaturesElsewhere',
      'symbolsElsewhere',
      'executorKinds',
      'arrays',
      'symbolTypes',
      'parameterTypes',
      'aliases',
      'definitions',
      'apis',
      'nonNullables',
    ]
      .map((name) => [
        name,
        'types, symbols and names of the checker: no node (a declaration is a handle, recorded where it resolves)',
      ])
      .concat([
        [
          'withUnknown',
          'type ids: `holdsUnknown` takes the entry of `held` first, which replays what working it out read',
        ],
        [
          'referencesByFile',
          'handles: `referencesInFile` records the file for every frame that asks, the first and each later one',
        ],
        [
          'directNames',
          "types, symbols and names of the checker; a copy's object literal is resolved for its spread (`copyOf`), a node of the file the type comes from, which is in the import closure of every module the type reaches (`depends.files`)",
        ],
      ]),
  ),
  'link/link.ts': {
    computing: 'a cycle guard',
    planning: 'a cycle guard',
    overflowing:
      "set while computing `complete`, whose entries replay what that read; read with the fragment's arguments",
  },
  'project/callers.ts': {
    files: 'source files: `textOf` and `filesContaining` record the file for the frame that asks',
    bridges: 'source files: `textOf` and `filesContaining` record the file for the frame that asks',
    byToken: 'file names by token: a file that starts naming one is the `names` dependency',
    resolutions: 'import resolutions: the `importers` dependency',
    canonical: 'paths',
    packageDependencies:
      'package names from the package.json files of installed packages: a change of what is installed changes the program and empties it',
    pathsOutside:
      'paths the files of installed packages name: a change of what is installed changes the program and empties it',
    nonlocalReferences: 'a flag of a source file its asker read, recorded where it took the file',
  },
  'analysis/owners/comparators.ts': {
    secondArgumentsOf: 'keyed by a source file, which its taker had: getting it is the read (`getSourceFile`)',
  },
  'project/namespace-names.ts': {
    wholeNames:
      'names in a source file its asker read: `modulesNamingVariable` takes the file, the `importers` dependency',
  },
  'link/shared-fields.ts': {
    ...Object.fromEntries(
      ['contributors', 'argumentsBy', 'counts', 'sorted', 'entries'].map((name) => [
        name,
        'what the queries of the project read, kept across edits: whoever asks owes the answer (`fieldsOn` in `sharedFields`, `readsOn`, `argumentsRead`, `readersOf` in `readsOf`) or every file (WHOLE_PROJECT in `projectQueries`)',
      ]),
    ),
    analysed: 'file names',
  },
  'analysis/field-writes.ts': {
    active: 'a recursion of summaries: taking one replays the frame that began it (`makers`)',
    provisional: 'a recursion of summaries: taking one replays the frame that began it (`makers`)',
    makers: 'the frames themselves',
  },
  'project/server.ts': {
    loads: "the server graph's, read under its own frame (WHOLE_PROJECT for whoever takes the graph)",
  },
  'project/server-run.ts': Object.fromEntries(
    ['params', 'run', 'seen', 'sites'].map((name) => [
      name,
      "one walk of the server graph's (`serverRun`), made and dropped under its frame",
    ]),
  ),
  'schema/schema.ts': { possible: 'the schema' },
  'analysis/optimistic-shapes.ts': {
    typesOf: 'type names, keyed by the shape of a literal: made and merged while its call is analyzed, in one frame',
  },
  'analysis/packages/unnamed-members.ts': {
    heldMembers:
      'which members a type of the checker holds, by the list of members one check looks for, and gone with it',
  },
  'compiler/new-notes.ts': { byModule: "a build session's: the text of the notes it handed out" },
  'reports/snapshot/tracker.ts': { sections: 'the snapshot of a build session: printed operations, no checker data' },
  'build.ts': Object.fromEntries(
    ['handed', 'dependents', 'operations', 'retryConfig', 'prepared', 'behind', 'taken', 'ahead'].map((name) => [
      name,
      "a build session's: results it handed out, names and times of files",
    ]),
  ),
  'build/known-files.ts': {
    seen: "a build session's: file times",
    accounted: "a build session's: digests of files (`account`, under its own frame)",
  },
  'build/kept-snapshot.ts': { changes: "a build session's: file names", reached: "a build session's: file names" },
  'build/text-modules.ts': Object.fromEntries(
    ['served', 'landed', 'getters', 'failing'].map((name) => [
      name,
      "a build session's: which modules it served and what their last compile said, asked before a compile and after it, in no frame",
    ]),
  ),
  'reports/why.ts': Object.fromEntries(
    ['placesOf', 'keyedOf', 'siteContexts'].map((name) => [
      name,
      'CLI questions after a check (`print --why`): nothing kept',
    ]),
  ),
  'reports/why-module.ts': {
    ...Object.fromEntries(
      ['schemaFieldNames', 'documents', 'files', 'structural'].map((name) => [
        name,
        'CLI questions after a check (`print --why`): nothing kept',
      ]),
    ),
    bounds: "an operation's list bounds by its id, parsed from its document and the schema: no source text",
  },
  'reports/scope.ts': Object.fromEntries(
    ['states', 'computedNames', 'executorFields'].map((name) => [
      name,
      'CLI questions after a check (`tactiql scope`): nothing kept',
    ]),
  ),
  'analysis/generic-values.ts': Object.fromEntries(
    ['callbacks', 'seen', 'transferRoles'].map((name) => [
      name,
      "one walk of a generic function's body (`checkBody`), made and dropped in that call",
    ]),
  ),
  'checker/text-reads.ts': {
    strays: 'the records',
    watched: 'the API modules watched',
    entries: "a ReadingCache's own entries, with what computing each read",
    waits: 'places in the list of entries being computed (`CyclicCache`), whose values are ReadingCaches',
  },
  'shared/node-keys.ts': { fileIds: 'ids of file names', fileIdOf: 'ids of file names' },
  'shared/file-identity.ts': {
    comparesWithoutCase: 'whether a directory finds a name in any case, asked of the file system, not of any text',
    real: "a directory's real path (ProgramLinks), asked of the file system, not of any text; made again with each program",
  },
  'link/link-functions.ts': { lackingBySchema: 'the schema' },
  'schema/type-text.ts': Object.fromEntries(
    ['optimistic', 'values'].map((name) => [
      name,
      'one generation of the schema module, from the schema: no source text',
    ]),
  ),
  'reports/fields.ts': { branchOf: 'a flag of a guard its asker holds' },
};

/** The fields `bind()` empties for a new snapshot of the program. */
function emptiedByBind(): Set<string> {
  const text = read('compiler/snapshots.ts');
  const start = text.indexOf('  protected bind(): void {');
  if (start < 0) throw new Error('compiler/snapshots.ts has no bind()');
  return new Set(
    [...text.slice(start, text.indexOf('\n  }\n', start)).matchAll(/this\.(\w+)(?:\.clear\(\)| = undefined;)/g)].map(
      (match) => match[1]!,
    ),
  );
}

describe('text reads', () => {
  it('every cache bind() empties replays what its entries read, or says why it reads none', () => {
    const emptied = emptiedByBind();
    const caches = new Set(
      [
        ...read('compiler/compiler-state.ts').matchAll(
          /^ {2}(?:private |protected |readonly )*(\w+) = new (?:Reading|Cyclic)Cache</gm,
        ),
      ].map((match) => match[1]!),
    );
    const unexplained = [...emptied].filter((name) => !caches.has(name) && !Object.hasOwn(PLAIN, name));
    expect(
      unexplained,
      'a new per-snapshot cache: a ReadingCache, or a row of PLAIN with why a hit reads no text',
    ).toEqual([]);
    expect(
      Object.keys(PLAIN).filter((name) => !emptied.has(name) || caches.has(name)),
      'rows of PLAIN bind() no longer empties as a plain cache',
    ).toEqual([]);
    expect(caches.size).toBeGreaterThan(10);
  });

  it('every other long-lived cache is a ReadingCache, belongs to one frame, or says why it reads no text', () => {
    const files = (readdirSync(src, { recursive: true }) as string[]).filter((file) => file.endsWith('.ts'));
    const emptied = emptiedByBind();
    const found: Record<string, string[]> = {};
    for (const file of files) {
      const source = read(file);
      const fields = OWN_FRAME[file]
        ? []
        : [
            ...source.matchAll(
              /^ {2}(?:(?:private|protected|public|readonly|static) )*(\w+)(?:: [^=\n]+)? = new (?:Map|WeakMap|Set|WeakSet)</gm,
            ),
          ].map((match) => match[1]!);
      const modules = [...source.matchAll(/^(?:const|let) (\w+) = new (?:Map|WeakMap|Set|WeakSet)</gm)].map(
        (match) => match[1]!,
      );
      const names = [...fields, ...modules].filter(
        (name) => file !== 'compiler/compiler-state.ts' || !emptied.has(name),
      );
      if (names.length) found[file] = names.sort();
    }
    const unexplained = Object.entries(found).flatMap(([file, names]) =>
      names.filter((name) => !SHARED[file]?.[name]).map((name) => `${file}: ${name}`),
    );
    expect(
      unexplained,
      'a new cache: a ReadingCache, or a row of SHARED with why a frame taking an entry reads no text it does not record',
    ).toEqual([]);
    const stale = Object.entries(SHARED).flatMap(([file, rows]) =>
      Object.keys(rows)
        .filter((name) => !found[file]?.includes(name))
        .map((name) => `${file}: ${name}`),
    );
    expect(stale, 'rows of SHARED for caches that are gone or ReadingCaches now').toEqual([]);
    for (const file of Object.keys(OWN_FRAME)) expect(files, 'a module of OWN_FRAME that is gone').toContain(file);
  });

  it('a cache entry is owed by the frame that computed it, as by each that finds it later', () => {
    const frame = (id: string): ReadFrame => ({ id, file: id, texts: new Set(), entered: new Set() });
    const cache = new ReadingCache<string, string>();
    const [a, b, c] = [frame('a'), frame('b'), frame('c')];
    const compute = () => {
      readText('F');
      within(c, () => readText('G'));
      return 'from F and G';
    };
    expect(within(a, () => cache.get('key', compute))).toBe('from F and G');
    expect(within(b, () => cache.get('key', () => 'computed again'))).toBe('from F and G');
    for (const asker of [a, b])
      expect([asker.id, [...asker.texts], [...asker.entered]]).toEqual([asker.id, ['F'], ['c']]);
    expect([...c.texts]).toEqual(['G']);
  });

  it('a cache computation that throws keeps nothing, and the frame asking owes what it read', () => {
    const frame = (id: string): ReadFrame => ({ id, file: id, texts: new Set(), entered: new Set() });
    const cache = new ReadingCache<string, string>();
    const [d, e] = [frame('d'), frame('e')];
    expect(() =>
      within(d, () =>
        cache.get(
          'key',
          () => {
            readText('H');
            throw new Error('based on H');
          },
          { value: 'pending' },
        ),
      ),
    ).toThrow('based on H');
    expect([...d.texts]).toEqual(['H']);
    expect(within(e, () => cache.get('key', () => 'computed again', { value: 'pending' }))).toBe('computed again');
  });

  describe('what the frames of one analysis find of one another', () => {
    const frame = (id: string, file: string, analysis = true): ReadFrame => ({
      id,
      file,
      analysis,
      texts: new Set(),
      entered: new Set(),
    });
    const owes = ({ texts, entered }: ReadFrame) => [...texts, ...entered].sort();
    /** The state of the analysis of `m`: a memo, what some pass came upon, a list, and a flag. */
    const state = () => {
      const fields = {
        memo: new OwedMap<string, unknown>(),
        rejected: new OwedSet<string>(),
        list: [] as string[],
        flag: false,
        index: undefined as string[] | undefined,
        checker: {},
      };
      oweFields(fields, 'm', new Set(['checker']), new Set(['memo']));
      return fields;
    };

    it('who finds an entry owes the frame that made it; from outside the analysis, all of the analysis', () => {
      const fields = state();
      const [a, b] = [frame('summary@m', 'm'), frame('writes@m', 'm')];
      const [link, other] = [frame('link:m', 'm', false), frame('n', 'n')];
      within(a, () => (fields.memo.set('key', 'text'), fields.rejected.add('fn'), (fields.index = ['x'])));
      for (const asker of [b, link, other])
        within(asker, () => [fields.memo.get('key'), fields.rejected.has('fn'), fields.index]);
      expect(owes(a)).toEqual([]);
      expect(owes(b)).toEqual(['summary@m']);
      expect([owes(link), owes(other)]).toEqual([['m'], ['m']]);
    });

    it('a frame that took something it can change is one that may have changed it', () => {
      const fields = state();
      const [a, b, c, d] = ['a@m', 'b@m', 'c@m', 'd@m'].map((id) => frame(id, 'm')) as [
        ReadFrame,
        ReadFrame,
        ReadFrame,
        ReadFrame,
      ];
      within(a, () => (fields.memo.set('array', []), fields.memo.set('text', '')));
      within(b, () => [fields.memo.get('array'), fields.list]);
      within(c, () => fields.memo.get('text'));
      within(d, () => [fields.memo.get('array'), fields.memo.get('text'), fields.list]);
      expect(owes(d).filter((id) => id !== 'm')).toEqual(['a@m', 'b@m']);
    });

    it('who finds nothing owes the whole analysis, but where it works out what it misses', () => {
      const fields = state();
      const found = (asker: ReadFrame, run: () => unknown) => {
        within(asker, run);
        return owes(asker);
      };
      const inside = () => frame('summary@m', 'm');
      expect(found(inside(), () => fields.memo.get('key'))).toEqual([]);
      expect(found(inside(), () => fields.index)).toEqual([]);
      expect(found(inside(), () => fields.checker)).toEqual([]);
      expect(found(inside(), () => fields.rejected.has('fn'))).toEqual(['m']);
      expect(found(inside(), () => fields.rejected.size)).toEqual(['m']);
      expect(found(inside(), () => [...fields.rejected])).toEqual(['m']);
      expect(found(inside(), () => fields.flag)).toEqual(['m']);
      // (Of the entries there are, that there is no other too.)
      within(frame('writes@m', 'm'), () => fields.rejected.add('fn'));
      expect(found(inside(), () => [...fields.rejected])).toEqual(['m', 'writes@m']);
      for (const run of [() => fields.memo.get('key'), () => [...fields.memo], () => fields.index])
        expect(found(frame('link:m', 'm', false), run)).toEqual(['m']);
    });

    it('a function handed out to be run later owes its maker each time, also when it kept its answer', () => {
      const maker = frame('handedOn@m', 'm');
      let kept: string | undefined;
      const { later, told } = within(maker, () => {
        const here = underMaker();
        return {
          later: framed(() => (kept ??= (readText('F'), 'read once'))),
          told: (name: string) => here(() => (readText(name), name)),
        };
      });
      const [first, second] = [frame('n', 'n'), frame('o', 'o')];
      for (const asker of [first, second]) expect(within(asker, later)).toBe('read once');
      expect([owes(first), owes(second)]).toEqual([['handedOn@m'], ['handedOn@m']]);
      within(second, () => told('G'));
      expect([owes(maker), owes(second)]).toEqual([['F', 'G'], ['handedOn@m']]);
    });

    it('an entry made with a record of its own is owed as that record says', () => {
      const fields = state();
      const [a, b] = [frame('a@m', 'm'), frame('b@m', 'm')];
      within(a, () => {
        readText('before');
        expect(
          fields.memo.make('key', null, () => {
            readText('F');
            expect(fields.memo.get('key'), 'asked for again while it is worked out').toBe(null);
            return 'made';
          }),
        ).toBe('made');
      });
      expect(within(b, () => fields.memo.make('key', null, () => 'made again'))).toBe('made');
      expect([owes(a), owes(b)]).toEqual([['F', 'before'], ['F']]);
    });
  });

  it("every function in an analysis's results is Lazy: made by framed, run under its maker's frame", () => {
    // A field typed as a function of no arguments in the types other modules take from an analysis.
    const files = ['ir.ts', 'analysis/analysis-types.ts', 'analysis/analysis-results.ts', 'analysis/optimistic.ts'];
    const bare = files.flatMap((file) =>
      [
        ...read(file).matchAll(
          /^\s+(?:readonly )?(\w+)\??: (?:\(\) => [^;]+|ReadonlyMap<string, \(\) => [^;]+>|readonly \(\(\) => [^;]+\)\[\]);/gm,
        ),
      ].map((match) => `${file}: ${match[1]}`),
    );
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
  cpSync(example, root, { recursive: true, filter: (path) => !/^(node_modules|\.)/.test(relative(example, path)) });
  symlinkSync(join(example, 'node_modules'), join(root, 'node_modules'));
  return root;
}

describe.each<BackendName>(['typescript', 'tsrs'])('text reads of the todos example on %s', (backend) => {
  it(
    'records the components another one reads through, and nothing outside a frame',
    async () => {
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
        for (const [module, reads] of analyses)
          expect(reads.texts.has(module), `${module} records its own text`).toBe(false);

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
    },
    compileLimit(6),
  );

  it.each<[string, BuildMode]>([
    ['dev', { serve: true, production: false }],
    ['watch', { serve: false, production: false }],
    ['build', { serve: false, production: true }],
  ])(
    'reads nothing outside a frame when a build session starts in %s mode, and when it serves every module',
    async (_, mode) => {
      const root = copy();
      const session = new BuildSession({ config: { root, backend, ...settings } });
      try {
        await session.start(root, mode);
        const compiler = session.compiler!;
        expect([...compiler.textReads().unattributed.keys()], 'read with no frame by the start').toEqual([]);
        if (mode.serve)
          for (const module of compiler.sourceFiles()) session.transform(module, readFileSync(module, 'utf8'));
        else compiler.check();
        expect([...compiler.textReads().unattributed.keys()], 'read with no frame after it').toEqual([]);
      } finally {
        session.close();
      }
    },
    compileLimit(6),
  );
});

describe.each<BackendName>(['typescript', 'tsrs'])('text reads of print --fields asked first, on %s', (backend) => {
  it(
    'reads nothing outside a frame when the caller index finds the importers for it',
    async () => {
      // The countries example hands data to structural types: why looks for their callers before any check ran.
      const compiler = await Compiler.create({
        ...(await loadConfig(join(import.meta.dirname, '..', '..', '..', 'examples', 'countries'))),
        backend,
      });
      try {
        readIndex(compiler);
        expect([...compiler.textReads().unattributed.keys()], 'read with no frame').toEqual([]);
      } finally {
        compiler.close();
      }
    },
    compileLimit(3),
  );
});

describe('text reads of the watchdog', () => {
  it(
    'takes where the running analysis last asked the checker without entering it, under any frame',
    async () => {
      // The watchdog asks the innermost analysis running under whatever frame is on top, often another module's. Framed,
      // that made the frame enter the running analysis: 1452 such entries on the soundness fixture, through which an edit
      // of one module fell nearly every frame. Each call here that adds to the entries of the frame on top is one.
      const compiler = await Compiler.create(
        resolveConfig({
          root: join(import.meta.dirname, 'fixtures', 'soundness'),
          schema: 'schema.graphql',
          backend: 'typescript',
        }),
      );
      const counted = countRequests(compiler);
      const prototype = ModuleAnalysis.prototype;
      const askedAt = prototype.askedAt;
      let asked = 0;
      let entering = 0;
      prototype.askedAt = function (this: ModuleAnalysis) {
        const top = currentFrame();
        const before = top?.entered.size ?? 0;
        try {
          return askedAt.call(this);
        } finally {
          asked++;
          if (top && top.entered.size > before) entering++;
        }
      };
      try {
        compiler.check();
      } finally {
        prototype.askedAt = askedAt;
        compiler.close();
      }
      withinMeasure('textReadsSoundness', counted);
      // None asked is a watchdog that no longer runs, not a clean record.
      expect(asked).toBeGreaterThan(0);
      expect(entering).toBe(0);
    },
    compileLimit(MEASURES.textReadsSoundness.cpu),
  );
});
