import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, relative, resolve, sep } from 'node:path';
import { getNamedType, isCompositeType, isObjectType, Kind, parse, print, type DirectiveNode, type SelectionNode, type SelectionSetNode } from 'graphql';
import { printValue } from './print.ts';
import MagicString, { type SourceMap } from 'magic-string';
import {
  MAX_CALLBACK_HOPS,
  ModuleAnalysis,
  same,
  type AnalysisHost,
  type Binders,
  type Consumer,
  type Entry,
  type FnNode,
  type FieldWrites,
  type KeySites,
  type LaterSite,
  type LiveQuery,
  type Member,
  type OpaqueRun,
  type Passed,
  type PropertyValues,
  type Returned,
} from './analyze.ts';
import { CallerIndex, DEFAULT_READ, isIdentifierName } from './callers.ts';
import { loadBackend, type Ast, type Backend, type Sync } from './backend.ts';
import { CORE_RUNTIME, generateSchemaModule, SIGNALS_RUNTIME } from './codegen.ts';
import { companionPath, dependsOnGraphcache, generateGraphcacheModule, generateTestingModule, graphcacheVersionDiagnostic } from './companions.ts';
import { configFileOf, isTestModule, runtimeHelp, signalsFix, type ResolvedConfig } from './config.ts';
import { guardNotes, keyedNotes } from './guard-notes.ts';
import { emptyParts, labelsTwice, operationParts, partKeys, type OperationPart } from './later.ts';
import { codes, enrich, type Code, type Diagnostic, type ExtraArgs, type Fix, type RelatedLocation } from './diagnostics.ts';
import { TypeFacts } from './facts.ts';
import { SharedFields } from './shared-fields.ts';
import { pageLists } from './lists.ts';
import { identityFields, keyFieldsOf, nullableShapes, type RefetchOption } from './optimistic.ts';
import { compactPlaces, mutationResultTypes, pagedArguments, queryPlaces, type QueryPlaces } from './refetch-rule.ts';
import { guardVariables, skipInfo, type SkipInfo } from './skip.ts';
import {
  createSelectionSet,
  walkSelectionSets,
  type AmbientWrite,
  type DataSource,
  type FeedOrigin,
  type FieldNode,
  type FragmentIR,
  type InsertCheck,
  type OperationIR,
  type OperationType,
  type RootIR,
  type SelectionSet,
  type SpreadNode,
  type VariableDef,
  type WrittenObject,
} from './ir.ts';
import { asSent, Linker, type LinkHost, type LinkResult } from './link.ts';
import { testReadProblems } from './test-reads.ts';
import { MIN_PREFETCHABLE_STALE } from './next.ts';
import { refetchProblem, SchemaModel } from './schema.ts';
import { ServerGraph, type ServerOrigin } from './server.ts';
import { topicsIn, type Topic } from './topics.ts';
import { verifyInfo } from './verify.ts';

/** An operation with every fragment it spreads resolved into one document. */
export interface LinkedOperation {
  name: string;
  kind: OperationType;
  /** Module containing the `startQuery()` or executor call. */
  file: string;
  /**
   * The GraphQL document the client sends: the operation followed by the fragments it
   * uses, with fragment arguments compiled away.
   */
  document: string;
  /**
   * `document` as urql sends it (see `asSent`): the text the compiled module holds. urql
   * prints a document again before sending it; this is that text, byte for byte.
   */
  sent: string;
  /**
   * The document the persisted manifest stores: `sent`, or with
   * `fragmentArguments: 'native'` the same operation in fragment arguments syntax.
   */
  persistedDocument: string;
  /** SHA-256 of the persisted document; the persisted operation id. */
  id: string;
  variables: readonly VariableDef[];
  /** Other modules whose fragments are part of this document. */
  dependencies: readonly string[];
  /** Every object type the response can contain: urql's `additionalTypenames`. */
  typenames: readonly string[];
  /** A query: where it can hold each keyed type, for what is asked again after a mutation (see refetch-rule.ts). */
  places?: QueryPlaces | undefined;
  /** First keyed types a mutation returns through its selected payload fields and lists. */
  directResultTypes?: readonly string[] | undefined;
  /** A mutation call's `patch`: the fields it writes, by type (`Query` for the root's own values). */
  patch?: Readonly<Record<string, readonly string[]>> | undefined;
  /** A mutation call's `refetch` (see `refetchOption`): what is asked again after it. */
  refetch?: RefetchOption | undefined;
  /** A mutation call that inserts into a list: its list is asked again whatever `refetch` says. */
  inserts?: boolean | undefined;
  /** A mutation call's `remove`: the types of the objects it removes; a query that holds the object is asked again. */
  removes?: readonly string[] | undefined;
  /**
   * The fragments the document is built from (before specialization), and their modules:
   * spread ones, and those `merged` into the selection they are spread on instead (what
   * callers read of a hook's data, what a callback reads of the data it is called with),
   * with `into`: the operation or printed fragments whose selection holds their fields.
   */
  fragments: readonly { name: string; file: string; merged?: true; into?: readonly string[] }[];
  /** A query whose every root field is conditional: when it is sent at all. */
  skip?: SkipInfo | undefined;
  /** The variables of the document's `@include` conditions. */
  guards: readonly string[];
  /** The parts of its response (`@defer` of a fragment spread inside `<Later>`), in document order (see later.ts). */
  parts?: readonly OperationPart[] | undefined;
  /**
   * A mutation or subscription: the objects with key fields its result can hold, by
   * typename: their key fields, and the fields it writes on the same objects on screen.
   */
  entities?: Readonly<Record<string, { keys: readonly string[]; fields: readonly string[] }>> | undefined;
  /** `document` with comments on the fields selected for the cache or for other queries, for `nogql print`. */
  annotated?: string | undefined;
  /**
   * The pages operation of a list whose first page comes with its parent
   * (`startPages(issue, ...)`): the type it reads again, how (`node`, `root`, `refetchFrom`,
   * or the Query field from the config's `refetch`), and the query or fragment the
   * first page is selected in.
   */
  feed?: { type: string; via: string; parent: string; path?: string | undefined } | undefined;
  /**
   * The pages operation of a nested feed whose entity has no key lookup: never sent, and
   * left out of the manifest; each parent sends later pages by its own route (`routes`).
   */
  derived?: true | undefined;
  /** The routes of the nested feeds without a key lookup whose page one this query selects. */
  routes?: readonly LinkedRoute[] | undefined;
  /** A feed's pages operation: the arguments down to its list (see `pagedArguments`); `nogql print` names the feeds by it. */
  pagedBy?: readonly string[] | undefined;
  /**
   * A feed read from its end (`{ previous }`): its pages operation asks page one (the newest
   * entries) and then the page before the first loaded. A feed without it reads forward.
   */
  direction?: 'previous' | undefined;
  /**
   * Started in a test module that only tests import (the config's `tests`): compiled as any
   * other, and left out of the persisted manifest, since the app never sends it.
   */
  test?: true | undefined;
  /**
   * Fragments of test modules that read this app operation's data: what they read is
   * checked against the document (NOGQL1320) and adds nothing to it.
   */
  leftOut?: readonly { name: string; file: string }[] | undefined;
  diagnostics: readonly Diagnostic[];
}

/**
 * Where a query selects page one of a nested feed whose entity has no key lookup, and the
 * pages operation that reads later pages by the same path (see `derivedRoutes` in link.ts).
 */
export interface LinkedRoute {
  /** The feed's own pages operation. */
  feed: string;
  /** Response keys from the root to the entity. */
  path: readonly string[];
  pages: LinkedOperation;
  operation: OperationIR;
  /** Variables of `pages` the path reads, by the parent's variable whose value they take. */
  bind: Readonly<Record<string, string>>;
}

/** The operations of a list that are sent: a derived feed's stub is not, its routes' pages are. */
export function sentOperations(operations: readonly LinkedOperation[]): LinkedOperation[] {
  const out = new Set<LinkedOperation>();
  for (const operation of operations) {
    if (!operation.derived) out.add(operation);
    for (const route of operation.routes ?? []) out.add(route.pages);
  }
  return [...out];
}

export interface TransformResult {
  /** The compiled module, or undefined when there was nothing to compile. */
  code: string | undefined;
  map: SourceMap | undefined;
  operations: readonly LinkedOperation[];
  /**
   * The files this output is computed from besides the module's own text: when one
   * changes, the module must be compiled again (see `Compiler.dependenciesOf`).
   */
  dependencies: readonly string[];
  /**
   * With `serverComponents`, a module with a hook outside a `'use client'` module: a module
   * created anywhere in the project (a route rendering it, re-exporting it) can make the
   * server run it, and that new module is no dependency yet. A build tool that is not told
   * of created files compiles it again when the project's directories change.
   */
  watchesProject?: true;
  diagnostics: readonly Diagnostic[];
}

export interface TransformOptions {
  /**
   * Development builds: compiled reads of fields whose arguments were hoisted check,
   * where they run, that the values the source computes there are the ones the
   * operation was started with (`verifyArguments` of the runtime). Documents and ids
   * are the same either way. The Vite plugin turns it on in `serve`.
   */
  verify?: boolean;
  /**
   * Leave the document text out of the compiled module (only the id ships). Defaults to
   * `persisted.stripDocuments === true`; build tools decide `'production'` (see
   * `stripsDocuments` in `build.ts`).
   */
  stripDocuments?: boolean;
  /**
   * A dev server with Vite's hot updates: a module whose module-level `const`s hold live
   * queries (`export const todo = api.live(...)`) disposes them when a hot update runs it
   * again (through `import.meta.hot.data`) or drops it (`import.meta.hot.prune`), so the
   * replaced module's queries stop requesting and the new module's take over. The Vite
   * plugin turns it on in `serve`.
   */
  hot?: boolean;
}

export interface CheckResult {
  diagnostics: Diagnostic[];
  operations: LinkedOperation[];
  /**
   * When only some modules are checked: operations of other modules that their reads
   * are part of (the query of a hook a component reads from). They are linked, and the
   * problems they have are among `diagnostics`.
   */
  fed: LinkedOperation[];
  /** Persisted operation manifest: document text by id. */
  manifest: Record<string, string>;
}

export interface UpdateOptions {
  /** Files that changed on disk. */
  changed?: readonly string[];
  /** Files that were added to the project. */
  created?: readonly string[];
  /** Files that were removed. */
  deleted?: readonly string[];
  /** In-memory contents that take precedence over what is on disk. */
  overlay?: Readonly<Record<string, string>>;
}

/**
 * The root fields of an operation document, by response key: what tools read the data
 * by, without parsing the document themselves.
 */
export function rootFieldsOf(document: string): { key: string; field: string }[] {
  const operation = parse(document).definitions.find((definition) => definition.kind === Kind.OPERATION_DEFINITION);
  const fields: { key: string; field: string }[] = [];
  const visit = (selections: readonly SelectionNode[]) => {
    for (const selection of selections) {
      if (selection.kind === Kind.FIELD && selection.name.value !== '__typename') {
        fields.push({ key: selection.alias?.value ?? selection.name.value, field: selection.name.value });
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        visit(selection.selectionSet.selections);
      }
    }
  };
  if (operation?.kind === Kind.OPERATION_DEFINITION) visit(operation.selectionSet.selections);
  return fields;
}

/**
 * Each field an operation document selects, as its path from the root with the type
 * conditions on the way and the fragments it spreads inlined: `todo_1(id:$id)/...on Todo/text`.
 */
function selectedPaths(document: string): Set<string> {
  const parsed = parse(document);
  const fragments = new Map(parsed.definitions.flatMap((definition) => (definition.kind === Kind.FRAGMENT_DEFINITION ? [[definition.name.value, definition] as const] : [])));
  const operation = parsed.definitions.find((definition) => definition.kind === Kind.OPERATION_DEFINITION);
  const paths = new Set<string>();
  const visit = (selections: readonly SelectionNode[], prefix: string, depth: number) => {
    if (depth > 64) return;
    for (const selection of selections) {
      const directives = selection.directives?.map((directive) => print(directive)).join('') ?? '';
      if (selection.kind === Kind.FIELD) {
        const path = `${prefix}/${selection.alias ? `${selection.alias.value}:` : ''}${selection.name.value}` +
          `${selection.arguments?.length ? `(${selection.arguments.map((argument) => print(argument)).sort().join(',')})` : ''}${directives}`;
        paths.add(path);
        if (selection.selectionSet) visit(selection.selectionSet.selections, path, depth + 1);
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        visit(selection.selectionSet.selections, `${prefix}/...${selection.typeCondition ? `on ${selection.typeCondition.name.value}` : ''}${directives}`, depth + 1);
      } else {
        const fragment = fragments.get(selection.name.value);
        if (fragment) visit(fragment.selectionSet.selections, `${prefix}/...on ${fragment.typeCondition.name.value}${directives}`, depth + 1);
      }
    }
  };
  if (operation?.kind === Kind.OPERATION_DEFINITION) visit(operation.selectionSet.selections, '', 0);
  return paths;
}

/** Methods of arrays whose callbacks the analysis follows where they are passed. */
const ARRAY_METHODS = new Set([
  'map', 'flatMap', 'filter', 'find', 'findLast', 'findIndex', 'findLastIndex', 'some', 'every', 'forEach',
  'reduce', 'reduceRight', 'sort', 'toSorted',
]);

/** A problem at a spread site shows up for every operation that includes it: report it once. */
/** Spreads print in the order they are added: keep it independent of the search order. */
function sortConsumers(found: ReadonlyMap<string, Consumer & { start: number }>): Consumer[] {
  return [...found.values()]
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.start - b.start))
    .map(({ file, base, start }) => ({ file, base, start }));
}

function unique(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  const seen = new Set<string>();
  return diagnostics.filter((diagnostic) => {
    const id = `${diagnostic.code}:${diagnostic.file}:${diagnostic.start}:${diagnostic.end}:${diagnostic.message}`;
    return seen.has(id) ? false : (seen.add(id), true);
  });
}

/**
 * The files `nogql codegen` writes for a config: the schema module, and next to it
 * `graphql.cache.ts` (Graphcache's options) when the project uses Graphcache.
 */
export function generatedFiles(config: ResolvedConfig, schema = SchemaModel.fromFiles(config.schema, config.later)): { path: string; code: string }[] {
  const files = [{
    path: config.output,
    code: generateSchemaModule(schema, { runtime: config.runtime, scalars: config.scalars, keyFields: config.keyFields, signals: config.signals }),
  }];
  if (config.graphcache ?? dependsOnGraphcache(config.root)) {
    files.push({
      path: companionPath(config.output, 'cache'),
      code: generateGraphcacheModule(schema, { keyFields: config.keyFields, schema: config.graphcache === 'schema' }),
    });
  }
  // `mockClient()` bound to the schema, for tests; it imports `@nogql/runtime/testing`.
  if (config.runtime === CORE_RUNTIME || config.runtime.startsWith(`${CORE_RUNTIME}/`)) {
    files.push({
      path: companionPath(config.output, 'testing'),
      // A type-only import, with the extension every module resolution of TypeScript maps back (`nodenext` needs one).
      code: generateTestingModule(schema, basename(config.output).replace(/\.([cm]?)tsx?$/, '.$1js')),
    });
  }
  return files;
}

/** The generated files whose contents on disk differ from what codegen writes (`nogql codegen --check`). */
export function staleGeneratedFiles(config: ResolvedConfig, schema = SchemaModel.fromFiles(config.schema, config.later)): string[] {
  return generatedFiles(config, schema)
    .filter(({ path, code }) => !existsSync(path) || readFileSync(path, 'utf8') !== code)
    .map(({ path }) => path);
}

/** Generates the schema module (and its companions) for a config; returns whether a file changed. */
export function writeSchemaModule(config: ResolvedConfig, schema = SchemaModel.fromFiles(config.schema, config.later)): boolean {
  let changed = false;
  for (const { path, code } of generatedFiles(config, schema)) {
    if (existsSync(path) && readFileSync(path, 'utf8') === code) continue;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, code);
    changed = true;
  }
  return changed;
}

/**
 * The framework-free core of a runtime of the `@nogql/runtime` family (`/react`,
 * `/preact`): what `connect` is imported from in compiled code. Undefined for a runtime
 * of another package, whose exports the compiler cannot vouch for.
 */
/** What compiled development code calls the runtime's `guardSnapshot` (see `ServerGraph.snapshotEdits`). */
const SNAPSHOT_BINDING = '$nogqlSnapshot';

function coreRuntimeOf(runtime: string): string | undefined {
  return runtime === CORE_RUNTIME || runtime.startsWith(`${CORE_RUNTIME}/`) ? CORE_RUNTIME : undefined;
}

/** Where compiled code takes `connect` from: the signals entry with `signals: true` (its `connect` has `live`), else the core. */
function connectRuntimeOf(config: ResolvedConfig): string | undefined {
  return config.signals ? SIGNALS_RUNTIME : coreRuntimeOf(config.runtime);
}

/** A field a query or fragment of the project selects: the set it is in, its root, and the response keys from the root to it. */
interface ListRead {
  readonly owner: SelectionSet;
  readonly field: FieldNode;
  readonly root: RootIR;
  readonly path: readonly string[];
}

/** What query data selects, per type it can be: its fields by response key, and what each selects below. */
interface DataView {
  /** `when`: the field is selected only under a condition, which says which. */
  fields(type: string): ReadonlyMap<string, { readonly name: string; readonly nested: DataView; readonly when?: string | undefined }>;
}

/** Selections of a list's items, with the root they are in and the path to them, for naming who reads a field. */
interface Source {
  readonly set: SelectionSet;
  readonly root: RootIR;
  readonly path: readonly string[];
}

/** The objects of a result, with those the options of the call name (`remove`, `insert`, typed patches) added. */
function mergeEntities(
  result: LinkedOperation['entities'],
  options: OperationIR['entities'],
): LinkedOperation['entities'] {
  if (!options) return result;
  const out: Record<string, { keys: readonly string[]; fields: readonly string[] }> = { ...result };
  for (const [name, entry] of Object.entries(options)) out[name] ??= entry;
  return Object.fromEntries(Object.keys(out).sort().map((name) => [name, out[name]!]));
}

/** Whether what starts the server running code is a React component (a page, a layout, a route of another framework). */
function isComponentOrigin(origin: ServerOrigin): boolean {
  if (origin.kind === 'module') return true;
  if (origin.kind === 'route handler' || origin.kind === 'server action' || origin.kind === 'proxy' || origin.kind === 'instrumentation' || origin.kind === 'metadata') return false;
  return origin.name === 'default' || origin.name === 'top-level code';
}

/** What starts the server running code, as the place to fetch data in instead of a hook. */
function originNoun(origin: ServerOrigin): string {
  switch (origin.kind) {
    case 'route handler': return 'a route handler';
    case 'server action': return 'a server action';
    case 'proxy': return 'the proxy';
    case 'instrumentation': return 'instrumentation';
    default: return `a function ${origin.kind === 'entry' || origin.kind === 'unimported' ? 'the framework' : 'Next.js'} calls on the server`;
  }
}

export class Compiler implements AnalysisHost {
  readonly config: ResolvedConfig;
  readonly backend: Backend;
  schema: SchemaModel;
  checker!: Sync.Checker;
  facts!: TypeFacts;
  generatedPath!: string;

  private readonly api: Sync.API;
  private snapshot: Sync.Snapshot;
  private program!: Sync.Program;
  private filesInSnapshot: readonly string[] | undefined;
  private languageService!: Sync.LanguageService;
  private analyses = new Map<string, ModuleAnalysis | null>();
  private links = new Map<OperationIR, LinkedOperation>();
  /** Fragment argument values of each linked operation, for development builds (see `verify.ts`). */
  private linkBindings = new WeakMap<LinkedOperation, Pick<LinkResult, 'bindings' | 'specialized'>>();
  private linker!: Linker;
  /**
   * Links the operations whose root is not a test: a fragment of a test module selects nothing
   * there, so a read in a test never adds to what the app fetches (see `testReads`).
   */
  private appLinker!: Linker;
  /** A fragment of a test module as the app's operations see it: the same, selecting nothing. */
  private readonly emptied = new WeakMap<FragmentIR, FragmentIR>();
  /** The fragments `emptied` made, to the ones they stand in for. */
  private readonly standIns = new WeakMap<FragmentIR, FragmentIR>();
  private overlay = new Map<string, string>();
  private binders = new Map<string, Binders>();
  /** `returnedUse`, by function; null for none, and while it is being found (a function returning what it returns). */
  private returnedUses = new Map<string, Ast.Node | null>();
  private callSites = new Map<string, readonly (Ast.CallExpression | Ast.NewExpression | Ast.JsxSelfClosingElement | Ast.JsxOpeningElement)[]>();
  /** Kept across snapshots: unchanged files are not tokenized again. */
  private readonly callers = new CallerIndex();
  private indexFresh = false;
  private consumers = new Map<string, readonly Consumer[]>();
  /** The modules providing each data context, by its declaration (see `contextProvidersOf`). */
  private providers = new Map<string, readonly string[]>();
  private contextFunctions = new Map<string, Passed>();
  private listWriters = new Map<string, Ast.Node | undefined>();
  private mapUses = new Map<string, { node: Ast.Node; changed: boolean } | 'unseen' | undefined>();
  /** Per snapshot: the members the project writes under each name (see `membersNamed`). */
  private memberIndex = new Map<string, readonly Member[]>();
  /** Per snapshot: the implementations of a member a receiver's type admits, by member and type (see `ModuleAnalysis.memberImplementations`). */
  readonly implementationsByType = new Map<string, Passed | undefined>();
  /** What the project writes onto instances of a type under a member name (see `ModuleAnalysis.writtenMembers`). */
  readonly writesByType = new Map<string, { values: Ast.Node[]; loose?: Ast.Node[]; unknown?: Ast.Node }>();
  /** Per snapshot: whether only test files import a file, directly or not (see `testOnly`). */
  private testFiles = new Map<string, boolean>();
  private exportTables = new Map<string, readonly { name: string; declaration: Ast.Node; module?: string }[]>();
  /** Server and client modules (`serverComponents`), per snapshot. */
  private serverGraph: ServerGraph | undefined;
  /** The `ServerGraph.signatures` of the last graph used before the last change. */
  private serverSignatures: Map<string, string> | undefined;
  /** Per snapshot: the project files each file reaches through imports (see `dependenciesOf`). */
  private closures = new Map<string, ReadonlySet<string>>();
  /** Per snapshot: the modules that import each file, directly or not (see `importersOf`). */
  private reverseImports: Map<string, Set<string>> | undefined;

  private constructor(config: ResolvedConfig, backend: Backend, schema: SchemaModel) {
    this.config = config;
    this.backend = backend;
    this.schema = schema;
    this.writeSchemaModule();
    this.api = new backend.sync.API({ cwd: config.root });
    this.snapshot = this.api.createSnapshot({ openProjects: [config.tsconfig] });
    this.bind();
    this.checkRuntime();
    this.checkRefetch();
  }

  /** The config's `refetch` entries must fit the schema: said when the config loads, not at each list. */
  private checkRefetch(): void {
    const problems = Object.entries(this.config.refetch).flatMap(([type, field]) => {
      const problem = refetchProblem(this.schema, type, field);
      return problem ? [`refetch: { ${type}: '${field}' }: ${problem}`] : [];
    });
    if (problems.length) {
      throw new Error(`nogql: ${codes.refetchConfig} the config's refetch does not fit the schema. ${problems.join(' ')} Each entry names a ` +
        'Query field that returns the type and takes its key fields as arguments.');
    }
  }

  /** NOGQL1250, when graphql.cache.ts is generated for a Graphcache that ignores its possibleTypes. */
  graphcacheDiagnostic(): Diagnostic | undefined {
    if (!(this.config.graphcache ?? dependsOnGraphcache(this.config.root))) return undefined;
    return graphcacheVersionDiagnostic(this.config.root);
  }

  /** The `Query` field the config's `refetch` names for a type. */
  refetchFieldOf(type: string): string | undefined {
    return Object.hasOwn(this.config.refetch, type) ? this.config.refetch[type] : undefined;
  }

  /**
   * The generated module imports the runtime's functions and option types from the
   * configured `runtime`: a module that lacks one of them is a config error, not a type
   * error (TS2305) to find in the generated file.
   */
  private checkRuntime(): void {
    const k = this.backend.ast.SyntaxKind;
    const generated = this.program.getSourceFile(this.config.output)!;
    const missing = new Set<string>();
    for (const statement of generated.statements) {
      // Imports, and re-exports (`export { QueryBoundary } from ...`).
      if (statement.kind !== k.ImportDeclaration && !(statement.kind === k.ExportDeclaration && (statement as Ast.ExportDeclaration).moduleSpecifier)) continue;
      const declaration = statement as Ast.ImportDeclaration | Ast.ExportDeclaration;
      // One that is not installed (yet) is the type checker's TS2307, which says so plainly.
      const module = this.checker.getSymbolAtLocation(declaration.moduleSpecifier!);
      if (!module) continue;
      const exported = new Set(this.checker.getExportsOfModule(module).map((symbol) => symbol.name));
      const bindings = declaration.kind === k.ImportDeclaration
        ? (declaration as Ast.ImportDeclaration).importClause?.namedBindings
        : (declaration as Ast.ExportDeclaration).exportClause;
      if (!bindings || (bindings.kind !== k.NamedImports && bindings.kind !== k.NamedExports)) continue;
      for (const element of (bindings as Ast.NamedImports).elements) {
        const name = (element.propertyName ?? element.name).text;
        if (!exported.has(name)) missing.add(name);
      }
    }
    if (missing.size) {
      throw new Error(`nogql: the runtime "${this.config.runtime}" does not export ${[...missing].join(', ')}, which the generated module imports. ${runtimeHelp()}`);
    }
  }

  static async create(config: ResolvedConfig): Promise<Compiler> {
    const backend = await loadBackend(config.backend, config.root);
    return new Compiler(config, backend, SchemaModel.fromFiles(config.schema, config.later));
  }

  /** Writes the generated schema module; returns whether its contents changed. */
  writeSchemaModule(): boolean {
    return writeSchemaModule(this.config, this.schema);
  }

  private bind(): void {
    const { config } = this;
    const project = this.snapshot.getConfiguredProject(config.tsconfig) ?? this.snapshot.getProjects()[0];
    if (!project) throw new Error(`nogql: could not load the TypeScript project at ${config.tsconfig}.`);
    this.program = project.program;
    this.filesInSnapshot = undefined;
    this.checker = project.checker;
    this.languageService = project.languageService;
    const generated = this.program.getSourceFile(config.output);
    if (!generated) {
      throw new Error(`nogql: the generated schema module ${config.output} is not part of ${config.tsconfig}. Add it to "include".`);
    }
    this.generatedPath = generated.path;
    this.facts = new TypeFacts(this.backend, this.api, this.checker, this.schema, this.generatedPath);
    this.analyses.clear();
    this.links.clear();
    this.listReads = undefined;
    this.binders.clear();
    this.contextFunctions.clear();
    this.callSites.clear();
    this.returnedUses.clear();
    this.consumers.clear();
    this.providers.clear();
    this.listWriters.clear();
    this.mapUses.clear();
    this.memberIndex.clear();
    this.implementationsByType.clear();
    this.writesByType.clear();
    this.testFiles.clear();
    this.exportTables.clear();
    // What the server ran before this change, to tell which modules report something else now (see `affectedBy`).
    if (this.serverGraph) this.serverSignatures = this.serverGraph.signatures();
    this.serverGraph = undefined;
    this.closures.clear();
    this.reverseImports = undefined;
    this.indexFresh = false;
    this.keyFields.clear();
    this.canTake.clear();
    const host: LinkHost = {
      schema: this.schema.schema,
      fragmentOf: (spread) => this.analyze(spread.file)?.fragments.get(spread.name),
      inProject: (file) => !!this.analyze(file),
      failed: (file) => !!this.analyze(file)?.diagnostics.some((diagnostic) => diagnostic.severity === 'error'),
      position: (file, offset) => {
        const at = this.analysisOf(file)?.diagnostic('error', '', offset, offset, '');
        return at ? `${basename(file)}:${at.line}:${at.column}` : basename(file);
      },
      keyFields: (type) => this.keyFieldsOf(type),
      rootsOf: (file) => {
        const analysis = this.analyze(file);
        return analysis ? [...analysis.operations, ...analysis.fragments.values()] : [];
      },
      textOf: (file, start, end) => this.analysisOf(file)?.sourceText.slice(start, end) ?? '',
      functionOf: (fragment) => this.analyze(fragment.file)?.ownerOf(fragment).function,
      keyParameter: (fragment, keys) => {
        const analysis = this.analyze(fragment.file);
        const parameter = analysis?.keyParameter(fragment);
        if (!analysis || !parameter) return { cause: 'whole', why: `${fragment.name} is not part of the project` };
        return 'reason' in parameter ? { cause: parameter.cause, why: parameter.reason } : analysis.keyReadsProblem(fragment, keys);
      },
      ...(this.config.mutationResults === 'shared' && this.config.keyFields.length ? { sharedFields: (type: string) => this.sharedFields(type) } : {}),
    };
    this.linker = new Linker(host);
    this.appLinker = new Linker({
      ...host,
      fragmentOf: (spread) => {
        const fragment = host.fragmentOf(spread);
        if (!fragment || !this.testOnly(fragment.file)) return fragment;
        let empty = this.emptied.get(fragment);
        if (!empty) {
          empty = { ...fragment, set: createSelectionSet(fragment.on), arguments: [], ambient: [] };
          this.emptied.set(fragment, empty);
          this.standIns.set(empty, fragment);
        }
        return empty;
      },
      leftOut: (fragment) => this.standIns.has(fragment),
    });
  }

  private readonly queryFields = new SharedFields();
  private readonly sharedReads = new WeakMap<LinkedOperation, ReadonlyMap<string, readonly string[]>>();
  private projectWideLookup = false;
  /** A change can introduce the first caller under any name (including a re-export) that a module searched for. */
  private readonly callerNames = new Map<string, Set<string>>();
  private readonly watchesImporters = new Set<string>();
  private readonly searchedMembers = new Set<string>();

  /** The argumentless fields that queries and fragments read, used to fill mutation and subscription results. */
  sharedFields(type: string): readonly string[] {
    return this.queryFields.fieldsOf(type, () => this.sourceFiles(), (file) => this.analyze(file));
  }

  /** Whether this operation's document consulted the project-wide field index. */
  readsSharedFields(operation: LinkedOperation): boolean {
    return this.sharedReads.has(operation);
  }

  /** Whether another module changed the fields this operation selects for the cache. */
  sharedReadsChanged(operation: LinkedOperation): boolean {
    const reads = this.sharedReads.get(operation);
    if (!reads) return false;
    for (const [type, before] of reads) {
      const now = this.sharedFields(type);
      if (before !== now && (before.length !== now.length || before.some((name, i) => name !== now[i]))) return true;
    }
    return false;
  }

  private invalidateFieldContributions(files: readonly string[]): void {
    if (!this.queryFields.initialized) return;
    const region = !this.projectWideLookup && files.length ? this.callerIndex().selectionRegion(files, this.config.output, this.callerNames, this.watchesImporters) : undefined;
    if (region) {
      const members = [...this.searchedMembers];
      // A member called by type can acquire its first implementation in an unrelated
      // module. Test the old and new region for the names actually queried, misses included.
      for (const file of region) {
        const analysis = members.length ? this.analysisOf(file) : undefined;
        if (analysis && members.some((name) => analysis.membersNamed(name).length)) {
          this.queryFields.invalidate();
          return;
        }
      }
      this.queryFields.invalidate(region);
    } else {
      this.queryFields.invalidate();
    }
  }

  /** Every field the project's queries and fragments select, by field name, with where (see `insertDiagnostics`). */
  private listReads: Map<string, readonly ListRead[]> | undefined;

  private readsOf(name: string): readonly ListRead[] {
    if (!this.listReads) {
      const index = new Map<string, ListRead[]>();
      const walk = (set: SelectionSet, root: RootIR, path: readonly string[]) => {
        for (const field of set.fields.values()) {
          const at = [...path, field.key];
          let reads = index.get(field.name);
          if (!reads) index.set(field.name, (reads = []));
          reads.push({ owner: set, field, root, path: at });
          if (field.set) walk(field.set, root, at);
        }
        for (const inline of set.inline.values()) walk(inline, root, path);
      };
      for (const file of this.sourceFiles()) {
        const analysis = this.analyze(file);
        if (!analysis) continue;
        for (const fragment of analysis.fragments.values()) walk(fragment.set, fragment, []);
        for (const operation of analysis.operations) if (operation.operation === 'query') walk(operation.set, operation, []);
      }
      this.listReads = index;
    }
    return this.listReads.get(name) ?? [];
  }

  /**
   * An insert shows its value in the list `insert.into` names at once, so the value has to have
   * every field that list's items read (in any query or fragment of the project that selects
   * the list, under the same response key, or in the feed's pages operation): each field left
   * out is NOGQL1129 at the object that lacks it, naming the reader. A list the compiler finds
   * no read of is not checked (the runtime says in development that no list showed it).
   * Returns the diagnostics and the modules of the readers, which the mutation's module now
   * depends on.
   */
  /**
   * Where a definition's result lands in its module's operations: the field whose selection
   * spreads the consumer fragment (`file#name`), its response key and the type it is a field of.
   */
  private definitionListField(file: string, spread: string): { field: string; key: string; parent: string } | undefined {
    const search = (set: SelectionSet): { field: string; key: string; parent: string } | undefined => {
      for (const field of set.fields.values()) {
        if (!field.set) continue;
        if (field.set.spreads.has(spread) || [...field.set.inline.values()].some((inline) => inline.spreads.has(spread))) {
          return { field: field.name, key: field.key, parent: set.type };
        }
        const deeper = search(field.set);
        if (deeper) return deeper;
      }
      for (const inline of set.inline.values()) {
        const deeper = search(inline);
        if (deeper) return deeper;
      }
      return undefined;
    };
    for (const operation of this.analyze(file)?.operations ?? []) {
      const found = search(operation.set);
      if (found) return found;
    }
    return undefined;
  }

  private insertDiagnostics(operation: OperationIR): { diagnostics: Diagnostic[]; readers: string[] } {
    const diagnostics: Diagnostic[] = [];
    const readers = new Set<string>();
    const analysis = this.analysisOf(operation.file);
    if (!analysis || !operation.inserts) return { diagnostics, readers: [] };
    const applies = (condition: string, type: string) => condition === type || this.schema.possibleTypes(condition).includes(type);
    /** What these selections select on objects of `type`, by response key: fragments spread in them and inline fragments for it included. */
    const itemFields = (sources: readonly Source[], type: string) => {
      const out = new Map<string, { name: string; args: number; nested: Source[]; readers: Source[] }>();
      const visit = (set: SelectionSet, root: RootIR, path: readonly string[], seen: ReadonlySet<string>) => {
        if (!applies(set.type, type)) return;
        for (const field of set.fields.values()) {
          let entry = out.get(field.key);
          if (!entry) out.set(field.key, (entry = { name: field.name, args: field.args.length, nested: [], readers: [] }));
          const at = [...path, field.key];
          entry.readers.push({ set, root, path: at });
          if (field.set) entry.nested.push({ set: field.set, root, path: at });
        }
        for (const inline of set.inline.values()) visit(inline, root, path, seen);
        for (const spread of set.spreads.values()) {
          const fragment = this.analyze(spread.file)?.fragments.get(spread.name);
          if (!fragment || seen.has(fragment.name)) continue;
          visit(fragment.set, fragment, [], new Set([...seen, fragment.name]));
        }
      };
      for (const source of sources) visit(source.set, source.root, source.path, new Set(source.root.kind === 'fragment' ? [source.root.name] : []));
      return out;
    };
    /** Through a connection to its nodes: `edges { node { ... } }` and `nodes { ... }`, whichever its readers read. */
    const nodesOf = (sources: readonly Source[], type: string): Source[] => {
      const fields = itemFields(sources, type);
      const edges = this.schema.field(type, 'edges');
      const edgeSources = edges ? [...fields.values()].filter((field) => field.name === 'edges').flatMap((field) => field.nested) : [];
      const edgeFields = edges ? [...itemFields(edgeSources, getNamedType(edges.type).name).values()] : [];
      return [
        ...[...fields.values()].filter((field) => field.name === 'nodes').flatMap((field) => field.nested),
        ...edgeFields.filter((field) => field.name === 'node').flatMap((field) => field.nested),
      ];
    };
    const describe = (source: Source) => {
      const owner = this.analysisOf(source.root.file);
      const read = owner?.readsLandingAt(source.root.name, source.path)[0];
      const range = read ? { start: read.start, end: read.end } : { start: source.root.start, end: source.root.end };
      const located = this.locate(source.root.file, range.start, range.end, '');
      return { file: source.root.file, ...range, text: `${source.root.name} (${basename(source.root.file)}:${located.line})` };
    };

    for (const check of operation.inserts) {
      let sources: Source[] = [];
      let listType: string | undefined;
      if (check.feed) {
        const feeds = this.feedsOf(check.feed());
        for (const file of feeds.files) readers.add(file);
        for (const at of feeds.pages) {
          const pages = this.analyze(at.file)?.operations.find((candidate) => candidate.start === at.start);
          const found = pages && this.feedList(pages, check.type);
          if (!found) continue;
          sources.push(found.source);
          listType = found.type;
        }
        if (feeds.lost !== undefined && check.at) {
          const advice = feeds.unprovided !== undefined
            ? `Provide ${feeds.unprovided} with the feed in the component that starts it (<${feeds.unprovided} value={feed}>), or start the feed in a hook this component calls.`
            : 'Hand the feed down as a prop from the component that starts it, or start it in a hook this component calls.';
          const diagnostic = analysis.diagnostic('warning', codes.insertFeedUnchecked, check.at.start, check.at.end,
            `The value ${check.where} inserts into ${check.into} is ${feeds.pages.length ? 'checked only against the feeds the compiler can follow it to' : 'not checked against what the feed\'s items read'}: ` +
            `the compiler cannot follow the feed to its startPages() past ${feeds.lost}. A field the items read that the value lacks is not reported, ` +
            `and the list would not show the new object until the server answers. ${advice}`, { recipe: feeds.unprovided !== undefined ? 'provide' : 'hand-down' });
          diagnostics.push(diagnostic);
        }
      } else if (check.definition) {
        // A list a definition returns: the field its result lands at in the definition's operation, and every read of it.
        for (const list of check.definition) {
          readers.add(list.file);
          const found = this.definitionListField(list.file, list.spread);
          if (!found) continue;
          for (const read of this.readsOf(found.field)) {
            if (read.field.key !== found.key || !read.field.set || !applies(read.owner.type, found.parent)) continue;
            sources.push({ set: read.field.set, root: read.root, path: read.path });
            listType = read.field.set.type;
          }
        }
      } else if (check.key !== undefined) {
        for (const read of this.readsOf(check.field)) {
          if (read.field.key !== check.key || !read.field.set || !check.parents.some((parent) => applies(read.owner.type, parent))) continue;
          sources.push({ set: read.field.set, root: read.root, path: read.path });
          listType = read.field.set.type;
        }
      }
      if (!sources.length || listType === undefined) continue;
      // A connection: its nodes are the items.
      if (listType !== check.type) sources = nodesOf(sources, listType);
      if (!sources.length) continue;
      for (const source of sources) readers.add(source.root.file);
      const reported = new Set<string>();
      /** Query data written for a field: it has to select what the list's items read under it, as its own query or fragment does. */
      /**
       * The arguments a read gives the field at `key`, as code (`size: 24`): a variable as the
       * reader wrote it, a value every query computes (`size: AVATAR`) and an operation's
       * variable by its expression, a fragment's argument by its name.
       */
      const writtenAs = (reader: Source, name: string): string => {
        const root = reader.root;
        const ambient = 'ambient' in root && Array.isArray(root.ambient) ? root.ambient.find((value) => value.name === name) : undefined;
        if (ambient) return ambient.text;
        const variable = 'variables' in root ? root.variables.find((each) => each.name === name) : undefined;
        return variable?.expr ?? name;
      };
      const argumentsOf = (reader: Source, key: string) => (reader.set.fields.get(key)?.args ?? [])
        .map((arg) => `${arg.name}: ${arg.value.kind === 'variable' ? writtenAs(reader, arg.value.name) : printValue(arg.value)}`).join(', ');
      /**
       * The first field `demand` reads on an object of `type` that `view` does not select. Below a field of an
       * interface or union, each member the data may be is checked: `member` is the one at the deepest such
       * field above what is missing, and `at` the path to that field (empty: the data itself).
       */
      type Lack = { what: string; call: string; reader: Source; when?: string; member?: string; at?: string };
      const lacking = (view: DataView, demand: readonly Source[], type: string, prefix: string): Lack | undefined => {
        const keys = this.identityOf(type);
        const has = view.fields(type);
        for (const [key, field] of itemFields(demand, type)) {
          if (field.name.startsWith('__') || keys.includes(field.name)) continue;
          const found = has.get(key);
          // A field with arguments is read as a call, with the arguments of the read that needs it.
          const call = field.args ? `${prefix}${field.name}({ ${argumentsOf(field.readers[0]!, key)} })` : `${prefix}${field.name}`;
          if (!found) return { what: `${prefix}${field.name}`, call, reader: field.readers[0]! };
          // Selected only when a condition holds: not there when it does not.
          if (found.when !== undefined) return { what: `${prefix}${field.name}`, call, reader: field.readers[0]!, when: found.when };
          const definition = this.schema.field(type, field.name);
          const named = definition && getNamedType(definition.type);
          if (!named || !field.nested.length || !isCompositeType(named)) continue;
          for (const member of isObjectType(named) ? [named.name] : this.schema.possibleTypes(named.name)) {
            const deeper = lacking(found.nested, field.nested, member, `${prefix}${field.name}.`);
            if (deeper) return deeper.member !== undefined || isObjectType(named) ? deeper : { ...deeper, member, at: `${prefix}${field.name}` };
          }
        }
        return undefined;
      };
      /** The type query data is of: its root's, or the field's at the end of its path. */
      const dataType = (source: DataSource): string | undefined => {
        let sets: SelectionSet[] = [source.root.set];
        for (const key of source.path) {
          const next: SelectionSet[] = [];
          const visit = (set: SelectionSet) => {
            const field = set.fields.get(key);
            if (field?.set) next.push(field.set);
            for (const inline of set.inline.values()) visit(inline);
          };
          sets.forEach(visit);
          sets = next;
        }
        return sets[0]?.type;
      };
      /** `member`: the value is the object of a field of an interface or union (or an item of a list of one), of this member. */
      const fill = (value: WrittenObject, sources: readonly Source[], prefix: string, member?: string) => {
        const keys = this.identityOf(value.type);
        for (const field of itemFields(sources, value.type).values()) {
          if (field.name.startsWith('__') || keys.includes(field.name)) continue;
          const written = value.fields.get(field.name);
          const definition = this.schema.field(value.type, field.name);
          const named = definition && getNamedType(definition.type);
          const abstract = !!named && isCompositeType(named) && !isObjectType(named);
          // Query data written for it, in each arm of a condition (`me ? viewer : null`).
          for (const data of named && isCompositeType(named) ? value.data?.get(field.name) ?? [] : []) {
            for (const source of data.sources()) {
              const view = this.dataView(source, itemFields);
              if (!view) continue;
              // Of an interface or union: the member the data is, or each it may be.
              const own = dataType(source);
              const members = !abstract
                ? [named!.name]
                : own !== undefined && !this.schema.isAbstract(own)
                  ? [own]
                  : this.schema.possibleTypes(named!.name).filter((possible) => own === undefined || this.schema.possibleTypes(own).includes(possible));
              let missing: Lack | undefined;
              for (const each of members) {
                missing = lacking(view, field.nested, each, '');
                if (missing && abstract && missing.member === undefined) missing = { ...missing, member: each, at: '' };
                if (missing) break;
              }
              if (!missing) continue;
              const id = `${value.start}:${field.name}:data:${data.text}`;
              if (reported.has(id)) break;
              reported.add(id);
              const reader = describe(missing.reader);
              const first = missing.what.split('.')[0]!;
              // Data a component receives: what its query selects of the object is more than the component reads (other
              // readers add theirs) in some of the queries that render it, maybe not in each: its own reads are what is sure.
              const counted = source.root.kind === 'fragment'
                ? ` (Checked against what ${source.root.name} (${basename(source.root.file)}:${this.locate(source.root.file, source.root.start, source.root.end, '').line}) ` +
                  `selects of ${data.text}, the component's own reads: what other components read of the same object, in the queries that render it, ` +
                  'is not counted, as it may not be there in each of them.)'
                : '';
              // The read that selects it: through a check of the member where the data may be another one.
              const known = missing.member === undefined || (missing.at === '' && own === missing.member);
              const base = missing.at ? `${data.text}.${missing.at}` : data.text;
              const read = known
                ? `${data.text}.${missing.call}`
                : `${base}${missing.at ? '?' : ''}.__typename === '${missing.member}' ? ${base}.${missing.call.slice(missing.at ? missing.at.length + 1 : 0)} : null`;
              const literal = missing.at === '' && known && missing.member !== undefined
                ? `{ __typename: '${missing.member}', id: ${data.text}.id, ${first}: ${data.text}.${missing.call.startsWith(`${first}(`) ? missing.call : first} }`
                : `{ id: ${data.text}.id, ${first}: ${data.text}.${missing.call.startsWith(`${first}(`) ? missing.call : first} }`;
              const where = missing.member === undefined ? '' : missing.at ? ` when its ${missing.at} is a ${missing.member}` : ` when it is a ${missing.member}`;
              const diagnostic = analysis.diagnostic('error', codes.insertValue, value.start, value.end,
                `${field.name}: ${data.text} in the value ${check.where} inserts into ${check.into} is query data ` +
                (missing.when !== undefined ? `that has "${missing.what}" only when ${missing.when}` : `without "${missing.what}"`) + ', which ' +
                `${reader.text} reads on the ${prefix}${field.name} of each item of that list${where}: without it the list cannot show the new object until ` +
                `the server answers. ${known ? `Read ${read}` : `Read it where ${data.text} comes from, ${read}`}${known ? ` where ${data.text} comes from` : ''}` +
                `${missing.when !== undefined ? ', where no condition is around the read' : ''} (so its query fetches it)` +
                (known ? `, or write ${field.name} as an object literal: ${literal}.` : '.') +
                (missing.when === undefined ? counted : ''), { recipe: 'data' });
              diagnostic.related = [this.locate(reader.file, reader.start, reader.end, `${missing.what.split('.').pop()} is read here`)];
              diagnostics.push(diagnostic);
              readers.add(source.root.file);
              break;
            }
          }
          if (written) {
            for (const nested of written) fill(nested, field.nested, `${prefix}${field.name}.`, abstract ? nested.type : undefined);
            continue;
          }
          const id = `${value.start}:${field.name}`;
          if (reported.has(id)) continue;
          reported.add(id);
          const reader = describe(field.readers[0]!);
          const type = definition ? String(definition.type) : '';
          const list = type.startsWith('[');
          const nullable = !type.endsWith('!');
          const what = `${prefix}${field.name}`;
          const message = `The value ${check.where} inserts into ${check.into} has no "${what}", which ${reader.text} reads on ${prefix ? `the ${prefix.slice(0, -1)} of each item` : `each ${value.type}`} ` +
              `of that list${prefix && member !== undefined ? ` when it is a ${member}` : ''}: without it the list cannot show the new object until the server answers. Write ${field.name} in it` +
              (field.args ? ' (once: a new object has the same value whatever arguments it is read with)' : '') +
              (list ? `: ${field.name}: [] for none yet, or its items (object literals, or xs.map((x) => ({ ... })))` : nullable ? `, or ${field.name}: null` : '') +
              '. (Other lists of the same type show it only where it has every field their items read.)';
          const diagnostic = analysis.diagnostic('error', codes.insertValue, value.start, value.end, message, { recipe: 'fill' });
          diagnostic.related = [this.locate(reader.file, reader.start, reader.end, `${field.name} is read here`)];
          diagnostics.push(diagnostic);
        }
      };
      for (const value of check.values) fill(value, sources, '');
    }
    return { diagnostics, readers: [...readers] };
  }

  /**
   * What query data selects, as the document of its query sends it (what the query's readers
   * read merged in), or for data a fragment receives, as the fragment and those it spreads
   * select it. Undefined where the compiler does not know (a mutation's result).
   */
  private dataView(source: DataSource, itemFields: (sources: readonly Source[], type: string) => ReadonlyMap<string, { name: string; nested: Source[]; readers: Source[] }>): DataView | undefined {
    const { root, path } = source;
    if (root.kind === 'fragment') {
      // The sets at the path, inline fragments included.
      let sets: SelectionSet[] = [root.set];
      for (const key of path) {
        const next: SelectionSet[] = [];
        const visit = (set: SelectionSet) => {
          const field = set.fields.get(key);
          if (field?.set) next.push(field.set);
          for (const inline of set.inline.values()) visit(inline);
        };
        sets.forEach(visit);
        sets = next;
      }
      /** The guards of a field every read of it is under, as code. */
      const when = (readers: readonly Source[]) => {
        const guards = readers.map((reader) => reader.set.fields.get(reader.path[reader.path.length - 1]!)?.cond);
        if (guards.some((guard) => !guard)) return undefined;
        // `guard:[0,"show"]`: the prop `show` is true; `not:` false; a value every query computes (ambient) holds.
        const words = (key: string) => {
          const at = key.indexOf(':');
          const [use, rest] = [key.slice(0, at), key.slice(at + 1)];
          if (use === 'ambient') return `${rest.startsWith('false') ? 'a value every query computes is false' : 'a value every query computes is true'}`;
          try {
            const [index, ...path] = JSON.parse(rest) as [number, ...string[]];
            return `${path.length ? path.join('.') : `argument ${index + 1}`} is ${use === 'not' ? 'false' : 'true'}`;
          } catch {
            return key;
          }
        };
        return [...new Set(guards.flatMap((guard) => [...guard!].map(words)))].join(' or ');
      };
      const view = (sources: readonly Source[]): DataView => ({
        fields: (type) => new Map([...itemFields(sources, type)].map(([key, field]) => [key, { name: field.name, nested: view(field.nested), when: when(field.readers) }])),
      });
      return view(sets.map((set) => ({ set, root, path })));
    }
    if (root.operation !== 'query') return undefined;
    const document = parse(this.link(root).document);
    const fragments = new Map(document.definitions.flatMap((definition) => (definition.kind === Kind.FRAGMENT_DEFINITION ? [[definition.name.value, definition] as const] : [])));
    const operation = document.definitions.find((definition) => definition.kind === Kind.OPERATION_DEFINITION);
    if (!operation || operation.kind !== Kind.OPERATION_DEFINITION) return undefined;
    /** The fields of these selection sets by response key, through the fragments whose type condition holds for `type` (any, without one). */
    const collect = (sets: readonly SelectionSetNode[], type: string | undefined) => {
      // `when`: the conditions of the selections of a field, undefined once one has none.
      const out = new Map<string, { name: string; sets: SelectionSetNode[]; when: string[] | undefined }>();
      /** `@include(if: $a)` / `@skip(if: $a)` of a selection, as words, within those of what it is in. */
      const condition = (node: { readonly directives?: readonly DirectiveNode[] | undefined }, outer: string | undefined) => {
        const own = (node.directives ?? []).flatMap((directive) => {
          const test = directive.arguments?.find((argument) => argument.name.value === 'if')?.value;
          const text = test?.kind === Kind.VARIABLE ? `$${test.name.value}` : test ? print(test) : '';
          return directive.name.value === 'include' ? [`${text} is true`] : directive.name.value === 'skip' ? [`${text} is false`] : [];
        });
        return own.length || outer !== undefined ? [...(outer === undefined ? [] : [outer]), ...own].join(' and ') : undefined;
      };
      const applies = (condition: string | undefined) => !condition || type === undefined || condition === type || this.schema.possibleTypes(condition).includes(type);
      const visit = (set: SelectionSetNode, seen: ReadonlySet<string>, outer: string | undefined) => {
        for (const selection of set.selections) {
          const when = condition(selection, outer);
          if (selection.kind === Kind.FIELD) {
            const key = selection.alias?.value ?? selection.name.value;
            let at = out.get(key);
            if (!at) out.set(key, (at = { name: selection.name.value, sets: [], when: [] }));
            at.when = when === undefined || !at.when ? undefined : [...at.when, when];
            if (selection.selectionSet) at.sets.push(selection.selectionSet);
          } else if (selection.kind === Kind.INLINE_FRAGMENT) {
            if (applies(selection.typeCondition?.name.value)) visit(selection.selectionSet, seen, when);
          } else {
            const fragment = fragments.get(selection.name.value);
            if (fragment && !seen.has(fragment.name.value) && applies(fragment.typeCondition.name.value)) visit(fragment.selectionSet, new Set([...seen, fragment.name.value]), when);
          }
        }
      };
      for (const set of sets) visit(set, new Set(), undefined);
      return out;
    };
    let sets: SelectionSetNode[] = [operation.selectionSet];
    for (const key of path) sets = collect(sets, undefined).get(key)?.sets ?? [];
    const view = (at: readonly SelectionSetNode[]): DataView => ({
      fields: (type) => new Map([...collect(at, type)].map(([key, field]) => [key, { name: field.name, nested: view(field.sets), when: field.when && [...new Set(field.when)].join(' or ') }])),
    });
    return view(sets);
  }

  /**
   * The `startPages()` calls a feed comes from, through the callers of the functions it is
   * handed to as a parameter (`<Add feed={feed} />`, and on through their own props) and the
   * providers of the contexts it is read from (`useContext(FeedContext)!`), with the modules
   * that says so and the first place it cannot be followed past, as written.
   */
  private feedsOf(origin: FeedOrigin): { pages: FeedOrigin['pages']; files: string[]; lost?: string | undefined; unprovided?: string | undefined } {
    const pages = new Map<string, FeedOrigin['pages'][number]>();
    const files = new Set<string>();
    const seen = new Set<string>();
    const quote = (text: string | undefined) => (text === undefined ? undefined : `"${text}"`);
    let lost = quote(origin.lost);
    /** The context `lost` is about when no component of the project provides it, for the advice. */
    let unprovided: string | undefined;
    const add = (from: FeedOrigin) => {
      for (const at of from.pages) pages.set(`${at.file}:${at.start}`, at);
    };
    const visit = (param: FeedOrigin['params'][number], hops: number) => {
      const fn = param.fn;
      const id = `${fn.getSourceFile().fileName}:${fn.pos}:${param.index}:${param.path.join('.')}`;
      if (seen.has(id)) return;
      seen.add(id);
      const sites = this.callSitesOf(fn);
      if (hops > MAX_CALLBACK_HOPS || !sites.length) {
        // Nothing in the project calls it (a library's component, an entry rendered by a framework): its callers are out of sight.
        lost ??= `the parameter at ${this.position(param.fn.parameters[param.index] ?? fn)}, which nothing in the project passes it`;
        return;
      }
      for (const site of sites) {
        const file = site.getSourceFile().fileName;
        files.add(file);
        const passed = this.analysisOf(file)?.feedsPassed(site, param.index, param.path);
        if (!passed) continue;
        follow(passed, hops + 1);
      }
    };
    // A feed read from a context: what each provider of the context gives as its value there.
    const visitContext = (context: NonNullable<FeedOrigin['contexts']>[number], hops: number) => {
      const { declaration, path } = context;
      const id = `${declaration.getSourceFile().fileName}:${declaration.pos}:${path.join('.')}`;
      if (seen.has(id)) return;
      seen.add(id);
      const name = (declaration.name as Ast.Identifier).text;
      const providers = this.contextProvidersOf(declaration);
      if (hops > MAX_CALLBACK_HOPS) {
        lost ??= `the context ${name}, past more providers than it follows`;
        return;
      }
      if (!providers.length) {
        if (lost === undefined) {
          lost = `the context ${name}, which no component of the project provides`;
          unprovided = name;
        }
        return;
      }
      for (const file of providers) {
        files.add(file);
        const provided = this.analysisOf(file)?.contextFeeds(declaration, path);
        if (provided) follow(provided, hops + 1);
      }
    };
    const follow = (from: FeedOrigin, hops: number) => {
      add(from);
      lost ??= quote(from.lost);
      for (const next of from.params) visit(next, hops);
      for (const next of from.contexts ?? []) visitContext(next, hops);
    };
    add(origin);
    for (const param of origin.params) visit(param, 0);
    for (const context of origin.contexts ?? []) visitContext(context, 0);
    return { pages: [...pages.values()], files: [...files], lost, unprovided };
  }

  /** The list of a feed's pages operation whose items are of `type` (a connection's nodes): the first one, depth first. */
  private feedList(pages: OperationIR, type: string): { source: Source; type: string } | undefined {
    const visit = (set: SelectionSet, path: readonly string[]): { source: Source; type: string } | undefined => {
      for (const field of set.fields.values()) {
        if (!field.set) continue;
        const at = [...path, field.key];
        const definition = this.schema.field(set.type, field.name);
        if (definition) {
          const printed = String(definition.type);
          const named = getNamedType(definition.type).name;
          if ((printed.startsWith('[') && named === type) || this.isConnectionOf(named, type)) return { source: { set: field.set, root: pages, path: at }, type: named };
        }
        const found = visit(field.set, at);
        if (found) return found;
      }
      for (const inline of set.inline.values()) {
        const found = visit(inline, path);
        if (found) return found;
      }
      return undefined;
    };
    return visit(pages.set, []);
  }

  private isConnectionOf(connection: string, node: string): boolean {
    const edges = this.schema.field(connection, 'edges');
    if (!edges || !String(edges.type).startsWith('[')) {
      const nodes = this.schema.field(connection, 'nodes');
      return !!nodes && String(nodes.type).startsWith('[') && getNamedType(nodes.type).name === node;
    }
    const edge = getNamedType(edges.type).name;
    const nodeField = this.schema.field(edge, 'node');
    return !!nodeField && getNamedType(nodeField.type).name === node;
  }

  private keyFields = new Map<string, readonly string[]>();

  /** The configured key fields a type has, without arguments. */
  keyFieldsOf(type: string): readonly string[] {
    let keys = this.keyFields.get(type);
    if (!keys) {
      keys = keyFieldsOf(this.schema, this.config.keyFields, type);
      this.keyFields.set(type, keys);
    }
    return keys;
  }

  /**
   * The fields that find an object on screen for an optimistic value: the configured
   * key fields, or `id` when the config turns adding them to selections off.
   */
  identityOf(type: string): readonly string[] {
    return this.config.keyFields.length ? this.keyFieldsOf(type) : identityFields(this.schema, [], type);
  }

  /** Brings the compiler up to date with file changes. Invalidates all analyses. */
  update(options: UpdateOptions = {}): void {
    for (const [file, text] of Object.entries(options.overlay ?? {})) this.overlay.set(file, text);
    // Snapshots keep earlier overlays, so a file that changed on disk has to be
    // overlaid again with what is there now.
    for (const file of options.deleted ?? []) this.overlay.delete(file);
    for (const file of options.changed ?? []) {
      if (!this.overlay.has(file)) continue;
      if (existsSync(file)) this.overlay.set(file, readFileSync(file, 'utf8'));
      else this.overlay.delete(file);
    }
    const edited = [...(options.changed ?? []), ...Object.keys(options.overlay ?? {})];
    const local = edited.length > 0 && !options.created?.length && !options.deleted?.length && edited.every((file) => this.isProjectSource(file));
    const changes = local ? edited : [];
    // Both sides of an import edit count: a caller may stop reading one module and start reading another.
    this.invalidateFieldContributions(changes);
    const previousFiles = this.queryFields.initialized ? this.programFiles() : undefined;
    const previous = this.snapshot;
    this.snapshot = previous.update({
      fileNotifications:
        options.changed?.length || options.created?.length || options.deleted?.length
          ? { changed: [...(options.changed ?? [])], created: [...(options.created ?? [])], deleted: [...(options.deleted ?? [])] }
          : undefined,
      fileSystem: this.overlay.size ? this.backend.fs.createFileSystemLayer([...this.overlay]) : undefined,
      ensurePrograms: true,
    });
    previous.dispose();
    if (!local) this.callers.resetResolutions();
    this.bind();
    if (previousFiles) {
      const next = this.programFiles();
      if (previousFiles.length !== next.length || previousFiles.some((file, i) => file !== next[i])) this.queryFields.invalidate();
      else this.invalidateFieldContributions(changes);
    }
    if (!this.queryFields.initialized) {
      this.projectWideLookup = false;
      this.searchedMembers.clear();
      this.callerNames.clear();
      this.watchesImporters.clear();
    }
  }

  /** Re-reads the schema and regenerates the schema module. */
  reloadSchema(): void {
    this.schema = SchemaModel.fromFiles(this.config.schema, this.config.later);
    this.writeSchemaModule();
    // The companions (graphql.cache.ts) change with the schema too.
    this.update({ changed: generatedFiles(this.config, this.schema).map((file) => file.path).filter((path) => existsSync(path)) });
  }

  close(): void {
    this.snapshot.dispose();
    this.api.close();
  }

  private isProjectSource(file: string): boolean {
    return /\.[cm]?[jt]sx?$/.test(file) && !/\.d\.[cm]?ts$/.test(file) && !file.includes('/node_modules/') && file !== this.config.output;
  }

  /**
   * Every file of the project outside `node_modules`: its sources, declaration files and
   * the generated schema module (what a copy of the project needs to compile).
   */
  projectFiles(): string[] {
    return this.programFiles().filter((file) => !file.includes('/node_modules/'));
  }

  private programFiles(): readonly string[] {
    return this.filesInSnapshot ??= this.program.getSourceFileNames();
  }

  /** Source files of the project that may contain selections. */
  sourceFiles(): string[] {
    return this.programFiles()
      .filter((file) => !file.includes('/node_modules/') && !/\.d\.[cm]?ts$/.test(file) && file !== this.config.output);
  }

  private analysisOf(file: string): ModuleAnalysis | undefined {
    let analysis = this.analyses.get(file);
    if (analysis === undefined) {
      const sourceFile = this.program.getSourceFile(file);
      analysis = sourceFile && sourceFile.path !== this.generatedPath ? new ModuleAnalysis(this, sourceFile) : null;
      this.analyses.set(file, analysis);
      if (analysis && analysis.file !== file) this.analyses.set(analysis.file, analysis);
    }
    return analysis ?? undefined;
  }

  /**
   * The keys of its own a spread of a module's root reads under (see `KeyPlan` in link.ts),
   * where it is, and why: the read of another site on the same object. With `outer`, a
   * spread that passes the values of a site with keys on (any depth) reads under those.
   */
  siteKeys(root: RootIR, spread: SpreadNode): { renames: ReadonlyMap<string, string>; site: string; why: string } | undefined {
    const plan = this.linker.plan(root.file);
    const renames = plan.keyed.get(spread);
    if (!renames) return undefined;
    const position = (at: number) => {
      const analysis = this.analysisOf(root.file);
      const place = analysis?.run().diagnostic('error', '', at, at, '');
      return place ? `${basename(root.file)}:${place.line}:${place.column}` : basename(root.file);
    };
    const other = plan.against.get(spread);
    return {
      renames,
      site: position(spread.start),
      why: other ? `${other.field} is read on the same object at ${position(other.start)}` : 'another site reads the same fields on the same object',
    };
  }

  /** Whether a spread passes values of the root it is in on to its fragment (see `KeyPlan` in link.ts). */
  passesOn(spread: SpreadNode, child: FragmentIR, root: RootIR): boolean {
    return this.linker.forwards(spread, child, root);
  }

  /** Analyzes one module: its operations, fragments and diagnostics. */
  analyze(file: string): ModuleAnalysis | undefined {
    return this.analysisOf(file)?.run();
  }

  entryFor(fn: FnNode): Entry | undefined {
    return this.analysisOf(fn.getSourceFile().fileName)?.entryOf(fn);
  }

  /** A second location for a diagnostic, with its line and column. */
  locate(file: string, start: number, end: number, message: string): RelatedLocation {
    const at = this.analysisOf(file)?.diagnostic('error', '', start, end, '');
    return { file, start, end, line: at?.line ?? 1, column: at?.column ?? 1, message };
  }

  summaryFor(fn: FnNode): readonly Returned[] {
    return this.analysisOf(fn.getSourceFile().fileName)?.summaryOf(fn) ?? [];
  }

  batch<T>(requests: readonly Generator<unknown, T, any>[]): T[] {
    if (!requests.length) return [];
    return this.api.batch(...(requests as unknown as Parameters<Sync.API['batch']>)) as T[];
  }

  fieldWritesFor(fn: FnNode): FieldWrites {
    return this.analysisOf(fn.getSourceFile().fileName)?.fieldWrites(fn) ?? { writes: [], callsNow: [] };
  }

  renderWritesFor(fn: FnNode): readonly AmbientWrite[] {
    return this.analysisOf(fn.getSourceFile().fileName)?.renderWrites(fn) ?? [];
  }

  opaqueFor(fn: FnNode, depth: number): OpaqueRun {
    // A function no module analysis has: out of sight.
    return this.analysisOf(fn.getSourceFile().fileName)?.runsOpaque(fn, depth) ?? { opaque: true };
  }

  /**
   * The direct calls of a function across the project, each named by its caller's module
   * (`ModuleAnalysis.consumerBase` alone decides whether a call runs it). Only modules
   * that can name the function are asked: those whose text holds a name it is visible
   * under (its own, or one a module exports it as, found through export tables), and,
   * where a module exports it as `default` or `export =`, the modules importing that one
   * and those reading a `.default` property. See `CallerIndex` for why that is all of them.
   */
  consumersOf(fn: FnNode): readonly Consumer[] {
    const k = this.backend.ast.SyntaxKind;
    // Callers are found by declaration: the function itself, or what holds it.
    let name: string | undefined;
    // A name that is not written (`[key]() {}`) may be any name: every module is a candidate.
    let anyName = false;
    // A function literal handed to a call or a JSX attribute: only its own module can call it.
    let ownModule = false;
    // The function a `useAction(fn)` is called in, whose callers may get `run` from it.
    let action: Ast.Node | undefined;
    const isFn = (node: Ast.Node) => node.kind === k.FunctionDeclaration || node.kind === k.FunctionExpression || node.kind === k.ArrowFunction || node.kind === k.MethodDeclaration;
    const nameOf = (named: Ast.Node | undefined) => {
      if (named && (named.kind === k.Identifier || named.kind === k.StringLiteral || named.kind === k.NumericLiteral)) name = (named as Ast.Identifier).text;
      // A private name (`#use`) is only called in its own class, an unnamed function is found through export tables.
      else if (named && named.kind !== k.PrivateIdentifier) anyName = true;
    };
    if (fn.kind === k.FunctionDeclaration || fn.kind === k.MethodDeclaration) {
      nameOf(fn.name);
    } else {
      // A function literal, through what `calledFunctions` looks through.
      let child: Ast.Node = fn;
      let node = fn.parent;
      while (
        node &&
        (node.kind === k.ParenthesizedExpression || node.kind === k.NonNullExpression || node.kind === k.AsExpression ||
          node.kind === k.SatisfiesExpression || node.kind === k.TypeAssertionExpression ||
          (node.kind === k.ConditionalExpression && child !== (node as Ast.ConditionalExpression).condition))
      ) {
        child = node;
        node = node.parent;
      }
      // A definition's callback: found by the name of the definition (`issue` in `const issue = defineQuery(...)`).
      // A module-level `computed(fn)`: by the name of the signal, which other modules read.
      if (node?.kind === k.CallExpression && (same(this.analysisOf(fn.getSourceFile().fileName)?.definitionOf(node), fn) || this.isComputedOf(node, fn))) {
        node = node.parent;
        while (node && (node.kind === k.ParenthesizedExpression || node.kind === k.AsExpression || node.kind === k.SatisfiesExpression)) node = node.parent;
      }
      if (node?.kind === k.VariableDeclaration) {
        // A binding pattern's names are not followed to the function by any caller.
        const variable = node as Ast.VariableDeclaration;
        if (variable.name.kind === k.Identifier) name = (variable.name as Ast.Identifier).text;
      } else if (node?.kind === k.PropertyAssignment || node?.kind === k.PropertyDeclaration) {
        nameOf((node as Ast.PropertyAssignment).name);
      } else if (node?.kind === k.CallExpression && (node as Ast.CallExpression).expression.kind === k.Identifier &&
        ((node as Ast.CallExpression).expression as Ast.Identifier).text === 'useAction') {
        // `const [run] = useAction(fn)`: called through `run`, in its own module, or by the
        // callers of the function it is in, which may hand `run` back (`return { run, pending }`).
        let owner = node.parent;
        while (owner && !isFn(owner)) owner = owner.parent;
        if (owner) {
          action = owner;
          const named = (owner as Ast.FunctionDeclaration).name;
          if (owner.kind === k.FunctionDeclaration) nameOf(named);
          else {
            let held = owner.parent;
            while (held && (held.kind === k.ParenthesizedExpression || held.kind === k.AsExpression || held.kind === k.SatisfiesExpression || held.kind === k.CallExpression)) held = held.parent;
            if (held?.kind === k.VariableDeclaration && (held as Ast.VariableDeclaration).name.kind === k.Identifier) name = ((held as Ast.VariableDeclaration).name as Ast.Identifier).text;
          }
        }
      } else if (
        ((node?.kind === k.CallExpression || node?.kind === k.NewExpression) && (node as Ast.CallExpression).arguments?.some((argument) => same(argument, child))) ||
        (node?.kind === k.JsxExpression && same((node as Ast.JsxExpression).expression, child))
      ) {
        // `todos.map((t) => ...)`, `<Row render={(t) => ...} />`: a call of another module
        // runs a function only by a name that leads to its declaration, through `const`s
        // and properties of object literals (`ModuleAnalysis.callsFunction`), and no name
        // leads to a literal written as an argument: only its own module can call it.
        ownModule = true;
      } else if (node?.kind !== k.ExportAssignment) {
        anyName = true;
      }
    }
    const key = `${fn.getSourceFile().fileName}:${fn.pos}:${fn.end}:${fn.kind}`;
    const cached = this.consumers.get(key);
    if (cached) return cached;
    const found = new Map<string, Consumer & { start: number }>();
    const files = ownModule
      ? [fn.getSourceFile().fileName]
      : this.modulesNaming(fn, name, anyName, (declaration) => this.denotes(declaration, fn) || (!!action && this.denotes(declaration, action as FnNode)));
    for (const file of files) {
      // The caller's module decides whether it reads through the call, and names it.
      const analysis = this.analysisOf(file);
      if (!analysis) continue;
      for (const { base, start } of analysis.callersOf(fn)) found.set(`${analysis.file}#${base}`, { file: analysis.file, base, start });
      // Reads of a module-level `computed(fn)` in other modules.
      for (const { base, start } of analysis.computedReadersOf(fn)) found.set(`${analysis.file}#${base}`, { file: analysis.file, base, start });
    }
    this.liveReaders(fn, files, found);
    const consumers = sortConsumers(found);
    this.consumers.set(key, consumers);
    return consumers;
  }

  /**
   * The reads of a context that carries schema data across the project (`useContext(Ctx)`,
   * `use(Ctx)`, `<Ctx.Consumer>`), each named by its reader's module: its providers spread
   * them. Found like the callers of a function, by the names the context is visible under.
   */
  contextReadersOf(declaration: Ast.VariableDeclaration): readonly Consumer[] {
    const key = `context:${declaration.getSourceFile().fileName}:${declaration.pos}:${declaration.end}`;
    const cached = this.consumers.get(key);
    if (cached) return cached;
    const name = declaration.name.kind === this.backend.ast.SyntaxKind.Identifier ? (declaration.name as Ast.Identifier).text : undefined;
    const found = new Map<string, Consumer & { start: number }>();
    for (const file of this.modulesNaming(declaration, name, false, (other) => same(other, declaration))) {
      const analysis = this.analysisOf(file);
      if (!analysis) continue;
      for (const { base, start } of analysis.contextReadersOf(declaration)) found.set(`${analysis.file}#${base}`, { file: analysis.file, base, start });
    }
    const readers = sortConsumers(found);
    this.consumers.set(key, readers);
    return readers;
  }

  get signals(): boolean {
    return this.config.signals;
  }

  signalsFix(): Fix | undefined {
    const file = configFileOf(this.config);
    return file ? signalsFix(file, readFileSync(file, 'utf8')) : undefined;
  }

  liveOf(declaration: Ast.VariableDeclaration): LiveQuery | undefined {
    return this.analysisOf(declaration.getSourceFile().fileName)?.liveOf(declaration);
  }

  computedOf(declaration: Ast.VariableDeclaration): FnNode | undefined {
    return this.analysisOf(declaration.getSourceFile().fileName)?.computedOf(declaration);
  }

  /**
   * What reads a definition's result through its live queries (`const todo = api.live(definition, arg)`),
   * across the project: the references to each, named by their module.
   */
  private liveReaders(fn: FnNode, files: readonly string[], found: Map<string, Consumer & { start: number }>): void {
    for (const file of files) {
      const analysis = this.analysisOf(file);
      if (!analysis) continue;
      for (const live of analysis.livesOf(fn)) {
        const name = (live.name as Ast.Identifier).text;
        for (const reader of this.liveModules(live, name)) {
          const readers = this.analysisOf(reader);
          if (!readers) continue;
          for (const { base, start } of readers.liveReadersOf(live)) found.set(`${readers.file}#${base}`, { file: readers.file, base, start });
        }
      }
    }
  }

  /** Whether a call is the module-level `computed(fn)` a `const` holds. */
  private isComputedOf(call: Ast.Node, fn: FnNode): boolean {
    const k = this.backend.ast.SyntaxKind;
    let node = call.parent;
    while (node && (node.kind === k.ParenthesizedExpression || node.kind === k.AsExpression || node.kind === k.SatisfiesExpression)) node = node.parent;
    if (node?.kind !== k.VariableDeclaration) return false;
    return same(this.analysisOf(fn.getSourceFile().fileName)?.computedOf(node as Ast.VariableDeclaration), fn);
  }

  /** The modules that provide a context that carries schema data, whose queries its readers add to. */
  contextProvidersOf(declaration: Ast.VariableDeclaration): readonly string[] {
    const key = `${declaration.getSourceFile().fileName}:${declaration.pos}:${declaration.end}`;
    const cached = this.providers.get(key);
    if (cached) return cached;
    const name = declaration.name.kind === this.backend.ast.SyntaxKind.Identifier ? (declaration.name as Ast.Identifier).text : undefined;
    const files = new Set<string>();
    for (const file of this.modulesNaming(declaration, name, false, (other) => same(other, declaration))) {
      const analysis = this.analysisOf(file);
      if (analysis?.providesContext(declaration)) files.add(analysis.file);
    }
    const providers = [...files].sort();
    this.providers.set(key, providers);
    return providers;
  }

  contextFunctionsOf(declaration: Ast.VariableDeclaration, path: readonly string[]): Passed {
    const key = `${declaration.getSourceFile().fileName}:${declaration.pos}:${declaration.end}:${path.join('.')}`;
    const cached = this.contextFunctions.get(key);
    if (cached) return cached;
    // (Asked again while it is worked out, through a provider reading the context it provides: nothing more.)
    this.contextFunctions.set(key, { fns: [], params: [] });
    const out: Passed = { fns: [], params: [] };
    for (const file of this.contextProvidersOf(declaration)) {
      const passed = this.analysisOf(file)?.contextFunctions(declaration, path);
      if (!passed) continue;
      for (const fn of passed.fns) if (!out.fns.some((other) => same(other, fn))) out.fns.push(fn);
      out.params.push(...passed.params);
      out.unknown ??= passed.unknown;
    }
    this.contextFunctions.set(key, out);
    return out;
  }

  /**
   * The modules that can name a declaration: its own, those whose text holds a name it is
   * visible under (its own, or one a module exports it as, found through export tables),
   * and, where a module exports it as `default` or `export =`, the modules importing that
   * one and those reading a `.default` property. See `CallerIndex` for why that is all of them.
   */
  /**
   * The modules that may read a live query: those naming it, and those naming a module-level
   * alias of it or of its signals another module exports (`export const data = current.data`).
   */
  private liveModules(live: Ast.VariableDeclaration, name: string): string[] {
    this.projectWideLookup = true;
    const modules = new Set(this.modulesNaming(live, name, false, (other) => same(other, live)));
    const queue = [...modules];
    const seen = new Set<Ast.Node>();
    while (queue.length) {
      const file = queue.pop()!;
      for (const entry of this.exportsOf(file)) {
        const declaration = entry.declaration;
        if (seen.has(declaration)) continue;
        seen.add(declaration);
        const holder = this.analysisOf(declaration.getSourceFile().fileName)?.liveAliasOf(declaration);
        if (!holder || !same(holder.declaration, live)) continue;
        for (const reader of this.modulesNaming(declaration, entry.name, false, (other) => same(other, declaration))) {
          if (modules.has(reader)) continue;
          modules.add(reader);
          queue.push(reader);
        }
      }
    }
    return [...modules];
  }

  private modulesNaming(origin: Ast.Node, name: string | undefined, anyName: boolean, denotes: (declaration: Ast.Node) => boolean): string[] {
    const index = this.callerIndex();
    const source = origin.getSourceFile();
    if (anyName || source.isDeclarationFile || !source.externalModuleIndicator || source.moduleAugmentations.length || source.ambientModuleNames.length || source.fileName === this.config.output || source.fileName.includes('/node_modules/')) {
      this.projectWideLookup = true;
    }
    const names = new Set<string>();
    const visited = new Set<string>();
    const queue: string[] = [];
    const visit = (file: string) => {
      if (visited.has(file)) return;
      visited.add(file);
      queue.push(file);
    };
    const addName = (named: string) => {
      if (names.has(named)) return;
      names.add(named);
      // A number's spelling varies (`x[0x1]`); any other name that is not an identifier is written as a string.
      const identifier = isIdentifierName(named);
      if (identifier) {
        let origins = this.callerNames.get(named);
        if (!origins) this.callerNames.set(named, (origins = new Set()));
        origins.add(source.fileName);
      } else {
        this.projectWideLookup = true;
      }
      const files = identifier ? index.filesWith(named) : /^[0-9]/.test(named) ? index.allFiles() : index.filesContaining(named);
      for (const file of files) visit(file);
    };
    visit(origin.getSourceFile().fileName);
    if (name !== undefined) addName(name);
    if (anyName) for (const file of index.allFiles()) visit(file);
    while (queue.length) {
      const file = queue.pop()!;
      for (const entry of this.exportsOf(file)) {
        if (!denotes(entry.declaration)) continue;
        if (entry.name === 'default' || entry.name === 'export=') {
          this.projectWideLookup = true;
          // Imported without its name (`import x from`, `import x = require()`): by the modules importing this one.
          const importers = entry.module !== undefined ? index.importersOfSpecifier(entry.module) : index.importersOf(file);
          for (const importer of importers) visit(importer);
          for (const reader of index.filesWith(DEFAULT_READ)) visit(reader);
        } else {
          addName(entry.name);
        }
      }
    }
    return [...visited];
  }

  /**
   * Whether a declaration a module exports is `fn`, or holds it as callers follow one
   * (see `calledFunctions`): a `const`, `export =` / `export default` of an expression,
   * or a CommonJS assignment (`module.exports = useHook`).
   */
  private denotes(declaration: Ast.Node, fn: FnNode): boolean {
    if (same(declaration, fn)) return true;
    const k = this.backend.ast.SyntaxKind;
    const value =
      declaration.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer
      : declaration.kind === k.ExportAssignment ? (declaration as Ast.ExportAssignment).expression
      : declaration.kind === k.BinaryExpression ? (declaration as Ast.BinaryExpression).right
      : undefined;
    if (!value) return false;
    const analysis = this.analysisOf(declaration.getSourceFile().fileName);
    return !!analysis?.calledFunctions(value)?.some((other) => same(other, fn)) || same(analysis?.definitionOf(value), fn);
  }

  /**
   * What a module makes visible to other modules, by name: its exports (aliases
   * resolved to their declarations) and `export =`, the exports of namespaces it
   * declares (`M.renamed`), those of the ambient modules it declares (`module` is their
   * name), and the global declarations of a script or of `declare global`.
   */
  private exportsOf(file: string): readonly { name: string; declaration: Ast.Node; module?: string }[] {
    const known = this.exportTables.get(file);
    if (known) return known;
    const k = this.backend.ast.SyntaxKind;
    const { SymbolFlags } = this.backend.sync;
    type Entry = { name: string; declaration: Ast.Node; module?: string };
    const table: Entry[] = [];
    const push = (name: string, declaration: Ast.Node, module: string | undefined) =>
      table.push(module === undefined ? { name, declaration } : { name, declaration, module });
    const expanded = new Set<Ast.Node>();
    /** Pushes the exports of a module or namespace; false when it has no symbol (a script). */
    const addExports = (owner: Ast.Node, module: string | undefined): boolean => {
      const symbol = this.checker.getSymbolOfNode(owner);
      if (!symbol) return false;
      for (const exported of this.checker.getExportsOfModule(symbol)) {
        const target = exported.flags & SymbolFlags.Alias ? this.facts.aliased(exported) : exported;
        for (const handle of target?.declarations ?? []) {
          const declaration = handle.resolve();
          if (!declaration) continue;
          push(exported.name, declaration, module);
          // Its own namespace's members are visible as its properties, under their names.
          if (isNamespace(declaration) && declaration.getSourceFile().fileName === file) addNamespace(declaration);
        }
      }
      return true;
    };
    const isNamespace = (node: Ast.Node) => node.kind === k.ModuleDeclaration && (node as Ast.ModuleDeclaration).name.kind === k.Identifier;
    const addNamespace = (namespace: Ast.Node) => {
      if (expanded.has(namespace)) return;
      expanded.add(namespace);
      addExports(namespace, undefined);
    };
    const statementsOf = (declaration: Ast.ModuleDeclaration): readonly Ast.Statement[] =>
      declaration.body?.kind === k.ModuleBlock ? (declaration.body as Ast.ModuleBlock).statements : [];
    /** `export =` among a module's statements, which export tables leave out. */
    const addExportEquals = (statements: readonly Ast.Statement[], module: string | undefined) => {
      for (const statement of statements) {
        if (statement.kind === k.ExportAssignment && (statement as Ast.ExportAssignment).isExportEquals) push('export=', statement, module);
        // CommonJS: `module.exports = useHook`.
        if (statement.kind !== k.ExpressionStatement) continue;
        const assignment = (statement as Ast.ExpressionStatement).expression;
        if (assignment.kind !== k.BinaryExpression || (assignment as Ast.BinaryExpression).operatorToken.kind !== k.EqualsToken) continue;
        const left = (assignment as Ast.BinaryExpression).left;
        if (left.kind !== k.PropertyAccessExpression || (left as Ast.PropertyAccessExpression).name.text !== 'exports') continue;
        const object = (left as Ast.PropertyAccessExpression).expression;
        if (object.kind === k.Identifier && (object as Ast.Identifier).text === 'module') push('export=', assignment, module);
      }
    };
    /** Declarations that are global: in a script, or in `declare global`. */
    const addGlobals = (statements: readonly Ast.Statement[]) => {
      for (const statement of statements) {
        if (statement.kind === k.FunctionDeclaration && (statement as Ast.FunctionDeclaration).name) {
          push((statement as Ast.FunctionDeclaration).name!.text, statement, undefined);
        } else if (statement.kind === k.VariableStatement) {
          for (const declaration of (statement as Ast.VariableStatement).declarationList.declarations) {
            if (declaration.name.kind === k.Identifier) push((declaration.name as Ast.Identifier).text, declaration, undefined);
          }
        } else if (isNamespace(statement)) {
          push(((statement as Ast.ModuleDeclaration).name as Ast.Identifier).text, statement, undefined);
          addNamespace(statement);
        }
      }
    };
    const sourceFile = this.program.getSourceFile(file);
    if (sourceFile) {
      // A script has no module symbol (an ES or CommonJS module does): its declarations are global.
      const isModule = addExports(sourceFile, undefined);
      if (isModule) addExportEquals(sourceFile.statements, undefined);
      else addGlobals(sourceFile.statements);
      for (const statement of sourceFile.statements) {
        if (statement.kind !== k.ModuleDeclaration) continue;
        const declaration = statement as Ast.ModuleDeclaration;
        if (declaration.name.kind === k.StringLiteral) {
          const module = (declaration.name as Ast.StringLiteral).text;
          addExports(declaration, module);
          addExportEquals(statementsOf(declaration), module);
        } else if (isModule && (declaration.name as Ast.Identifier).text === 'global') {
          addGlobals(statementsOf(declaration));
        }
      }
    }
    this.exportTables.set(file, table);
    return table;
  }

  /** The caller index, brought up to date with this snapshot's files. */
  private callerIndex(): CallerIndex {
    if (!this.indexFresh) {
      this.callers.refresh(this.program, this.api);
      this.indexFresh = true;
    }
    return this.callers;
  }

  /** The caller index of the current program, for questions about one part of the project (see scope.ts). */
  callerIndexOfProgram(): CallerIndex {
    return this.callerIndex();
  }

  position(node: Ast.Node): string {
    const file = node.getSourceFile().fileName;
    const at = this.analysisOf(file)?.diagnostic('error', '', node.getStart(node.getSourceFile()), node.end, '');
    return at ? `${basename(file)}:${at.line}:${at.column}` : basename(file);
  }

  /**
   * Where a function is called or rendered in the project, found through its declaration:
   * the function itself, or the const it is assigned to, also when wrapped in a library
   * call (`const Row = memo(function Row() { ... })`).
   */
  private callSitesOf(fn: FnNode): readonly (Ast.CallExpression | Ast.NewExpression | Ast.JsxSelfClosingElement | Ast.JsxOpeningElement)[] {
    const k = this.backend.ast.SyntaxKind;
    const key = `${fn.getSourceFile().fileName}:${fn.pos}:${fn.end}`;
    const cached = this.callSites.get(key);
    if (cached) return cached;
    let declaration: Ast.Node | undefined = fn;
    if (fn.kind === k.ArrowFunction || fn.kind === k.FunctionExpression) {
      let node = fn.parent;
      while (
        node &&
        (node.kind === k.ParenthesizedExpression || node.kind === k.AsExpression || node.kind === k.SatisfiesExpression ||
          node.kind === k.CallExpression)
      ) {
        node = node.parent;
      }
      declaration = node && node.kind === k.VariableDeclaration ? node : undefined;
    }
    const sites: (Ast.CallExpression | Ast.NewExpression | Ast.JsxSelfClosingElement | Ast.JsxOpeningElement)[] = [];
    if (declaration) this.projectWideLookup = true;
    for (const usage of declaration ? this.languageService.getSignatureUsage(declaration) : []) {
      const call = usage.call?.resolve();
      if (call && (call.kind === k.CallExpression || call.kind === k.NewExpression)) {
        sites.push(call as Ast.CallExpression);
        continue;
      }
      // JSX: the reference is the tag name.
      const name = usage.name.resolve();
      const element = name?.parent;
      if (element && (element.kind === k.JsxSelfClosingElement || element.kind === k.JsxOpeningElement) &&
          (element as Ast.JsxSelfClosingElement).tagName.pos === name.pos && (element as Ast.JsxSelfClosingElement).tagName.end === name.end) {
        sites.push(element as Ast.JsxSelfClosingElement);
      }
    }
    this.callSites.set(key, sites);
    return sites;
  }

  /**
   * The keys the calls of a function pass at `index` (`by('text')` for `by(key)`), for a computed
   * key read through that parameter: undefined unless a declaration or `const` names the function
   * and every reference to it besides imports, exports and `typeof` is a call passing a key the
   * compiler can tell (`ModuleAnalysis.keysAt`).
   */
  keysPassed(fn: FnNode, index: number): string[] | undefined {
    const k = this.backend.ast.SyntaxKind;
    const declaration = this.namingDeclaration(fn);
    if (!declaration) return undefined;
    const keys = new Set<string>();
    this.projectWideLookup = true;
    for (const usage of this.languageService.getSignatureUsage(declaration)) {
      const call = usage.call?.resolve();
      if (call?.kind === k.CallExpression) {
        const found = this.analysisOf(call.getSourceFile().fileName)?.keysAt(call as Ast.CallExpression, index, fn.parameters[index]?.initializer);
        if (!found) return undefined;
        for (const key of found) keys.add(key);
        continue;
      }
      if (!this.notAUse(usage.name.resolve())) return undefined;
    }
    return keys.size ? [...keys].sort() : undefined;
  }

  /** The declaration or `const` that names a function, for `getSignatureUsage`: undefined for a method or a callback. */
  private namingDeclaration(fn: FnNode): Ast.Node | undefined {
    const k = this.backend.ast.SyntaxKind;
    if (fn.kind === k.FunctionDeclaration) return (fn as Ast.FunctionDeclaration).name ? fn : undefined;
    if (fn.kind !== k.ArrowFunction && fn.kind !== k.FunctionExpression) return undefined;
    let node = fn.parent;
    while (node && (node.kind === k.ParenthesizedExpression || node.kind === k.AsExpression || node.kind === k.SatisfiesExpression)) node = node.parent;
    return node?.kind === k.VariableDeclaration && (node as Ast.VariableDeclaration).name.kind === k.Identifier ? node : undefined;
  }

  /** Whether a reference to a function uses it: not its own name, an import or export of it, or `typeof` it. */
  private notAUse(name: Ast.Node | undefined): boolean {
    const k = this.backend.ast.SyntaxKind;
    const parent = name?.parent;
    if (!name || !parent) return true;
    return parent.kind === k.ImportSpecifier || parent.kind === k.ExportSpecifier || parent.kind === k.ImportClause || parent.kind === k.TypeQuery ||
      parent.kind === k.ExportAssignment || ((parent.kind === k.FunctionDeclaration || parent.kind === k.VariableDeclaration) &&
      (parent as Ast.FunctionDeclaration).name?.pos === name.pos);
  }

  /**
   * Where what a function of the project returns may be changed out of sight, for a list or
   * object it returns (`return columns`): undefined when every reference to the function is a
   * call whose result is only read (`ModuleAnalysis.unreadUse` at each call), else the first that
   * is not. A function no declaration or `const` names (a method, a callback) is referenced where
   * the compiler does not look: the function itself.
   */
  returnedUse(fn: FnNode): Ast.Node | undefined {
    const k = this.backend.ast.SyntaxKind;
    const key = `${fn.getSourceFile().fileName}:${fn.pos}:${fn.end}`;
    if (this.returnedUses.has(key)) return this.returnedUses.get(key) ?? undefined;
    this.returnedUses.set(key, null);
    const declaration = this.namingDeclaration(fn);
    let use: Ast.Node | undefined = declaration ? undefined : fn;
    if (declaration) this.projectWideLookup = true;
    for (const usage of declaration ? this.languageService.getSignatureUsage(declaration) : []) {
      if (use) break;
      const call = usage.call?.resolve();
      const name = usage.name.resolve();
      if (call?.kind === k.CallExpression) {
        use = this.analysisOf(call.getSourceFile().fileName)?.resultUse(call as Ast.CallExpression) ?? undefined;
        continue;
      }
      // Its own name, an import or export of it, `typeof` it: no use of what it returns.
      if (!this.notAUse(name)) use = name;
    }
    this.returnedUses.set(key, use ?? null);
    return use;
  }

  listWriter(variable: Ast.VariableDeclaration, elsewhere = false): Ast.Node | undefined {
    const home = variable.getSourceFile().fileName;
    const key = `${home}:${variable.pos}:${variable.end}${elsewhere ? ':elsewhere' : ''}`;
    if (this.listWriters.has(key)) return this.listWriters.get(key);
    const name = variable.name.kind === this.backend.ast.SyntaxKind.Identifier ? (variable.name as Ast.Identifier).text : undefined;
    let writer: Ast.Node | undefined;
    // Every module that can name it, in a stable order: the one named in a message does not depend on the request.
    for (const file of this.modulesNaming(variable, name, false, (other) => same(other, variable)).sort()) {
      if (elsewhere && file === home) continue;
      // (The generated schema module has no analysis, and writes nothing of the project.)
      writer = this.analysisOf(file)?.writesList(variable);
      if (writer) break;
    }
    // A module that loads it with `import()` or `require()` may change it under any name.
    if (!writer) {
      this.watchesImporters.add(home);
      for (const file of [...this.callerIndex().importersOf(home)].sort()) {
        if (file === home) continue;
        writer = this.analysisOf(file)?.dynamicLoadOf(home);
        if (writer) break;
      }
    }
    this.listWriters.set(key, writer);
    return writer;
  }

  exportsNamed(file: string, name: string): readonly Ast.Node[] {
    return this.exportsOf(file).filter((entry) => entry.name === name && entry.module === undefined).map((entry) => entry.declaration);
  }

  mapUse(variable: Ast.VariableDeclaration): { node: Ast.Node; changed: boolean } | 'unseen' | undefined {
    const home = variable.getSourceFile().fileName;
    const key = `${home}:${variable.pos}:${variable.end}`;
    if (this.mapUses.has(key)) return this.mapUses.get(key);
    const name = variable.name.kind === this.backend.ast.SyntaxKind.Identifier ? (variable.name as Ast.Identifier).text : undefined;
    let use: { node: Ast.Node; changed: boolean } | 'unseen' | undefined;
    // Every module that can name it, in a stable order: the one named in a message does not depend on the request.
    for (const file of this.modulesNaming(variable, name, false, (other) => same(other, variable)).sort()) {
      use = this.analysisOf(file)?.mapUseIn(variable);
      if (use) break;
    }
    if (!use) {
      for (const file of [...this.callerIndex().importersOf(home)].sort()) {
        if (file === home) continue;
        const load = this.analysisOf(file)?.dynamicLoadOf(home);
        if (load) {
          use = { node: load, changed: true };
          break;
        }
      }
    }
    this.mapUses.set(key, use);
    return use;
  }

  membersNamed(name: string): readonly Member[] {
    // A structural implementation or prototype write can be declared in an unrelated module,
    // including the first implementation of a member for which the old search found none.
    this.searchedMembers.add(name);
    const cached = this.memberIndex.get(name);
    if (cached) return cached;
    const members: Member[] = [];
    // Every module that mentions the name, in a stable order. (A prototype set and a write of a name
    // the compiler cannot tell are indexed under names no code spells: the built-ins that make them.)
    const words = name === '__proto__' ? ['__proto__', 'setPrototypeOf'] : name === '\0any' ? ['defineProperty', 'defineProperties', 'assign'] : [name];
    const files = new Set(words.flatMap((word) => [...this.callerIndex().filesWith(word)]));
    for (const file of [...files].sort()) members.push(...(this.analysisOf(file)?.membersNamed(name) ?? []));
    this.memberIndex.set(name, members);
    return members;
  }

  memberFunctions(member: Member): Passed {
    return this.analysisOf(member.member.getSourceFile().fileName)?.memberFunctions(member) ?? { fns: [], params: [], unknown: member.member };
  }

  returnedValues(fn: FnNode, name: string, depth: number): PropertyValues | undefined {
    return this.analysisOf(fn.getSourceFile().fileName)?.returnedValues(fn, name, depth);
  }

  heldValues(variable: Ast.VariableDeclaration, name: string, depth: number): PropertyValues | undefined {
    return this.analysisOf(variable.getSourceFile().fileName)?.heldValues(variable, name, depth);
  }

  bindersOf(fn: FnNode, index: number, path: readonly string[]): Binders {
    const key = `${fn.getSourceFile().fileName}:${fn.pos}:${fn.end}:${index}:${path.join('.')}`;
    const cached = this.binders.get(key);
    if (cached) return cached;
    const found = new Map<string, FnNode>();
    const seen = new Set<string>();
    let overflow = false;
    let unknown: Ast.Node | undefined;
    const k = this.backend.ast.SyntaxKind;
    // Callbacks passed on (`<Row onSelect={onSelect} />`) lead to the callers of the component passing them.
    const visit = (callee: FnNode, at: number, into: readonly string[], hops: number) => {
      const id = `${callee.getSourceFile().fileName}:${callee.pos}:${at}:${into.join('.')}`;
      if (seen.has(id)) return;
      seen.add(id);
      if (hops > MAX_CALLBACK_HOPS) {
        overflow = true;
        return;
      }
      const sites = this.callSitesOf(callee);
      const passes = sites.map((site) => this.analysisOf(site.getSourceFile().fileName)?.callbacksPassed(site, at, into));
      // A function literal nothing names: the call it is handed to calls it (`columns.map((column) => ...)`).
      if (!sites.length && (callee.kind === k.ArrowFunction || callee.kind === k.FunctionExpression)) {
        passes.push(this.analysisOf(callee.getSourceFile().fileName)?.literalBinders(callee, at, into));
      }
      // `(read = (todo) => todo.text) => ...`: a call that passes nothing there runs the default.
      if (!into.length) passes.push(this.analysisOf(callee.getSourceFile().fileName)?.parameterDefault(callee, at));
      for (const passed of passes) {
        for (const binder of passed?.fns ?? []) found.set(`${binder.getSourceFile().fileName}:${binder.pos}:${binder.end}`, binder);
        for (const param of passed?.params ?? []) visit(param.fn, param.index, param.path, hops + 1);
        unknown ??= passed?.unknown;
      }
    };
    visit(fn, index, path, 0);
    // Spreads print in the order they are added: keep it independent of the language service.
    const fns = [...found.values()].sort((a, b) => {
      const [fa, fb] = [a.getSourceFile().fileName, b.getSourceFile().fileName];
      return fa < fb ? -1 : fa > fb ? 1 : a.pos - b.pos;
    });
    const binders: Binders = { fns, overflow, unknown };
    this.binders.set(key, binders);
    return binders;
  }

  /**
   * Modules whose documents embed reads of this one, besides those that spread its
   * fragments: the modules of functions it calls that return data of their own query,
   * and so on. A new call site does not make it a dependency of anything yet, so
   * watchers have to ask.
   */
  dependentsOf(file: string): string[] {
    const seen = new Set<string>();
    const visit = (current: string) => {
      for (const next of this.analyze(current)?.feeds ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        visit(next);
      }
    };
    visit(file);
    seen.delete(this.analysisOf(file)?.file ?? file);
    return [...seen].sort();
  }

  /**
   * What the compiled output of a module depends on, besides its own text. This is the
   * rule every build tool integration follows (watch files, cache keys, hot updates,
   * `nogql transform --json`), so it lives here alone:
   *
   * The output is computed from what the type checker says about the module and about
   * every module whose reads its operations contain (the components whose fragments it
   * spreads, the readers of its definitions and data contexts, the callers of its hooks:
   * `fragments` of its linked operations). What the checker says about a file can depend
   * on every file that file reaches through imports of values or types (a constant's
   * literal type, a type alias, the interface props extend, a re-export, an overload) and
   * on every file that declares something without being imported (a script, `declare
   * global`, `declare module`). Then there is the schema, the generated module and the
   * tsconfig, which says what the project's files are.
   *
   * So a module depends on the import closure of itself and of those modules, the global
   * files, the schema, the generated module and the tsconfig. This bounds what can
   * change its output; `BuildSession.affected` compiles the modules within the bound
   * again and reports those whose output did change.
   *
   * One more way a change reaches another module's output: a module whose own text does
   * not change can start (or stop) reading a definition, calling a hook, reading a
   * context, because a file it imports changed. It is not among the dependencies of the
   * module it starts feeding yet: `affectedBy` finds those.
   *
   * With `serverComponents`, a module that calls a hook also depends on the modules that
   * reach it through imports: whether one of them is a server module with no `'use
   * client'` module on the way decides whether the call is an error (NOGQL1185), and so
   * do the modules such a server module imports, which it can hand the module's functions
   * to (a component as a prop, a function to call). A module that starts importing it is
   * not among them yet: `affectedBy` finds those too, and the modules whose part of what
   * the server runs changed (see `ServerGraph.signatures`).
   */
  dependenciesOf(file: string, operations: readonly LinkedOperation[]): string[] {
    const self = this.analysisOf(file)?.file ?? file;
    // An insert's readers too: what they read is what its value has to have (see `insertDiagnostics`).
    const contributors = new Set([self, ...operations.flatMap((operation) => [...operation.fragments.map((fragment) => fragment.file), ...operation.dependencies])]);
    const out = new Set<string>();
    for (const contributor of contributors) for (const reached of this.importClosure(contributor)) out.add(reached);
    // A call that runs every implementation a type admits: any module of the project may add or drop one (a subclass of
    // another module, a class implementing an interface by its shape), whether or not this module reaches it.
    if ([...contributors].some((contributor) => this.analysisOf(contributor)?.typeDispatched)) {
      for (const project of this.callerIndex().projectFiles()) out.add(project);
    }
    if (this.dependsOnImporters(self)) {
      for (const importer of this.importersOf([self])) {
        out.add(importer);
        // A server module importing it can hand what it imports on as a value (a component as a
        // prop, a function to call): the modules it imports decide whether the server runs it.
        if (importer !== self && this.server().isServerModule(importer)) for (const reached of this.importClosure(importer)) out.add(reached);
      }
    }
    for (const global of this.callerIndex().globalFiles()) out.add(global);
    out.add(this.config.output);
    out.add(this.config.tsconfig);
    for (const schema of this.config.schema) out.add(schema);
    out.delete(self);
    out.delete(file);
    return [...out].sort();
  }

  /** The project files a file reaches through imports, itself included (every project file when imports could not be resolved). */
  private importClosure(file: string): ReadonlySet<string> {
    const known = this.closures.get(file);
    if (known) return known;
    const index = this.callerIndex();
    const reached = new Set<string>([file]);
    const queue = [file];
    while (queue.length) {
      const imports = index.importsOf(queue.pop()!);
      if (!imports) {
        const all = new Set<string>(index.projectFiles());
        all.add(file);
        this.closures.set(file, all);
        return all;
      }
      for (const target of imports) {
        if (reached.has(target)) continue;
        reached.add(target);
        queue.push(target);
      }
    }
    this.closures.set(file, reached);
    return reached;
  }

  /** Whether a module is a test, by the config's `tests` globs (see `isTestModule`). */
  isTest(file: string): boolean {
    return isTestModule(this.config, file);
  }

  /** Whether a module is a test that only tests import, directly or not. */
  testOnly(file: string): boolean {
    let known = this.testFiles.get(file);
    if (known === undefined) {
      known = this.isTest(file) && this.importersOf([file]).every((importer) => this.isTest(importer));
      this.testFiles.set(file, known);
    }
    return known;
  }

  /** A test's importers can change which implementations a structural call includes in its selections. */
  testOnlyForDispatch(file: string): boolean {
    if (this.isTest(file)) this.projectWideLookup = true;
    return this.testOnly(file);
  }

  /** The project files that reach one of these files through imports, these included. */
  importersOf(files: readonly string[]): string[] {
    const index = this.callerIndex();
    if (!this.reverseImports) {
      const reverse = new Map<string, Set<string>>();
      for (const file of index.projectFiles()) {
        const imports = index.importsOf(file);
        // Resolution failed: any file can import any other.
        if (!imports) return [...new Set([...files, ...index.projectFiles()])];
        for (const target of imports) {
          let importers = reverse.get(target);
          if (!importers) reverse.set(target, (importers = new Set()));
          importers.add(file);
        }
      }
      this.reverseImports = reverse;
    }
    const reached = new Set(files);
    const queue = [...files];
    while (queue.length) {
      for (const importer of this.reverseImports.get(queue.pop()!) ?? []) {
        if (reached.has(importer)) continue;
        reached.add(importer);
        queue.push(importer);
      }
    }
    // A global file is seen by every file without an import.
    if (files.some((file) => index.globalFiles().includes(file))) for (const file of index.projectFiles()) reached.add(file);
    return [...reached];
  }

  /**
   * The modules a change of these files can make another module's reads land in, besides
   * the modules whose dependencies list them (see `dependenciesOf`): the operations fed
   * by these files and by every module importing them, whose analysis can change with
   * them. Not these files themselves.
   */
  affectedBy(files: readonly string[]): string[] {
    const out = new Set<string>();
    const project = files.filter((file) => /\.[cm]?[jt]sx?$/.test(file) && !file.includes('/node_modules/'));
    for (const module of this.importersOf(project)) {
      if (!this.isProjectSource(module) || /\.d\.[cm]?ts$/.test(module)) continue;
      for (const dependent of this.dependentsOf(module)) out.add(dependent);
    }
    // What these files import now, directly or not, may have become a server module or a client one.
    if (this.config.serverComponents) {
      for (const file of project) {
        for (const reached of this.importClosure(file)) if (this.dependsOnImporters(reached)) out.add(reached);
      }
      // And what the server runs can reach a module through values (a component handed on as a
      // prop, a function returned): those whose part of the graph changed.
      const before = this.serverSignatures;
      if (before && project.length) {
        const now = this.server().signatures();
        for (const file of new Set([...before.keys(), ...now.keys()])) {
          if (before.get(file) !== now.get(file) && this.dependsOnImporters(file)) out.add(file);
        }
      }
    }
    // Their own text is what changes: whoever compiles them knows.
    for (const file of files) out.delete(this.analysisOf(file)?.file ?? file);
    return [...out].sort();
  }

  /** With `serverComponents`: whether a module's output depends on the modules importing it (see `dependenciesOf`). */
  private dependsOnImporters(file: string): boolean {
    if (!this.config.serverComponents || !this.isProjectSource(file) || /\.d\.[cm]?ts$/.test(file)) return false;
    const sourceFile = this.sourceFileOf(file);
    return !!sourceFile && this.server().dependsOnImporters(sourceFile);
  }

  /**
   * The source files the tsconfig names now, against those of the program: files created
   * or deleted since (or renamed: both), which nothing may have reported.
   */
  membership(): { created: string[]; deleted: string[] } {
    const parsed = this.api.parseConfigFile(this.config.tsconfig);
    const now = new Set(parsed.fileNames.filter((file) => !file.includes('/node_modules/')));
    const before = new Set(this.program.getRootFileNames().filter((file) => !file.includes('/node_modules/')));
    return {
      created: [...now].filter((file) => !before.has(file)),
      deleted: [...before].filter((file) => !now.has(file) && !existsSync(file)),
    };
  }

  /**
   * Directories a new file of the project can appear in, for watchers that only see the
   * files they are given: those the tsconfig's `include` patterns search (a plain file
   * name in it is no directory to watch), or without them in this tsconfig (the default,
   * or inherited through `extends`), the topmost directories of the project's files.
   */
  watchDirectories(includeMissing = false): string[] {
    const tsconfig = this.config.tsconfig;
    const base = dirname(tsconfig);
    const candidates = new Set<string>();
    const raw = this.api.parseConfigFile(tsconfig).raw as { include?: unknown } | undefined;
    const include = Array.isArray(raw?.include) ? raw.include.filter((pattern): pattern is string => typeof pattern === 'string') : undefined;
    for (const pattern of include ?? []) {
      // The part before the first segment with a wildcard.
      const segments = pattern.split(/[\\/]/);
      const fixed: string[] = [];
      for (const segment of segments) {
        if (/[*?]/.test(segment)) break;
        fixed.push(segment);
      }
      const path = resolve(base, ...fixed);
      if (fixed.length < segments.length || !/\.[cm]?[jt]sx?$/.test(path)) candidates.add(path);
    }
    if (!include) for (const file of this.program.getRootFileNames()) if (!file.includes('/node_modules/')) candidates.add(dirname(file));
    const sorted = [...candidates].sort((a, b) => a.length - b.length);
    const out: string[] = [];
    for (const directory of sorted) {
      if (out.some((parent) => directory === parent || directory.startsWith(parent.endsWith(sep) ? parent : parent + sep))) continue;
      if (includeMissing || existsSync(directory)) out.push(directory);
    }
    return out;
  }

  /**
   * Whether an operation can include a fragment. The analysis gives a function literal
   * passed straight to a call one when its parameter holds schema data; when that call is
   * an array method (`pages.flatMap((page) => page.list)`), whose callback the compiler
   * follows where it is passed, the reads land in the selection of the data it is called
   * with, and nothing ever spreads the fragment.
   */
  spreadable(fragment: FragmentIR): boolean {
    const analysis = this.analyze(fragment.file);
    if (!analysis || fragment.consumer || analysis.ownerOf(fragment).calledBy) return true;
    const k = this.backend.ast.SyntaxKind;
    const sourceFile = this.program.getSourceFile(fragment.file);
    if (!sourceFile) return true;
    const find = (node: Ast.Node): Ast.Node | undefined => {
      if (node.getStart(sourceFile) === fragment.start && node.end === fragment.end &&
          (node.kind === k.ArrowFunction || node.kind === k.FunctionExpression)) return node;
      if (node.pos > fragment.start || node.end < fragment.end) return undefined;
      return node.forEachChild(find);
    };
    let node = find(sourceFile);
    if (!node) return true;
    while (node.parent?.kind === k.ParenthesizedExpression) node = node.parent;
    const call = node.parent;
    if (!call || call.kind !== k.CallExpression) return true;
    const { expression, arguments: args } = call as Ast.CallExpression;
    // A wrapper (`memo((props) => ...)`) is seen through to a component that is rendered.
    if (expression.kind !== k.PropertyAccessExpression || !ARRAY_METHODS.has((expression as Ast.PropertyAccessExpression).name.text)) return true;
    return !args.some((argument) => argument.pos === node!.pos && argument.end === node!.end);
  }

  /**
   * An invalid document (NOGQL2003) at the code its invalid part comes from: the reads of
   * the fields the error names, or the arguments sent as the variable it names. Undefined
   * when none is found, and the error stays at the operation as unexplained.
   */
  private traceInvalid(operation: OperationIR, result: LinkResult, problem: LinkResult['problems'][number]): Diagnostic | undefined {
    const files = [...new Set([operation.file, ...result.fragments.map((fragment) => fragment.file)])];
    const sites: { file: string; start: number; end: number; text: string }[] = [];
    for (const origin of problem.origins ?? []) {
      for (const file of files) {
        const analysis = this.analysisOf(file);
        if (!analysis) continue;
        const text = analysis.sourceText;
        if ('variable' in origin) {
          for (const site of analysis.argumentSites) {
            if (site.root.name === origin.definition && site.variable?.name === origin.variable) sites.push({ file, start: site.start, end: site.end, text: text.slice(site.start, site.end) });
          }
        } else {
          for (const read of analysis.readsLandingAt(origin.definition, origin.path)) sites.push({ file, start: read.start, end: read.end, text: text.slice(read.start, read.end) });
        }
      }
    }
    const unique = sites.filter((site, index) => sites.findIndex((other) => other.file === site.file && other.start === site.start && other.end === site.end) === index);
    const [first, ...others] = unique;
    if (!first) return undefined;
    const name = operation.name;
    // GraphQL's own advice (aliases) is for whoever writes the document, which here is the compiler.
    const reason = problem.message.replace(/ Use different aliases on the fields to fetch both if this was intentional\.$/, '').replace(/\.?$/, '.');
    const conflict = /conflict because they return conflicting types/.test(reason);
    const diagnostic = this.analysisOf(first.file)!.diagnostic(
      'error',
      codes.invalidDocument,
      first.start,
      first.end,
      `${reason} It comes from "${first.text}" here${others.length ? ' (and the places listed as related)' : ''}, which the compiler builds this part of the query from.`,
      {
        recipe: 'read-in-own-query',
        help: conflict
          ? 'The field has a different type on the types this object can be, and one query cannot select it under one name with both: ' +
            'the compiler does not give each type its own alias yet. Read it where the object is narrowed to one type, in a component ' +
            `that starts a query of its own. \`nogql print ${name}\` shows the document.`
          : `Read this differently, so that the query no longer needs what GraphQL rejects. \`nogql print ${name}\` shows the document.`,
      },
    );
    if (others.length) diagnostic.related = others.map((site) => this.locate(site.file, site.start, site.end, `also part of it: "${site.text}"`));
    return diagnostic;
  }

  /** Per snapshot: whether a fragment's function can take the keys a site passes (see `takesKeys`). */
  private canTake = new Map<FragmentIR, boolean>();

  /**
   * Whether the function owning a fragment can take the response keys a JSX site passes it
   * (see `KeyPlan` in link.ts), from its own module alone: its fragment has value arguments,
   * it is not only ever called by its name in its module (a helper, which no element
   * renders), `keyParameter` says how it takes the prop, and no read of the fields whose
   * arguments it is passed is where the keys do not reach.
   */
  private canTakeKeys(fragment: FragmentIR): boolean {
    const known = this.canTake.get(fragment);
    if (known !== undefined) return known;
    let result = false;
    const analysis = this.analyze(fragment.file);
    const fn = analysis?.fragmentFunction(fragment);
    if (analysis && fn && this.linker.valueNames(fragment).size) {
      const k = this.backend.ast.SyntaxKind;
      let declared: Ast.Identifier | undefined;
      if (fn.kind === k.FunctionDeclaration) declared = (fn as Ast.FunctionDeclaration).name;
      else {
        let node = fn.parent;
        while (node && (node.kind === k.ParenthesizedExpression || node.kind === k.AsExpression || node.kind === k.SatisfiesExpression || node.kind === k.CallExpression)) node = node.parent;
        if (node?.kind === k.VariableDeclaration && (node as Ast.VariableDeclaration).name.kind === k.Identifier) declared = (node as Ast.VariableDeclaration).name as Ast.Identifier;
      }
      const parameter = analysis.keyParameter(fragment);
      result = !(declared && this.calledOnlyByName(fn, declared)) && !('reason' in parameter) && !analysis.keyReadsProblem(fragment, this.linker.dependentKeys(fragment));
    }
    this.canTake.set(fragment, result);
    return result;
  }

  /**
   * What the function owning a fragment does with the response keys a JSX site passes it
   * (see `KeyPlan` in link.ts): when it can take them (`canTakeKeys`), it reads the keys of
   * the fields whose arguments it is passed through them (`keys`) and passes them on at the
   * elements where it passes those arguments on to a child that can take them too
   * (`forwards`). It does whether or not a site passes any: without, the lookup finds none
   * and reads the key the compiler writes. So its compiled code depends on its own module
   * and those it imports, never on the modules rendering it: a compile of a component
   * analyses none of them (asking would analyse every module naming it, at every save).
   */
  private takesKeys(fragment: FragmentIR): { keys: ReadonlySet<string>; forwards: readonly number[] } | undefined {
    if (!this.canTakeKeys(fragment)) return undefined;
    const keys = this.linker.dependentKeys(fragment);
    const forwards: number[] = [];
    walkSelectionSets(fragment.set, (set) => {
      for (const spread of set.spreads.values()) {
        const child = this.analyze(spread.file)?.fragments.get(spread.name);
        if (child && spread.elements?.length && this.linker.forwards(spread, child, fragment) && this.canTakeKeys(child)) forwards.push(...spread.elements);
      }
    });
    return keys.size || forwards.length ? { keys, forwards } : undefined;
  }

  /**
   * Whether a function of a module is only ever reached by calling it by its name there: the
   * module does not export it, is not a script whose declarations are global, and mentions
   * the name nowhere but as the callee of a call (a mention as a value, a JSX tag, a property
   * or an export counts as another use, whatever it denotes).
   */
  private calledOnlyByName(fn: FnNode, declared: Ast.Identifier): boolean {
    const source = fn.getSourceFile();
    if (this.callerIndex().globalFiles().includes(source.fileName)) return false;
    if (this.exportsOf(source.fileName).some((entry) => this.denotes(entry.declaration, fn) || this.wraps(entry.declaration, fn))) return false;
    const k = this.backend.ast.SyntaxKind;
    const name = declared.text;
    let other = false;
    const visit = (node: Ast.Node): void => {
      if (other) return;
      if (node.kind === k.Identifier) {
        if ((node as Ast.Identifier).text !== name || same(node, declared)) return;
        const parent = node.parent;
        if (!(parent?.kind === k.CallExpression && same((parent as Ast.CallExpression).expression, node))) other = true;
        return;
      }
      node.forEachChild(visit);
    };
    visit(source);
    return !other;
  }

  /** A `const` holding a component through a wrapper (`memo(function Row() {})`, `forwardRef(...)`). */
  private wraps(declaration: Ast.Node, fn: FnNode): boolean {
    const k = this.backend.ast.SyntaxKind;
    if (declaration.kind !== k.VariableDeclaration) return false;
    let value = (declaration as Ast.VariableDeclaration).initializer;
    while (value && (value.kind === k.CallExpression || value.kind === k.ParenthesizedExpression || value.kind === k.AsExpression || value.kind === k.SatisfiesExpression)) {
      if (same(value, fn)) return true;
      value = value.kind === k.CallExpression ? (value as Ast.CallExpression).arguments[0] : (value as Ast.ParenthesizedExpression).expression;
    }
    return !!value && same(value, fn);
  }

  /** What a module's compiled code does with sites' own response keys (see `ModuleAnalysis.keyRewrites`). */
  private keySites(analysis: ModuleAnalysis): KeySites {
    const constants = this.linker.plan(analysis.file).elements;
    const takers = new Map<string, { keys: ReadonlySet<string>; forwards: readonly number[] }>();
    for (const fragment of analysis.fragments.values()) {
      const taker = this.takesKeys(fragment);
      if (taker) takers.set(fragment.name, taker);
    }
    return { constants, takers };
  }

  /** Resolves the fragments an operation spreads, across modules, into one document. */
  link(operation: OperationIR): LinkedOperation {
    const cached = this.links.get(operation);
    if (cached) return cached;
    if (operation.derived) {
      // Never sent: each parent's route has a pages operation of its own.
      const stub: LinkedOperation = {
        name: operation.name, kind: operation.operation, file: operation.file, document: '', sent: '', persistedDocument: '', id: '',
        variables: operation.variables, dependencies: [], fragments: [], typenames: [], guards: [], derived: true, diagnostics: [],
        feed: operation.feed && { type: operation.feed.type, via: operation.feed.via, parent: operation.feed.parent },
      };
      this.links.set(operation, stub);
      return stub;
    }

    const owner = this.analysisOf(operation.file)!;
    const test = this.testOnly(operation.file);
    const result = (test ? this.linker : this.appLinker).link(operation, this.config.fragmentArguments);
    // A read the analysis rejected (an argument it could not move to the query start, a
    // field called without its arguments) leaves the document incomplete: validating it
    // only repeats that error as a compiler bug. The error at the read is the one to fix.
    const rejected = [operation.file, ...result.fragments.map((fragment) => fragment.file)]
      .some((file) => this.analysisOf(file)?.run().diagnostics.some((diagnostic) => diagnostic.severity === 'error'));
    // Two parts with one label (`<Later>`): said below at each site, not as a document the compiler got wrong.
    const sameLabel = (problem: { code: string; message: string }) => problem.code === codes.invalidDocument && /"defer\(label:\)".*must be unique/.test(problem.message);
    const problems = (rejected ? result.problems.filter((problem) => problem.code !== codes.invalidDocument) : result.problems).filter((problem) => !sameLabel(problem));
    const diagnostics = problems.map((problem) => {
      if (problem.code === codes.invalidDocument && !problem.at && problem.origins) {
        const traced = this.traceInvalid(operation, result, problem);
        if (traced) return traced;
      }
      const at = problem.at;
      const analysis = at ? this.analysisOf(at.file) : undefined;
      // The site's own advice replaces the recipe's text; the recipe it names stays.
      const extra = [{ help: problem.help, recipe: problem.recipe, fix: problem.fix }] as ExtraArgs<Code>;
      const diagnostic = analysis && at
        ? analysis.diagnostic('error', problem.code, at.start, at.end, problem.message, ...extra)
        : owner.diagnostic('error', problem.code, operation.start, operation.end, problem.message, ...extra);
      if (problem.related) diagnostic.related = problem.related.map((related) => this.locate(related.file, related.start, related.end, related.message));
      return diagnostic;
    });
    // `<Later>` (see later.ts): where step 1 builds no part, and parts that bring nothing.
    let parts = result.problems.every(sameLabel) && result.document.includes('@defer') ? operationParts(this.schema.schema, result.document) : [];
    if (parts.length) {
      const files = [operation.file, ...result.fragments.map((fragment) => fragment.file)];
      const siteOf = (label: string) => {
        for (const file of new Set(files)) {
          const analysis = this.analysisOf(file);
          const site = analysis?.laterSites.find((candidate) => candidate.label === label);
          if (analysis && site) return { analysis, site };
        }
        return undefined;
      };
      const where = operation.operation !== 'query' ? `in a ${operation.operation}'s result`
        : owner.isFeed(operation) || operation.feed ? "in a feed's rows (startPages, definePages)" : undefined;
      if (where) {
        for (const part of parts) {
          const found = siteOf(part.label);
          if (!found) continue;
          const name = found.analysis.sourceText.slice(found.site.element.start + 1).match(/^[\w$.]+/)?.[0] ?? 'it';
          diagnostics.push(found.analysis.diagnostic('error', codes.laterNotBuilt, found.site.element.start, found.site.element.end,
            `A part that comes later ${where} is not built yet, so <Later> cannot defer <${name}>: ${operation.name} renders it there. ` +
            `Today, render <${name}> outside <Later> (it comes with the rest), or give the slow part a query of its own by id.`, { recipe: 'outside-later' }));
        }
        parts = [];
      } else {
        // One label on two parts (two modules of one name, as for fragments): the response cannot tell them apart.
        const twice = labelsTwice(result.document);
        const seen = new Set<string>();
        for (const part of parts) {
          if (twice.has(part.label) && seen.has(part.label)) {
            const sites = [...new Set(files)].flatMap((file) => {
              const analysis = this.analysisOf(file);
              return (analysis?.laterSites ?? []).filter((site) => site.label === part.label).map((site) => ({ analysis: analysis!, site }));
            });
            for (const [index, { analysis, site }] of sites.entries()) {
              const others = sites.filter((_, other) => other !== index).map((other) => relative(this.config.root, other.site.file));
              diagnostics.push(analysis.diagnostic('error', codes.duplicateName, site.element.start, site.element.end,
                `The part "${part.label}" of ${operation.name} is also deferred by ${[...new Set(others)].join(', ')}: a response's parts are told apart by their labels. ` +
                'The label is the function and component inside <Later>, after the module as fragment names have it: rename one of the functions or modules.'));
            }
          }
          seen.add(part.label);
        }
        for (const label of emptyParts(result.document)) {
          const found = siteOf(label);
          if (!found) continue;
          diagnostics.push(found.analysis.diagnostic('warning', codes.laterDefersNothing, found.site.element.start, found.site.element.end,
            `<Later> defers nothing for this site in ${operation.name}: every field ${found.site.fragment} selects is also read outside <Later>, ` +
            'so it comes with the first part. Read the slow fields only inside <Later>, or render the component without <Later>.', { recipe: 'component-inside' }));
        }
      }
    }
    // What tests read of an app operation's data: only what its document has (see test-reads.ts).
    if (!test && this.config.tests.length && !result.problems.length) diagnostics.push(...testReadProblems(this, operation, result.document));
    // What the inserts of a mutation write, against what their lists' items read.
    const inserted = operation.inserts ? this.insertDiagnostics(operation) : undefined;
    if (inserted) diagnostics.push(...inserted.diagnostics);

    // The manifest's text and the id's hash are of the bytes urql sends, so a server that checks
    // a text against its id (automatic persisted queries) accepts what arrives.
    // The test fragments that read something of this operation's data, which it leaves out.
    const reads = (set: SelectionSet) => set.fields.size > 0 || set.spreads.size > 0 || set.inline.size > 0;
    const leftOut = result.leftOut
      .filter((fragment) => reads(this.standIns.get(fragment)?.set ?? fragment.set))
      .map((fragment) => ({ name: fragment.name, file: fragment.file }));
    const sent = asSent(result.document);
    const persistedDocument = result.native ?? sent;
    const entities = mergeEntities(result.entities, operation.entities);
    const linked: LinkedOperation = {
      name: operation.name,
      kind: operation.operation,
      file: operation.file,
      document: result.document,
      sent,
      persistedDocument,
      id: createHash('sha256').update(persistedDocument).digest('hex'),
      variables: result.variables,
      // With the modules whose fragment was left out because they reported an error: `check` of this module names that error.
      dependencies: [...new Set([...result.fragments.map((fragment) => fragment.file), ...(inserted?.readers ?? []), ...result.failedModules])].filter((file) => file !== operation.file),
      fragments: result.fragments.map((fragment) =>
        result.merged.includes(fragment.name)
          ? { name: fragment.name, file: fragment.file, merged: true as const, into: result.mergedInto.get(fragment.name) ?? [] }
          : { name: fragment.name, file: fragment.file }),
      typenames: result.typenames,
      places: operation.operation === 'query' && !result.problems.length
        ? queryPlaces(this.schema, result.document, (type) => this.identityOf(type), this.config.refetch)
        : undefined,
      skip: operation.operation === 'query' && !result.problems.length ? skipInfo(result.document, this.schema.queryType!) : undefined,
      guards: !result.problems.length ? guardVariables(result.document) : [],
      ...(parts.length ? { parts } : {}),
      entities,
      directResultTypes: operation.operation === 'mutation' && entities && !result.problems.length
        ? mutationResultTypes(this.schema, result.document, entities)
        : undefined,
      ...(operation.patchWrites ? { patch: operation.patchWrites } : {}),
      ...(operation.refetch ? { refetch: operation.refetch } : {}),
      ...(operation.insertCall ? { inserts: true } : {}),
      ...(operation.removeCall ? { removes: operation.removeCall } : {}),
      annotated: result.annotated,
      feed: operation.feed && { type: operation.feed.type, via: operation.feed.via, parent: operation.feed.parent, path: operation.route?.path },
      pagedBy: operation.operation === 'query' && !result.problems.length && owner.isFeed(operation)
        ? pagedArguments(result.document, pageLists(this.schema, result.document, (type) => this.identityOf(type)))
        : undefined,
      ...(operation.operation === 'query' && owner.isPreviousFeed(operation) ? { direction: 'previous' as const } : {}),
      ...(test ? { test: true as const } : {}),
      ...(leftOut.length ? { leftOut } : {}),
      diagnostics,
    };
    if (result.sharedReads?.size) this.sharedReads.set(linked, result.sharedReads);
    this.links.set(operation, linked);
    if (result.routes.length) {
      linked.routes = result.routes.map((route) => ({ feed: route.feed.name, path: route.path, pages: this.link(route.pages), operation: route.pages, bind: route.bind }));
      for (const route of linked.routes) diagnostics.push(...route.pages.diagnostics);
    }
    this.linkBindings.set(linked, { bindings: result.bindings, specialized: result.specialized });
    // What a guard the query cannot keep covers (NOGQL1342) is made when asked (`notes`), from the linked document.
    if (!rejected && !result.problems.length) this.noted.set(linked, operation);
    return linked;
  }

  /** The artifact compiled code holds for an operation (`{ kind, name, id, document, ... }`). */
  private artifact(operation: OperationIR, linked: LinkedOperation, options: { strip: boolean; verify: boolean; pages: boolean }): Record<string, unknown> {
    if (linked.derived) {
      // Its pages are sent by the route each parent's result notes on the entity (see `routes`).
      return { kind: linked.kind, name: linked.name, feed: { path: [], keys: operation.feed?.keys ?? [], type: operation.feed?.type, via: 'path' } };
    }
    const artifact: Record<string, unknown> = { kind: linked.kind, name: linked.name, id: linked.id };
    if (!options.strip) artifact.document = linked.sent;
    if (linked.typenames.length) artifact.typenames = linked.typenames;
    // What is asked again after a mutation: the places it can hold each keyed type.
    if (linked.places) Object.assign(artifact, compactPlaces(linked.places));
    if (options.verify) {
      const bound = this.linkBindings.get(linked);
      const contexts = Object.fromEntries(linked.variables.flatMap((variable) =>
        (variable.ambient?.contexts.length ? [[variable.name, [...variable.ambient.contexts]] as const] : [])));
      const info = verifyInfo(linked.document, bound?.bindings ?? new Map(), bound?.specialized, contexts);
      if (info) artifact.verify = info;
    }
    if (operation.optimistic) artifact.optimistic = operation.optimistic;
    if (operation.patch) artifact.patch = operation.patch;
    // A nested feed's pages operation: how the runtime finds the entity in its data.
    if (operation.feed) artifact.feed = { path: operation.feed.path, keys: operation.feed.keys, type: operation.feed.type, via: operation.feed.via };
    if (linked.entities) artifact.entities = linked.entities;
    if (linked.kind === 'query') {
      const nullable = nullableShapes(this.schema, linked.document, (type) => this.identityOf(type));
      if (nullable) artifact.nullable = nullable;
      if (linked.skip) artifact.skip = linked.skip;
      // A feed's pages: the key fields of the objects they can contain, which a feed shows once each.
      if (options.pages) {
        const keys = Object.fromEntries(linked.typenames.map((type) => [type, this.identityOf(type)] as const).filter(([, names]) => names.length));
        if (Object.keys(keys).length) artifact.keys = keys;
        // Where its lists are, for a page function whose value does not hold them as the data has them.
        const lists = pageLists(this.schema, linked.document, (type) => this.identityOf(type));
        if (lists.length) artifact.lists = lists;
        // What its membership depends on as far as the compiler can know: never stable at run time (`stableUnder`).
        if (linked.pagedBy?.length) artifact.pagedBy = linked.pagedBy;
      }
      if (linked.guards.length) artifact.guards = linked.guards;
      // Its parts (`@defer`): where each arrives, for the runtime to tell a first part from the answer.
      if (linked.parts?.length) artifact.parts = linked.parts;
    }
    // Later pages of nested feeds without a key lookup, by the path this query took to their entity.
    if (linked.routes?.length) {
      artifact.routes = linked.routes.map((route) => ({
        feed: route.feed,
        path: route.path,
        bind: route.bind,
        pages: this.artifact(route.operation, route.pages, { ...options, pages: true }),
      }));
    }
    return artifact;
  }

  /**
   * Compiles one module: `startQuery()` calls receive their operation and variables,
   * executor calls (`mutation.addTodo(args)`) become `mutation(operation, "addTodo",
   * variables)`, and calls of fields with arguments become reads of the aliased
   * response key.
   */
  transform(file: string, code?: string, options: TransformOptions = {}): TransformResult | undefined {
    let analysis = this.analyze(file);
    if (!analysis && code !== undefined && this.isProjectSource(file) && existsSync(file)) {
      // A file the checker has not heard of yet, typically one that was just created.
      this.update({ created: [file] });
      analysis = this.analyze(file);
    }
    if (!analysis) return undefined;
    if (code !== undefined && code !== analysis.sourceText) {
      this.update({ overlay: { [analysis.file]: code } });
      analysis = this.analyze(file);
      if (!analysis) return undefined;
    }

    const operations = analysis.operations.map((operation) => this.link(operation));
    const diagnostics = this.shown(unique([...analysis.diagnostics, ...this.fixtureDiagnostics(analysis), ...this.serverDiagnostics(analysis), ...operations.flatMap((operation) => operation.diagnostics)]));
    const dependencies = this.dependenciesOf(file, operations);
    const watching = this.dependsOnImporters(analysis.file) ? { watchesProject: true as const } : {};
    // What compiled code needs of the generated module's runtime comes from the core where it
    // can: a module that only calls `connect` is rewritten for that alone.
    const imports = analysis.importEdits(connectRuntimeOf(this.config));
    // Development builds wrap what a client component receives from a server component again (see `ServerGraph.snapshotEdits`).
    const snapshots = options.verify && this.config.serverComponents ? this.server().snapshotEdits(this.sourceFileOf(analysis.file)!, SNAPSHOT_BINDING) : [];
    const keySites = this.keySites(analysis);
    const keyed = keySites.constants.size > 0 || keySites.takers.size > 0;
    // Live queries a hot update disposes with the module (see `TransformOptions.hot`).
    const lives = options.hot ? analysis.moduleLives() : [];
    if (!operations.length && !analysis.edits.length && !imports.length && !snapshots.length && !keyed && !lives.length && !analysis.laterSites.length) {
      return { code: undefined, map: undefined, operations: sentOperations(operations), dependencies, diagnostics, ...watching };
    }

    // Code with errors is not rewritten: its edits may not even be well-formed (a field
    // call nested in another field call's arguments), and the diagnostics are what matter.
    if (diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
      return { code: undefined, map: undefined, operations: sentOperations(operations), dependencies, diagnostics, ...watching };
    }

    const strip = options.stripDocuments ?? this.config.persisted?.stripDocuments === true;
    const verify = !!options.verify;
    let declarations = '';
    const linkedOf = new Map(analysis.operations.map((operation, index) => [operation, operations[index]!]));
    for (const operation of analysis.operations) {
      const linked = linkedOf.get(operation)!;
      const artifact = this.artifact(operation, linked, { strip, verify, pages: analysis.isFeed(operation) });
      declarations += `const ${analysis.artifactBinding(operation)} = ${JSON.stringify(artifact)};`;
    }
    // Ambient values are computed here with this module's names for what they read.
    const edits = analysis.rewrites((operation) => analysis.ambientVariables(linkedOf.get(operation)!.variables), verify, analysis.keyRewrites(keySites));
    // `<Later>` is handed the objects its parts arrive on, as this module's compiled code reads them.
    edits.push(...analysis.laterEdits(edits, (site) => this.laterKeys(site)));
    edits.push(...imports, ...snapshots);
    // The check's helper comes from the framework-free core where there is one: a module of
    // definitions compiled with the check loads no view library either.
    if (verify) declarations = analysis.verifyDeclarations(coreRuntimeOf(this.config.runtime) ?? this.config.runtime) + declarations;
    declarations = analysis.ambientImports() + declarations;
    // `again` is the view library's (it reads the client of the Provider above): the configured runtime's.
    declarations = analysis.againDeclarations(this.config.runtime) + declarations;
    if (snapshots.length) declarations = `import { guardSnapshot as ${SNAPSHOT_BINDING} } from ${JSON.stringify(coreRuntimeOf(this.config.runtime) ?? this.config.runtime)};` + declarations;

    // Rewrites compose inside-out; two that partly overlap cannot both be applied.
    const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
    const overlap = sorted.find((edit, index) => index > 0 && edit.start < sorted[index - 1]!.end);
    const output = new MagicString(analysis.sourceText);
    let failed = overlap && { start: overlap.start, end: overlap.end };
    if (!failed) {
      try {
        for (const edit of edits) {
          if (edit.start === edit.end) output.appendLeft(edit.start, edit.text);
          else if (edit.text) output.overwrite(edit.start, edit.end, edit.text);
          else output.remove(edit.start, edit.end);
        }
      } catch {
        failed = { start: 0, end: 0 };
      }
    }
    if (failed) {
      diagnostics.push(analysis.diagnostic('error', codes.overlappingRewrite, failed.start, failed.end,
        'nogql cannot rewrite this expression together with the call around it. Move the inner call into its own ' +
        'variable (const result = ...;) and use the variable instead.'));
      return { code: undefined, map: undefined, operations: sentOperations(operations), dependencies, diagnostics, ...watching };
    }

    if (declarations) {
      // Kept on an existing line so line numbers stay stable.
      const { at, before, after } = analysis.insertion;
      output.appendRight(at, before + declarations + after);
    }
    if (lives.length) {
      // Vite calls `dispose` only on the module that accepts an update; a module it runs again
      // on the way there (the one of a definition whose reader changed) gets no call. Its
      // `hot.data` is kept for every run: each run disposes the live queries of the one before.
      const stop = '?.forEach((live) => live.dispose())';
      output.append(`\nif (import.meta.hot) { import.meta.hot.data.nogqlLive${stop}; import.meta.hot.data.nogqlLive = [${lives.join(', ')}]; ` +
        `import.meta.hot.prune((data) => data.nogqlLive${stop}); }\n`);
    }

    return {
      code: output.toString(),
      map: output.generateMap({ hires: true, source: analysis.file, includeContent: true }),
      operations: sentOperations(operations),
      dependencies,
      diagnostics,
      ...watching,
    };
  }

  /** The paths to what a part brings on an object, which tell it is in (see `partKeys`). */
  laterKeys(site: LaterSite): readonly (readonly string[])[] {
    const fragment = this.analyze(site.file)?.fragments.get(site.fragment);
    if (!fragment) return [];
    return partKeys(fragment, (name, file) => this.analyze(file)?.fragments.get(name), (type) => this.identityOf(type), (type, field) => this.schema.field(type, field)?.type);
  }

  /** The source file of a module of the project. */
  sourceFileOf(file: string): Ast.SourceFile | undefined {
    return this.program.getSourceFile(file);
  }

  /** `src/app/page.tsx:4:27`: a path from the root, since a Next.js app has many files of one name. */
  private where(at: { file: string; start: number; end: number }): string {
    const { line, column } = this.locate(at.file, at.start, at.end, '');
    return `${relative(this.config.root, at.file)}:${line}:${column}`;
  }

  /** What runs code on the server, for NOGQL1185: `the route handler GET of src/app/api/route.ts`. */
  private describeOrigin(origin: ServerOrigin): string {
    const file = relative(this.config.root, origin.file);
    const name = origin.name;
    switch (origin.kind) {
      case 'route handler': return `the route handler ${name} of ${file}`;
      case 'server action': return `the server action ${name} of ${file}`;
      case 'proxy': return `the proxy (middleware) ${file}`;
      case 'instrumentation': return `${name} of ${file}, which Next.js runs when the server starts`;
      case 'metadata': return `the metadata file ${file}, which Next.js runs on the server`;
      case 'module': return `the top-level code of ${file}, a server module`;
      case 'entry':
      case 'unimported': {
        const what = origin.kind === 'entry' ? 'one of the files serverComponents.entries names' : 'a route of its own (nothing in the project imports it)';
        return `${name === 'default' ? 'the default export of' : name === 'top-level code' ? 'the top-level code of' : `the export ${name} of`} ${file}, ${what}`;
      }
      default:
        // A route file of the app router: its default export (or the module itself) is a server component; other exports Next.js calls.
        return name === 'default' || name === 'top-level code'
          ? `the ${origin.kind} ${file}, a server component`
          : `${name} of the ${origin.kind} ${file}, which Next.js calls on the server`;
    }
  }

  private server(): ServerGraph {
    return (this.serverGraph ??= new ServerGraph(this));
  }

  /**
   * NOGQL1271, a note of a dev server: a function whose body starts with 'use cache: private'
   * runs a definition (api.fetch, api.preload) and keeps its entry for a `stale` under 30 s,
   * which Next.js leaves out of every prefetch. The `stale` is what its `cacheLife()` call
   * says where the compiler can read it (a number written in the call, a profile of Next.js
   * or of next.config), else the `default` profile's; a value it cannot read says nothing.
   */
  cacheLifeNotes(file: string): Diagnostic[] {
    const next = this.config.next;
    const analysis = this.analyze(file);
    const sourceFile = analysis && this.sourceFileOf(analysis.file);
    if (!this.config.serverComponents || !next || !analysis || !sourceFile || !sourceFile.text.includes('use cache: private')) return [];
    const k = this.backend.ast.SyntaxKind;
    // The local names of next/cache's cacheLife.
    const cacheLifeNames = new Set<string>();
    for (const statement of sourceFile.statements) {
      if (statement.kind !== k.ImportDeclaration) continue;
      const declaration = statement as Ast.ImportDeclaration;
      if ((declaration.moduleSpecifier as Ast.StringLiteral).text !== 'next/cache') continue;
      const named = declaration.importClause?.namedBindings;
      if (named?.kind !== k.NamedImports) continue;
      for (const element of (named as Ast.NamedImports).elements) {
        const imported = (element.propertyName ?? element.name).text;
        if (imported === 'cacheLife' || imported === 'unstable_cacheLife') cacheLifeNames.add(element.name.text);
      }
    }
    const directiveOf = (node: Ast.Node): string | undefined => {
      const body = (node as Ast.FunctionLikeDeclaration).body;
      if (!body || body.kind !== k.Block) return undefined;
      for (const statement of (body as Ast.Block).statements) {
        const expression = (statement as Ast.ExpressionStatement).expression;
        if (statement.kind !== k.ExpressionStatement || expression.kind !== k.StringLiteral) break;
        const text = (expression as Ast.StringLiteral).text;
        if (text === 'use cache' || text.startsWith('use cache:')) return text;
      }
      return undefined;
    };
    const isFunction = (node: Ast.Node) =>
      node.kind === k.FunctionDeclaration || node.kind === k.FunctionExpression || node.kind === k.ArrowFunction || node.kind === k.MethodDeclaration;
    const out: Diagnostic[] = [];
    const visit = (node: Ast.Node) => {
      if (isFunction(node) && directiveOf(node) === 'use cache: private') check(node);
      node.forEachChild(visit);
    };
    // One private cache: the definitions it runs, and the stale its cacheLife() calls give (none: the default profile).
    const check = (fn: Ast.Node) => {
      const runs: Ast.CallExpression[] = [];
      const lives: { call: Ast.CallExpression; stale: number | undefined; said: string }[] = [];
      const inside = (node: Ast.Node) => {
        // A function of its own with a cache directive is another entry.
        if (node !== fn && isFunction(node) && directiveOf(node)) return;
        if (node.kind === k.CallExpression) {
          const call = node as Ast.CallExpression;
          const use = analysis.definitionUse(call);
          if (use && (use.kind === 'fetch' || use.kind === 'preload')) runs.push(call);
          const callee = call.expression;
          if (callee.kind === k.Identifier && cacheLifeNames.has((callee as Ast.Identifier).text)) {
            const arg = call.arguments[0];
            if (arg?.kind === k.StringLiteral) {
              const name = (arg as Ast.StringLiteral).text;
              lives.push({ call, stale: next.staleOf[name], said: `cacheLife('${name}')` });
            } else if (arg?.kind === k.ObjectLiteralExpression) {
              const property = (arg as Ast.ObjectLiteralExpression).properties.find((each) =>
                each.kind === k.PropertyAssignment && (each.name as Ast.Identifier).text === 'stale') as Ast.PropertyAssignment | undefined;
              const value = property?.initializer;
              if (!property) lives.push({ call, stale: next.staleOf['default'], said: 'cacheLife() without a stale' });
              else if (value?.kind === k.NumericLiteral) lives.push({ call, stale: Number((value as Ast.NumericLiteral).text), said: `cacheLife({ stale: ${(value as Ast.NumericLiteral).text} })` });
              else lives.push({ call, stale: undefined, said: '' });
            } else {
              lives.push({ call, stale: undefined, said: '' });
            }
          }
        }
        node.forEachChild(inside);
      };
      inside(fn);
      if (!runs.length) return;
      const entries = lives.length ? lives : [{ call: undefined, stale: next.staleOf['default'], said: "Next.js's default profile (experimental.staleTimes.static)" }];
      for (const { call, stale, said } of entries) {
        if (stale === undefined || stale >= MIN_PREFETCHABLE_STALE) continue;
        const at = call ?? fn;
        const start = at.getStart(sourceFile);
        const run = runs[0]!;
        const { line } = sourceFile.getLineAndCharacterOfPosition(run.getStart(sourceFile));
        out.push(analysis.diagnostic('note', codes.privateCacheNotPrefetched, start, call ? call.end : start + 1,
          `This 'use cache: private' entry is stale after ${stale} s (${said}), and Next.js leaves an entry whose stale is under ` +
          `${MIN_PREFETCHABLE_STALE} s out of every prefetch: a <Link prefetch> to the route (a runtime prefetch) holds no data of ` +
          `${sourceFile.text.slice(run.expression.getStart(sourceFile), run.expression.end)}(...) at line ${line + 1}, which the visitor's navigation then waits for. ` +
          `Give it ${MIN_PREFETCHABLE_STALE} s or more (cacheLife({ stale: ${MIN_PREFETCHABLE_STALE} })) to have it prefetched; or keep it fresher on purpose with ` +
          `// nogql-ignore ${codes.privateCacheNotPrefetched} on the line before.`));
      }
    };
    visit(sourceFile);
    return this.shown(out);
  }

  /** With `serverComponents`: hooks in a server module (NOGQL1185), a client made at its top level (NOGQL1186). */
  private serverDiagnostics(analysis: ModuleAnalysis): Diagnostic[] {
    if (!this.config.serverComponents) return [];
    const out: Diagnostic[] = [];
    for (const finding of this.server().findings(this.sourceFileOf(analysis.file)!)) {
      if (finding.code === 'visitor') {
        out.push(analysis.diagnostic('warning', codes.visitorWithoutVisitor, finding.start, finding.end,
          (finding.top
            ? "This client says its options are the signed-in visitor's (clientComponentsAsVisitor: true), but it is made once, when the server loads this module, for every request: "
            : "This client says its options are the signed-in visitor's (clientComponentsAsVisitor: true), but the function that makes it neither reads cookies() or headers() nor takes a request: ") +
          "<Hydrate> would lend its options to the HTML pass of client components' queries. Make it per request where the visitor is read: " +
          "export const getApi = cache(async () => connect({ url, fetchOptions: { headers: { authorization: token from (await cookies()) } }, clientComponentsAsVisitor: true })). " +
          "An api with the server's own token never has the flag.", { recipe: finding.top ? 'per-request' : 'drop-flag' }));
        continue;
      }
      if (finding.code === 'connect' && finding.signal) {
        out.push(analysis.diagnostic('warning', codes.connectPerProcess, finding.start, finding.end,
          'connect(signal) is for a browser session (sign-in, sign-out, another account), and the server runs this module: its ' +
          'signal is made once, when the server loads it, and every request would share its client and that client\'s cache. A ' +
          "server makes a client per request instead: export const getApi = cache(() => connect({ ... })) with cache from 'react' " +
          '(or connect(client) with a client made for the request), runs definitions with await getApi().fetch(definition, arg), ' +
          "and hands what it fetched to the browser's session with <Hydrate>. Keep connect(signal) in a 'use client' module."));
        continue;
      }
      if (finding.code === 'connect') {
        out.push(analysis.diagnostic('warning', codes.connectPerProcess, finding.start, finding.end,
          'This client is made once, when the server loads this module, and serves every request: its cache would hand one ' +
          "user's data to another, and <Hydrate> would send it to every browser. Make one per request with React's cache(): " +
          "export const getApi = cache(() => connect({ ... })), with cache imported from 'react'.", finding.fix ? { fix: finding.fix } : undefined));
        continue;
      }
      const { reach } = finding;
      const subject = finding.unit ? `${finding.unit} runs on the server` : 'this module runs on the server';
      const origin = finding.origin ?? reach?.origin;
      const component = !origin || isComponentOrigin(origin);
      let via: string;
      if (!reach) {
        via = `it is ${this.describeOrigin(origin!)}`;
      } else if (reach.how === 'imported') {
        via = `it is imported from ${this.where(reach)} (a server module) with no 'use client' module on the way`;
      } else {
        // `by the route handler GET of route.ts` when it is in the export itself; else the function it is in, and what runs that.
        via = `it is ${reach.how} at ${this.where(reach)}, ` + (reach.direct || !origin
          ? `by ${origin ? this.describeOrigin(origin) : 'a server component'}`
          : `${reach.by && reach.by !== 'a function' ? `in ${reach.by}, ` : ''}which runs for ${this.describeOrigin(origin)}`) +
          (component ? ", with no 'use client' module on the way" : '');
      }
      const fix = component
        ? 'Server components have no hooks. In a server component, await the data and pass it on as props: await api.fetch(definition, arg), ' +
          "with an api of React's cache(() => connect({ url })); for live data, put 'use client' at the top of the module that calls " +
          `${finding.name}() and render it from the server component.`
        : `Hooks run in client components only. In ${originNoun(origin!)}, await the data instead: await api.fetch(definition, arg), ` +
          "with an api of React's cache(() => connect({ url })).";
      const diagnostic = analysis.diagnostic('error', codes.hookInServerComponent, finding.start, finding.end,
        `${finding.name}() is a hook, and ${subject}: ${via}. ${fix}`, { recipe: 'await-in-server' });
      if (reach) {
        const label = reach.how === 'imported' ? 'imported here, from a server module' : `${reach.how} here, ${component ? 'in a server component' : 'on the server'}`;
        diagnostic.related = [this.locate(reach.file, reach.start, reach.end, label)];
      }
      out.push(diagnostic);
    }
    return out;
  }

  /**
   * Fixtures (data made in the code, see `FixtureSite`) passed to a component whose
   * fragment, or one it spreads, reads a field with arguments: the compiled read is of
   * a response key (`comments_253c1bf9`) a plain object does not have; `mock()` answers it.
   */
  private fixtureDiagnostics(analysis: ModuleAnalysis): Diagnostic[] {
    const out: Diagnostic[] = [];
    for (const site of analysis.fixtures) {
      if (site.mock) continue;
      const fragment = this.analyze(site.file)?.fragments.get(site.fragment);
      const read = fragment && this.aliasedRead(fragment.set, new Set([fragment.name]));
      if (!read) continue;
      out.push(analysis.diagnostic('error', codes.fixtureNeedsMock, site.start, site.end,
        `This object is passed to ${site.callee} as ${site.on} data, and ${read.where} reads "${read.field}" with arguments: compiled, it ` +
        `reads "${read.key}", which a plain object does not have. Wrap it in mock<${site.on}>(...) from @nogql/runtime/testing, ` +
        `which answers that read from "${read.field}" (or a function of its arguments).`));
    }
    return out;
  }

  /** A field with arguments a selection set reads, through the fragments it spreads. */
  private aliasedRead(set: SelectionSet, seen: Set<string>, where = 'it'): { field: string; key: string; where: string } | undefined {
    for (const field of set.fields.values()) {
      if (field.key !== field.name) return { field: field.name, key: field.key, where };
      const inner = field.set && this.aliasedRead(field.set, seen, where);
      if (inner) return inner;
    }
    for (const inline of set.inline.values()) {
      const inner = this.aliasedRead(inline, seen, where);
      if (inner) return inner;
    }
    for (const spread of set.spreads.values()) {
      if (seen.has(spread.name)) continue;
      seen.add(spread.name);
      const fragment = this.analyze(spread.file)?.fragments.get(spread.name);
      const inner = fragment && this.aliasedRead(fragment.set, seen, `${spread.name}, which it spreads,`);
      if (inner) return inner;
    }
    return undefined;
  }

  /**
   * Analyzes and links the whole project, or only the given modules and the modules
   * their operations spread fragments from.
   */
  /**
   * The topics of the agents' guide the given modules use (all source files without them),
   * from their syntax: what `nogql check` points at. No type is asked for.
   */
  topics(files?: readonly string[]): Topic[] {
    return topicsIn({
      kind: this.backend.ast.SyntaxKind,
      serverComponents: this.config.serverComponents,
      sourceFileOf: (file) => this.sourceFileOf(file),
    }, files ?? this.sourceFiles());
  }

  check(files?: readonly string[]): CheckResult {
    const diagnostics: Diagnostic[] = [];
    const operations: LinkedOperation[] = [];
    const seenOperations = new Map<string, OperationIR>();
    const seenFragments = new Map<string, FragmentIR>();
    const elsewhere = (root: OperationIR | FragmentIR) =>
      ({ related: [this.locate(root.file, root.start, root.end, `the other "${root.name}"`)] });

    const queue = files ? [...files] : this.sourceFiles();
    const visited = new Set<string>();
    for (let index = 0; index < queue.length; index++) {
      const analysis = this.analyze(queue[index]!);
      if (!analysis || visited.has(analysis.file)) continue;
      visited.add(analysis.file);
      diagnostics.push(...analysis.diagnostics, ...this.fixtureDiagnostics(analysis), ...this.serverDiagnostics(analysis));
      for (const fragment of analysis.fragments.values()) {
        // `Foo.test.tsx` and `Foo.tsx` make the same names: the test's reads are never in the app's
        // documents (see `appLinker`), and a test's own query that uses both is reported where it is linked.
        const named = `${this.testOnly(fragment.file) ? 'test' : 'app'}:${fragment.name}`;
        const other = seenFragments.get(named);
        if (other && other.file !== fragment.file) {
          diagnostics.push(Object.assign(analysis.diagnostic('error', codes.duplicateName, fragment.start, fragment.end,
            `Fragment "${fragment.name}" is also produced by ${other.file}. Rename one of the functions or modules.`), elsewhere(other)));
        }
        seenFragments.set(named, fragment);
      }
      for (const operation of analysis.operations) {
        const other = seenOperations.get(operation.name);
        if (other) {
          diagnostics.push(Object.assign(analysis.diagnostic('error', codes.duplicateName, operation.start, operation.end,
            `Operation "${operation.name}" is also produced by ${other.file}. Rename one of the functions or modules.`), elsewhere(other)));
        }
        seenOperations.set(operation.name, operation);
        const linked = this.link(operation);
        diagnostics.push(...linked.diagnostics);
        operations.push(linked);
        // A route's pages operation, by its own name (\`nogql print\`), once however many parents share it.
        for (const route of linked.routes ?? []) if (!operations.includes(route.pages)) operations.push(route.pages);
        if (files) queue.push(...linked.dependencies);
      }
    }

    diagnostics.push(...this.duplicateDefinitions(operations));
    const graphcache = this.graphcacheDiagnostic();
    if (graphcache) diagnostics.push(enrich(graphcache));

    const fed = files ? this.operationsFedBy(files).filter((operation) => !operations.includes(operation)) : [];
    for (const operation of fed) diagnostics.push(...operation.diagnostics);

    const manifest: Record<string, string> = {};
    for (const operation of sentOperations(operations)) if (!operation.test) manifest[operation.id] = operation.persistedDocument;
    return { diagnostics: this.shown(unique(diagnostics)), operations, fed, manifest };
  }

  /** The operation each linked query was linked from, for its notes. */
  private noted = new WeakMap<LinkedOperation, OperationIR>();
  private notesOf = new WeakMap<LinkedOperation, Diagnostic[]>();

  /**
   * The notes of operations (NOGQL1342: what a guard the query cannot keep covers is fetched
   * whatever it says), as the project shows them. Not in `transform` or `check`'s diagnostics:
   * the code is right as it is, and they cost a walk of every spread, so they are made only for
   * who asks (`nogql check`, a dev server's save).
   */
  notes(operations: readonly LinkedOperation[]): Diagnostic[] {
    const out: Diagnostic[] = [];
    for (const operation of operations) {
      const ir = this.noted.get(operation);
      if (!ir) continue;
      let notes = this.notesOf.get(operation);
      if (!notes) this.notesOf.set(operation, notes = [...guardNotes(this, ir, operation), ...keyedNotes(this, ir, operation)]);
      out.push(...notes);
    }
    return this.shown(unique(out));
  }

  /**
   * The diagnostics the project shows: without the notes and warnings its config turns off
   * (`diagnostics: { NOGQL1342: 'off' }`), and those under a `nogql-ignore <code>` comment on
   * the line before (or at the end of their line). Errors are always shown.
   */
  shown(diagnostics: readonly Diagnostic[]): Diagnostic[] {
    const off = this.config.off ?? new Set<string>();
    return diagnostics.filter((diagnostic) => {
      if (diagnostic.severity === 'error') return true;
      if (off.has(diagnostic.code)) return false;
      const text = this.analysisOf(diagnostic.file)?.sourceText;
      if (!text || !text.includes('nogql-ignore')) return true;
      const lines = text.split('\n');
      const ignores = (line: string | undefined) => !!line && new RegExp(`nogql-ignore\\b[^\\n]*\\b${diagnostic.code}\\b`).test(line);
      return !ignores(lines[diagnostic.line - 2]) && !ignores(lines[diagnostic.line - 1]);
    });
  }

  /**
   * Definitions whose own bodies select the same root fields with the same arguments,
   * computed from their argument the same way, under the same conditions (before what
   * their readers add): the same query written twice. Each would be its own request and
   * cache entry, and fetch what the readers of the other read. Anything that differs
   * (a variable's expression, an `@include`) is a different query, and is not reported.
   */
  private duplicateDefinitions(operations: readonly LinkedOperation[]): Diagnostic[] {
    const diagnostics: Diagnostic[] = [];
    const seen = new Map<string, OperationIR[]>();
    const elsewhere = (root: OperationIR) => ({ related: [this.locate(root.file, root.start, root.end, `the definition "${root.definition}"`)] });
    const shape = (set: SelectionSet): string =>
      [...[...set.fields.values()].map((field) => `${field.key}${field.include ? `@${field.include}` : ''}${field.set ? `{${shape(field.set)}}` : ''}`),
        ...[...set.inline].map(([type, inline]) => `...${type}{${shape(inline)}}`),
        ...[...set.spreads.values()].filter((spread) => !this.isDefinitionReader(spread))
          .map((spread) => `...${spread.name}${spread.include ? `@${spread.include}` : ''}`)].sort().join(' ');
    // How each variable is computed from the argument: printed arguments name variables only.
    // Module constants are told apart by declaration: `size` in two modules is two values.
    const computed = (operation: OperationIR, analysis: ModuleAnalysis) =>
      operation.variables.map((variable) =>
        `${variable.name}:${variable.type}=${variable.expr}${variable.default ? `=${variable.default}` : ''}@${analysis.variableOrigin(operation, variable)}`).sort().join(';');
    // Fragments the readers of both bind to other values: one operation could not hold both.
    const compatible = (a: LinkedOperation, b: LinkedOperation) => {
      const one = this.linkBindings.get(a);
      const two = this.linkBindings.get(b);
      if (!one || !two) return false;
      const bound = (env: ReadonlyMap<string, unknown>) => JSON.stringify([...env].sort(([x], [y]) => (x < y ? -1 : 1)));
      const fragmentsOf = (link: NonNullable<typeof one>) =>
        new Set([...link.bindings.keys(), ...[...link.specialized.values()].map((entry) => entry.fragment)]);
      for (const fragment of fragmentsOf(one)) {
        if (!fragmentsOf(two).has(fragment)) continue;
        const left = one.bindings.get(fragment);
        const right = two.bindings.get(fragment);
        if (!left || !right || bound(left) !== bound(right)) return false;
      }
      return true;
    };
    const linkedOf = new Map<OperationIR, LinkedOperation>();
    // What the readers of one select that the readers of the other do not (a hovercard's `bio`, an
    // issue page's `body`): not one query written twice, two kept apart on purpose.
    const selected = new Map<LinkedOperation, Set<string>>();
    const within = (a: LinkedOperation, b: LinkedOperation) => {
      const paths = (linked: LinkedOperation) => {
        let known = selected.get(linked);
        if (!known) selected.set(linked, (known = selectedPaths(linked.document)));
        return known;
      };
      const big = paths(b);
      return [...paths(a)].every((path) => big.has(path));
    };
    for (const linked of operations) {
      const operation = this.analyze(linked.file)?.operations.find((candidate) => candidate.name === linked.name);
      if (!operation?.definition || !operation.set.fields.size) continue;
      const analysis = this.analyze(operation.file)!;
      // A definition with an error is reported for that first.
      if (analysis.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start >= operation.start && diagnostic.end <= operation.end)) continue;
      linkedOf.set(operation, linked);
      const key = `${shape(operation.set)}|${computed(operation, analysis)}`;
      const earlier = seen.get(key) ?? [];
      // Combining them would change what is fetched, or not compile: not the same query.
      const other = earlier.find((candidate) => compatible(linkedOf.get(candidate)!, linked) &&
        (within(linked, linkedOf.get(candidate)!) || within(linkedOf.get(candidate)!, linked)));
      if (!other) {
        seen.set(key, [...earlier, operation]);
        continue;
      }
      // Two definitions of one name in different modules are told apart by their module.
      const same = operation.definition === other.definition;
      const self = `"${operation.definition}"${same ? ` of ${basename(operation.file)}` : ''}`;
      const kept = `"${other.definition}"${same ? ` of ${basename(other.file)}` : ''}`;
      diagnostics.push(Object.assign(analysis.diagnostic('warning', codes.duplicateDefinition, operation.start, operation.end,
        `The definition ${self} asks the server for the same root fields, with the same arguments computed the same way from ` +
        `its argument, as ${kept}: one query written twice, two requests and two cache entries. Keep ${kept}: run it where ` +
        `${self} runs (startQuery(${other.definition}, arg), api.preload(${other.definition}, arg)), compute what ${self} ` +
        `returns from its result there, and delete ${self}.`), elsewhere(other)));
    }
    return diagnostics;
  }

  /** Whether a spread is what a reader of a definition reads from it (a consumer fragment), not the definition's own. */
  private isDefinitionReader(spread: SpreadNode): boolean {
    const analysis = this.analyze(spread.file);
    const fragment = analysis?.fragments.get(spread.name);
    return !!fragment && !!analysis!.ownerOf(fragment).definition;
  }

  /**
   * The operations of other modules that reads of these modules are part of: the query
   * of a hook whose data they read, and so on (see `dependentsOf`).
   */
  operationsFedBy(files: readonly string[]): LinkedOperation[] {
    const canonical = new Set(files.map((file) => this.analyze(file)?.file ?? file));
    const out = new Set<LinkedOperation>();
    for (const file of canonical) {
      for (const dependent of this.dependentsOf(file)) {
        if (canonical.has(dependent)) continue;
        for (const operation of this.analyze(dependent)?.operations ?? []) {
          const linked = this.link(operation);
          if (linked.fragments.some((fragment) => canonical.has(fragment.file))) out.add(linked);
        }
      }
    }
    return [...out];
  }
}
