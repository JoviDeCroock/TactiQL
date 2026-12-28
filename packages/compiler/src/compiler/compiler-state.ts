/**
 * What a compiler keeps between checks and edits: the checker's snapshot, the modules' analyses and links, and the
 * indexes made of them, each with what empties it.
 */
import { type KeptFunctionsFound } from './kept-functions.ts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import '../analysis/analysis-frames.ts';
import { MANIFESTS } from '../shared/own-packages.ts';
import { type KeyFragment } from '../shared/print.ts';
import { ProgramLinks, type ProgramNames } from '../shared/file-identity.ts';
import { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import { type AnalysisHost, type FnNode, type WritesOfType } from '../analysis/analysis-types.ts';
import { type Binders, type Consumer, type Member, type Passed } from '../analysis/analysis-results.ts';
import { CallerIndex } from '../project/callers.ts';
import { type ClonedNames } from '../project/package-clones.ts';
import { checkerProcessOf, transportOf, type Ast, type Backend, type CheckerProcess, type Sync } from '../checker/backend.ts';
import { guardTransport, type RequestWatch } from '../checker/checker-failure.ts';
import { limitsOf, startWatchdog, type Watchdog } from '../checker/checker-watchdog.ts';
import { type ResolvedConfig } from '../project/config.ts';
import { type Diagnostic } from '../diagnostics/diagnostics.ts';
import { TypeFacts } from '../checker/facts.ts';
import { FieldWriteCycles } from '../analysis/field-writes.ts';
import { SharedFields } from '../link/shared-fields.ts';
import { type FragmentIR, type OperationIR } from '../ir.ts';
import { Linker, type LinkResult } from '../link/link.ts';
import { SchemaModel } from '../schema/schema.ts';
import { ServerGraph } from '../project/server.ts';
import { assertWatched, CyclicCache, ReadingCache, unattributedReads, type ReadFrame } from '../checker/text-reads.ts';
import { type FormPackages, type LinkedOperation, type EditEffect, type Uses, type CheckResult, type CompilerOptions, type ListRead, type Carried, type OutputReads } from './compiler-types.ts';

export abstract class CompilerState {
  readonly config: ResolvedConfig;
  readonly backend: Backend;
  schema: SchemaModel;
  checker!: Sync.Checker;
  facts!: TypeFacts;
  generatedPath!: string;

  protected readonly api: Sync.API;
  protected snapshot: Sync.Snapshot;
  protected program!: Sync.Program;
  protected filesInSnapshot: readonly string[] | undefined;
  /** The program's files, and by the letters of their names in lower case: for `knownName`. */
  protected programNames: ProgramNames | undefined;
  /** Where the project's files are on disk, through folders linked into it: for `linkDiagnostics`. */
  protected onDiskLinks: ProgramLinks | undefined;
  /**
   * Each module's own diagnostics (`ownDiagnostics`) in this snapshot, by its file and how documents are stripped: computed
   * once, under the module's output frame; a hit enters that frame, as computing them did.
   */
  protected ownInSnapshot = new ReadingCache<string, readonly Diagnostic[]>();
  /**
   * What `check` answered in this snapshot, by the files it was given (none: the whole project): asked again, a lookup
   * that owes what the answer owed (each module's output and links).
   */
  protected checksInSnapshot = new ReadingCache<string, CheckResult>();
  /** Plain data a question across the project builds once per snapshot from analyses and links, by name (`perSnapshot`). */
  protected snapshotData = new Map<string, unknown>();
  /**
   * What a question asked from outside any frame reads (an editor's, the CLI's: `why`, `print --fields`), until the
   * program changes. Nothing it computes outlives the snapshot, so it owes no other frame; one asked under a frame (a
   * module's output) records in that frame instead.
   */
  protected readonly questions: ReadFrame = { id: '', file: '', texts: new Set(), entered: new Set(), barrier: true };
  protected sourcesInSnapshot: readonly string[] | undefined;
  /** Module names by base name (see `moduleNameFor`), of the program. */
  protected moduleNames: Map<string, Map<string, string>> | undefined;
  /**
   * The modules that name each other (`namingFiles`), of the program, listed once: by base name
   * (`baseNameKey`), and by their path in lower case. A name is asked for every module of the
   * project, often more than once per compile: each answer is a lookup here, not a pass over
   * the program's files.
   */
  protected naming: { byKey: Map<string, string[]>; spelled: Map<string, string> } | undefined;
  /** The base name of each file asked (`baseNameKey`), of the program. */
  protected readonly baseNameKeys = new Map<string, string>();
  /** See `changedBaseNames`. */
  protected readonly baseNamesOfChanged = new WeakMap<ReadonlySet<string>, ReadonlySet<string>>();
  /** Names of files that are not among the modules naming each other (see `moduleNameFor`), of the program. */
  protected readonly strangerNames = new Map<string, string>();
  /** Directories asked whether they hold a package.json (see `isPackage`), of the program. */
  protected readonly packageDirs = new Map<string, boolean>();
  /** The package.json files asked which files TactiQL's own packages publish (see `PackageManifests`), of the program. */
  protected readonly manifests = MANIFESTS;
  /** The package.json files nearest the program's files outside node_modules (see `manifestFiles`), of the program. */
  protected manifestsInSnapshot: readonly string[] | undefined;
  /** The packages a module may import a react-hook-form form from (see `formPackages`), of the program. */
  protected formMakers = new ReadingCache<'', FormPackages>();
  /** What the packages of the program set on elements they are given (see `clonedByPackages`), by the declarations asked of. */
  protected readonly packageClones = new Map<string, ClonedNames>();
  protected languageService!: Sync.LanguageService;
  protected analyses = new Map<string, ModuleAnalysis | null>();
  /** How many `analyze` calls are running, one inside another (see `analyze`). */
  protected analyzing = 0;
  /** The analyses running, innermost last: where the watchdog says a slow request was asked. */
  protected running: ModuleAnalysis[] = [];
  /** Watches each request to the checker and ends the checker when it hangs (checker-watchdog.ts); none under TACTIQL_CHECKER_TIMEOUT=0. */
  protected watchdog: Watchdog | undefined;
  /** The checker's process (see `checkerProcess`). */
  protected readonly checkerChild: CheckerProcess | undefined;
  /** The process id of the type checker this compiler runs on, where its transport says it (a child process). */
  readonly checkerPid: number | undefined;
  protected readonly writeCycles = new FieldWriteCycles();
  protected links = new Map<OperationIR, LinkedOperation>();
  /** Fragment argument values of each linked operation, for development builds (see `verify.ts`). */
  protected linkBindings = new WeakMap<LinkedOperation, Pick<LinkResult, 'bindings' | 'specialized'>>();
  protected linker!: Linker;
  /**
   * Links the operations whose root is not a test: a fragment of a test module selects nothing
   * there, so a read in a test never adds to what the app fetches (see `testReads`).
   */
  protected appLinker!: Linker;
  /** A fragment of a test module as the app's operations see it: the same, selecting nothing. */
  protected readonly emptied = new WeakMap<FragmentIR, FragmentIR>();
  /** The fragments `emptied` made, to the ones they stand in for. */
  protected readonly standIns = new WeakMap<FragmentIR, FragmentIR>();
  protected overlay = new Map<string, string>();
  /**
   * Files that were overlaid and are no longer: the snapshot keeps the text it was given last, even
   * after the file is deleted (a file created again there would have it), so what is on disk is
   * given to it again at each change.
   */
  protected readonly shadowed = new Set<string>();
  /** Without writes: the generated files the checker gets from memory, which no change on disk replaces. */
  protected readonly generatedInMemory = new Set<string>();
  /** Whether the compiler writes the generated files (see `CompilerOptions.writes`). */
  readonly writes: boolean;
  protected binders = new ReadingCache<string, Binders>();
  /** `returnedUse`, by function; null for none, and while it is being found (a function returning what it returns). */
  protected returnedUses = new ReadingCache<string, Ast.Node | undefined>();
  /** Per snapshot: the modules each module's key plan reads (see `recordKeyPlan`), walked once. */
  protected planReads = new Map<string, readonly string[]>();
  /** Per snapshot: whether a file is a test by the config's globs (see `isTest`). */
  protected testModules = new Map<string, boolean>();
  /**
   * The work the dependency recording does, for the scaling tests to count rather than time:
   * walks of a module's key plan (once per module per snapshot), and matches of a file
   * against the `tests` globs (once per file per snapshot).
   */
  readonly recordingWork = { planWalks: 0, testMatches: 0 };
  /** `functionsNaming` by declaration. */
  protected namingFunctions = new ReadingCache<string, readonly FnNode[]>();
  /** `functionsKept`, by where the search starts. */
  protected readonly keptFunctions = new CyclicCache<string, KeptFunctionsFound>(() => ({
    fns: [], made: [],
    cast: false,
    names: [],
    open: true,
    searched: new Set(),
    asked: new Set(),
  }));
  protected callSites = new ReadingCache<string, readonly (Ast.CallExpression | Ast.NewExpression | Ast.JsxSelfClosingElement | Ast.JsxOpeningElement)[]>();
  /** The references to a function, by its declaration (see `usagesOf`). */
  protected usages = new ReadingCache<string, readonly Sync.SignatureUsage[]>();
  /** Kept across snapshots: unchanged files are not tokenized again. */
  protected readonly callers = new CallerIndex();
  protected indexFresh = false;
  protected consumers = new ReadingCache<string, readonly Consumer[]>();
  /** The modules providing each data context, by its declaration (see `contextProvidersOf`). */
  protected providers = new ReadingCache<string, readonly string[]>();
  protected contextFunctions = new ReadingCache<string, Passed>();
  protected listWriters = new ReadingCache<string, Ast.Node | undefined>();
  protected mapUses = new ReadingCache<string, { node: Ast.Node; changed: boolean } | 'unseen' | undefined>();
  /** Per snapshot: the members the project writes under each name (see `membersNamed`). */
  protected memberIndex = new ReadingCache<string, readonly Member[]>();
  /** Per snapshot: the implementations of a member a receiver's type admits, by member and type (see `memberImplementations`). */
  protected readonly implementationCache = new CyclicCache<string, Passed | undefined>(() => ({ fns: [], params: [] }));
  readonly implementationsByType: AnalysisHost['implementationsByType'] = { get: (key, _name, compute) => this.implementationCache.get(key, compute) };
  /** What the project writes onto instances of a type under a member name (see `writtenMembers`). */
  protected readonly writesCache = new ReadingCache<string, WritesOfType>();
  readonly writesByType: AnalysisHost['writesByType'] = { get: (key, compute) => this.writesCache.get(key, compute) };
  /** Per snapshot: whether only test files import a file, directly or not (see `testOnly`). */
  protected testFiles = new Map<string, boolean>();
  protected exportTables = new ReadingCache<string, readonly { name: string; declaration: Ast.Node; module?: string }[]>();
  /** Server and client modules (`serverComponents`), per snapshot. */
  protected serverGraph: ServerGraph | undefined;
  /** Per snapshot: what each module's analysis used of other modules, by its file (see `hostFor`). */
  protected analysisUses = new Map<string, Uses>();
  /** The snapshot (`generation`) of the last change that was more than edits of files of the program (see `readsNothingOf`). */
  protected everythingAt = 0;
  /** By file, the snapshot of the last edit of it an update took. */
  protected readonly editedAt = new Map<string, number>();
  /** The snapshot of the last edit of each file that changed what it declares, or left it with a syntax error. */
  protected readonly declaredAt = new Map<string, number>();
  /** The snapshot of the last edit of each file that changed what it imports. */
  protected readonly importedAt = new Map<string, number>();
  /** Whether someone keeps what modules read across updates (`outputReads`): then each update records its edit. */
  protected readsKept = false;
  /** Per snapshot: what the questions other modules ask each module read (`AnalysisHost.frameOfQuestion`), by question and module. */
  protected questionFrames = new Map<string, ReadFrame>();
  /** Per snapshot: what linking each module's operations used of other modules, by its file. */
  protected linkUses = new Map<string, Uses>();
  /** Per snapshot: what each module's output read of other files (`outputFrame`): its compiled code and its own diagnostics, which every check and transform computes again. */
  protected outputUses = new Map<string, Uses>();
  /** The files each module's imports have named in other case (see `miscasedImports`); kept across snapshots. */
  protected miscased = new Map<string, string[]>();
  /** The module whose operation is being linked: what the linker uses is recorded for it. */
  protected linking: string | undefined;
  /** Links under way (`link`), for a check cancelled inside one (`checkpoint`). */
  protected linkDepth = 0;
  /** What a check that runs asks before each module it analyses (`CheckOptions.cancelled`). */
  protected cancelled: (() => boolean) | undefined;
  /** Files whose text the checker handed out with no analysis or link running, and how often (see text-reads.ts). */
  protected readonly unattributed: Map<string, number>;
  /** Per snapshot: the tsconfig and the files that make it what it is (see `tsconfigFiles`). */
  protected tsconfigs: string[] | undefined;
  /** The `ServerGraph.signatures` of the last graph used before the last change. */
  protected serverSignatures: Map<string, string> | undefined;
  /** Per snapshot: the project files each file reaches through imports (see `dependencyOf`). */
  protected closures = new Map<string, ReadonlySet<string>>();
  /** What `unresolvedImports` found, by file: kept as long as the import closures are. */
  protected unresolved = new Map<string, readonly { specifier: string; candidates: readonly string[] }[]>();
  /** Per snapshot: the modules that import each file, directly or not (see `importersOf`). */
  protected reverseImports: Map<string, Set<string>> | undefined;

  protected wrapsRuntime: boolean | undefined;

  /**
   * How many times what the compiler derived from the checker was dropped (`bind`: a change of the program, a check
   * cancelled or an analysis that failed): work done in steps over several turns (`checkSteps`) is only right while
   * this stays the same.
   */
  generation = 0;

  protected readonly queryFields = new SharedFields((file) => this.contributionStands(file));
  /** What each module's part of `queryFields` was made from, once an update has let its analysis go. */
  protected readonly contributionReads = new Map<string, OutputReads>();
  protected readonly sharedReads = new WeakMap<LinkedOperation, ReadonlyMap<string, readonly string[]>>();
  protected projectWideLookup = false;
  /** A change can introduce the first caller under any name (including a re-export) that a module searched for. */
  protected readonly callerNames = new Map<string, Set<string>>();
  protected readonly watchesImporters = new Set<string>();
  protected readonly searchedMembers = new Set<string>();

  /** While a mutation is linked with urql's document cache: what its result carries for other queries, by type (see `linkCarrying`). */
  protected carrying: ReadonlyMap<string, readonly string[]> | undefined;
  /** A mutation linked so: the first document and what it carried, to tell whether a change of another module changes it. */
  protected readonly carried = new WeakMap<LinkedOperation, Carried>();
  protected lastCarried: Carried | undefined;
  /** Per snapshot: what each link frame's mutations carried for other queries (`linkCarrying`), by the frame's id. */
  protected carriedInSnapshot = new Map<string, Carried[]>();

  /**
   * The project's queries, linked, by module: kept between changes as the index of the fields
   * queries read is (`queryFields`), whose bookkeeping says which modules a change can change
   * the selections of (see `invalidateFieldContributions`). A module is linked again when it is
   * one of those, or its queries spread a fragment of one; the others keep theirs, so a change
   * does not analyze every module the project has to know what a mutation carries.
   */
  protected queriesByFile: Map<string, LinkedOperation[]> | undefined;
  protected readonly staleQueries = new Set<string>();

  /** Where the project's queries and fragments select a field, by its name (see `insertDiagnostics`). */
  protected listReads = new ReadingCache<string, readonly ListRead[]>();

  protected keyFields = new Map<string, readonly string[]>();

  protected keyFragments = new Map<string, readonly KeyFragment[]>();

  protected edit: EditEffect | undefined;
  /** The files the last update changed only after their last token (see `afterLastToken`). */
  protected inertInUpdate: ReadonlySet<string> = new Set();
  /** The files whose code the last update left as it was (see `changedNoCode`). */
  protected noCodeInUpdate: ReadonlySet<string> = new Set();

  /** What `lastEdit` still owes of the last edit: the frames that fall by what modules read on a type. */
  protected editRest: (() => void) | undefined;

  /** How many times the edit record failed (a checker request it made threw): each made every frame fall. @internal */
  editRecordFailures = 0;

  /** Whether a directory holds a package.json (whose `src` a module name skips), asked once per program. */
  protected readonly isPackage = (dir: string): boolean => {
    let found = this.packageDirs.get(dir);
    if (found === undefined) this.packageDirs.set(dir, found = existsSync(join(dir, 'package.json')));
    return found;
  };
  /** The `keysPassed` searches under way, by function and parameter. */
  protected readonly searchingKeys = new Set<string>();

  /** Per snapshot: whether a fragment's function can take the keys a site passes (see `takesKeys`). */
  protected canTake = new ReadingCache<FragmentIR, boolean>();

  /** The operation each linked query was linked from, for its notes. */
  protected noted = new WeakMap<LinkedOperation, OperationIR>();
  protected notesOf = new WeakMap<LinkedOperation, Diagnostic[]>();
  /** The config's `refetch` entries must fit the schema (in `CompilerStart`). */
  protected abstract checkRefetch(): void;
  /** The generated module imports the runtime's functions and option types from the configured `runtime` (in `CompilerStart`). */
  protected abstract checkRuntime(): void;
  /** Writes the generated schema module; returns whether its contents changed (in `CompilerStart`). */
  abstract writeSchemaModule(): boolean;
  /** Without writes (in `CompilerStart`). */
  protected abstract generateInMemory(): Record<string, string>;
  protected abstract bind(): void;
  /** Whether a module's part of the index of reads is what it was (in `Edits`). */
  protected abstract contributionStands(module: string): boolean;
  abstract close(): void;
  /** The watchdog for the next request, told where the innermost analysis running last asked the checker (in `ProjectFiles`). */
  protected abstract watching(): RequestWatch | undefined;

  protected constructor(config: ResolvedConfig, backend: Backend, schema: SchemaModel, options: CompilerOptions = {}) {
    this.config = config;
    this.backend = backend;
    this.schema = schema;
    this.writes = options.writes ?? true;
    // (Before the checker starts: a value that is wrong is said, not taken for the default.)
    const limits = limitsOf(process.env.TACTIQL_CHECKER_TIMEOUT);
    if (this.writes) this.writeSchemaModule();
    else this.generateInMemory();
    assertWatched(backend.sync);
    this.api = new backend.sync.API({ cwd: config.root });
    try {
      this.unattributed = unattributedReads((this.api as unknown as { client: object }).client);
      const transport = transportOf(this.api);
      this.checkerChild = checkerProcessOf(transport);
      const pid = this.checkerChild?.pid;
      this.checkerPid = pid;
      // (A compile does not fail for want of its watchdog: without a worker thread it goes on unwatched.)
      const watchdog = limits && pid ? startWatchdog(pid, { limits }, () => { if (this.watchdog === watchdog) this.watchdog = undefined; }) : undefined;
      this.watchdog = watchdog;
      guardTransport(transport, () => this.watching());
      this.snapshot = this.api.createSnapshot({
        openProjects: [config.tsconfig],
        fileSystem: this.overlay.size ? this.backend.fs.createFileSystemLayer([...this.overlay]) : undefined,
      });
      this.bind();
      this.checkRuntime();
      this.checkRefetch();
    } catch (error) {
      // No caller gets this compiler to close.
      try {
        this.close();
      } catch {
        // Keep the startup error even when the checker also fails to answer during shutdown.
      }
      throw error;
    }
  }
}
