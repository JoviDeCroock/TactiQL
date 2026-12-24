import { createHash } from 'node:crypto';
import { isExternalPath, isPackagePath } from './analysis/builtins.ts';
import { MANIFESTS, tactiqlPackageOf } from './shared/own-packages.ts';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { getNamedType, getNullableType, isCompositeType, isListType, isObjectType, Kind, parse, print, TypeInfo, visit, visitWithTypeInfo, type DirectiveNode, type GraphQLOutputType, type GraphQLSchema, type SelectionNode, type SelectionSetNode } from 'graphql';
import { printArguments, printValue, type KeyFragment } from './shared/print.ts';
import MagicString, { SourceMap as SourceMapOf, type SourceMap } from 'magic-string';
import { hasByteOrderMark, readSourceText, sourceText } from './shared/source-text.ts';
import { ProgramLinks, programNamesOf, sameFile, type ProgramNames } from './shared/file-identity.ts';
import {
  MAX_CALLBACK_HOPS,
  ModuleAnalysis,
  same,
  type AnalysisHost,
  type WritesOfType,
  type Binders,
  type Consumer,
  type Entry,
  type FnNode,
  type KeySites,
  type LaterSite,
  type LiveQuery,
  type Member,
  type OpaqueRun,
  type Passed,
  type PropertyValues,
  type Returned,
  laterRefusal,
  moduleNameOf,
  moduleNamesFor,
  moduleParts,
} from './analysis/analyze.ts';
import type { ClonedProps } from './analysis/analysis-results.ts';
import { CLONE } from './analysis/analyze-tables.ts';
import { CallerIndex, DEFAULT_READ, isIdentifierName } from './project/callers.ts';
import { checkerProcessOf, loadBackend, transportOf, type Ast, type Backend, type CheckerProcess, type Sync } from './checker/backend.ts';
import { CORE_RUNTIME, generateSchemaModule, SIGNALS_RUNTIME } from './schema/codegen.ts';
import { companionPath, finiteKeysNotes, generateGraphcacheModule, generateTestingModule, graphcacheVersionDiagnostic, idFieldsOf, keylessNote, keylessSelected } from './schema/companions.ts';
import { codegenWork, generatedInputs, generatedUpToDate, recordGenerated } from './schema/generated-record.ts';
import { TypeLists, writeArtifact } from './link/compact.ts';
import { CheckerEnded, checkerFailureMessage, checkerFailureOf, guardTransport, type RequestWatch } from './checker/checker-failure.ts';
import { limitsOf, startWatchdog, type Watchdog } from './checker/checker-watchdog.ts';
import { during } from './shared/doing.ts';
import type { Steps } from './shared/steps.ts';
import { configFileOf, isTestModule, runtimeHelp, signalsFix, type ResolvedConfig } from './project/config.ts';
import { guardNotes, keyedNotes } from './reports/guard-notes.ts';
import { mayImport, type ExportNames } from './project/import-names.ts';
import { emptyPartsOf, labelsTwice, operationParts, partKeys, partRetry, type EmptyPart, type OperationPart, type PartRetryWay } from './link/later.ts';
import { compiledEntryImports } from './project/compiled-entries.ts';
import { codes, enrich, type Code, type Diagnostic, type ExtraArgs, type Fix, type RelatedLocation } from './diagnostics/diagnostics.ts';
import { TypeFacts } from './checker/facts.ts';
import { FieldWriteCycles, type FieldWrites } from './analysis/field-writes.ts';
import type { Called, Effects } from './analysis/generic-effects.ts';
import { forgetWalks } from './reports/scope.ts';
import { orphanReads } from './link/orphan-reads.ts';
import { operationDirectivesOf, type DirectiveVariable } from './schema/directives.ts';
import { fieldsReadBy, SharedFields, type Fields } from './link/shared-fields.ts';
import { pageLists } from './link/lists.ts';
import { identityFields, keyFieldsOf, keysProblems, nullableShapes, type RefetchOption } from './analysis/optimistic.ts';
import { rootList, abstractResultTypes, afterMutation, afterMutationGraphcache, carriedFields, carriedTypes, compactPlaces, declaredStable, keptAfter, selectedOn, selectionsOn, type AfterMutation, type KeptAfter, type MutationAsk, type MutationCache, insertedAt, insertTargets, mutationResultTypes, namedResultTypes, pagedArguments, queryPlaces, removeTargets, wholeLists, type InsertTarget, type QueryPlaces } from './link/refetch-rule.ts';
import { guardVariables, skipInfo, type SkipInfo } from './link/skip.ts';
import {
  createSelectionSet,
  walkSelectionSets,
  type AmbientWrite,
  type ArgValue,
  type DataSource,
  type FeedOrigin,
  type FieldNode,
  type FragmentIR,
  type InsertCheck,
  type ValueCheck,
  type OperationIR,
  type OperationType,
  type RootIR,
  type SelectionSet,
  type SpreadNode,
  type VariableDef,
  type WrittenObject,
} from './ir.ts';
import { shorterQuery } from './link/optimize-query.ts';
import { Linker, type LinkHost, type LinkResult } from './link/link.ts';
import { asSent } from './link/link-functions.ts';
import { testReadProblems, type TestReadsHost } from './project/test-reads.ts';
import { MIN_PREFETCHABLE_STALE } from './project/next.ts';
import { keyFragmentsOf, refetchProblem, SchemaModel } from './schema/schema.ts';
import { ServerGraph, type ServerOrigin } from './project/server.ts';
import { topicsIn, type Topic } from './diagnostics/topics.ts';
import { verifyInfo } from './link/verify.ts';
import './analysis/analysis-frames.ts';
import { assertWatched, currentFrame, entered, ownFrame, ReadingCache, readText, unattributedReads, WHOLE_PROJECT, within, type ReadFrame } from './checker/text-reads.ts';

/** An operation with every fragment it spreads resolved into one document. */
/** The packages a module may import a react-hook-form form from (see `Compiler.formPackages`). */
export interface FormPackages {
  /** react-hook-form and the packages that depend on it; none when react-hook-form is not in the program. */
  names: ReadonlySet<string>;
  /** The names of the packages installed in the program (under node_modules). */
  installed: ReadonlySet<string>;
  /** The directories of the packages of `names` outside node_modules. */
  local: readonly string[];
}

/**
 * A document's fields that take arguments and hold a list of objects (or a connection), as it writes them
 * (`todos_35bab3b7: todos(tag: $tag)`), for a query compiled without its document: `OperationArtifact.fields`.
 */
function listFieldsOf(document: string, schema: GraphQLSchema): string | undefined {
  const out = new Set<string>();
  const info = new TypeInfo(schema);
  visit(parse(document), visitWithTypeInfo(info, {
    Field(node) {
      if (!node.arguments?.length) return;
      const type = info.getType();
      const named = type && getNamedType(type);
      if (!named || !isCompositeType(named)) return;
      const fields = isObjectType(named) ? named.getFields() : undefined;
      if (!isListType(getNullableType(type)) && !(fields && ('edges' in fields || 'nodes' in fields))) return;
      out.add(print({ ...node, directives: [], selectionSet: undefined }));
    },
  }));
  return out.size ? [...out].join(' ') : undefined;
}

export interface LinkedOperation {
  name: string;
  kind: OperationType;
  /** Module containing the `startQuery()` or executor call. */
  file: string;
  /**
   * The linked document before optional wire optimization: the operation followed by the fragments it
   * uses, with fragment arguments compiled away.
   */
  document: string;
  /**
   * The text the compiled module holds after any optimization (see `asSent`). urql
   * prints a document again before sending it; this is that text, byte for byte.
   */
  sent: string;
  /** The wire copy in `sent` has fewer selections or fragment definitions than `document`. */
  optimized?: true;
  /**
   * The document the persisted manifest stores: `sent`, or with
   * `fragmentArguments: 'native'` the same operation in fragment arguments syntax.
   */
  persistedDocument: string;
  /** SHA-256 of the persisted document; the persisted operation id. */
  id: string;
  variables: readonly VariableDef[];
  /**
   * The variables of the config's operation directives (`$inContext_country`), declared after
   * `variables`: their values come from the client's `directives`, not from the code.
   */
  directiveVariables?: readonly DirectiveVariable[];
  /** Other modules whose fragments are part of this document. */
  dependencies: readonly string[];
  /** Every object type the response can contain: urql's `additionalTypenames`. */
  typenames: readonly string[];
  /** A query: where it can hold each keyed type, for what is asked again after a mutation (see refetch-rule.ts). */
  places?: QueryPlaces | undefined;
  /** First keyed types a mutation returns through its selected payload fields and lists. */
  directResultTypes?: readonly string[] | undefined;
  /** Keyed types every result of a mutation names beside those (non-null links of what it returns: `author: User!`). */
  namedResultTypes?: readonly string[] | undefined;
  /** Of `directResultTypes`, those it returns only where an interface or union can be one (`subject: Node`). */
  abstractResultTypes?: readonly string[] | undefined;
  /** A mutation call's `patch`: the fields it writes, by type (`Query` for the root's own values). */
  patch?: Readonly<Record<string, readonly string[]>> | undefined;
  /** A mutation call's `refetch` (see `refetchOption`): what is asked again after it. */
  refetch?: RefetchOption | undefined;
  /** A mutation call that inserts into a list: its list is asked again whatever `refetch` says. */
  inserts?: boolean | undefined;
  /** The lists a mutation call inserts into (see `InsertTarget`): for `tactiql print`, the queries that hold one are asked again. */
  insertsInto?: readonly InsertTarget[] | undefined;
  /** Where its result holds the object each insert's type is confirmed by (see `insertedAt`): the artifact's `inserted`. */
  inserted?: Readonly<Record<string, { readonly paths: readonly (readonly string[])[]; readonly when?: string }>> | undefined;
  /** A mutation call's `remove`: the types of the objects it removes; a query that holds the object is asked again. */
  removes?: readonly string[] | undefined;
  /** A mutation call's `remove: { from: feed }`: the types it removes from that feed only; the feed is asked again, no other list. */
  removesFromFeed?: readonly string[] | undefined;
  /** The pages operations of those feeds, where the compiler follows each to its `startPages()`. */
  removesFromFeeds?: readonly string[] | undefined;
  /** A mutation call's `remove: { from: list }` of lists read from query data: each list, and the types it takes out of it. */
  removesFromLists?: readonly InsertTarget[] | undefined;
  /** A subscription: what queries read of the objects its event holds that the event cannot bring (see `LinkResult.unbrought`). */
  unbrought?: readonly string[] | undefined;
  /**
   * Its insert's list, or its remove's, is asked again whatever `refetch` says: a page reads the
   * connection's count or its edges' cursors beside the rows (TACTIQL1363). The artifact's `counted`.
   */
  counted?: { readonly insert?: true; readonly remove?: true } | undefined;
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
  /** A query with parts: how a `<Later>`'s retry asks each, by label (see later.ts `partRetry`). */
  retries?: readonly PartRetryWay[] | undefined;
  /**
   * A mutation or subscription: the objects with key fields its result can hold, by
   * typename: their key fields, and the fields it writes on the same objects on screen.
   */
  entities?: Readonly<Record<string, { keys: readonly string[]; fields: readonly string[] }>> | undefined;
  /** `document` with comments on the fields selected for the cache or for other queries, for `tactiql print`. */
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
  /** A feed's pages operation: the arguments down to its list (see `pagedArguments`); `tactiql print` names the feeds by it. */
  pagedBy?: readonly string[] | undefined;
  /**
   * A feed read from its end (`{ previous }`): its pages operation asks page one (the newest
   * entries) and then the page before the first loaded. A feed without it reads forward.
   */
  direction?: 'previous' | undefined;
  /**
   * A feed's pages operation: its `startPages(..., { stableUnder })` as written, `none` without
   * it; unset where the compiler cannot read it. `tactiql print` asks a feed without it as any list.
   * A query whose definition declares it (`startQuery({ stableUnder })`, `defineQuery(fn, { stableUnder })`):
   * the fields, with `listedBy`.
   */
  stableUnder?: readonly string[] | 'none' | undefined;
  /**
   * A query (not a feed) with `stableUnder`: the arguments down to its lists, as a feed's
   * `pagedBy` (see `pagedArguments`), which no `stableUnder` makes stable.
   */
  listedBy?: readonly string[] | undefined;
  /**
   * Started in a test module that only tests import (the config's `tests`): compiled as any
   * other, and left out of the persisted manifest, since the app never sends it.
   */
  test?: true | undefined;
  /**
   * Fragments of test modules that read this app operation's data: what they read is
   * checked against the document (TACTIQL1320) and adds nothing to it.
   */
  leftOut?: readonly { name: string; file: string }[] | undefined;
  diagnostics: readonly Diagnostic[];
}

/**
 * Where a query selects page one of a nested feed whose entity has no key lookup, and the
 * pages operation that reads later pages by the same path (see `derivedRoutes` in operation-link.ts).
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

/**
 * A nested feed's pages operation whose entity has no key lookup (`LinkedOperation.derived`):
 * it is never sent and has no document. Each query that selects its page one sends later pages
 * with a pages operation of its own, by the path it took to the entity (`sentBy`).
 */
export interface UnsentOperation {
  name: string;
  kind: 'query';
  file: string;
  variables: LinkedOperation['variables'];
  feed: NonNullable<LinkedOperation['feed']>;
  /** The pages operations that send its pages, among the operations checked, by name. */
  sentBy: string[];
}

/**
 * The operations of a list that are sent, each with its document: a derived feed's stub is not,
 * its routes' pages are. Every list of linked operations the compiler hands out goes through it
 * (`check`, `transform`, `operationsOf`; `operationsNamed` and `operationsIncluding` in scope.ts),
 * so what parses `document` never meets the stub; `CheckResult.unsent` says where they went.
 */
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
   * changes, the module must be compiled again (`depends.files`, see `Compiler.dependencyOf`).
   */
  dependencies: readonly string[];
  /** Everything this output depends on besides its own text (see `Compiler.dependencyOf`). */
  depends: ModuleDependencies;
  /**
   * With `serverComponents`, a module with a hook outside a `'use client'` module: a module
   * created anywhere in the project (a route rendering it, re-exporting it) can make the
   * server run it, and that new module is no dependency yet. A build tool that is not told
   * of created files compiles it again when the project's directories change.
   */
  watchesProject?: true;
  /**
   * Base names (`baseNameKey`) of the modules whose names (`moduleNameFor`) the code holds: the
   * operations and fragments a checked read names (`verify`), a `<Later>` part's label, a client
   * component's fragment checked again (`serverComponents` with `verify`), and the artifacts of
   * its operations; and those its diagnostics may name (a fragment of another module). A file of
   * one of these base names created or deleted anywhere changes the code or the diagnostics,
   * though no file of `dependencies` changes.
   */
  namesInCode: readonly string[];
  diagnostics: readonly Diagnostic[];
}

/** What the compiled output of a module depends on besides its own text (see `Compiler.dependencyOf`). */
export interface ModuleDependencies {
  /** Files whose change can change it. */
  readonly files: readonly string[];
  /**
   * Files whose importers it was computed from (callers, consumers, readers, providers,
   * writers): a change of any file that reaches one of them through imports can change it.
   */
  readonly importersOf: readonly string[];
  /** It was computed from what the whole project does (inserts into lists): any change can change it. */
  readonly anything: boolean;
  /**
   * Member names it looked up across the project (`cell.render()` runs what each class or
   * object of the receiver's type writes under `render`): the modules writing one are among
   * `files`, and a module that starts writing one changes it too.
   */
  readonly names: readonly string[];
  /**
   * Base names (\`baseNameKey\`) of the modules it is named from: a file of one of these base
   * names created, deleted or moved anywhere in the project can rename its operations and
   * fragments (\`users/List.tsx\` becomes \`users_List\` when \`orders/List.tsx\` is added).
   */
  readonly baseNames: readonly string[];
  /**
   * One of its calls runs every implementation the receiver's type admits: a tool that only
   * knows files (a loader's dependencies) is given every file of the project, any of which
   * may add one.
   */
  readonly dispatched: boolean;
}

/** What a module's analysis, or the linking of its operations, used of other modules (see `Compiler.dependencyOf`). */
/**
 * What the last `update` makes fall of what the check before it computed (`Compiler.lastEdit`): every frame whose module
 * or whose recorded reads an edited file is, every frame of a module importing, at any depth, a file whose declarations
 * changed, and every frame entering one that fell. Nothing is kept across an edit yet: this is the record a later step
 * keeps the rest by, and what tests hold it to.
 */
export interface EditEffect {
  /** The files the update named as changed or overlaid, by the names the program knows them by (see `Compiler.update`). */
  readonly changed: readonly string[];
  /**
   * Those whose declarations changed (`getDeclarationEmit`, compared before and after), that now have a syntax error
   * (whose emit says nothing), or whose text is all they declare (a declaration file, JSON).
   */
  readonly declarations: readonly string[];
  /**
   * Why every frame falls, when one does: a file created or deleted, a file that is no file of the program, a file
   * that joins or leaves the program with the edit, or the record itself failing (`editRecordFailures`).
   */
  readonly everything?: string;
  /**
   * Those changed only after their last token (comments or blank lines at their end, see `Compiler.afterLastToken`):
   * no node of theirs changed, so only frames of their own module fall by them.
   */
  readonly inert: readonly string[];
  /** The frames that fall: analyses by their file, links as `link:file`, a module's output as `output:file`. */
  readonly falls: ReadonlySet<string>;
  /** Wall time of the digests, the importer lookups and the frames, in ms. */
  readonly ms: number;
}

/** What `update` notes before the program changes, for `EditEffect`. */
interface PendingEdit {
  readonly changed: readonly string[];
  /** The program's files before the change: a file that joins or leaves it makes every frame fall. */
  readonly program: ReadonlySet<string>;
  readonly frames: ReadonlyMap<string, { readonly file: string; readonly texts: ReadonlySet<string>; readonly entered: ReadonlySet<string> }>;
  readonly everything?: string;
  /** Each changed file's importers at any depth, itself included, in the program before. */
  readonly importers: ReadonlyMap<string, readonly string[]>;
  readonly digests: ReadonlyMap<string, string>;
  /**
   * The analyses of the snapshot before, to compare what a module that fell reads by type (`fieldsReadBy`) when
   * `lastEdit` is asked. Kept only when a frame entered a type's reads (`fieldsOn`).
   */
  readonly analyses?: ReadonlyMap<string, ModuleAnalysis | null>;
  /** What each frame that entered `CARRIED` carried, in the snapshot before (`carriedInSnapshot`). */
  readonly carried?: ReadonlyMap<string, readonly Carried[]>;
  /** The changed files whose change came after their last token (`Compiler.afterLastToken`). */
  readonly inert?: ReadonlySet<string>;
  readonly ms: number;
}


/**
 * Whether `text` from `from` on is white space and complete comments only, starting with white space (or empty): nothing
 * there can join the token before it or be read as one. Any other character, an unclosed comment, a conflict marker or an
 * unusual space: no.
 */
function onlyTrivia(text: string, from: number): boolean {
  if (from < text.length && !/[ \t\v\f\r\n\u00a0\ufeff\u2028\u2029]/.test(text[from]!)) return false;
  for (let at = from; at < text.length; ) {
    const char = text[at]!;
    if (/[ \t\v\f\r\n\u00a0\ufeff\u2028\u2029]/.test(char)) {
      at++;
    } else if (text.startsWith('//', at)) {
      const line = text.slice(at).search(/[\r\n\u2028\u2029]/);
      if (line < 0) return true;
      at += line;
    } else if (text.startsWith('/*', at)) {
      const close = text.indexOf('*/', at + 2);
      if (close < 0) return false;
      at = close + 2;
    } else {
      return false;
    }
  }
  return true;
}

/** A file whose declarations are its text: a declaration file, or one the checker emits none for (JSON). */
const declaresItsText = (file: string) => /\.d\.[cm]?ts$/.test(file) || !/\.[cm]?[jt]sx?$/.test(file);

interface Uses {
  /** Modules whose analysis it used: what their output depends on, its output depends on. */
  readonly analyses: Set<string>;
  /** Modules whose importers it searched. */
  readonly importers: Set<string>;
  /** What every module of the project does. */
  anything: boolean;
  /** Member names it looked up across the project (see `ModuleDependencies.names`). */
  readonly names: Set<string>;
  /** Base names whose files named a module (see `ModuleDependencies.baseNames`). */
  readonly baseNames: Set<string>;
  /** Files other than its own whose text it read, as the checker handed out their nodes (see text-reads.ts). */
  readonly texts: Set<string>;
  /** The analyses and links it called into or took a result of (`ReadFrame.id`): it owes what they owe. */
  readonly entered: Set<string>;
  /** The frame that records `texts` and `entered` while it runs. */
  frame?: ReadFrame | undefined;
}

function newUses(): Uses {
  return { analyses: new Set(), importers: new Set(), anything: false, names: new Set(), baseNames: new Set(), texts: new Set(), entered: new Set() };
}

/** What an analysis or a module's links read of other files, and the frames they entered (see `Compiler.textReads`). */
export interface TextReads {
  readonly texts: ReadonlySet<string>;
  readonly entered: ReadonlySet<string>;
}

/**
 * Reads of the generated schema module, which changes only with the schema or the config: a
 * change of either binds a new snapshot and drops everything kept.
 */
/** The key of `checkedWhole` in the snapshot's data, which `bind` clears. */
const WHOLE_CHECK = 'wholeCheck';

/**
 * An `entered` id for what queries and fragments read on a type, across the project (`sharedFields`, `readsOn`,
 * `argumentsRead`): a frame that entered it falls when an edit changes what a module reads on that type.
 */
const FIELDS_ON = 'fields:';
const fieldsOn = (type: string) => `${FIELDS_ON}${type}`;
/**
 * What the index of reads by type (`SharedFields`) asks to answer for a type: the analysis of every module, in a frame
 * of its own, so the frame that asked owes `fieldsOn(type)` for them and not each module's analysis.
 */
const indexReads = <T>(run: () => T): T => within(ownFrame(), run);
/**
 * An `entered` id for what a mutation's result carries for the project's queries under urql's document cache
 * (`carriedBy`): a frame that entered it falls when that answer changes (`Compiler.carriedInSnapshot`).
 */
const CARRIED = 'carried';


/** The frame of an analysis (`id` its module) or a link (`link:` and its module), recording into its uses. */
function frameOf(uses: Uses, id: string, file: string): ReadFrame {
  return (uses.frame ??= { id, file, texts: uses.texts, entered: uses.entered });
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

/** Strings in the order of their UTF-16 code units, whatever the locale. */
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The persisted manifest (`{ id: document }`) of these operations, as every tool writes
 * it: ordered by operation name, two-space indented, with a final newline. Throws when
 * two operations share a name: servers and tooling tell operations apart by name (the
 * message names their files from `root`, when it is given).
 */
export function manifestText(operations: Iterable<LinkedOperation>, root?: string): string {
  const named = new Map<string, LinkedOperation>();
  const name = (file: string) => (root ? relative(root, file) : file);
  for (const operation of operations) {
    if (operation.test) continue;
    const other = named.get(operation.name);
    if (other && other.id !== operation.id) {
      // Named in the order of their files, whatever order the operations came in.
      const [first, second] = [name(other.file), name(operation.file)].sort();
      throw Object.assign(new Error(`tactiql: two operations are named "${operation.name}" (${first} and ${second}). Rename one of the functions or modules.`),
        { code: codes.duplicateName });
    }
    named.set(operation.name, operation);
  }
  return JSON.stringify(manifestOf(named.values()), null, 2) + '\n';
}

/** The persisted manifest of these operations as an object, its keys in `manifestText`'s order. */
export function manifestOf(operations: Iterable<LinkedOperation>): Record<string, string> {
  const manifest: Record<string, string> = {};
  const all = [...operations].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const operation of all) {
    if (operation.test) continue;
    manifest[operation.id] = operation.persistedDocument;
    // A `<Later>`'s retry of a part (see later.ts): sent by the runtime, so persisted with its query.
    for (const way of operation.retries ?? []) if (way.retry) manifest[way.retry.id] = way.retry.sent;
  }
  return manifest;
}

export interface CheckOptions {
  /**
   * Asked before each module the check analyses (also inside another module's analysis or a link)
   * and each operation it links: when it says yes, the check stops with `CheckCancelled` and
   * reports nothing. Stopped between two modules of its own list, it keeps every analysis and link
   * it finished; stopped inside an analysis or a link, it drops everything derived from the
   * checker, as after an analysis that failed (`bind`), so nothing half done is used again.
   */
  cancelled?: () => boolean;
}

/** A check stopped because its `cancelled` said so (see `CheckOptions`): the compiler stays usable. */
export class CheckCancelled extends Error {
  override readonly name = 'CheckCancelled';
  constructor() {
    super('tactiql: the check was cancelled.');
  }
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
  /** Persisted operation manifest: document text by id, in the order every tool writes it (see `manifestText`). */
  manifest: Record<string, string>;
  /** The pages operations of nested feeds read again by each parent's path, which are never sent: not in `operations`. */
  unsent: UnsentOperation[];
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
  /**
   * Files whose in-memory contents end (an editor closed their buffer): the checker reads them
   * from disk again, and a later `changed` of them is seen. One that is not on disk leaves the
   * project, as a deleted file does.
   */
  restored?: readonly string[];
}

export interface CompilerOptions {
  /**
   * `false`: the compiler writes nothing (an editor's server). The schema module and its
   * companions, when what is on disk is not what codegen would write, are given to the checker
   * from memory, and no record of them is kept in `node_modules/.cache`. Default `true`.
   */
  writes?: boolean;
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
 * What codegen is given for a config: the path and options of each file it writes. The schema
 * module; `graphql.cache.ts` (Graphcache's options) when the project uses Graphcache; and
 * `mockClient()` bound to the schema, for tests (it imports `@tactiql/runtime/testing`).
 */
function codegenPlan(config: ResolvedConfig) {
  const core = config.runtime === CORE_RUNTIME || config.runtime.startsWith(`${CORE_RUNTIME}/`);
  return {
    module: { path: config.output, options: { runtime: config.runtime, scalars: config.scalars, keyFields: config.keyFields, keys: config.keys, signals: config.signals, ...(Object.keys(config.operationDirectives).length ? { operationDirectives: config.operationDirectives } : {}) } },
    cache: config.graphcache
      ? { path: companionPath(config.output, 'cache'), options: { keyFields: config.keyFields, keys: config.keys, schema: config.graphcache === 'schema' } }
      : undefined,
    // A type-only import, with the extension every module resolution of TypeScript maps back (`nodenext` needs one).
    testing: core
      ? { path: companionPath(config.output, 'testing'), imports: basename(config.output).replace(/\.([cm]?)tsx?$/, '.$1js'), directives: Object.keys(config.operationDirectives).length > 0 }
      : undefined,
  };
}

function filesOf(plan: ReturnType<typeof codegenPlan>, schema: SchemaModel): { path: string; code: string }[] {
  codegenWork.generations++;
  const files = [{ path: plan.module.path, code: generateSchemaModule(schema, plan.module.options) }];
  if (plan.cache) files.push({ path: plan.cache.path, code: generateGraphcacheModule(schema, plan.cache.options) });
  if (plan.testing) files.push({ path: plan.testing.path, code: generateTestingModule(schema, plan.testing.imports, plan.testing.directives) });
  return files;
}

/** The files `tactiql codegen` writes for a config (see `codegenPlan`). */
export function generatedFiles(config: ResolvedConfig, schema = SchemaModel.fromFiles(config.schema, config.later, config.root)): { path: string; code: string }[] {
  checkKeys(config, schema);
  return filesOf(codegenPlan(config), schema);
}

/** The config's `keys` must fit the schema: said when the config is first used, as for `refetch`. */
function checkKeys(config: ResolvedConfig, schema: SchemaModel): void {
  const problems = keysProblems(schema, config.keys);
  if (problems.length) throw new Error(`tactiql: the config's keys do not fit the schema. ${problems.join(' ')}`);
  // So do its operation directives: throws what does not.
  operationDirectivesOf(schema, config.operationDirectives);
}

/** The generated files whose contents on disk differ from what codegen writes (`tactiql codegen --check`): always generated and compared. */
export function staleGeneratedFiles(config: ResolvedConfig, schema = SchemaModel.fromFiles(config.schema, config.later, config.root), files = generatedFiles(config, schema)): string[] {
  return files
    .filter(({ path, code }) => !existsSync(path) || readFileSync(path, 'utf8') !== code)
    .map(({ path }) => path);
}

/**
 * Generates the schema module (and its companions) for a config; returns whether a file changed.
 * A start whose schema, options and codegen are those of the last one, with the files on disk as
 * it wrote them (see `generatedUpToDate`), generates nothing. `files`: already generated for this
 * config and schema (`tactiql codegen`), written as they are.
 */
export function writeSchemaModule(config: ResolvedConfig, schema = SchemaModel.fromFiles(config.schema, config.later, config.root), files?: readonly { path: string; code: string }[]): boolean {
  checkKeys(config, schema);
  const plan = codegenPlan(config);
  const inputs = schema.sdl === undefined ? undefined : generatedInputs(schema.sdl, plan);
  if (!files && inputs && generatedUpToDate(config.root, config.output, inputs)) return false;
  files ??= filesOf(plan, schema);
  let changed = false;
  for (const { path, code } of files) {
    if (existsSync(path) && readFileSync(path, 'utf8') === code) continue;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, code);
    changed = true;
  }
  if (inputs) recordGenerated(config.root, config.output, inputs, files);
  return changed;
}

/**
 * The framework-free core of a runtime of the `@tactiql/runtime` family (`/react`,
 * `/preact`): what `connect` is imported from in compiled code. Undefined for a runtime
 * of another package, whose exports the compiler cannot vouch for.
 */
/** What compiled development code calls the runtime's `guardSnapshot` (see `ServerGraph.snapshotEdits`). */
const SNAPSHOT_BINDING = '$tactiqlSnapshot';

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

/**
 * What the readers of a connection an insert or remove names read besides its rows: `counted`,
 * what the row changes that the client cannot write (`LabelConnection.totalCount`, an edge's
 * `cursor`): the list is asked again whatever `refetch` says (TACTIQL1363); `edge`, a field of an
 * edge insert has no value for (`ReactorEdge.reactedAt`): the insert is refused.
 */
interface ConnectionReads {
  readonly counted: { readonly what: string; readonly reader: Source }[];
  readonly edge: { readonly what: string; readonly reader: Source }[];
  /** The list's edge type, where it is a connection with edges. */
  edgeType?: string | undefined;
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

/** The package whose forms the form rule follows (`ModuleAnalysis.formMade`). */
const FORM_PACKAGE = 'react-hook-form';

export class Compiler implements AnalysisHost {
  readonly config: ResolvedConfig;
  readonly backend: Backend;
  schema: SchemaModel;
  checker!: Sync.Checker;
  facts!: TypeFacts;
  generatedPath!: string;
  get generatedFile(): string {
    return this.config.output;
  }

  private readonly api: Sync.API;
  private snapshot: Sync.Snapshot;
  private program!: Sync.Program;
  private filesInSnapshot: readonly string[] | undefined;
  /** The program's files, and by the letters of their names in lower case: for `knownName`. */
  private programNames: ProgramNames | undefined;
  /** Where the project's files are on disk, through folders linked into it: for `linkDiagnostics`. */
  private onDiskLinks: ProgramLinks | undefined;
  /**
   * Each module's own diagnostics (`ownDiagnostics`) in this snapshot, by its file and how documents are stripped: computed
   * once, under the module's output frame; a hit enters that frame, as computing them did.
   */
  private ownInSnapshot = new ReadingCache<string, readonly Diagnostic[]>();
  /**
   * What `check` answered in this snapshot, by the files it was given (none: the whole project): asked again, a lookup
   * that owes what the answer owed (each module's output and links).
   */
  private checksInSnapshot = new ReadingCache<string, CheckResult>();
  /** Plain data a question across the project builds once per snapshot from analyses and links, by name (`perSnapshot`). */
  private snapshotData = new Map<string, unknown>();
  /**
   * What a question asked from outside any frame reads (an editor's, the CLI's: `why`, `print --fields`), until the
   * program changes. Nothing it computes outlives the snapshot, so it owes no other frame; one asked under a frame (a
   * module's output) records in that frame instead.
   */
  private readonly questions: ReadFrame = { id: '', file: '', texts: new Set(), entered: new Set(), barrier: true };
  private sourcesInSnapshot: readonly string[] | undefined;
  /** Module names by base name (see `moduleNameFor`), of the program. */
  private moduleNames: Map<string, Map<string, string>> | undefined;
  /**
   * The modules that name each other (`namingFiles`), of the program, listed once: by base name
   * (`baseNameKey`), and by their path in lower case. A name is asked for every module of the
   * project, often more than once per compile: each answer is a lookup here, not a pass over
   * the program's files.
   */
  private naming: { byKey: Map<string, string[]>; spelled: Map<string, string> } | undefined;
  /** The base name of each file asked (`baseNameKey`), of the program. */
  private readonly baseNameKeys = new Map<string, string>();
  /** See `changedBaseNames`. */
  private readonly baseNamesOfChanged = new WeakMap<ReadonlySet<string>, ReadonlySet<string>>();
  /** Names of files that are not among the modules naming each other (see `moduleNameFor`), of the program. */
  private readonly strangerNames = new Map<string, string>();
  /** Directories asked whether they hold a package.json (see `isPackage`), of the program. */
  private readonly packageDirs = new Map<string, boolean>();
  /** The package.json files asked which files TactiQL's own packages publish (see `PackageManifests`), of the program. */
  private readonly manifests = MANIFESTS;
  /** The package.json files nearest the program's files outside node_modules (see `manifestFiles`), of the program. */
  private manifestsInSnapshot: readonly string[] | undefined;
  /** The packages a module may import a react-hook-form form from (see `formPackages`), of the program. */
  private formMakers = new ReadingCache<'', FormPackages>();
  private languageService!: Sync.LanguageService;
  private analyses = new Map<string, ModuleAnalysis | null>();
  /** How many `analyze` calls are running, one inside another (see `analyze`). */
  private analyzing = 0;
  /** The analyses running, innermost last: where the watchdog says a slow request was asked. */
  private running: ModuleAnalysis[] = [];
  /** Watches each request to the checker and ends the checker when it hangs (checker-watchdog.ts); none under TACTIQL_CHECKER_TIMEOUT=0. */
  private watchdog: Watchdog | undefined;
  /** The checker's process (see `checkerProcess`). */
  private readonly checkerChild: CheckerProcess | undefined;
  /** The process id of the type checker this compiler runs on, where its transport says it (a child process). */
  readonly checkerPid: number | undefined;
  private readonly writeCycles = new FieldWriteCycles();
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
  /**
   * Files that were overlaid and are no longer: the snapshot keeps the text it was given last, even
   * after the file is deleted (a file created again there would have it), so what is on disk is
   * given to it again at each change.
   */
  private readonly shadowed = new Set<string>();
  /** Without writes: the generated files the checker gets from memory, which no change on disk replaces. */
  private readonly generatedInMemory = new Set<string>();
  /** Whether the compiler writes the generated files (see `CompilerOptions.writes`). */
  readonly writes: boolean;
  private binders = new ReadingCache<string, Binders>();
  /** `returnedUse`, by function; null for none, and while it is being found (a function returning what it returns). */
  private returnedUses = new ReadingCache<string, Ast.Node | undefined>();
  /** Per snapshot: the modules each module's key plan reads (see `recordKeyPlan`), walked once. */
  private planReads = new Map<string, readonly string[]>();
  /** Per snapshot: whether a file is a test by the config's globs (see `isTest`). */
  private testModules = new Map<string, boolean>();
  /**
   * The work the dependency recording does, for the scaling tests to count rather than time:
   * walks of a module's key plan (once per module per snapshot), and matches of a file
   * against the `tests` globs (once per file per snapshot).
   */
  readonly recordingWork = { planWalks: 0, testMatches: 0 };
  private callSites = new ReadingCache<string, readonly (Ast.CallExpression | Ast.NewExpression | Ast.JsxSelfClosingElement | Ast.JsxOpeningElement)[]>();
  /** Kept across snapshots: unchanged files are not tokenized again. */
  private readonly callers = new CallerIndex();
  private indexFresh = false;
  private consumers = new ReadingCache<string, readonly Consumer[]>();
  /** The modules providing each data context, by its declaration (see `contextProvidersOf`). */
  private providers = new ReadingCache<string, readonly string[]>();
  private contextFunctions = new ReadingCache<string, Passed>();
  private listWriters = new ReadingCache<string, Ast.Node | undefined>();
  private mapUses = new ReadingCache<string, { node: Ast.Node; changed: boolean } | 'unseen' | undefined>();
  /** Per snapshot: the members the project writes under each name (see `membersNamed`). */
  private memberIndex = new ReadingCache<string, readonly Member[]>();
  /** Per snapshot: the implementations of a member a receiver's type admits, by member and type (see `ModuleAnalysis.memberImplementations`). */
  private readonly implementationCache = new ReadingCache<string, Passed | undefined>();
  readonly implementationsByType: AnalysisHost['implementationsByType'] = { get: (key, _name, compute) => this.implementationCache.get(key, compute) };
  /** What the project writes onto instances of a type under a member name (see `ModuleAnalysis.writtenMembers`). */
  private readonly writesCache = new ReadingCache<string, WritesOfType>();
  readonly writesByType: AnalysisHost['writesByType'] = { get: (key, compute) => this.writesCache.get(key, compute) };
  /** Per snapshot: whether only test files import a file, directly or not (see `testOnly`). */
  private testFiles = new Map<string, boolean>();
  private exportTables = new ReadingCache<string, readonly { name: string; declaration: Ast.Node; module?: string }[]>();
  /** Server and client modules (`serverComponents`), per snapshot. */
  private serverGraph: ServerGraph | undefined;
  /** Per snapshot: what each module's analysis used of other modules, by its file (see `hostFor`). */
  private analysisUses = new Map<string, Uses>();
  /** Per snapshot: what linking each module's operations used of other modules, by its file. */
  private linkUses = new Map<string, Uses>();
  /** Per snapshot: what each module's output read of other files (`outputFrame`): its compiled code and its own diagnostics, which every check and transform computes again. */
  private outputUses = new Map<string, Uses>();
  /** The files each module's imports have named in other case (see `miscasedImports`); kept across snapshots. */
  private miscased = new Map<string, string[]>();
  /** The module whose operation is being linked: what the linker uses is recorded for it. */
  private linking: string | undefined;
  /** Links under way (`link`), for a check cancelled inside one (`checkpoint`). */
  private linkDepth = 0;
  /** What a check that runs asks before each module it analyses (`CheckOptions.cancelled`). */
  private cancelled: (() => boolean) | undefined;
  /** Files whose text the checker handed out with no analysis or link running, and how often (see text-reads.ts). */
  private readonly unattributed: Map<string, number>;
  /** Per snapshot: the tsconfig and the files that make it what it is (see `tsconfigFiles`). */
  private tsconfigs: string[] | undefined;
  /** The `ServerGraph.signatures` of the last graph used before the last change. */
  private serverSignatures: Map<string, string> | undefined;
  /** Per snapshot: the project files each file reaches through imports (see `dependencyOf`). */
  private closures = new Map<string, ReadonlySet<string>>();
  /** Per snapshot: the modules that import each file, directly or not (see `importersOf`). */
  private reverseImports: Map<string, Set<string>> | undefined;

  private constructor(config: ResolvedConfig, backend: Backend, schema: SchemaModel, options: CompilerOptions = {}) {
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
      // No caller gets this compiler to close. Keep the startup error even
      // when the checker also fails to answer during shutdown.
      try { this.close(); } catch {}
      throw error;
    }
  }

  /** The config's `refetch` entries must fit the schema: said when the config loads, not at each list. */
  private checkRefetch(): void {
    const problems = Object.entries(this.config.refetch).flatMap(([type, field]) => {
      const problem = refetchProblem(this.schema, type, field);
      return problem ? [`refetch: { ${type}: '${field}' }: ${problem}`] : [];
    });
    if (problems.length) {
      throw new Error(`tactiql: ${codes.refetchConfig} the config's refetch does not fit the schema. ${problems.join(' ')} Each entry names a ` +
        'Query field that returns the type and takes its key fields as arguments.');
    }
  }

  /**
   * In a project that uses Graphcache: the note that names the object types the queries select
   * without a key (see `keylessSelected`; a mutation's result or a subscription's event is never
   * read again by a key), with the config's two ways to settle them: key fields, or `embedKeyless`.
   */
  keylessNote(operations: readonly Pick<LinkedOperation, 'document' | 'kind'>[]): string | undefined {
    if (!this.config.graphcache) return undefined;
    return during({ task: 'writing the note on keyless types' }, () => {
      const queries = operations.filter((operation) => operation.kind === 'query').map((operation) => operation.document);
      const names = keylessSelected(this.schema, queries, (type) => this.keyFieldsOf(type), this.config.keys);
      return keylessNote(names, (type) => idFieldsOf(this.schema, type), this.config.embedKeyless);
    });
  }

  /**
   * One note per entry of the config's `keys` whose every key field is an enum or a Boolean: how
   * many objects of the type such a key can tell apart (see `finiteKeysNotes`). With any cache:
   * tactiql's own matching of results and optimistic values goes by the same keys.
   */
  finiteKeysNotes(): string[] {
    return finiteKeysNotes(this.schema, this.config.keys);
  }

  /** TACTIQL1250, when graphql.cache.ts is generated for a Graphcache that ignores its possibleTypes. */
  graphcacheDiagnostic(): Diagnostic | undefined {
    if (!this.config.graphcache) return undefined;
    return graphcacheVersionDiagnostic(this.config.root);
  }

  /** Whether the config's `keys` says a type has no key (`keys: { Money: null }`). */
  keyless(type: string): boolean {
    return Object.hasOwn(this.config.keys, type) && this.config.keys[type] === null;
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
    const generated = within(ownFrame(), () => this.program.getSourceFile(this.config.output)!);
    const missing = new Set<string>();
    for (const statement of generated.statements) {
      // Imports, and re-exports (`export { QueryBoundary } from ...`).
      if (statement.kind !== k.ImportDeclaration && !(statement.kind === k.ExportDeclaration && (statement as Ast.ExportDeclaration).moduleSpecifier)) continue;
      const declaration = statement as Ast.ImportDeclaration | Ast.ExportDeclaration;
      // One that is not installed (yet) is TACTIQL1353, in each module that imports an entry.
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
      throw new Error(`tactiql: the runtime "${this.config.runtime}" does not export ${[...missing].join(', ')}, which the generated module imports. ${runtimeHelp()}`);
    }
  }

  /**
   * Where compiled code takes the runtime's features from (`installMutations`): the package of a runtime of the
   * `@tactiql/runtime` family, also behind a module of the app's own that hands its exports on (`runtime: './custom'`),
   * which the program then has files of. Undefined for a runtime made of something else.
   */
  private featuresFrom(): string | undefined {
    const core = coreRuntimeOf(this.config.runtime);
    if (core) return core;
    this.wrapsRuntime ??= within(ownFrame(), () => this.program.getSourceFileNames().some((file) => tactiqlPackageOf(file) === CORE_RUNTIME));
    return this.wrapsRuntime ? CORE_RUNTIME : undefined;
  }

  private wrapsRuntime: boolean | undefined;

  /** `schema`: already built from this config's schema files (`tactiql codegen` builds it once). */
  static async create(config: ResolvedConfig, schema?: SchemaModel, options: CompilerOptions = {}): Promise<Compiler> {
    const backend = await loadBackend(config.backend, config.root);
    // A cached import only waits for a microtask. In a loop of builds Node would
    // keep every exited checker and worker until the last synchronous build ends.
    await nextTurn();
    return new Compiler(config, backend, schema ?? SchemaModel.fromFiles(config.schema, config.later, config.root), options);
  }

  /**
   * A compiler for another config of the same project, with this one's backend (a config
   * that changed while a dev server runs). Throws when the backend is another one, or the
   * config does not fit the schema: this compiler is left as it was.
   */
  restart(config: ResolvedConfig): Compiler {
    if (config.backend !== undefined && config.backend !== this.backend.name) {
      throw new Error(`tactiql: the config's backend changed to "${config.backend}": restart to use it.`);
    }
    try {
      return new Compiler(config, this.backend, SchemaModel.fromFiles(config.schema, config.later, config.root), { writes: this.writes });
    } catch (error) {
      // It may have written its schema module: this compiler's is the one in use.
      this.writeSchemaModule();
      throw error;
    }
  }

  /** Writes the generated schema module; returns whether its contents changed. Without writes, writes nothing (false). */
  writeSchemaModule(): boolean {
    if (!this.writes) return false;
    return writeSchemaModule(this.config, this.schema);
  }

  /**
   * Without writes: the generated files whose contents on disk are not what codegen would write
   * (or that are missing), overlaid with what it would write. Returns them, by path.
   */
  private generateInMemory(): Record<string, string> {
    const generated: Record<string, string> = {};
    for (const { path, code } of generatedFiles(this.config, this.schema)) {
      if (!this.generatedInMemory.has(path) && existsSync(path) && readFileSync(path, 'utf8') === code) continue;
      this.overlay.set(path, code);
      this.generatedInMemory.add(path);
      generated[path] = code;
    }
    return generated;
  }

  /**
   * How many times what the compiler derived from the checker was dropped (`bind`: a change of the program, a check
   * cancelled or an analysis that failed): work done in steps over several turns (`checkSteps`) is only right while
   * this stays the same.
   */
  generation = 0;

  private bind(): void {
    this.generation++;
    const { config } = this;
    const project = this.snapshot.getConfiguredProject(config.tsconfig) ?? this.snapshot.getProjects()[0];
    if (!project) throw new Error(`tactiql: could not load the TypeScript project at ${config.tsconfig}.`);
    this.program = project.program;
    // What a walk up from a fragment found (scope.ts) is of the program before.
    forgetWalks(this);
    this.filesInSnapshot = undefined;
    this.programNames = undefined;
    this.wrapsRuntime = undefined;
    this.onDiskLinks = undefined;
    this.snapshotData.clear();
    this.ownInSnapshot.clear();
    this.checksInSnapshot.clear();
    this.questions.texts.clear();
    this.questions.entered.clear();
    this.sourcesInSnapshot = undefined;
    this.moduleNames = undefined;
    this.naming = undefined;
    this.baseNameKeys.clear();
    this.strangerNames.clear();
    this.packageDirs.clear();
    this.manifests.clear();
    this.manifestsInSnapshot = undefined;
    this.formMakers.clear();
    this.checker = project.checker;
    this.languageService = project.languageService;
    const generated = within(ownFrame(), () => this.program.getSourceFile(config.output));
    if (!generated) {
      throw new Error(`tactiql: the generated schema module ${config.output} is not part of ${config.tsconfig}. Add it to "include".`);
    }
    this.generatedPath = generated.path;
    this.refuseOwnPackages();
    this.facts = new TypeFacts(this.backend, this.api, this.checker, this.schema, this.generatedPath);
    this.analyses.clear();
    this.links.clear();
    this.tsconfigs = undefined;
    this.listReads.clear();
    this.binders.clear();
    this.contextFunctions.clear();
    this.callSites.clear();
    this.returnedUses.clear();
    this.planReads.clear();
    this.testModules.clear();
    this.consumers.clear();
    this.providers.clear();
    this.listWriters.clear();
    this.mapUses.clear();
    this.memberIndex.clear();
    this.implementationCache.clear();
    this.writesCache.clear();
    this.testFiles.clear();
    this.exportTables.clear();
    // What the server ran before this change, to tell which modules report something else now (see `affectedBy`).
    if (this.serverGraph) this.serverSignatures = this.serverGraph.signatures();
    this.serverGraph = undefined;
    this.closures.clear();
    this.reverseImports = undefined;
    this.analysisUses.clear();
    this.linkUses.clear();
    this.carriedInSnapshot.clear();
    this.outputUses.clear();
    this.unattributed.clear();
    this.indexFresh = false;
    this.keyFields.clear();
    this.keyFragments.clear();
    this.canTake.clear();
    const host: LinkHost = {
      schema: this.schema.schema,
      operationDirectives: operationDirectivesOf(this.schema, this.config.operationDirectives),
      fragmentOf: (spread) => {
        this.linkUsesOf()?.analyses.add(spread.file);
        return this.analyze(spread.file)?.fragments.get(spread.name);
      },
      inProject: (file) => {
        this.linkUsesOf()?.analyses.add(file);
        return !!this.analyze(file);
      },
      failed: (file) => {
        this.linkUsesOf()?.analyses.add(file);
        return !!this.analyze(file)?.diagnostics.some((diagnostic) => diagnostic.severity === 'error');
      },
      relative: (file) => relative(this.config.root, file),
      position: (file, offset) => {
        const at = this.analysisOf(file)?.diagnostic('error', '', offset, offset, '');
        return at ? `${basename(file)}:${at.line}:${at.column}` : basename(file);
      },
      keyFields: (type) => this.keyFieldsOf(type),
      keyFragments: (type) => this.keyFragmentsOf(type),
      // What a module's key plan reads (see `Linker.plan`): its roots, and the fragments it spreads.
      rootsOf: (file) => {
        this.linkUsesOf()?.analyses.add(file);
        const analysis = this.analyze(file);
        return analysis ? [...analysis.operations, ...analysis.fragments.values()] : [];
      },
      textOf: (file, start, end) => {
        this.linkUsesOf()?.analyses.add(file);
        return this.analysisOf(file)?.sourceText.slice(start, end) ?? '';
      },
      functionOf: (fragment) => {
        this.linkUsesOf()?.analyses.add(fragment.file);
        return this.analyze(fragment.file)?.ownerOf(fragment).function;
      },
      keyParameter: (fragment, keys) => {
        this.linkUsesOf()?.analyses.add(fragment.file);
        const analysis = this.analyze(fragment.file);
        const parameter = analysis?.keyParameter(fragment);
        if (!analysis || !parameter) return { cause: 'whole', why: `${fragment.name} is not part of the project` };
        return 'reason' in parameter ? { cause: parameter.cause, why: parameter.reason } : analysis.keyReadsProblem(fragment, keys);
      },
      ...(this.config.keyFields.length ? {
        sharedFields: (type: string) => this.sharedFields(type),
        // A mutation linked with what a list's stableUnder asks it to carry (`linkCarrying`) shares those fields alone.
        sharesResult: (kind: 'mutation' | 'subscription') => this.config[`${kind}Results`] === 'shared' || this.carrying !== undefined,
      } : {}),
      readsOn: (type: string) => this.readsOn(type),
      argumentsRead: (type: string, entry: string) => {
        entered(fieldsOn(type));
        return indexReads(() => this.queryFields.argumentsOf(type, entry, () => this.schemaModules(), (file) => this.analyze(file)));
      },
    };
    this.linker = new Linker(host);
    this.appLinker = new Linker({
      ...host,
      fragmentOf: (spread) => {
        const fragment = host.fragmentOf(spread);
        if (!fragment) return fragment;
        // Whether a test module is only imported by tests: its importers say.
        if (this.isTest(fragment.file)) this.linkUsesOf()?.importers.add(fragment.file);
        if (!this.testOnly(fragment.file)) return fragment;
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
    // What every query and fragment of the project reads on the type (see `projectQueries`).
    entered(fieldsOn(type));
    if (this.carrying) return this.carrying.get(type) ?? [];
    return indexReads(() => this.queryFields.fieldsOf(type, () => this.schemaModules(), (file) => this.analyze(file)));
  }

  /**
   * Every field queries and fragments read on a type, those with arguments as `name(args)`: what
   * an optimistic value written whole selects below it (see `Linker`'s `optimisticValues`).
   */
  readsOn(type: string): readonly string[] {
    entered(fieldsOn(type));
    return indexReads(() => this.queryFields.entriesOf(type, () => this.schemaModules(), (file) => this.analyze(file)));
  }

  /** While a mutation is linked with urql's document cache: what its result carries for other queries, by type (see `linkCarrying`). */
  private carrying: ReadonlyMap<string, readonly string[]> | undefined;
  /** A mutation linked so: the first document and what it carried, to tell whether a change of another module changes it. */
  private readonly carried = new WeakMap<LinkedOperation, Carried>();
  private lastCarried: Carried | undefined;
  /** Per snapshot: what each link frame's mutations carried for other queries (`linkCarrying`), by the frame's id. */
  private carriedInSnapshot = new Map<string, Carried[]>();

  /**
   * Links an operation. With urql's document cache (no Graphcache in the project), a mutation
   * whose call leaves the refetch to the cache carries for other queries only what leaves one
   * of them alone after it (`carriedFields`): it is linked once without those fields, the rule
   * is run for every query of the project on that result, and linked again with the fields of
   * the queries that the result's fields would spare a request. A field for a query asked again
   * all the same would only grow the document, and a screen's edit would change it.
   * Graphcache keeps no query's copy: a field the result carries is what updates every screen
   * that shows it, so there a result carries what any query reads, as a subscription's event
   * does (it asks nothing again), and a call with its own `refetch`.
   *
   * With `mutationResults: 'own'` only the queries that declare `stableUnder` are looked at:
   * "leave my list alone after a change of these fields" is asked of the mutations by the list's
   * author, and takes a result with every field the list shows.
   */
  private linkCarrying(operation: OperationIR, link: (carrying: ReadonlyMap<string, readonly string[]> | undefined) => LinkResult): LinkResult {
    this.lastCarried = undefined;
    const refetch = operation.refetch?.kind ?? 'none';
    if (operation.operation !== 'mutation' || !this.config.keyFields.length ||
      (refetch !== 'none' && refetch !== 'unknown') || this.graphcache()) return link(undefined);
    const first = link(new Map());
    if (first.problems.length) return first;
    const entities = mergeEntities(first.entities, operation.entities);
    // Every query of the project, asked in a frame of its own: the link owes what they carry (`CARRIED`), not every file.
    entered(CARRIED);
    const fields = indexReads(() => this.carriedBy(first, entities));
    const result = fields.size ? link(fields) : first;
    this.lastCarried = { first, entities, fields };
    const frame = currentFrame()?.id;
    if (frame) {
      let records = this.carriedInSnapshot.get(frame);
      if (!records) this.carriedInSnapshot.set(frame, (records = []));
      records.push(this.lastCarried);
    }
    return result;
  }

  /** What a mutation's first document (without fields for other queries) carries for them (see `linkCarrying`). */
  private carriedBy(first: LinkResult, entities: LinkedOperation['entities']): ReadonlyMap<string, readonly string[]> {
    if (!entities) return new Map();
    const shared = this.config.mutationResults === 'shared';
    // Without `shared`, only a list whose author wrote a `stableUnder` has a mutation carry anything for it.
    const { queries: all, starts } = shared ? { queries: this.projectQueries(), starts: new Map<never, never>() } : this.stableQueries();
    if (!all.length) return new Map();
    const itemFields = this.itemFields(all);
    const rows = afterMutation(entities, first.typenames, all, mutationResultTypes(this.schema, first.document, entities),
      namedResultTypes(this.schema, first.document, entities), abstractResultTypes(this.schema, first.document, entities), itemFields,
      wholeLists(this.schema, first.document, entities));
    return new Map([...carriedFields(shared ? rows : rows.filter((row) => declaredStable(row, starts)), itemFields)].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([type, names]) => [type, [...names].sort()]));
  }

  /** Whether the project runs on Graphcache: the config says so. */
  graphcache(): boolean {
    return !!this.config.graphcache;
  }

  /**
   * What each of these queries does after the mutation, by the rule of the project's cache:
   * urql's document cache (`afterMutation`) or Graphcache (`afterMutationGraphcache`). What
   * `tactiql print`, the snapshot and the request log's checks say.
   */
  afterMutation(operation: LinkedOperation, queries: readonly LinkedOperation[]): { readonly cache: MutationCache; readonly rows: AfterMutation[] } {
    if (this.graphcache()) {
      const byName = new Map(queries.map((query) => [query.name, query]));
      const selections = (name: string, type: string) => {
        const query = byName.get(name);
        return query ? selectionsOn(this.schema, query.document, type, (each) => this.identityOf(each)) : undefined;
      };
      return {
        cache: 'graphcache',
        rows: afterMutationGraphcache(operation.entities, operation.typenames, queries, operation.directResultTypes ?? [], operation.abstractResultTypes ?? [], selections,
          wholeLists(this.schema, operation.document, operation.entities)),
      };
    }
    return {
      cache: 'document',
      rows: afterMutation(operation.entities, operation.typenames, queries, operation.directResultTypes, operation.namedResultTypes, operation.abstractResultTypes, this.itemFields(queries),
        wholeLists(this.schema, operation.document, operation.entities)),
    };
  }

  /** The queries a call with its own `refetch` leaves showing what its result does not have (see `keptAfter`). */
  keptAfter(operation: LinkedOperation, queries: readonly LinkedOperation[], asks: readonly MutationAsk[]): KeptAfter[] {
    const byName = new Map(queries.map((query) => [query.name, query]));
    return keptAfter(operation, asks, (name, type) => {
      const query = byName.get(name);
      return query && selectionsOn(this.schema, query.document, type, (each) => this.identityOf(each));
    });
  }

  /** What each of these queries selects on objects of a type, as a feed's items (see `selectedOn`), by the query's name. */
  itemFields(queries: readonly LinkedOperation[]): (query: string, type: string) => readonly string[] | undefined {
    const byName = new Map(queries.map((query) => [query.name, query]));
    return (name, type) => {
      const query = byName.get(name);
      return query ? selectedOn(this.schema, query.document, type, (each) => this.identityOf(each)) : undefined;
    };
  }

  /**
   * The project's queries, linked, by module: kept between changes as the index of the fields
   * queries read is (`queryFields`), whose bookkeeping says which modules a change can change
   * the selections of (see `invalidateFieldContributions`). A module is linked again when it is
   * one of those, or its queries spread a fragment of one; the others keep theirs, so a change
   * does not analyze every module the project has to know what a mutation carries.
   */
  private queriesByFile: Map<string, LinkedOperation[]> | undefined;
  private readonly staleQueries = new Set<string>();

  /** What a change can change of the project's queries (see `queriesByFile`): undefined, all of them. */
  private invalidateQueries(region?: ReadonlySet<string>): void {
    if (!region || !this.queriesByFile) {
      this.queriesByFile = undefined;
      this.staleQueries.clear();
      return;
    }
    for (const [file, operations] of this.queriesByFile) {
      if (region.has(file) || operations.some((operation) => operation.dependencies.some((dependency) => region.has(dependency)))) this.staleQueries.add(file);
    }
  }

  /** Every query of the project, linked: what the rule after a mutation looks at. */
  private projectQueries(): LinkedOperation[] {
    // Every query of the project, kept from earlier checks or linked now: whoever takes them owes every
    // file (a module that starts or stops reading a field changes them), until the readers of what a
    // mutation inserts are an answer of their own.
    entered(WHOLE_PROJECT);
    // The index's bookkeeping is what keeps these: without it (never built, or let go), every module is linked again.
    if (!this.queryFields.initialized) this.queriesByFile = undefined;
    this.queryFields.fieldsOf('', () => this.schemaModules(), (file) => this.analyze(file));
    const sources = this.schemaModules();
    const known = (this.queriesByFile ??= new Map());
    for (const file of sources) {
      if (known.has(file) && !this.staleQueries.has(file)) continue;
      const out: LinkedOperation[] = [];
      for (const operation of this.queriesIn(file)) this.addQuery(out, operation);
      known.set(file, out);
    }
    this.staleQueries.clear();
    if (known.size > sources.length) for (const file of [...known.keys()]) if (!sources.includes(file)) known.delete(file);
    return sources.flatMap((file) => known.get(file) ?? []);
  }

  /** A module's queries, to link (`addQuery`) for `projectQueries`: none while it has errors. */
  private queriesIn(file: string): OperationIR[] {
    const analysis = this.analyze(file);
    if (!analysis || analysis.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return [];
    return analysis.operations.filter((operation) => operation.operation === 'query');
  }

  private addQuery(out: LinkedOperation[], operation: OperationIR): void {
    const linked = this.link(operation);
    if (!linked.derived && !linked.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) out.push(linked);
  }

  /**
   * `projectQueries` in steps: the modules the index of reads analyses (`sharedFieldsSteps`), then each query of the
   * project not linked since the last change, one a step. What a mutation whose result carries what every query reads
   * links before its own link, which then finds them all linked.
   */
  *projectQueriesSteps(): Steps<void> {
    yield* this.sharedFieldsSteps();
    yield;
    if (!this.queryFields.initialized) this.queriesByFile = undefined;
    this.queryFields.fieldsOf('', () => this.schemaModules(), (file) => this.analyze(file));
    const known = (this.queriesByFile ??= new Map());
    for (const file of this.schemaModules()) {
      if (known.has(file) && !this.staleQueries.has(file)) continue;
      const out: LinkedOperation[] = [];
      for (const operation of this.queriesIn(file)) {
        yield;
        this.addQuery(out, operation);
      }
      known.set(file, out);
      this.staleQueries.delete(file);
    }
  }

  /**
   * The queries whose author wrote a `stableUnder`, linked, and what the `startPages()` calls of a feed definition
   * declare, by its operation's name. Only the modules that have the word in their text are analyzed, and those of the
   * definitions they start: in a project without one, a mutation asks nothing of the other modules, so that a page's
   * output does not depend on every module of the project.
   */
  private stableQueries(): { readonly queries: readonly LinkedOperation[]; readonly starts: ReadonlyMap<string, readonly (readonly string[])[]> } {
    const starts = new Map<string, (readonly string[])[]>();
    const queries = new Map<string, LinkedOperation>();
    const linked = (operation: OperationIR) => {
      const known = queries.get(operation.name);
      if (known) return known;
      const query = this.link(operation);
      if (!query.derived && !query.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) queries.set(operation.name, query);
      return query;
    };
    const sound = (file: string) => {
      const analysis = this.analyze(file);
      return analysis && !analysis.diagnostics.some((diagnostic) => diagnostic.severity === 'error') ? analysis : undefined;
    };
    const mentioning = new Set(this.callerIndex().filesWith('stableUnder'));
    for (const file of this.sourceFiles()) {
      if (!mentioning.has(file)) continue;
      const analysis = sound(file);
      if (!analysis) continue;
      for (const operation of analysis.operations) {
        if (operation.operation === 'query' && (operation.stableUnder || Array.isArray(analysis.stableUnderOf(operation)))) linked(operation);
      }
      for (const { file: home, definition, fields } of analysis.stableStarts) {
        const owner = sound(home);
        const operation = owner?.operations.find((each) => each.definition === definition && owner.isFeed(each));
        if (!operation) continue;
        const { name } = linked(operation);
        starts.set(name, [...(starts.get(name) ?? []), fields]);
      }
    }
    return { queries: [...queries.values()], starts };
  }

  /** Whether this operation's document consulted the project-wide field index, or the queries of the project. */
  readsSharedFields(operation: LinkedOperation): boolean {
    return this.sharedReads.has(operation) || this.carried.has(operation);
  }

  /**
   * Whether what this operation selects is answered by the index of reads by type, which a change leaves modules to
   * analyse in (`sharedFieldsStale`): a shared subscription's event, or a mutation's result that carries what every
   * query reads (`mutationResults: 'shared'`). Without it a mutation's result asks only the queries with a `stableUnder`.
   */
  readsFieldIndex(operation: LinkedOperation): boolean {
    return this.sharedReads.has(operation) || this.readsProjectQueries(operation);
  }

  /** Whether what this mutation's result carries is found from every query of the project, linked (`projectQueriesSteps`). */
  readsProjectQueries(operation: LinkedOperation): boolean {
    return this.carried.has(operation) && this.config.mutationResults === 'shared';
  }

  /** Whether another module changed the fields this operation selects for the cache. */
  sharedReadsChanged(operation: LinkedOperation): boolean {
    const carried = this.carried.get(operation);
    if (carried) {
      return !sameCarried(this.carriedBy(carried.first, carried.entities), carried.fields);
    }
    const reads = this.sharedReads.get(operation);
    if (!reads) return false;
    for (const [type, before] of reads) {
      // `Type()`: every field read on it, with arguments too (an optimistic value written whole).
      const now = type.endsWith('()') ? this.readsOn(type.slice(0, -2)) : this.sharedFields(type);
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
          this.invalidateQueries();
          return;
        }
      }
      this.queryFields.invalidate(region);
      this.invalidateQueries(region);
    } else {
      this.queryFields.invalidate();
      this.invalidateQueries();
    }
  }

  /** Every field the project's queries and fragments select, by field name, with where (see `insertDiagnostics`): one entry. */
  private listReads = new ReadingCache<'', Map<string, readonly ListRead[]>>();

  private readsOf(name: string): readonly ListRead[] {
    return this.listReads.get('', () => {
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
      for (const file of this.schemaModules()) {
        const analysis = this.analyze(file);
        if (!analysis) continue;
        for (const fragment of analysis.fragments.values()) walk(fragment.set, fragment, []);
        for (const operation of analysis.operations) if (operation.operation === 'query') walk(operation.set, operation, []);
      }
      return index;
    }).get(name) ?? [];
  }

  /**
   * An insert shows its value in the list `insert.into` names at once, so the value has to have
   * every field that list's items read (in any query or fragment of the project that selects
   * the list, under the same response key, or in the feed's pages operation): each field left
   * out is TACTIQL1129 at the object that lacks it, naming the reader. A list the compiler finds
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

  /** Whether a selection on `condition` (a type, or an inline fragment's) holds for objects of `type`. */
  private applies(condition: string, type: string): boolean {
    return condition === type || this.schema.possibleTypes(condition).includes(type);
  }

  /** What these selections select on objects of `type`, by response key: fragments spread in them and inline fragments for it included. */
  private sourceItemFields(sources: readonly Source[], type: string): Map<string, { name: string; args: number; nested: Source[]; readers: Source[] }> {
    const out = new Map<string, { name: string; args: number; nested: Source[]; readers: Source[] }>();
    const visit = (set: SelectionSet, root: RootIR, path: readonly string[], seen: ReadonlySet<string>) => {
      if (!this.applies(set.type, type)) return;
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
  }

  /**
   * The selections of the items of the list an insert names, in every query or fragment of the
   * project that reads it (under the same response key, or in the feed's pages operation): a
   * connection's nodes. The modules they are in go into `readers`.
   */
  private insertSources(check: InsertCheck, readers: Set<string>, connection?: ConnectionReads): Source[] {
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
    } else if (check.definition) {
      // A list a definition returns: the field its result lands at in the definition's operation, and every read of it.
      for (const list of check.definition) {
        readers.add(list.file);
        const found = this.definitionListField(list.file, list.spread);
        if (!found) continue;
        for (const read of this.readsOf(found.field)) {
          if (read.field.key !== found.key || !read.field.set || !this.applies(read.owner.type, found.parent)) continue;
          sources.push({ set: read.field.set, root: read.root, path: read.path });
          listType = read.field.set.type;
        }
      }
    } else if (check.key !== undefined) {
      for (const read of this.readsOf(check.field)) {
        if (read.field.key !== check.key || !read.field.set || !check.parents.some((parent) => this.applies(read.owner.type, parent))) continue;
        sources.push({ set: read.field.set, root: read.root, path: read.path });
        listType = read.field.set.type;
      }
    }
    if (!sources.length || listType === undefined) return [];
    // In the order of the files and the places they are in, not the order the project's
    // modules were analyzed in: the reader a message names is the first one's.
    sources.sort((a, b) => compareText(a.root.file, b.root.file) || a.root.start - b.root.start || compareText(a.path.join('.'), b.path.join('.')));
    // A connection: its nodes are the items, `edges { node { ... } }` and `nodes { ... }`, whichever its readers read.
    if (listType !== check.type) {
      const fields = this.sourceItemFields(sources, listType);
      const edges = this.schema.field(listType, 'edges');
      const edgeSources = edges ? [...fields.values()].filter((field) => field.name === 'edges').flatMap((field) => field.nested) : [];
      const edgeFields = edges ? [...this.sourceItemFields(edgeSources, getNamedType(edges.type).name).values()] : [];
      sources = [
        ...[...fields.values()].filter((field) => field.name === 'nodes').flatMap((field) => field.nested),
        ...edgeFields.filter((field) => field.name === 'node').flatMap((field) => field.nested),
      ];
      if (connection) {
        // What the row changes that the client cannot write: the connection's count (any field of its own but its lists and
        // pageInfo, which is left as the server gave it), an edge's cursor; and the fields of an edge insert has no value for.
        for (const field of fields.values()) {
          if (!['edges', 'nodes', 'pageInfo'].includes(field.name) && !field.name.startsWith('__')) connection.counted.push({ what: `${listType}.${field.name}`, reader: field.readers[0]! });
        }
        const edge = edges && getNamedType(edges.type).name;
        connection.edgeType = edge;
        for (const field of edgeFields) {
          if (field.name === 'cursor') connection.counted.push({ what: `${edge}.cursor`, reader: field.readers[0]! });
          else if (field.name !== 'node' && !field.name.startsWith('__')) connection.edge.push({ what: `${edge}.${field.name}`, reader: field.readers[0]! });
        }
      }
    }
    for (const source of sources) readers.add(source.root.file);
    return sources;
  }

  /**
   * A subscription whose events go into a list (`insert`): what the list's items read, merged
   * into what it selects of each event's object, so the row shows as the list's others do. A
   * field the items read with a value of their own query (a variable, a prop) the subscription
   * cannot ask with: TACTIQL1361 at the insert, and left out. The operation with the merged
   * selection, or the operation itself where nothing is merged.
   */
  private eventSelection(operation: OperationIR, analysis: ModuleAnalysis): { operation: OperationIR; diagnostics: Diagnostic[] } {
    const diagnostics: Diagnostic[] = [];
    const checks = (operation.inserts ?? []).filter((check) => check.event);
    const rootField = [...operation.set.fields.values()][0];
    if (!checks.length || !rootField?.set) return { operation, diagnostics };
    const copy = (set: SelectionSet): SelectionSet => ({
      type: set.type,
      fields: new Map([...set.fields].map(([key, field]) => [key, { ...field, set: field.set && copy(field.set) }])),
      inline: new Map([...set.inline].map(([type, inline]) => [type, copy(inline)])),
      spreads: new Map(set.spreads),
    });
    const top = copy(rootField.set);
    const reported = new Set<string>();
    /** A variable anywhere in an argument's value: the reader's own, which the event cannot be asked with. */
    const variable = (value: ArgValue): boolean =>
      value.kind === 'variable' || (value.kind === 'list' && value.items.some(variable)) || (value.kind === 'object' && value.fields.some((field) => variable(field.value)));
    for (const check of checks) {
      // The object of each event: the field's own value, or the payload's field that is it.
      let object = top;
      const at = check.event!.field;
      if (at !== undefined) {
        const definition = this.schema.field(top.type, at);
        if (!definition) continue;
        let field = top.fields.get(at);
        if (!field) top.fields.set(at, (field = { key: at, name: at, args: [], set: createSelectionSet(getNamedType(definition.type).name), cond: null, note: `selected for ${check.into}` }));
        if (!field.set) continue;
        object = field.set;
      }
      const sources = this.insertSources(check, new Set());
      const merge = (set: SelectionSet, sources: readonly Source[], type: string, prefix: string) => {
        // Key fields and __typename the cache has selected anyway.
        const keys = this.identityOf(type);
        for (const [key, read] of this.sourceItemFields(sources, type)) {
          if (read.name.startsWith('__') || keys.includes(read.name)) continue;
          if (set.fields.has(key) && !set.fields.get(key)!.set) continue;
          const reader = read.readers[0]!;
          const node = reader.set.fields.get(key);
          if (!node) continue;
          if (node.args.some((arg) => variable(arg.value))) {
            const id = `${check.into}:${prefix}${key}`;
            if (reported.has(id) || !check.at) continue;
            reported.add(id);
            const owner = this.analysisOf(reader.root.file);
            const where = owner?.readsLandingAt(reader.root.name, reader.path)[0];
            const range = where ? { start: where.start, end: where.end } : { start: reader.root.start, end: reader.root.end };
            const line = this.locate(reader.root.file, range.start, range.end, '').line;
            const args = node.args.map((arg) => arg.name).join(', ');
            const diagnostic = analysis.diagnostic('error', codes.eventRead, check.at.start, check.at.end,
              `Each ${check.where} event goes into ${check.into}, whose items ${reader.root.name} (${basename(reader.root.file)}:${line}) reads ` +
              `with a value of its own query: ${prefix}${read.name}({ ${args} }). The subscription cannot ask for the event's ${prefix}${read.name} ` +
              `with that value, so the row would show without it. Read ${read.name} with literals or constants (the same in every query), ` +
              `or leave insert out and refetch the list on each event: refetch: ['${check.type}'].`, { recipe: 'constant' });
            diagnostic.related = [this.locate(reader.root.file, range.start, range.end, `${read.name} is read here`)];
            diagnostics.push(diagnostic);
            continue;
          }
          const definition = this.schema.field(type, read.name);
          if (!definition) continue;
          const named = getNamedType(definition.type);
          let field = set.fields.get(key);
          if (!field) {
            set.fields.set(key, (field = {
              key, name: read.name, args: node.args, cond: null, note: `selected for ${check.into}`,
              set: isCompositeType(named) ? createSelectionSet(named.name) : undefined,
            }));
          }
          if (!field.set || !read.nested.length || !isCompositeType(named)) continue;
          // Of an interface or union: what is read of it, then what is read of each member in an inline fragment.
          if (!isObjectType(named)) {
            merge(field.set, read.nested, named.name, `${prefix}${read.name}.`);
            for (const member of this.schema.possibleTypes(named.name)) {
              const own = new Map([...this.sourceItemFields(read.nested, member)].filter(([each]) => !field!.set!.fields.has(each)));
              if (!own.size) continue;
              let inline = field.set.inline.get(member);
              if (!inline) field.set.inline.set(member, (inline = createSelectionSet(member)));
              merge(inline, read.nested, member, `${prefix}${read.name}.`);
            }
          } else merge(field.set, read.nested, named.name, `${prefix}${read.name}.`);
        }
      };
      // An event of an interface or union: what is read of it, then what is read of each member in an inline fragment.
      if (this.schema.isAbstract(object.type)) {
        merge(object, sources, object.type, '');
        for (const member of this.schema.possibleTypes(object.type)) {
          if (![...this.sourceItemFields(sources, member).keys()].some((key) => !object.fields.has(key))) continue;
          let inline = object.inline.get(member);
          if (!inline) object.inline.set(member, (inline = createSelectionSet(member)));
          merge(inline, sources, member, '');
        }
      } else merge(object, sources, object.type, '');
    }
    const set = createSelectionSet(operation.set.type);
    for (const [key, field] of operation.set.fields) set.fields.set(key, field === rootField ? { ...field, set: top } : field);
    return { operation: { ...operation, set }, diagnostics };
  }

  /**
   * A mutation whose `insert` puts a value in a list: what the list's items read, merged into what it
   * selects of the object that takes the value's place once it succeeds (what its field returns, or the
   * one field of a payload that is of the list's type, not a list), so the row shows the server's value
   * of each field the list reads, however the value gives it (a literal, a binding, a helper's return,
   * null). An object with key fields given as query data gets its key alone (see `merge`). The operation
   * with the merged selection (the operation itself where nothing is merged), and per insert the fields
   * with arguments the list reads of its items, at any depth (`author.avatar`), which no result carries,
   * and the fields the object then selects without arguments (`comments`, read as `comments()`).
   */
  private insertedSelection(operation: OperationIR): { operation: OperationIR; unselected: Map<InsertCheck, string[]>; carried: Map<InsertCheck, Set<string>> } {
    const unselected = new Map<InsertCheck, string[]>();
    const carried = new Map<InsertCheck, Set<string>>();
    const checks = (operation.inserts ?? []).filter((check) => !check.event && !check.removes && !check.existing);
    const rootField = [...operation.set.fields.values()][0];
    const returned = rootField && this.schema.mutationType ? this.schema.field(this.schema.mutationType, rootField.name) : undefined;
    if (!checks.length || !rootField?.set || !returned || isListType(getNullableType(returned.type))) return { operation, unselected, carried };
    const copy = (set: SelectionSet): SelectionSet => ({
      type: set.type,
      fields: new Map([...set.fields].map(([key, field]) => [key, { ...field, set: field.set && copy(field.set) }])),
      inline: new Map([...set.inline].map(([type, inline]) => [type, copy(inline)])),
      spreads: new Map(set.spreads),
    });
    const top = copy(rootField.set);
    const note = 'selected for the inserted value';
    let skipped: string[] = [];
    /** `written`: the value's objects at this place, each form of it (a literal, a branch of a condition); `at`: its path from the item. */
    const merge = (set: SelectionSet, sources: readonly Source[], type: string, written: readonly WrittenObject[], at: string) => {
      for (const [key, read] of this.sourceItemFields(sources, type)) {
        if (read.name.startsWith('__')) continue;
        // A field with arguments has no one value to select: TACTIQL1360 says the list is asked.
        if (read.args) {
          skipped.push(at + read.name);
          continue;
        }
        const definition = this.schema.field(type, read.name);
        if (!definition) continue;
        const named = getNamedType(definition.type);
        let field = set.fields.get(key);
        if (!field) set.fields.set(key, (field = { key, name: read.name, args: [], cond: null, note, set: isCompositeType(named) ? createSelectionSet(named.name) : undefined }));
        if (!field.set || !read.nested.length || !isCompositeType(named)) continue;
        // An object with key fields that every form of the value gives as query data (`author: viewer`):
        // its query selects what the list reads of it (TACTIQL1129), so its fields are the server's for
        // its key. Its key is enough: where the result names another object, the run time looks for that
        // one's fields on screen, or keeps the row's and asks the list. Selecting them would make the
        // result carry fields of an object other queries hold at a link, which asks those queries again.
        const keys = this.identityOf(named.name);
        const data = keys.length > 0 && !isListType(getNullableType(definition.type)) && written.length > 0 && written.every((object) => {
          const given = object.data?.get(read.name);
          return !!given?.length && given.every((data) => data.sources().length > 0) && !object.fields.get(read.name)?.length;
        });
        if (data) {
          for (const name of keys) if (!field.set.fields.has(name)) field.set.fields.set(name, { key: name, name, args: [], cond: null, note, set: undefined });
          continue;
        }
        within(field.set, read.nested, named.name, written.flatMap((object) => object.fields.get(read.name) ?? []), `${at}${read.name}.`);
      }
    };
    // Of an interface or union: what is read of it, then what is read of each member in an inline fragment.
    const within = (set: SelectionSet, sources: readonly Source[], type: string, written: readonly WrittenObject[], at = '') => {
      merge(set, sources, type, written, at);
      if (!this.schema.isAbstract(type)) return;
      for (const member of this.schema.possibleTypes(type)) {
        if (![...this.sourceItemFields(sources, member).keys()].some((key) => !set.fields.has(key))) continue;
        let inline = set.inline.get(member);
        if (!inline) set.inline.set(member, (inline = createSelectionSet(member)));
        merge(inline, sources, member, written.filter((object) => object.type === member), at);
      }
    };
    const fits = (type: string, item: string) => this.applies(type, item) || this.applies(item, type);
    for (const check of checks) {
      let object: SelectionSet | undefined;
      if (fits(top.type, check.type)) object = top;
      else {
        // A payload: its one field of the list's type that is not a list.
        const payload = this.schema.schema.getType(top.type);
        const children = isObjectType(payload)
          ? Object.values(payload.getFields()).filter((child) => !child.args.length && !isListType(getNullableType(child.type)) && fits(getNamedType(child.type).name, check.type))
          : [];
        if (children.length !== 1) continue;
        const child = children[0]!;
        let field = top.fields.get(child.name);
        if (!field) top.fields.set(child.name, (field = { key: child.name, name: child.name, args: [], set: createSelectionSet(getNamedType(child.type).name), cond: null, note }));
        object = field.set;
      }
      if (!object) continue;
      const sources = this.insertSources(check, new Set());
      skipped = [];
      if (sources.length) within(object, sources, object.type === check.type || !this.schema.isAbstract(object.type) ? object.type : check.type, check.values);
      if (skipped.length) unselected.set(check, [...new Set(skipped)]);
      carried.set(check, new Set([...object.fields.values()].filter((field) => !field.args.length).map((field) => field.key)));
    }
    const set = createSelectionSet(operation.set.type);
    for (const [key, field] of operation.set.fields) set.fields.set(key, field === rootField ? { ...field, set: top } : field);
    return { operation: { ...operation, set }, unselected, carried };
  }

  private insertDiagnostics(operation: OperationIR): { diagnostics: Diagnostic[]; readers: string[]; counted: Map<InsertCheck, { what: string; reader: string; given?: true }> } {
    const diagnostics: Diagnostic[] = [];
    const readers = new Set<string>();
    const counted = new Map<InsertCheck, { what: string; reader: string; given?: true }>();
    const analysis = this.analysisOf(operation.file);
    if (!analysis || !(operation.inserts || operation.removeLists || operation.values)) return { diagnostics, readers: [], counted };
    const itemFields = (sources: readonly Source[], type: string) => this.sourceItemFields(sources, type);
    const describe = (source: Source) => {
      const owner = this.analysisOf(source.root.file);
      const read = owner?.readsLandingAt(source.root.name, source.path)[0];
      const range = read ? { start: read.start, end: read.end } : { start: source.root.start, end: source.root.end };
      const located = this.locate(source.root.file, range.start, range.end, '');
      return { file: source.root.file, ...range, text: `${source.root.name} (${basename(source.root.file)}:${located.line})` };
    };

    // A value an optimistic value writes whole is checked like an insert's, once per type its
    // object can be, against the reads of the field on that type: the object of that type with
    // the field, as written (a type no query reads the field on needs nothing).
    type Check = InsertCheck & { readonly value?: { readonly only: string; readonly check: ValueCheck; readonly first: boolean } };
    const checks: Check[] = [...operation.inserts ?? [], ...operation.removeLists ?? []];
    for (const value of operation.values ?? []) {
      value.parents.forEach((member, index) => {
        const holder: WrittenObject = {
          type: member,
          start: value.start,
          end: value.end,
          fields: new Map([[value.field, value.values.filter((each) => this.schema.field(member, value.field) && this.applies(getNamedType(this.schema.field(member, value.field)!.type).name, each.type))]]),
          ...(value.data.length ? { data: new Map([[value.field, value.data]]) } : {}),
        };
        checks.push({ where: value.where, into: value.path, field: value.field, type: member, parents: [member], values: [holder], value: { only: value.field, check: value, first: index === 0 } });
      });
    }
    /** A value's missing field, once for every type its object can be that reads it the same way. */
    const valueReported = new Set<string>();
    for (const check of checks) {
      let sources: Source[] = [];
      if (check.value) {
        // The sets that read the field on objects of this type.
        const seen = new Set<SelectionSet>();
        for (const read of this.readsOf(check.value.only)) {
          if (!this.applies(read.owner.type, check.type) || seen.has(read.owner)) continue;
          seen.add(read.owner);
          sources.push({ set: read.owner, root: read.root, path: read.path.slice(0, -1) });
        }
        // An object patched per set of arguments keeps what it does not write: only its arguments are checked.
        if (check.value.check.part) {
          if (check.value.first) diagnostics.push(...this.valueArguments(operation, check.value.check, analysis, readers, describe));
          continue;
        }
        // An object with key fields a query reads under the field (a connection's nodes): a value
        // written whole cannot hold it, the objects are found by their key fields.
        const keyed = this.keyedBelow(itemFields, sources, check.type, check.value.only);
        if (keyed) {
          const once = `${check.value.check.start}:keyed`;
          if (valueReported.has(once)) continue;
          valueReported.add(once);
          // Only a list is written whole here: an object, with arguments or without, is patched.
          const reader = describe(keyed.reader);
          const message = `"${check.value.only}" in the optimistic value of ${check.where} would be written whole, and ${reader.text} reads ${keyed.type} under it ` +
            `(${[check.value.only, keyed.path].filter(Boolean).join('.')}), which has key fields: a list written whole replaces what each query shows there, and ` +
            `cannot hold objects found by their key fields. Leave "${check.value.only}" out: it shows what the mutation returns ` +
            '(lists of objects with key fields change with insert and remove).';
          const { start, end } = check.value.check;
          const diagnostic = analysis.diagnostic('error', codes.optimisticList, start, end, message, { recipe: 'field' });
          diagnostic.related = [this.locate(reader.file, reader.start, reader.end, `${keyed.type} is read here`)];
          diagnostics.push(diagnostic);
          continue;
        }
        if (check.value.first) diagnostics.push(...this.valueArguments(operation, check.value.check, analysis, readers, describe));
        // In the order of the files and the places they are in: the reader a message names is the first one's.
        sources.sort((a, b) => compareText(a.root.file, b.root.file) || a.root.start - b.root.start || compareText(a.path.join('.'), b.path.join('.')));
        for (const source of sources) readers.add(source.root.file);
      } else {
      const connection: ConnectionReads = { counted: [], edge: [] };
      sources = this.insertSources(check, readers, connection);
      const first = connection.counted[0];
      if (first) counted.set(check, { what: first.what, reader: describe(first.reader).text });
      if (check.removes) continue;
      // `insert.edge` into a list with no edges: nothing to give the fields to.
      if (check.edge && !connection.edgeType && check.at) {
        diagnostics.push(analysis.diagnostic('error', codes.insertValue, check.at.start, check.at.end,
          `${check.where} gives insert.edge (${check.edge.text}), but ${check.into} is no connection with edges: its items are the objects themselves. ` +
          'Leave edge out.', { recipe: 'edge' }));
        continue;
      }
      // An edge's own fields: insert.edge gives them (`edge: { starredAt }`), or the row cannot show until the server answers.
      const ungiven = connection.edge.filter((each) => !check.edge?.fields.includes(each.what.split('.')[1]!));
      const edge = ungiven[0];
      if (edge && check.at) {
        const reader = describe(edge.reader);
        const field = edge.what.split('.')[1]!;
        const names = [...new Set(ungiven.map((each) => each.what.split('.')[1]!))];
        const example = names.map((name) => `${name}: …`).join(', ');
        const diagnostic = analysis.diagnostic('error', codes.insertValue, check.at.start, check.at.end,
          `${reader.text} reads "${field}" on each edge of ${check.into}, ` +
          (check.edge
            ? `which insert.edge of ${check.where} (${check.edge.text}) does not give: the row cannot show until the server answers. ` +
              `Add ${names.map((name) => `"${name}"`).join(', ')} to edge (edge: { ${[...check.edge.fields.map((name) => `${name}: …`), example].join(', ')} }).`
            : `which the insert of ${check.where} has no value for: it writes the edge's node, and the rest of an edge (${edge.what}) is not in the value. ` +
              `The row cannot show until the server answers. Give the edge's fields with the insert (insert: { into, value, edge: { ${example} } }), ` +
              'or leave insert out: the list is asked again once the mutation succeeds, and shows the row with its edge as the server has it.'),
          { recipe: 'edge' });
        diagnostic.related = [this.locate(reader.file, reader.start, reader.end, `${field} is read here`)];
        diagnostics.push(diagnostic);
        continue;
      }
      // What insert.edge gives is the client's: no result carries an edge's own field, so the list is asked for the server's,
      // as for the cursor (an event's row asks nothing: its edge stays as given until the list is next asked).
      const given = connection.edge[0];
      if (given && !counted.has(check) && operation.operation === 'mutation') counted.set(check, { what: given.what, reader: describe(given.reader).text, given: true });
      if (check.feed) {
        const feeds = this.feedsOf(check.feed());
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
      }
      }
      if (!sources.length) continue;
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
      const fill = (value: WrittenObject, sources: readonly Source[], prefix: string, member?: string, only?: string) => {
        if (value.whole) {
          // The value is query data (`value: label`): what its query selects of it has to cover what the list's items read.
          for (const source of value.whole.sources()) {
            const view = this.dataView(source, itemFields);
            const missing = view && lacking(view, sources, value.type, '');
            if (!missing) continue;
            const reader = describe(missing.reader);
            const counted = source.root.kind === 'fragment'
              ? ` (Checked against what ${source.root.name} (${basename(source.root.file)}:${this.locate(source.root.file, source.root.start, source.root.end, '').line}) ` +
                `selects of ${value.whole.text}, the component's own reads: what other components read of the same object, in the queries that render it, ` +
                'is not counted, as it may not be there in each of them.)'
              : '';
            const diagnostic = analysis.diagnostic('error', codes.insertValue, value.start, value.end,
              `${value.whole.text}, the value ${check.where} inserts into ${check.into}, is query data ` +
              (missing.when !== undefined ? `that has "${missing.what}" only when ${missing.when}` : `without "${missing.what}"`) +
              `, which ${reader.text} reads on each item of that list: without it the list cannot show the new object until the server answers. ` +
              `Read ${value.whole.text}.${missing.call} where ${value.whole.text} comes from${missing.when !== undefined ? ', where no condition is around the read' : ''} (so its query fetches it), ` +
              `or write the value as an object literal with every field the list's items read.${missing.when === undefined ? counted : ''}`, { recipe: 'data' });
            diagnostic.related = [this.locate(reader.file, reader.start, reader.end, `${missing.what.split('.').pop()} is read here`)];
            diagnostics.push(diagnostic);
            readers.add(source.root.file);
            break;
          }
          return;
        }
        const keys = this.identityOf(value.type);
        for (const field of itemFields(sources, value.type).values()) {
          if (field.name.startsWith('__') || (only === undefined ? keys.includes(field.name) : field.name !== only)) continue;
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
              if (check.value) {
                const diagnostic = analysis.diagnostic('error', codes.optimisticValue, value.start, value.end,
                  `${data.text} in the optimistic value of ${check.where} is query data written for ${check.into}, ` +
                  (missing.when !== undefined ? `that has "${missing.what}" only when ${missing.when}` : `without "${missing.what}"`) + ', which ' +
                  `${reader.text} reads on each ${field.name === check.value.only ? '' : `${prefix}${field.name} of each `}${named!.name} of ${check.type}.${check.value.only}${where}: ` +
                  `the value replaces what that query shows there, so it cannot show it until the server answers. Read ${known ? read : `it, ${read},`} ` +
                  `where ${data.text} comes from (so its query fetches it), or write the items as object literals with what the queries read.`, { recipe: 'data' });
                diagnostic.related = [this.locate(reader.file, reader.start, reader.end, `${missing.what.split('.').pop()} is read here`)];
                diagnostics.push(diagnostic);
                readers.add(source.root.file);
                break;
              }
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
          if (check.value) {
            const once = `${value.start}:${what}:${reader.text}`;
            if (valueReported.has(once)) continue;
            valueReported.add(once);
            const path = prefix ? `${check.into}.${prefix.slice(check.value.only.length + 1)}` : check.into;
            const diagnostic = analysis.diagnostic('error', codes.optimisticValue, value.start, value.end,
              `The ${value.type} written for ${path.replace(/\.$/, '')} in the optimistic value of ${check.where} has no "${field.name}", which ` +
              `${reader.text} reads there${member !== undefined ? ` when it is a ${member}` : ''} on a ${check.type}: the value replaces what that query ` +
              `shows, so it cannot show it until the server answers. Write ${field.name} in it` +
              (field.args ? ` (${field.name}: value for every set of arguments, or ${field.name}: (args) => value)` : '') +
              (list ? `: ${field.name}: [] for none, or its items` : nullable ? `, or ${field.name}: null` : '') + '.', { recipe: 'fill' });
            diagnostic.related = [this.locate(reader.file, reader.start, reader.end, `${field.name} is read here`)];
            diagnostics.push(diagnostic);
            continue;
          }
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
      for (const value of check.values) fill(value, sources, '', undefined, check.value?.only);
    }
    return { diagnostics, readers: [...readers], counted };
  }

  /**
   * The first object with key fields the project's reads of `field` on `type` reach below it
   * (`edges.node`, a Todo): its path under the field, its type and a reader. Undefined when
   * every object read below it has none: the value can be written whole.
   */
  private keyedBelow(
    itemFields: (sources: readonly Source[], type: string) => ReadonlyMap<string, { name: string; nested: Source[]; readers: Source[] }>,
    sources: readonly Source[],
    type: string,
    field: string,
  ): { path: string; type: string; reader: Source } | undefined {
    const seen = new Set<string>();
    const walk = (at: readonly Source[], owner: string, only: string | undefined, path: string): { path: string; type: string; reader: Source } | undefined => {
      for (const read of itemFields(at, owner).values()) {
        if (only !== undefined && read.name !== only) continue;
        const definition = this.schema.field(owner, read.name);
        const named = definition && getNamedType(definition.type);
        if (!named || !isCompositeType(named)) continue;
        const here = only === undefined ? `${path}${read.name}` : path;
        for (const member of this.schema.possibleTypes(named.name)) {
          if (this.identityOf(member).length) return { path: here, type: member, reader: read.readers[0]! };
          const id = `${member}:${here}`;
          if (seen.has(id) || !read.nested.length) continue;
          seen.add(id);
          const found = walk(read.nested, member, undefined, here ? `${here}.` : '');
          if (found) return found;
        }
      }
      return undefined;
    };
    return walk(sources, type, field, '');
  }

  /**
   * The fields with arguments an optimistic value writes as one value (`reactors: { totalCount }`),
   * against the sets of arguments the project reads each with on the types it writes them for:
   * more than one (a variable is a set of its own) is TACTIQL1370, listing each with where it is
   * read, which asks for a function of the arguments. With `refetch: false`, a read with a
   * variable argument below the value is TACTIQL1371: the mutation cannot repeat it, and nothing
   * asks that query again.
   */
  private valueArguments(operation: OperationIR, check: ValueCheck, analysis: ModuleAnalysis, readers: Set<string>, describe: (source: Source) => { text: string }): Diagnostic[] {
    const out: Diagnostic[] = [];
    const applies = (condition: string, type: string) => condition === type || this.schema.possibleTypes(condition).includes(type);
    const variable = (value: ArgValue): boolean =>
      value.kind === 'variable' || (value.kind === 'list' && value.items.some(variable)) || (value.kind === 'object' && value.fields.some((field) => variable(field.value)));
    /** The arguments of a read as code: a variable as its reader wrote it. */
    const written = (read: ListRead) => read.field.args.map((arg) => {
      if (arg.value.kind !== 'variable') return `${arg.name}: ${printValue(arg.value)}`;
      const name = arg.value.name;
      const root = read.root;
      const ambient = 'ambient' in root && Array.isArray(root.ambient) ? root.ambient.find((value) => value.name === name) : undefined;
      const variable = 'variables' in root ? root.variables.find((each) => each.name === name) : undefined;
      return `${arg.name}: ${ambient?.text ?? variable?.expr ?? name}`;
    }).join(', ');
    const sorted = (reads: readonly ListRead[]) => [...reads].sort((a, b) => compareText(a.root.file, b.root.file) || a.root.start - b.root.start || compareText(a.path.join('.'), b.path.join('.')));
    for (const plain of check.plain) {
      const sets = new Map<string, ListRead>();
      for (const read of sorted(this.readsOf(plain.field))) {
        if (!read.field.args.length || !plain.owners.some((owner) => applies(read.owner.type, owner))) continue;
        readers.add(read.root.file);
        const key = read.field.args.some((arg) => variable(arg.value)) ? `${read.root.file}#${read.root.name}#${read.path.join('.')}` : printArguments(read.field.args);
        if (!sets.has(key)) sets.set(key, read);
      }
      if (sets.size < 2) continue;
      const listed = [...sets.values()].map((read) => `(${written(read)}) in ${describe({ set: read.owner, root: read.root, path: read.path }).text}`);
      const diagnostic = analysis.diagnostic('error', codes.optimisticValue, plain.start, plain.end,
        `"${plain.field}" is written as one value in the optimistic value of ${check.where}, and the project reads ${plain.owners.join(' | ')}.${plain.field} ` +
        `with ${sets.size} sets of arguments: ${listed.join('; ')}. One value would show under each of them: write a function of the arguments, ` +
        `${plain.field}: (args) => ..., which the runtime calls for each set a query reads (${plain.field}: () => ... says it is the same for all).`, { recipe: 'function' });
      diagnostic.related = [...sets.values()].map((read) => {
        const at = describe({ set: read.owner, root: read.root, path: read.path }) as { file?: string; start?: number; end?: number; text: string };
        return this.locate(at.file ?? read.root.file, at.start ?? read.root.start, at.end ?? read.root.end, `${plain.field}(${written(read)}) is read here`);
      });
      out.push(diagnostic);
    }
    if (operation.refetch?.kind !== 'false') return out;
    const kept = (start: number, end: number, where: string, path: string, found: ListRead) => {
      readers.add(found.root.file);
      const at = describe({ set: found.owner, root: found.root, path: found.path });
      const diagnostic = analysis.diagnostic('warning', codes.optimisticValueKept, start, end,
        `With refetch: false, ${at.text} keeps the value the optimistic value of ${where} writes for ${path} until its next answer: ` +
        `it reads ${found.field.name}(${written(found)}), whose variable argument the mutation cannot repeat, so its result does not carry ` +
        'what that query shows there, and nothing asks it again. Leave refetch: false out to ask it once the mutation succeeds.', { recipe: 'leave-refetch' });
      diagnostic.related = [this.locate(found.root.file, found.root.start, found.root.end, `${found.field.name}(${written(found)}) is read here`)];
      out.push(diagnostic);
    };
    // A read with a variable argument at or below the field, on a type the value is written for.
    const below = (set: SelectionSet, read: ListRead, seen: Set<string>): ListRead | undefined => {
      for (const field of set.fields.values()) {
        if (field.args.some((arg) => variable(arg.value))) return { ...read, owner: set, field, path: [...read.path, field.key] };
        if (field.set) {
          const deeper = below(field.set, { ...read, path: [...read.path, field.key] }, seen);
          if (deeper) return deeper;
        }
      }
      for (const inline of set.inline.values()) {
        const deeper = below(inline, read, seen);
        if (deeper) return deeper;
      }
      for (const spread of set.spreads.values()) {
        if (seen.has(spread.name)) continue;
        seen.add(spread.name);
        const fragment = this.analyze(spread.file)?.fragments.get(spread.name);
        const deeper = fragment && below(fragment.set, { ...read, root: fragment, path: [] }, seen);
        if (deeper) return deeper;
      }
      return undefined;
    };
    for (const read of sorted(this.readsOf(check.field))) {
      if (!check.parents.some((parent) => applies(read.owner.type, parent))) continue;
      const found = read.field.args.some((arg) => variable(arg.value)) ? read : read.field.set && below(read.field.set, read, new Set());
      if (!found) continue;
      kept(check.start, check.end, check.where, check.path, found);
      break;
    }
    return out;
  }

  /**
   * What query data selects, as the document of its query sends it (what the query's readers
   * read merged in), or for data a fragment receives, as the fragment and those it spreads
   * select it, or for a later page of a feed read again by the path, as its entity is selected in
   * each route's pages operation. Undefined where the compiler does not know (a mutation's result).
   */
  private dataView(source: DataSource, itemFields: (sources: readonly Source[], type: string) => ReadonlyMap<string, { name: string; nested: Source[]; readers: Source[] }>): DataView | undefined {
    const { root, path } = source;
    // A derived pages operation has no document of its own: each route's copies its entity's set.
    if (root.kind === 'fragment' || root.derived) {
      // The sets at the path, inline fragments included.
      let sets: SelectionSet[] = [root.kind === 'fragment' ? root.set : root.derived!.entity];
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
  /**
   * The pages operations a feed comes from, where the compiler follows it to its every
   * `startPages()` (nothing it cannot follow past): `tactiql print` asks those feeds alone.
   * `files`: the modules followed, which the answer depends on.
   */
  private feedNames(origin: () => FeedOrigin): { names: string[] | undefined; files: readonly string[] } {
    const feeds = this.feedsOf(origin());
    if (feeds.lost !== undefined || !feeds.pages.length) return { names: undefined, files: feeds.files };
    const names: string[] = [];
    for (const at of feeds.pages) {
      const pages = this.analyze(at.file)?.operations.find((candidate) => candidate.start === at.start);
      if (!pages) return { names: undefined, files: feeds.files };
      names.push(pages.name);
    }
    return { names, files: feeds.files };
  }

  /**
   * Whether a feed pages by cursor as the runtime tells it (`FeedInfo.appends`: its page
   * parameter is no number): the variable it becomes is not an `Int` or a `Float`, or the
   * parameter is an object it reads fields of (`{ offset }`). An insert at the end of such a
   * `{ previous }` feed asks nothing. Undefined where the compiler cannot follow the feed to
   * each `startPages()`, or they differ.
   */
  private pagesByCursor(origin: () => FeedOrigin): boolean | undefined {
    const feeds = this.feedsOf(origin());
    if (feeds.lost !== undefined || !feeds.pages.length) return undefined;
    const verdicts = new Set<boolean>();
    for (const at of feeds.pages) {
      const pages = this.analyze(at.file)?.operations.find((candidate) => candidate.start === at.start);
      const paged = pages?.variables.filter((variable) => /\$tactiql_(param\b|p_)/.test(variable.expr)) ?? [];
      if (!paged.length) return undefined;
      // The parameter itself (`offset`, `before ?? null`), not a field of it (`$tactiql_p_offset`).
      const whole = paged.filter((variable) => /\$tactiql_param\b(?!\s*[.?[])/.test(variable.expr));
      verdicts.add(!whole.length || whole.every((variable) => !['Int', 'Float'].includes(variable.type.replace(/!/g, ''))));
    }
    return verdicts.size === 1 ? [...verdicts][0] : undefined;
  }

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
      keys = keyFieldsOf(this.schema, this.config.keyFields, type, this.config.keys);
      this.keyFields.set(type, keys);
    }
    return keys;
  }

  private keyFragments = new Map<string, readonly KeyFragment[]>();

  /** For an interface or union: the inline fragments that select the key fields of each type it can be. */
  keyFragmentsOf(type: string): readonly KeyFragment[] {
    let fragments = this.keyFragments.get(type);
    if (!fragments) {
      fragments = keyFragmentsOf(this.schema, (each) => this.keyFieldsOf(each), type);
      this.keyFragments.set(type, fragments);
    }
    return fragments;
  }

  /**
   * The fields that find an object on screen for an optimistic value: the configured
   * key fields, or `id` when the config turns adding them to selections off.
   */
  identityOf(type: string): readonly string[] {
    return this.config.keyFields.length ? this.keyFieldsOf(type) : identityFields(this.schema, [], type, this.config.keys);
  }

  /**
   * Brings the compiler up to date with file changes. Invalidates all analyses. A text given (an
   * overlay, a file read again) is taken without its byte order mark, as the checker reads a file
   * (see source-text.ts): offsets are in the text without it, whichever way it came.
   *
   * A file named otherwise than the program knows it by (another case, a symlinked directory: see file-identity.ts) is
   * taken under the program's name, so the overlay holds one key per file. An update that throws leaves the compiler
   * on the snapshot and overlay it had before: the next update does not meet what made it throw.
   */
  update(options: UpdateOptions = {}): void {
    const overlayBefore = new Map(this.overlay);
    const shadowedBefore = new Set(this.shadowed);
    // Without writes, the generated files in memory stay what codegen writes, whatever happens on disk.
    const generated = (file: string) => !this.generatedInMemory.has(file);
    // Each file under the name the program knows it by (`knownName`); a file created is not in the program yet.
    const named = (files: readonly string[] | undefined) => (files ?? []).map((file) => this.knownName(file)).filter(generated);
    const created = (options.created ?? []).filter(generated);
    const deleted = named(options.deleted);
    let changed = named(options.changed);
    const overlaid = Object.entries(options.overlay ?? {}).map(([file, text]) => {
      const name = this.setOverlay(file, sourceText(text));
      this.shadowed.delete(name);
      return name;
    });
    // Snapshots keep earlier overlays, so a file that changed on disk has to be
    // overlaid again with what is there now: in this update only, when it is no longer overlaid.
    const once = new Map<string, string>();
    for (const file of named(options.restored)) {
      if (this.overlayKeyOf(file) === undefined) continue;
      this.setOverlay(file, undefined);
      this.shadowed.add(file);
      if (existsSync(file)) once.set(file, readSourceText(file));
      else if (!deleted.includes(file)) deleted.push(file);
    }
    for (const file of deleted) {
      if (this.overlayKeyOf(file) === undefined) continue;
      this.setOverlay(file, undefined);
      this.shadowed.add(file);
    }
    for (const file of created) if (this.shadowed.has(file) && existsSync(file)) once.set(file, readSourceText(file));
    const gone: string[] = [];
    for (const file of changed) {
      const overlayed = this.overlayKeyOf(file) !== undefined;
      if (!overlayed && !this.shadowed.has(file)) continue;
      if (existsSync(file)) {
        if (overlayed) this.setOverlay(file, readSourceText(file));
        else once.set(file, readSourceText(file));
      } else {
        // The snapshot would keep the last text it was given: the file is deleted.
        if (overlayed) {
          this.setOverlay(file, undefined);
          this.shadowed.add(file);
        }
        gone.push(file);
      }
    }
    if (gone.length) {
      changed = changed.filter((file) => !gone.includes(file));
      deleted.push(...gone);
    }
    const edited = [...changed, ...overlaid, ...once.keys()];
    // The files changed only after their last token (`afterLastToken`): every node of theirs is what it was.
    const inert = !created.length && !deleted.length ? within(ownFrame(), () => this.afterLastToken(edited, once)) : new Map<string, string>();
    // What the edit record reads (the declarations of the changed files, before and after) is its own, owed by no frame.
    const pending = within(ownFrame(), () => this.editBefore(edited, { ...options, created, deleted }, new Set(inert.keys())));
    const semantic = edited.filter((file) => !inert.has(file));
    // Nothing any module reads changed: the project's queries stay as they are.
    let quiet = edited.length > 0 && !semantic.length && !created.length && !deleted.length;
    const local = semantic.length > 0 && !created.length && !deleted.length && semantic.every((file) => this.isProjectSource(file));
    const changes = local ? semantic : [];
    // Both sides of an import edit count: a caller may stop reading one module and start reading another.
    if (!quiet) this.invalidateFieldContributions(changes);
    const previousFiles = this.queryFields.initialized ? this.programFiles() : undefined;
    const previous = this.snapshot;
    const layer = [...this.overlay, ...once];
    try {
      this.snapshot = previous.update({
        fileNotifications:
          changed.length || created.length || deleted.length
            ? { changed: [...changed], created: [...created], deleted: [...deleted] }
            : undefined,
        fileSystem: layer.length ? this.backend.fs.createFileSystemLayer(layer) : undefined,
        ensurePrograms: true,
      });
      if (!local && !quiet) this.callers.resetResolutions();
      this.bind();
      // The checker read the file after it was judged: when it holds another text now, it is an edit like any other,
      // whose region of the project's queries was not taken before the change: they are all taken again.
      const moved = [...inert].filter(([file, text]) => within(ownFrame(), () => this.program.getSourceFile(file))?.text !== text).map(([file]) => file);
      if (moved.length) {
        for (const file of moved) inert.delete(file);
        quiet = false;
        this.callers.resetResolutions();
        this.queryFields.invalidate();
        this.invalidateQueries();
      }
    } catch (error) {
      // The checker refused the update (two spellings of one file, a path it cannot take) or took it and has no
      // project after it: back to the snapshot, overlay and shadowed files before, which the next update builds on.
      this.overlay = overlayBefore;
      this.shadowed.clear();
      for (const file of shadowedBefore) this.shadowed.add(file);
      this.edit = undefined;
      this.editRest = undefined;
      this.inertInUpdate = new Set();
      if (this.snapshot !== previous) {
        const failed = this.snapshot;
        this.snapshot = previous;
        if (!(error instanceof CheckerEnded)) {
          failed.dispose();
          this.bind();
        }
      }
      throw error;
    }
    previous.dispose();
    if (previousFiles) {
      const next = this.programFiles();
      if (previousFiles.length !== next.length || previousFiles.some((file, i) => file !== next[i])) {
        this.queryFields.invalidate();
        this.invalidateQueries();
      }
      else if (!quiet) this.invalidateFieldContributions(changes);
    }
    this.inertInUpdate = new Set(inert.keys());
    this.editRest = undefined;
    this.edit = pending && within(ownFrame(), () => this.editAfter({ ...pending, inert: this.inertInUpdate }));
    if (!this.queryFields.initialized) {
      this.projectWideLookup = false;
      this.searchedMembers.clear();
      this.callerNames.clear();
      this.watchesImporters.clear();
    }
  }

  /**
   * The name to take a file by that `path` names, as an update gives it: the name the program knows the file by when
   * `path` spells one of its files otherwise (see file-identity.ts), else `path`. Candidates share the name's letters;
   * the file system decides whether one is the file.
   */
  private knownName(path: string): string {
    const known = this.programNames ??= programNamesOf(this.programFiles());
    if (known.files.has(path)) return path;
    const candidates = known.byLetters.get(basename(path).toLowerCase());
    return candidates?.find((file) => sameFile(file, path)) ?? path;
  }

  /** The overlay's key for the file `name` names, under whichever spelling it was overlaid. */
  private overlayKeyOf(name: string): string | undefined {
    if (this.overlay.has(name)) return name;
    const letters = basename(name).toLowerCase();
    for (const key of this.overlay.keys()) if (basename(key).toLowerCase() === letters && sameFile(key, name)) return key;
    return undefined;
  }

  /**
   * Overlays a file (or drops its overlay, for undefined) under `knownName`, dropping an overlay of the file under
   * another spelling (one set while the program knew the file by another name): two spellings of one file in one
   * request are a request the checker refuses. Returns the name taken.
   */
  private setOverlay(path: string, text: string | undefined): string {
    const name = this.knownName(path);
    const key = this.overlayKeyOf(name);
    if (key !== undefined) this.overlay.delete(key);
    if (text !== undefined) this.overlay.set(name, text);
    return name;
  }

  private edit: EditEffect | undefined;
  /** The files the last update changed only after their last token (see `afterLastToken`). */
  private inertInUpdate: ReadonlySet<string> = new Set();

  /**
   * Whether the last update changed this file only after its last token (comments or blank lines added, changed or
   * removed at its end): every token of it, and so every node, is where and what it was, and nothing another module
   * reads of it changed. Its own module's output may (it holds its text).
   */
  changedOnlyAtEnd(file: string): boolean {
    return this.inertInUpdate.has(this.knownName(file));
  }

  /**
   * Of the files an update changes, those whose new text (an overlay's, a shadowed file's in `once`, else the one on disk)
   * keeps the old text up to the end of its last token and has only comments and white space after it, as the old one
   * did: by the new text they were judged by (the update checks the checker took that one). A file with no token is not
   * one (a comment there can be a triple-slash directive or a pragma), nor one whose end starts right after its last
   * token with something other than white space.
   */
  private afterLastToken(edited: readonly string[], once: ReadonlyMap<string, string>): Map<string, string> {
    const inert = new Map<string, string>();
    for (const file of new Set(edited)) {
      // A path the checker refuses (an empty one) is no file of the program: the update's own refusal, after this, puts
      // the compiler back as it was.
      const before = (() => {
        try {
          return this.program.getSourceFile(file);
        } catch {
          return undefined;
        }
      })();
      if (!before) continue;
      const end = before.endOfFileToken.pos;
      if (end <= 0) continue;
      const overlaid = this.overlayKeyOf(file);
      const now = overlaid !== undefined ? this.overlay.get(overlaid) : once.get(file) ?? (existsSync(file) ? readSourceText(file) : undefined);
      if (now === undefined) continue;
      if (now === before.text) {
        inert.set(file, now);
        continue;
      }
      if (now.length < end || !now.startsWith(before.text.slice(0, end))) continue;
      if (onlyTrivia(before.text, end) && onlyTrivia(now, end)) inert.set(file, now);
    }
    return inert;
  }

  /** What the last `update` makes fall of what the check before it computed; undefined when nothing had been computed. */
  lastEdit(): EditEffect | undefined {
    // What modules read by type is compared when asked, not in `update`: it analyses the modules that fell.
    const rest = this.editRest;
    this.editRest = undefined;
    if (rest) within(ownFrame(), rest);
    return this.edit;
  }

  /** What `lastEdit` still owes of the last edit: the frames that fall by what modules read on a type. */
  private editRest: (() => void) | undefined;

  private editBefore(edited: readonly string[], options: UpdateOptions, inert: ReadonlySet<string>): PendingEdit | undefined {
    if (!this.analysisUses.size && !this.linkUses.size && !this.outputUses.size) return undefined;
    const start = performance.now();
    const changed = [...new Set(edited)].sort();
    const frames = new Map<string, { file: string; texts: ReadonlySet<string>; entered: ReadonlySet<string> }>();
    for (const [file, uses] of this.analysisUses) frames.set(file, { file, texts: uses.texts, entered: uses.entered });
    for (const [file, uses] of this.linkUses) frames.set(`link:${file}`, { file, texts: uses.texts, entered: uses.entered });
    for (const [file, uses] of this.outputUses) frames.set(`output:${file}`, { file, texts: uses.texts, entered: uses.entered });
    const none = { importers: new Map(), digests: new Map(), program: new Set<string>() };
    if (options.created?.length || options.deleted?.length) return { changed, frames, everything: "a file created or deleted: the program's files change", ...none, ms: performance.now() - start };
    // A package's file changes with an install, which can change what any module sees; the import index holds no package files.
    const installed = changed.find((file) => file.includes('/node_modules/'));
    if (installed) return { changed, frames, everything: `${installed} is a package's file`, ...none, ms: performance.now() - start };
    const inProgram = new Set(this.programFiles());
    // A config file, a schema, a package.json: what it changes reaches every module.
    const outside = changed.find((file) => !inProgram.has(file));
    if (outside) return { changed, frames, everything: `${outside} is no file of the program`, ...none, ms: performance.now() - start };
    try {
      const importers = new Map(changed.map((file) => [file, this.importersOf([file])] as const));
      const analyses = [...frames.values()].some((frame) => [...frame.entered].some((id) => id.startsWith(FIELDS_ON))) ? new Map(this.analyses) : undefined;
      const carried = [...frames.values()].some((frame) => frame.entered.has(CARRIED)) ? new Map(this.carriedInSnapshot) : undefined;
      return { changed, frames, program: inProgram, importers, digests: this.declarationDigests(changed.filter((file) => !inert.has(file))).digests, analyses, carried, ms: performance.now() - start };
    } catch (error) {
      // The record never stops an update: what it could not take makes every frame fall.
      return { changed, frames, everything: this.recordFailed('before', error), ...none, ms: performance.now() - start };
    }
  }

  /**
   * The types on which the modules whose analyses fell read other fields than before (`PendingEdit.analyses`), or true
   * for all of them: a module not analyzed before, or whose analysis after fails.
   */
  private typesReadOtherwise(before: ReadonlyMap<string, ModuleAnalysis | null>, fell: readonly string[]): ReadonlySet<string> | true {
    const types = new Set<string>();
    for (const file of fell) {
      if (!before.has(file)) return true;
      const was = fieldsReadBy(before.get(file) ?? undefined).fields;
      let now: Fields;
      try {
        now = fieldsReadBy(this.analyze(file)).fields;
      } catch (error) {
        if (error instanceof CheckerEnded) throw error;
        return true;
      }
      for (const type of new Set([...was.keys(), ...now.keys()])) {
        const a = was.get(type);
        const b = now.get(type);
        if (a?.size !== b?.size || [...(a ?? [])].some((entry) => !b!.has(entry))) types.add(type);
      }
    }
    return types;
  }

  /** Whether one of these mutations carries other fields for the project's queries now (`carriedBy`); true for none known. */
  private carriesOtherwise(records: readonly Carried[] | undefined): boolean {
    if (!records?.length) return true;
    try {
      return records.some(({ first, entities, fields }) => !sameCarried(this.carriedBy(first, entities), fields));
    } catch (error) {
      if (error instanceof CheckerEnded) throw error;
      return true;
    }
  }

  private editAfter(pending: PendingEdit): EditEffect {
    const start = performance.now();
    const { changed, frames } = pending;
    let everything = pending.everything;
    // A file that joins or leaves the program (an import added or dropped, a test module emptied): what any import
    // resolves to may change, and a file that left has no declarations to take.
    if (!everything) {
      const now = new Set(this.programFiles());
      const left = [...pending.program].find((file) => !now.has(file));
      const joined = left ? undefined : [...now].find((file) => !pending.program.has(file));
      if (left) everything = `${left} left the program`;
      else if (joined) everything = `${joined} joined the program`;
    }
    let declarations: string[] = [];
    // A file changed only after its last token: no node of it changed, so what other modules read of it is what it was.
    const inert = pending.inert ?? new Set<string>();
    const read = changed.filter((file) => !inert.has(file));
    if (!everything && read.length) {
      try {
        const after = this.declarationDigests(read);
        declarations = read.filter((file) => declaresItsText(file) || after.broken.has(file) || after.digests.get(file) !== pending.digests.get(file));
      } catch (error) {
        everything = this.recordFailed('after', error);
      }
    }
    const edited = new Set(changed);
    const readers = new Set(read);
    const reached = new Set(declarations.flatMap((file) => pending.importers.get(file) ?? [file]));
    const falls = new Set<string>();
    for (const [id, frame] of frames) {
      if (everything || edited.has(frame.file) || reached.has(frame.file) || (readers.size && frame.entered.has(WHOLE_PROJECT)) || [...frame.texts].some((file) => readers.has(file))) falls.add(id);
    }
    // A frame that entered one that fell owes what it owes.
    const spread = () => {
      for (let grew = true; grew; ) {
        grew = false;
        for (const [id, frame] of frames) {
          if (falls.has(id) || ![...frame.entered].some((entered) => falls.has(entered))) continue;
          falls.add(id);
          grew = true;
        }
      }
    };
    spread();
    // A frame that entered what the project reads on a type (`fieldsOn`) falls when a module whose analysis fell reads
    // other fields on it than before. An analysis's frame is keyed by its file.
    const effect = { changed, declarations, ...(everything ? { everything } : {}), inert: changed.filter((file) => inert.has(file)), falls, ms: pending.ms + performance.now() - start };
    const { analyses: before, carried } = pending;
    this.editRest = everything || (!before && !carried) ? undefined : () => {
      const rest = performance.now();
      const readsChanged = before ? this.typesReadOtherwise(before, [...falls].filter((id) => frames.get(id)?.file === id)) : new Set<string>();
      const readsOtherwise = (id: string) => id.startsWith(FIELDS_ON) && (readsChanged === true || readsChanged.has(id.slice(FIELDS_ON.length)));
      let more = false;
      for (const [id, frame] of frames) {
        if (falls.has(id) || ![...frame.entered].some(readsOtherwise)) continue;
        falls.add(id);
        more = true;
      }
      if (more) spread();
      // A frame still standing that took what a mutation carries: it falls when that answer is another now.
      for (const [id, frame] of frames) {
        if (falls.has(id) || !frame.entered.has(CARRIED) || !this.carriesOtherwise(carried?.get(id))) continue;
        falls.add(id);
        more = true;
      }
      if (more) spread();
      effect.ms += performance.now() - rest;
    };
    return effect;
  }

  /** How many times the edit record failed (a checker request it made threw): each made every frame fall. @internal */
  editRecordFailures = 0;

  private recordFailed(when: 'before' | 'after', error: unknown): string {
    // A checker that ended is no failure of the record: the update that goes on says it.
    if (error instanceof CheckerEnded) throw error;
    this.editRecordFailures++;
    return `the edit record failed ${when} the change: ${(error as Error).message}`;
  }

  /**
   * The digest of each file's declaration output (one batch: the emit of each script and, after an edit, the syntax
   * errors, which an emit does not report), and the scripts with a syntax error. A declaration file or JSON: its text.
   */
  private declarationDigests(files: readonly string[]): { digests: Map<string, string>; broken: Set<string> } {
    const digest = (text: string) => createHash('sha256').update(text).digest('hex');
    const scripts = files.filter((file) => !declaresItsText(file));
    const digests = new Map<string, string>();
    const broken = new Set<string>();
    for (const file of files) if (declaresItsText(file)) digests.set(file, digest(this.program.getSourceFile(file)?.text ?? ''));
    if (!scripts.length) return { digests, broken };
    const answers = this.api.batch(...scripts.map((file) => this.program.getDeclarationEmit.gen([file])), this.program.getSyntacticDiagnostics.gen(scripts)) as unknown[];
    scripts.forEach((file, index) => {
      // A Map by file name on one backend, a list on the other.
      const outputs = (answers[index] as { outputFiles?: unknown }).outputFiles;
      const list = (outputs instanceof Map ? [...outputs.values()] : Array.isArray(outputs) ? outputs : Object.values(outputs ?? {})) as { text: string }[];
      digests.set(file, digest(list.map((each) => each.text).join('\0')));
    });
    for (const each of answers[scripts.length] as readonly Sync.Diagnostic[]) if (each.category === 1 && each.fileName) broken.add(each.fileName);
    return { digests, broken };
  }

  /** Re-reads the schema and regenerates the schema module. */
  reloadSchema(): void {
    this.schema = SchemaModel.fromFiles(this.config.schema, this.config.later, this.config.root);
    if (!this.writes) {
      this.update({ overlay: this.generateInMemory() });
      return;
    }
    this.writeSchemaModule();
    // The companions (graphql.cache.ts) change with the schema too.
    this.update({ changed: generatedFiles(this.config, this.schema).map((file) => file.path).filter((path) => existsSync(path)) });
  }

  /**
   * The checker's process: its pid, and a promise that settles once it has ended (seen when the
   * event loop of the thread that made the compiler runs). Undefined when the backend does not
   * say. For a host that must end the checker itself when this thread cannot (a worker it stops).
   */
  checkerProcess(): CheckerProcess | undefined {
    return this.checkerChild;
  }

  close(): void {
    try {
      // Both backends dispose all snapshots here and close their channel in
      // a finally, even when a snapshot could not be created or disposed.
      this.api.close();
    } catch (error) {
      // A checker whose process ended has nothing left to close.
      if (!(error instanceof CheckerEnded)) throw error;
    } finally {
      void this.watchdog?.close();
      this.watchdog = undefined;
    }
  }

  /** The watchdog for the next request, told where the innermost analysis running last asked the checker. */
  private watching(): RequestWatch | undefined {
    const watchdog = this.watchdog;
    if (!watchdog) return undefined;
    const analysis = this.running[this.running.length - 1];
    watchdog.at(analysis?.file, analysis?.askedAt() ?? -1);
    return watchdog;
  }

  private isProjectSource(file: string): boolean {
    return /\.[cm]?[jt]sx?$/.test(file) && !isExternalPath(file) && file !== this.config.output;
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

  /** The name a module's operations and fragments start with (see `moduleNamesFor`). */
  moduleNameFor(file: string): string {
    const key = this.baseNameKey(file);
    const naming = this.namingIndex();
    let names = this.moduleNames?.get(key);
    if (!names) {
      this.moduleNames ??= new Map();
      names = moduleNamesFor(naming.byKey.get(key) ?? [], this.config.root, this.isPackage);
      this.moduleNames.set(key, names);
    }
    // A path spelled otherwise than the program's (an importer's spelling, on a file system that ignores case) is that file.
    const spelled = names.has(file) ? file : naming.spelled.get(file.toLowerCase());
    if (spelled !== undefined) return names.get(spelled) ?? moduleNameOf(file);
    // A file that is not one of the modules naming each other (one of TactiQL's own packages, or not
    // in the program yet) is named among them, but never changes their names: those are cached.
    let name = this.strangerNames.get(file);
    if (name === undefined) {
      name = moduleNamesFor([...names.keys(), file], this.config.root, this.isPackage).get(file) ?? moduleNameOf(file);
      this.strangerNames.set(file, name);
    }
    return name;
  }

  /** The program's other modules of a file's base name: what may have given its module's name a directory. */
  namesakesOf(file: string): string[] {
    const lower = file.toLowerCase();
    return (this.namingIndex().byKey.get(this.baseNameKey(file)) ?? []).filter((other) => other.toLowerCase() !== lower);
  }

  /** The modules naming each other, by base name and by lower-case path (see `naming`). */
  private namingIndex(): { byKey: Map<string, string[]>; spelled: Map<string, string> } {
    if (this.naming) return this.naming;
    const byKey = new Map<string, string[]>();
    const spelled = new Map<string, string>();
    for (const file of this.namingFiles()) {
      const key = this.baseNameKey(file);
      const group = byKey.get(key);
      if (group) group.push(file);
      else byKey.set(key, [file]);
      const lower = file.toLowerCase();
      // Two files whose paths differ only by case: the first by path (`sourceFiles`), upper case first.
      if (!spelled.has(lower)) spelled.set(lower, file);
    }
    return this.naming = { byKey, spelled };
  }

  /**
   * The modules whose paths name each other (`moduleNameFor`): the program's sources, which leave out
   * TactiQL's own packages' files a project compiles from source (`isOwnPackagePath`): never the app's modules.
   */
  private namingFiles(): string[] {
    return this.sourceFiles();
  }

  /**
   * A file the project includes that one of TactiQL's own packages publishes (a config run from inside the runtime's
   * `src`, an app whose package.json is named `@tactiql/runtime`): it is that package's code, which a project never
   * compiles as its own (`isOwnPackagePath`). Said as an error of the config, not checked as an empty project.
   */
  private refuseOwnPackages(): void {
    for (const file of this.program.getRootFileNames()) {
      if (!/\.[cm]?[jt]sx?$/.test(file) || /\.d\.[cm]?ts$/.test(file)) continue;
      const published = this.manifests.publisherOf(file);
      if (!published) continue;
      const { manifest, entry } = published;
      const why = entry === undefined
        ? `${manifest.file} names it "${manifest.name}" and has no "files": every file of it is published`
        : `${manifest.file} names it "${manifest.name}" and publishes "${entry}" ("files")`;
      throw new Error(
        `tactiql: ${file} is a file of ${manifest.name}, a package TactiQL publishes (${why}), so it is that package's code ` +
        `and is not compiled as the project's, yet ${this.config.tsconfig} includes it. Compile the app from a directory ` +
        `outside the package, or, if it is your app, give its package.json a name of its own.`,
      );
    }
  }

  /**
   * The package.json nearest each file of the program outside node_modules: what decides which of them TactiQL's own
   * packages publish (`isOwnPackagePath`). A change of one (a name, `files`) is a change of the project's options.
   */
  manifestFiles(): string[] {
    if (!this.manifestsInSnapshot) {
      const found = new Set<string>();
      for (const file of this.programFiles()) {
        if (file.includes('/node_modules/')) continue;
        const manifest = this.manifests.nearest(dirname(file));
        if (manifest) found.add(manifest.file);
      }
      this.manifestsInSnapshot = [...found].sort();
    }
    return [...this.manifestsInSnapshot];
  }

  /**
   * The packages a module may import a react-hook-form form from (`formImports`), from the program's file names and
   * package.json files, with no checker request: none when no file of react-hook-form is in the program, installed or
   * declared by a declaration file of the project (`declare module 'react-hook-form'`); otherwise react-hook-form and each
   * package of the program whose package.json depends on one of them (a kit that hands on its `useForm`): installed, or
   * outside node_modules (a monorepo's own package, reached by a workspace link, a relative path or `paths`), by the
   * package.json nearest its files (`manifestFiles`). An install that brings react-hook-form in changes the program's
   * files, which makes a new snapshot, and so does a change of a package.json nearest a file of the program.
   */
  formPackages(): FormPackages {
    return this.formMakers.get('', () => {
      const dirs = new Map<string, string>();
      for (const file of this.programFiles()) {
        const found = /^(.*\/node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(file.replace(/\\/g, '/'));
        if (!found) continue;
        const name = found[2]!.startsWith('@types/') ? found[2]!.slice(7).replace(/^(.+)__/, '@$1/') : found[2]!;
        if (!dirs.has(name)) dirs.set(name, found[1]!);
      }
      const installed = new Set(dirs.keys());
      // A stand-in for the package written in the project (a test's declarations): its text is read, as a frame records.
      const declared = () => this.projectFiles().some((file) => {
        if (!/\.d\.[cm]?ts$/.test(file) || file === this.config.output) return false;
        readText(file);
        const text = this.overlay.get(file) ?? (existsSync(file) ? readFileSync(file, 'utf8') : '');
        return new RegExp(`declare\\s+module\\s+['"]${FORM_PACKAGE}['"]`).test(text);
      });
      if (!dirs.has(FORM_PACKAGE) && !declared()) return { names: new Set<string>(), installed, local: [] };
      // The packages of the program outside node_modules, by the package.json nearest their files.
      const localDirs = new Map<string, string>();
      for (const file of this.manifestFiles()) {
        const manifest = this.manifests.nearest(dirname(file));
        if (manifest?.name && !dirs.has(manifest.name)) {
          dirs.set(manifest.name, manifest.dir);
          localDirs.set(manifest.name, manifest.dir);
        }
      }
      const makers = new Set([FORM_PACKAGE]);
      const dependencies = new Map<string, readonly string[]>();
      const dependsOn = (name: string): readonly string[] => {
        let found = dependencies.get(name);
        if (!found) {
          found = [];
          try {
            const manifest = JSON.parse(readFileSync(join(dirs.get(name)!, 'package.json'), 'utf8')) as Record<string, unknown>;
            for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
              const listed = manifest[field];
              if (listed && typeof listed === 'object') found = [...found, ...Object.keys(listed)];
            }
          } catch {
            // No package.json to read (a directory of loose declarations): it depends on nothing we can see.
          }
          dependencies.set(name, found);
        }
        return found;
      };
      for (let grew = true; grew;) {
        grew = false;
        for (const name of dirs.keys()) {
          if (makers.has(name) || !dependsOn(name).some((each) => makers.has(each))) continue;
          makers.add(name);
          grew = true;
        }
      }
      return { names: makers, installed, local: [...localDirs].filter(([name]) => makers.has(name)).map(([, dir]) => dir) };
    });
  }

  /**
   * Whether a module that imports these specifiers may make a react-hook-form form (`ModuleAnalysis.formsPossible`), by
   * path arithmetic and package.json files, with no checker request. A package's name opens it when the package is one of
   * `formPackages`. A relative (or absolute) specifier opens it when the package.json nearest the path it names is one of
   * those and not the module's own: a monorepo app importing its form package by path. A specifier that names no package
   * of the program (an alias of `paths`, a package not installed) opens it when a package of the set lies outside
   * node_modules other than the module's own: where an alias leads is the tsconfig's to say, and reading it is a
   * request, so the module is asked as if it led there. A Node builtin opens nothing.
   */
  formImports(file: string, specifiers: readonly string[]): boolean {
    const makers = this.formPackages();
    if (!makers.names.size) return false;
    const own = this.manifests.nearest(dirname(file))?.dir;
    return specifiers.some((specifier) => {
      if (/^\.\.?(\/|$)|^\//.test(specifier)) {
        const manifest = this.manifests.nearest(resolve(dirname(file), specifier));
        return !!manifest && manifest.dir !== own && makers.names.has(manifest.name);
      }
      const steps = specifier.split('/');
      const name = steps[0]!.startsWith('@') ? steps.slice(0, 2).join('/') : steps[0]!;
      if (makers.names.has(name)) return true;
      if (makers.installed.has(name) || isBuiltin(specifier)) return false;
      return makers.local.some((dir) => dir !== own);
    });
  }

  /** What groups modules that may need their directories in their names: the base name, in any case (see `moduleParts`). */
  baseNameKey(file: string): string {
    let key = this.baseNameKeys.get(file);
    if (key === undefined) this.baseNameKeys.set(file, key = moduleParts(file, this.config.root, this.isPackage).base.toLowerCase());
    return key;
  }

  /** Whether a directory holds a package.json (whose `src` a module name skips), asked once per program. */
  private readonly isPackage = (dir: string): boolean => {
    let found = this.packageDirs.get(dir);
    if (found === undefined) this.packageDirs.set(dir, found = existsSync(join(dir, 'package.json')));
    return found;
  };

  /** The text of a file as the checker has it now (an overlay included), or undefined when it is no file of the program. */
  sourceTextOf(file: string): string | undefined {
    return this.program.getSourceFile(file)?.text;
  }

  /**
   * What `build` makes of this snapshot (`fieldReads`' index of every read in the project), made once and kept until the
   * program changes. Plain data only, no nodes: it is built from analyses and links, each of which records what it read
   * in its own frame, and asked from outside any (an editor, the CLI).
   */
  /** @internal The frame of a question asked from outside any frame, undefined under one (see `questions`). */
  questionFrame(): ReadFrame | undefined {
    return currentFrame() ? undefined : this.questions;
  }

  perSnapshot<T>(name: string, build: () => T): T {
    if (this.snapshotData.has(name)) return this.snapshotData.get(name) as T;
    const value = currentFrame() ? build() : within(this.questions, build);
    this.snapshotData.set(name, value);
    return value;
  }

  /**
   * Source files of the project that may contain selections: not a package's (`isExternalPath`), which a
   * file TactiQL's own packages publish is, reached as source (`paths` to the runtime's `src`).
   */
  sourceFiles(): string[] {
    // By path, not in the program's order, which an edit can change: what comes out of a check (the
    // order of its operations and diagnostics, which of two of one name is reported) is a cold check's.
    return [...(this.sourcesInSnapshot ??= this.programFiles()
      .filter((file) => !isExternalPath(file) && file !== this.config.output).sort())];
  }

  private analysisOf(file: string): ModuleAnalysis | undefined {
    let analysis = this.analyses.get(file);
    if (analysis === undefined) {
      analysis = within(this.analysisFrame(file), () => {
        const sourceFile = this.program.getSourceFile(file);
        return sourceFile && sourceFile.path !== this.generatedPath ? new ModuleAnalysis(this.hostFor(sourceFile.fileName), sourceFile, this.writeCycles) : null;
      });
      this.analyses.set(file, analysis);
      if (analysis && analysis.file !== file) this.analyses.set(analysis.file, analysis);
    }
    return analysis ?? undefined;
  }

  /**
   * The compiler as one module's analysis sees it: everything it learns of other modules
   * comes through here, and is recorded as what the module's output depends on (see
   * `dependencyOf`). A new way for an analysis to look at other modules is a new method
   * of `AnalysisHost`, which this object must then say the dependency of.
   */
  /** The frame of a module's analysis: what it reads of other files is recorded in its uses. */
  private analysisFrame(file: string): ReadFrame {
    let uses = this.analysisUses.get(file);
    if (!uses) this.analysisUses.set(file, (uses = newUses()));
    return frameOf(uses, file, file);
  }

  /** The frame of a module's output, besides its analysis and links: its compiled code (`transform`) and its own diagnostics (`ownDiagnostics`). */
  private outputFrame(file: string): ReadFrame {
    let uses = this.outputUses.get(file);
    if (!uses) this.outputUses.set(file, (uses = newUses()));
    return frameOf(uses, `output:${file}`, file);
  }

  private hostFor(file: string): AnalysisHost {
    const compiler = this;
    let uses = this.analysisUses.get(file);
    if (!uses) this.analysisUses.set(file, (uses = newUses()));
    const { analyses, importers } = uses;
    const fileOf = (node: Ast.Node) => node.getSourceFile().fileName;
    const host: AnalysisHost = {
      frame: frameOf(uses, file, file),
      // The schema, the checker of the program and the config: every module depends on them.
      get backend() { return compiler.backend; },
      get checker() { return compiler.checker; },
      get schema() { return compiler.schema; },
      get facts() { return compiler.facts; },
      get generatedPath() { return compiler.generatedPath; },
      get generatedFile() { return compiler.generatedFile; },
      get signals() { return compiler.signals; },
      batch: (requests) => compiler.batch(requests),
      locate: (at, start, end, message) => compiler.locate(at, start, end, message),
      // A module's name depends on the paths of the project's files of its base name.
      moduleName: (target) => {
        uses.baseNames.add(compiler.baseNameKey(target));
        return compiler.moduleNameFor(target);
      },
      position: (node) => compiler.position(node),
      identityOf: (type) => compiler.identityOf(type),
      keyFieldsOf: (type) => compiler.keyFieldsOf(type),
      refetchFieldOf: (type) => compiler.refetchFieldOf(type),
      keyless: (type) => compiler.keyless(type),
      // From the program's file names and package.json files, per snapshot: a change of either makes a new snapshot.
      formImports: (from, specifiers) => compiler.formImports(from, specifiers),
      // What another module's analysis says of its own functions and values.
      entryFor: (fn) => (analyses.add(fileOf(fn)), compiler.entryFor(fn)),
      summaryFor: (fn) => (analyses.add(fileOf(fn)), compiler.summaryFor(fn)),
      fieldWritesFor: (fn) => (analyses.add(fileOf(fn)), compiler.fieldWritesFor(fn)),
      renderWritesFor: (fn) => (analyses.add(fileOf(fn)), compiler.renderWritesFor(fn)),
      opaqueFor: (fn, depth) => (analyses.add(fileOf(fn)), compiler.opaqueFor(fn, depth)),
      liveOf: (declaration) => (analyses.add(fileOf(declaration)), compiler.liveOf(declaration)),
      computedOf: (declaration) => {
        analyses.add(fileOf(declaration));
        const fn = compiler.computedOf(declaration);
        if (fn) analyses.add(fileOf(fn));
        return fn;
      },
      // Searches of the modules that can name something: they change with any module that
      // imports its module, and what each one found says, with that module's dependencies.
      consumersOf: (fn) => {
        importers.add(fileOf(fn));
        const found = compiler.consumersOf(fn);
        for (const consumer of found) analyses.add(consumer.file);
        return found;
      },
      contextReadersOf: (declaration) => {
        importers.add(fileOf(declaration));
        const found = compiler.contextReadersOf(declaration);
        for (const reader of found) analyses.add(reader.file);
        return found;
      },
      contextProvidersOf: (declaration) => {
        importers.add(fileOf(declaration));
        const found = compiler.contextProvidersOf(declaration);
        for (const provider of found) analyses.add(provider);
        return found;
      },
      bindersOf: (fn, index, path, forResult) => {
        importers.add(fileOf(fn));
        const found = compiler.bindersOf(fn, index, path, forResult);
        for (const bound of found.fns) analyses.add(fileOf(bound));
        return found;
      },
      listWriter: (variable) => {
        importers.add(fileOf(variable));
        const found = compiler.listWriter(variable);
        if (found) analyses.add(fileOf(found));
        return found;
      },
      // A use of an exported const Map that is not a read: in any module that can name it, or
      // that loads its module with import() or require() (importers of its module).
      mapUse: (variable) => {
        importers.add(fileOf(variable));
        return compiler.mapUse(variable);
      },
      // What an imported const holds, asked of its module (whose own lookups are recorded for it).
      heldValues: (variable, name, depth) => compiler.heldValues(variable, name, depth),
      contextFunctionsOf: (declaration, path) => {
        importers.add(fileOf(declaration));
        for (const provider of compiler.contextProvidersOf(declaration)) analyses.add(provider);
        return passed(compiler.contextFunctionsOf(declaration, path));
      },
      // The modules writing a member of the name, and any that starts to (see `writesMember`).
      // Each one's type, which decides whether the receiver's type admits it, is of its imports
      // too (a class whose member's type another module declares): as `implementationsByType` records.
      membersNamed: (name) => {
        uses.names.add(name);
        const found = compiler.membersNamed(name);
        for (const member of found) analyses.add(fileOf(member.member));
        return found;
      },
      clonedProps: () => {
        uses.names.add(CLONE);
        // (A clone only tests make reaches no element of the app; the test files it is asked of are importers, as below.)
        const inTest = compiler.testOnlyForDispatch(file);
        const files = new Set(compiler.membersNamed(CLONE).map((each) => fileOf(each.member)).filter((each) => {
          if (compiler.isTest(each)) importers.add(each);
          return inTest || !compiler.testOnlyForDispatch(each);
        }));
        for (const each of files) analyses.add(each);
        return compiler.clonedProps(files);
      },
      memberFunctions: (member) => {
        analyses.add(fileOf(member.member));
        return passed(compiler.memberFunctions(member));
      },
      // Another module's answer for the same member and type: what computing it used
      // (`membersNamed`, `memberFunctions`, `testOnly`), which a module taking it from here did not ask.
      implementationsByType: {
        get: (key, name, compute) => {
          if (!compiler.implementationCache.has(key)) return compiler.implementationCache.get(key, compute);
          uses.names.add(name);
          if (compiler.isTest(file)) importers.add(file);
          for (const member of compiler.membersNamed(name)) {
            analyses.add(fileOf(member.member));
            if (compiler.isTest(fileOf(member.holder))) importers.add(fileOf(member.holder));
          }
          const found = compiler.implementationCache.get(key, compute);
          return found && passed(found);
        },
      },
      // Whether only test files import it (never, for a file not named as a test): a module
      // that starts importing it is one of its importers.
      testOnlyForDispatch: (file) => {
        if (compiler.isTest(file)) importers.add(file);
        return compiler.testOnlyForDispatch(file);
      },
      // The fix that turns signals on edits the config file, which every module depends on.
      signalsFix: () => compiler.signalsFix(),
      // Searches of every call of a function: they change with any module that can name it
      // (one that starts calling it, or passes another key), and what each call says.
      keysPassed: (fn, index) => {
        importers.add(fileOf(fn));
        const callers = new Set<string>();
        const keys = compiler.keysPassed(fn, index, callers);
        for (const caller of callers) analyses.add(caller);
        return keys;
      },
      returnedUse: (fn) => {
        importers.add(fileOf(fn));
        return compiler.returnedUse(fn);
      },
      returnedValues: (fn, name, depth) => (analyses.add(fileOf(fn)), compiler.returnedValues(fn, name, depth)),
      genericEffectsFor: (fn, index, items, depth, called) => (analyses.add(fileOf(fn)), compiler.genericEffectsFor(fn, index, items, depth, called)),
      looseEffectsFor: (fn, index, path, items, depth) => (analyses.add(fileOf(fn)), compiler.looseEffectsFor(fn, index, path, items, depth)),
      // Asked after `membersNamed` for the same name, which records the modules writing one.
      writesByType: compiler.writesByType,
      // A module a loader names (`lazy(() => import('./X'))`): what it exports is read from it.
      exportsNamed: (target, name) => (analyses.add(target), compiler.exportsNamed(target, name)),
    };
    /** Functions handed on: what their modules' analyses say of them. */
    const passed = (found: Passed): Passed => {
      for (const fn of found.fns) analyses.add(fileOf(fn));
      for (const param of found.params) analyses.add(fileOf(param.fn));
      return found;
    };
    return host;
  }

  /** What linking the operation being linked uses, recorded for its module. */
  private linkUsesOf(): Uses | undefined {
    return this.linking === undefined ? undefined : this.usesOf(this.linking);
  }

  /** What linking this module's operations read of other modules (see `linkUses`). */
  private usesOf(file: string): Uses {
    let uses = this.linkUses.get(file);
    if (!uses) this.linkUses.set(file, (uses = newUses()));
    return uses;
  }

  /**
   * The compiler as the test-reads check sees it, recording what it reads for the module
   * being linked: the analyses it walks (test fragments' sets, which the app's document left
   * out, and the app components they render), whether a module is a test only tests import
   * (its importers), and the key plans of the roots it asks about.
   */
  private testReadsHost(): TestReadsHost {
    const uses = () => this.linkUsesOf();
    const plan = (root: RootIR) => {
      const recording = uses();
      const analysis = this.analyze(root.file);
      if (recording && analysis) this.recordKeyPlan(analysis, recording);
    };
    return {
      testOnly: (file) => {
        if (this.isTest(file)) uses()?.importers.add(file);
        return this.testOnly(file);
      },
      analyze: (file) => {
        uses()?.analyses.add(file);
        return this.analyze(file);
      },
      siteKeys: (root, spread) => {
        plan(root);
        return this.siteKeys(root, spread);
      },
      passesOn: (spread, child, root) => {
        uses()?.analyses.add(child.file);
        plan(root);
        return this.passesOn(spread, child, root);
      },
    };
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
      const place = this.analyze(root.file)?.diagnostic('error', '', at, at, '');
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

  /**
   * Analyzes one module: its operations, fragments and diagnostics. One that fails part way (the checker fails on a
   * request, or tactiql throws) leaves what it learned incomplete, in it and in the modules it looked into: the outermost
   * `analyze` then drops it all (see `analysisFailed`), and an analysis running inside it fails with it.
   */
  analyze(file: string): ModuleAnalysis | undefined {
    const analysis = this.analysisOf(file);
    if (!analysis) return undefined;
    if (this.cancelled) this.checkpoint();
    this.analyzing++;
    this.running.push(analysis);
    try {
      return analysis.run();
    } catch (error) {
      // Cancelled: what was under way is dropped already (`checkpoint`).
      if (error instanceof CheckCancelled) throw error;
      // The checker's process ended: nothing is asked again, so nothing is dropped; the innermost module is where it was.
      if (error instanceof CheckerEnded) throw during({ task: 'analysing', file, ...this.placeOf(analysis) }, () => { throw error; });
      if (this.analyzing > 1) throw error;
      return this.analysisFailed(file, analysis, error);
    } finally {
      this.analyzing--;
      this.running.pop();
    }
  }

  /** The line and column an analysis last asked the checker about. */
  private placeOf(analysis: ModuleAnalysis): { line: number; column: number } {
    const at = analysis.failurePlace();
    const { line, column } = analysis.diagnostic('error', '', at.start, at.start, '');
    return { line, column };
  }

  /**
   * After a module's analysis threw. Everything derived from the checker is dropped (`bind`: the analyses of every module,
   * links, the facts of types), so nothing half done is ever used again. A panic of the checker (TACTIQL2009, see
   * `checker-failure.ts`) is then the module's result, kept until the next `update` (a session's next change), which
   * analyses it again from the start; any other error is tactiql's own, thrown with the module and the place.
   */
  private analysisFailed(file: string, analysis: ModuleAnalysis, error: unknown): ModuleAnalysis {
    const failure = checkerFailureOf(error);
    const at = analysis.failurePlace();
    const place = this.placeOf(analysis);
    this.bind();
    if (!failure) throw during({ task: 'analysing', file, ...place }, () => { throw error; });
    const sourceFile = this.program.getSourceFile(analysis.file) ?? this.program.getSourceFile(file)!;
    const debug = !!process.env.TACTIQL_DEBUG && process.env.TACTIQL_DEBUG !== '0';
    const failed = new ModuleAnalysis(this.hostFor(sourceFile.fileName), sourceFile, this.writeCycles).markFailed(at, checkerFailureMessage(failure, debug));
    this.analyses.set(file, failed);
    if (failed.file !== file) this.analyses.set(failed.file, failed);
    return failed;
  }

  entryFor(fn: FnNode): Entry | undefined {
    return this.analysisOf(fn.getSourceFile().fileName)?.entryOf(fn);
  }

  /** A second location for a diagnostic, with its line and column. */
  moduleName(file: string): string {
    return this.moduleNameFor(file);
  }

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
    return this.consumers.get(key, () => {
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
      return consumers;
    });
  }

  /**
   * The reads of a context that carries schema data across the project (`useContext(Ctx)`,
   * `use(Ctx)`, `<Ctx.Consumer>`), each named by its reader's module: its providers spread
   * them. Found like the callers of a function, by the names the context is visible under.
   */
  contextReadersOf(declaration: Ast.VariableDeclaration): readonly Consumer[] {
    const key = `context:${declaration.getSourceFile().fileName}:${declaration.pos}:${declaration.end}`;
    return this.consumers.get(key, () => {
      const name = declaration.name.kind === this.backend.ast.SyntaxKind.Identifier ? (declaration.name as Ast.Identifier).text : undefined;
      const found = new Map<string, Consumer & { start: number }>();
      for (const file of this.modulesNaming(declaration, name, false, (other) => same(other, declaration))) {
        const analysis = this.analysisOf(file);
        if (!analysis) continue;
        for (const { base, start } of analysis.contextReadersOf(declaration)) found.set(`${analysis.file}#${base}`, { file: analysis.file, base, start });
      }
      const readers = sortConsumers(found);
      return readers;
    });
  }

  get signals(): boolean {
    return this.config.signals;
  }

  signalsFix(): Fix | undefined {
    const file = configFileOf(this.config);
    return file ? signalsFix(file, readSourceText(file)) : undefined;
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
    return this.providers.get(key, () => {
      const name = declaration.name.kind === this.backend.ast.SyntaxKind.Identifier ? (declaration.name as Ast.Identifier).text : undefined;
      const files = new Set<string>();
      for (const file of this.modulesNaming(declaration, name, false, (other) => same(other, declaration))) {
        const analysis = this.analysisOf(file);
        if (analysis?.providesContext(declaration)) files.add(analysis.file);
      }
      const providers = [...files].sort();
      return providers;
    });
  }

  contextFunctionsOf(declaration: Ast.VariableDeclaration, path: readonly string[]): Passed {
    const key = `${declaration.getSourceFile().fileName}:${declaration.pos}:${declaration.end}:${path.join('.')}`;
    // (Asked again while it is worked out, through a provider reading the context it provides: nothing more.)
    return this.contextFunctions.get(key, () => {
      const out: Passed = { fns: [], params: [] };
      for (const file of this.contextProvidersOf(declaration)) {
        const passed = this.analysisOf(file)?.contextFunctions(declaration, path);
        if (!passed) continue;
        for (const fn of passed.fns) if (!out.fns.some((other) => same(other, fn))) out.fns.push(fn);
        out.params.push(...passed.params);
        out.unknown ??= passed.unknown;
      }
      return out;
    }, { value: { fns: [], params: [] } });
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
    return this.modulesSpelling(origin, name, anyName, denotes).files;
  }

  /**
   * The modules that can name a variable, in a stable order: its own, and those whose imports may bring it in (see
   * `mayImport`). `modulesNaming` finds every module that writes its name, whatever the name is there.
   */
  private modulesNamingVariable(variable: Ast.VariableDeclaration): string[] {
    const k = this.backend.ast.SyntaxKind;
    const home = variable.getSourceFile().fileName;
    const name = variable.name.kind === k.Identifier ? (variable.name as Ast.Identifier).text : undefined;
    const { files, exported } = this.modulesSpelling(variable, name, false, (other) => same(other, variable));
    return files.filter((file) => {
      const sourceFile = file === home ? undefined : this.program.getSourceFile(file);
      return !sourceFile || mayImport(k, sourceFile, exported);
    }).sort();
  }

  /** `modulesNaming`, with the names the declaration is exported under. */
  private modulesSpelling(origin: Ast.Node, name: string | undefined, anyName: boolean, denotes: (declaration: Ast.Node) => boolean): { files: string[]; exported: ExportNames } {
    const index = this.callerIndex();
    const source = origin.getSourceFile();
    if (anyName || source.isDeclarationFile || !source.externalModuleIndicator || source.moduleAugmentations.length || source.ambientModuleNames.length || source.fileName === this.config.output || isPackagePath(source.fileName)) {
      this.projectWideLookup = true;
    }
    const names = new Set<string>();
    const exportedAs = new Set<string>();
    let whole = false;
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
        if (entry.name === 'export=') whole = true;
        if (!denotes(entry.declaration)) continue;
        exportedAs.add(entry.name);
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
    return { files: [...visited], exported: { names: exportedAs, whole } };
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
    return this.exportTables.get(file, () => {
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
      return table;
    });
  }

  /** The caller index, brought up to date with this snapshot's files. */
  private callerIndex(): CallerIndex {
    if (!this.indexFresh) {
      // It reads every file; what it answers is recorded as names and importers, so the reads stay with it.
      within(ownFrame(), () => this.callers.refresh(this.program, this.api));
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
    return this.callSites.get(key, () => {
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
      return sites;
    });
  }

  /**
   * The keys the calls of a function pass at `index` (`by('text')` for `by(key)`), for a computed
   * key read through that parameter: undefined unless a declaration or `const` names the function
   * and every reference to it besides imports, exports and `typeof` is a call passing a key the
   * compiler can tell (`ModuleAnalysis.keysAt`).
   */
  keysPassed(fn: FnNode, index: number, callers?: Set<string>): string[] | undefined {
    const k = this.backend.ast.SyntaxKind;
    const declaration = this.namingDeclaration(fn);
    if (!declaration) return undefined;
    // A key passed around a cycle of calls (`ping(xs, key)` calls `pong(xs, key)`, which calls `ping(xs, key)`): asked
    // again while it is being searched, it is one the compiler cannot tell.
    const searching = `${fn.getSourceFile().fileName}:${fn.pos}:${index}`;
    if (this.searchingKeys.has(searching)) return undefined;
    this.searchingKeys.add(searching);
    try {
      const keys = new Set<string>();
      this.projectWideLookup = true;
      for (const usage of this.languageService.getSignatureUsage(declaration)) {
        const call = usage.call?.resolve();
        if (call?.kind === k.CallExpression) {
          callers?.add(call.getSourceFile().fileName);
          const found = this.analysisOf(call.getSourceFile().fileName)?.keysAt(call as Ast.CallExpression, index, fn.parameters[index]?.initializer);
          if (!found) return undefined;
          for (const key of found) keys.add(key);
          continue;
        }
        if (!this.notAUse(usage.name.resolve())) return undefined;
      }
      return keys.size ? [...keys].sort() : undefined;
    } finally {
      this.searchingKeys.delete(searching);
    }
  }
  /** The `keysPassed` searches under way, by function and parameter. */
  private readonly searchingKeys = new Set<string>();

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
    return this.returnedUses.get(key, () => {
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
      return use;
    }, { value: undefined });
  }

  listWriter(variable: Ast.VariableDeclaration, elsewhere = false): Ast.Node | undefined {
    const home = variable.getSourceFile().fileName;
    const key = `${home}:${variable.pos}:${variable.end}${elsewhere ? ':elsewhere' : ''}`;
    return this.listWriters.get(key, () => {
      let writer: Ast.Node | undefined;
      // Every module that can name it, in a stable order: the one named in a message does not depend on the request.
      for (const file of this.modulesNamingVariable(variable)) {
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
      return writer;
    });
  }

  exportsNamed(file: string, name: string): readonly Ast.Node[] {
    return this.exportsOf(file).filter((entry) => entry.name === name && entry.module === undefined).map((entry) => entry.declaration);
  }

  mapUse(variable: Ast.VariableDeclaration): { node: Ast.Node; changed: boolean } | 'unseen' | undefined {
    const home = variable.getSourceFile().fileName;
    const key = `${home}:${variable.pos}:${variable.end}`;
    return this.mapUses.get(key, () => {
      let use: { node: Ast.Node; changed: boolean } | 'unseen' | undefined;
      // Every module that can name it, in a stable order: the one named in a message does not depend on the request.
      for (const file of this.modulesNamingVariable(variable)) {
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
      return use;
    });
  }

  membersNamed(name: string): readonly Member[] {
    // A structural implementation or prototype write can be declared in an unrelated module,
    // including the first implementation of a member for which the old search found none.
    this.searchedMembers.add(name);
    return this.memberIndex.get(name, () => {
      const members: Member[] = [];
      // Every module that mentions the name, in a stable order. (A prototype set and a write of a name
      // the compiler cannot tell are indexed under names no code spells: the built-ins that make them.)
      const files = this.filesSpelling(name);
      for (const file of [...files].sort()) members.push(...(this.analysisOf(file)?.membersNamed(name) ?? []));
      return members;
    });
  }

  /** The props the `cloneElement()` calls of these modules may set (see `ModuleAnalysis.clonedProps`). */
  clonedProps(files: ReadonlySet<string> = new Set(this.membersNamed(CLONE).map((each) => each.member.getSourceFile().fileName))): ClonedProps {
    const all = [...files].flatMap((file) => this.analysisOf(file)?.clonedProps() ?? []);
    return {
      names: new Set(all.flatMap((each) => [...each.names])),
      any: all.find((each) => each.any)?.any,
      at: new Map(all.toReversed().flatMap((each) => [...each.at])),
    };
  }

  memberFunctions(member: Member): Passed {
    return this.analysisOf(member.member.getSourceFile().fileName)?.memberFunctions(member) ?? { fns: [], params: [], unknown: member.member };
  }

  returnedValues(fn: FnNode, name: string, depth: number): PropertyValues | undefined {
    return this.analysisOf(fn.getSourceFile().fileName)?.returnedValues(fn, name, depth);
  }

  genericEffectsFor(fn: FnNode, index: number, items: boolean, depth: number, called?: Called): Effects | undefined {
    return this.analysisOf(fn.getSourceFile().fileName)?.genericEffects(fn, index, items, depth, called);
  }

  looseEffectsFor(fn: FnNode, index: number, path: readonly string[], items: boolean, depth: number): Effects | undefined {
    return this.analysisOf(fn.getSourceFile().fileName)?.looseEffects(fn, index, path, items, depth);
  }

  heldValues(variable: Ast.VariableDeclaration, name: string, depth: number): PropertyValues | undefined {
    return this.analysisOf(variable.getSourceFile().fileName)?.heldValues(variable, name, depth);
  }

  bindersOf(fn: FnNode, index: number, path: readonly string[], forResult = false): Binders {
    const key = `${forResult ? 'result:' : ''}${fn.getSourceFile().fileName}:${fn.pos}:${fn.end}:${index}:${path.join('.')}`;
    return this.binders.get(key, () => {
      const found = new Map<string, FnNode>();
      const seen = new Set<string>();
      let overflow = false;
      let unknown: Ast.Node | undefined;
      let untyped: Ast.Node | undefined;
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
        const passes = sites.map((site) => this.analysisOf(site.getSourceFile().fileName)?.callbacksPassed(site, at, into, forResult));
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
          untyped ??= passed?.untyped;
        }
      };
      visit(fn, index, path, 0);
      // Spreads print in the order they are added: keep it independent of the language service.
      const fns = [...found.values()].sort((a, b) => {
        const [fa, fb] = [a.getSourceFile().fileName, b.getSourceFile().fileName];
        return fa < fb ? -1 : fa > fb ? 1 : a.pos - b.pos;
      });
      const binders: Binders = { fns, overflow, unknown, untyped };
      return binders;
    });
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
   * `tactiql transform --json`, `tactiql check --watch`), so it lives here alone.
   *
   * It is recorded, not listed: everything a module's analysis learns of other modules
   * comes through its `AnalysisHost` (`hostFor`), and everything the linking of its
   * operations takes from them through the linker's host. What was used is one of three:
   *
   * - another module's analysis (the fragments its documents spread, a function it calls,
   *   a value it reads): the output depends on what that module's output would depend on;
   * - the modules that can name something (the callers of a hook, the readers of a
   *   definition or a context, its providers, the writers of a list): a change of any file
   *   that reaches that module through imports can change the output (`importersOf`);
   * - what the whole project does: every member the project writes under a name a call
   *   reaches through an object it cannot see, so any change can change it (`anything`).
   *
   * What any query selects on a type a subscription's event holds, or (with
   * `mutationResults: 'shared'`) a mutation returns, is not recorded here: the linked operation
   * keeps the lists it read (`sharedReads`), and a build session compares them after each change
   * (`sharedReadsChanged`).
   *
   * What the type checker says about a module can depend on every file it reaches through
   * imports of values or types (a constant's literal type, a type alias, an overload) and on
   * every file that declares something without being imported (a script, `declare global`,
   * `declare module`). So the files are the import closures of the module and of every
   * module whose analysis it used, the global files, the schema, the generated module, the
   * config and the tsconfig with what it extends. With `serverComponents`, a module that
   * calls a hook also depends on the modules importing it: whether one of them is a server
   * module decides whether the call is an error (TACTIQL1185).
   *
   * With `serverComponents`, a module that calls a hook also depends on the modules that
   * reach it through imports: whether one of them is a server module with no `'use
   * client'` module on the way decides whether the call is an error (TACTIQL1185), and so
   * do the modules such a server module imports, which it can hand the module's functions
   * to (a component as a prop, a function to call). A module that starts importing it is
   * not among them yet (`importersOf`), nor one the server starts running through a value:
   * those whose part of what the server runs changed are found after a change (see
   * `serverChanges`).
   *
   * Files that appear or disappear can change what any import resolves to: a build session
   * compiles everything again then (see `BuildSession.affected`). Within these bounds, a
   * session compiles a module again and reports it only when its output did change.
   */
  dependencyOf(file: string): ModuleDependencies {
    return this.dependsOf(file, true);
  }

  /**
   * Whether a change of these files can change an output that depended on `depends` (see
   * `dependencyOf`), taken before the change: a file it lists changed, a module whose
   * importers it searched is `reached` from a changed one (see `reachedFrom`, before and
   * after the change), it was computed from the whole project, or a changed module writes a
   * member under a name it looked up now. What the server runs aside (see `serverChanges`).
   */
  changes(depends: ModuleDependencies, changed: ReadonlySet<string>, reached: ReadonlySet<string>): boolean {
    return depends.anything || depends.files.some((file) => changed.has(file)) || depends.importersOf.some((file) => reached.has(file)) ||
      (depends.names.length > 0 && [...changed].some((file) => this.isProjectSource(file) && this.writesMember(file, depends.names))) ||
      (depends.baseNames.length > 0 && depends.baseNames.some((name) => this.changedBaseNames(changed).has(name)));
  }

  /** The base names of the project's sources among `changed`, worked out once per set (`changes` asks it for every module). */
  private changedBaseNames(changed: ReadonlySet<string>): ReadonlySet<string> {
    let names = this.baseNamesOfChanged.get(changed);
    if (!names) this.baseNamesOfChanged.set(changed, names = new Set([...changed].filter((file) => this.isProjectSource(file)).map((file) => this.baseNameKey(file))));
    return names;
  }

  /** What a module's output (`linked`: the linking of its operations too) or else its analysis depends on (see `dependencyOf`). */
  private dependsOf(file: string, linked: boolean): ModuleDependencies {
    const self = this.analysisOf(file)?.file ?? file;
    const own = linked ? this.linkUses.get(self) : undefined;
    const reached = new Set<string>([self]);
    const queue = [self, ...(own?.analyses ?? [])];
    const importersOf = new Set<string>(own?.importers ?? []);
    let anything = own?.anything ?? false;
    const names = new Set<string>(own?.names ?? []);
    const baseNames = new Set<string>(own?.baseNames ?? []);
    while (queue.length) {
      const next = queue.pop()!;
      const module = this.analysisOf(next)?.file ?? next;
      if (module !== self && reached.has(module)) continue;
      reached.add(module);
      const uses = this.analysisUses.get(module);
      if (!uses) continue;
      if (uses.anything) anything = true;
      for (const name of uses.names) names.add(name);
      for (const name of uses.baseNames) baseNames.add(name);
      for (const importer of uses.importers) importersOf.add(this.analysisOf(importer)?.file ?? importer);
      for (const used of uses.analyses) if (!reached.has(this.analysisOf(used)?.file ?? used)) queue.push(used);
    }
    const files = new Set<string>();
    if (linked && this.dependsOnImporters(self)) {
      importersOf.add(self);
      // A server module importing it can hand what it imports on as a value (a component as a
      // prop, a function to call): the modules it imports decide whether the server runs it.
      for (const importer of this.importersOf([self])) {
        if (importer !== self && this.server().isServerModule(importer)) for (const imported of this.importClosure(importer)) files.add(imported);
      }
    }
    for (const module of reached) for (const imported of this.importClosure(module)) files.add(imported);
    // A file created where an import of one of them that resolves nowhere looks makes it resolve (see `unresolvedImports`).
    for (const module of [...files, self]) for (const { candidates } of this.unresolvedImports(module)) for (const candidate of candidates) files.add(candidate);
    // A call that runs every implementation a type admits: any module of the project may add or drop one (a subclass of
    // another module, a class implementing an interface by its shape), whether or not this module reaches it. Those
    // writing a member of the name are among the modules reached; one that starts to is found by `names`.
    const dispatched = [...reached].some((module) => this.analysisOf(module)?.typeDispatched);
    for (const global of this.callerIndex().globalFiles()) files.add(global);
    for (const config of this.configFiles()) files.add(config);
    files.delete(self);
    files.delete(file);
    return { files: [...files].sort(), importersOf: [...importersOf].sort(), anything, names: [...names].sort(), baseNames: [...baseNames].sort(), dispatched };
  }

  /**
   * Whether a module writes a member under one of these names now (see `membersNamed`): one
   * that starts to changes what a lookup of the name finds. Its text names it first.
   */
  writesMember(file: string, names: readonly string[]): boolean {
    const analysis = this.analysisOf(file);
    if (!analysis) return false;
    return names.some((name) => this.filesSpelling(name).has(analysis.file) && analysis.membersNamed(name).length > 0);
  }

  /**
   * The modules whose text can write a member of the name: those spelling it, and for a
   * prototype set or a write of a name the compiler cannot tell (indexed under names no code
   * spells), those spelling the built-ins that make them.
   */
  private filesSpelling(name: string): Set<string> {
    const words = name === '__proto__' ? ['__proto__', 'setPrototypeOf'] : name === '\0any' ? ['defineProperty', 'defineProperties', 'assign'] : [name];
    return new Set(words.flatMap((word) => [...this.callerIndex().filesWith(word)]));
  }

  /**
   * The files besides the sources that every module's output depends on: the schema, the
   * generated module, the tsconfig and the files it extends, and the config file.
   */
  configFiles(): string[] {
    return [...new Set<string>([...this.config.schema, this.config.output, ...this.tsconfigFiles(), ...this.config.configFiles, ...this.manifestFiles()])];
  }

  /**
   * Where the packages the project imports but that are not installed would appear (its
   * root's `node_modules`): when one does, what its imports resolve to changes.
   */
  missingPackages(): string[] {
    const names = this.callerIndex().unresolvedPackages().map((specifier) => specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/'));
    return [...new Set(names)].map((name) => join(this.config.root, 'node_modules', name)).filter((directory) => !existsSync(directory));
  }

  /**
   * The tsconfig and the files that make it what it is: those it `extends` (a path, or a
   * package in `node_modules`), and those of the projects it `references`, followed through
   * theirs. A change of any is a change of the project's options and files.
   */
  tsconfigFiles(): string[] {
    // Per snapshot: parsing a tsconfig is a request the checker spends milliseconds on, and
    // every module's dependencies name these files.
    if (this.tsconfigs) return [...this.tsconfigs];
    const out: string[] = [];
    const queue = [this.config.tsconfig];
    while (queue.length) {
      const file = queue.shift()!;
      if (out.includes(file)) continue;
      out.push(file);
      let raw: { extends?: unknown; references?: unknown } | undefined;
      try {
        raw = this.api.parseConfigFile(file).raw as typeof raw;
      } catch {
        continue;
      }
      const bases = typeof raw?.extends === 'string' ? [raw.extends] : Array.isArray(raw?.extends) ? raw.extends.filter((base): base is string => typeof base === 'string') : [];
      for (const base of bases) {
        const found = resolveTsconfig(file, base);
        if (found) queue.push(found);
      }
      for (const reference of Array.isArray(raw?.references) ? raw.references : []) {
        const path = (reference as { path?: unknown } | null)?.path;
        if (typeof path !== 'string') continue;
        const target = resolve(dirname(file), path);
        queue.push(/\.json$/.test(target) ? target : join(target, 'tsconfig.json'));
      }
    }
    this.tsconfigs = out;
    return [...out];
  }

  /** The files these files reach through imports, themselves included. */
  reachedFrom(files: readonly string[]): Set<string> {
    const out = new Set<string>();
    for (const file of files) for (const reached of this.importClosure(this.analysisOf(file)?.file ?? file)) out.add(reached);
    for (const file of files) out.add(file);
    return out;
  }

  /**
   * The relative imports of a project file that resolve to no file, with the paths a file created at would
   * make each resolve (see `CallerIndex.unresolvedImportsOf`): `dependencyOf` lists them, since what does
   * not exist yet is no import to follow, and a module created there changes what the file compiles to.
   */
  unresolvedImports(file: string): readonly { specifier: string; candidates: readonly string[] }[] {
    return this.isProjectSource(file) ? this.callerIndex().unresolvedImportsOf(file) : [];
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
    let known = this.testModules.get(file);
    if (known === undefined) {
      this.recordingWork.testMatches++;
      this.testModules.set(file, (known = isTestModule(this.config, file)));
    }
    return known;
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

  /**
   * The project files that reach one of these files through imports, these included; with every file where one of them
   * is seen without an import (a global file, a module that adds to another's types), unless `global` is false.
   */
  importersOf(files: readonly string[], global = true): string[] {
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
    if (global && files.some((file) => index.globalFiles().includes(file))) for (const file of index.projectFiles()) reached.add(file);
    return [...reached];
  }

  /**
   * The modules of the project whose output a change of these files can change (see
   * `dependencyOf`), these files aside. Every module is compiled to know: for tools that
   * ask once (`tactiql transform --json`); a build session keeps what it handed out instead.
   */
  affectedBy(files: readonly string[]): string[] {
    const changed = new Set(files.map((file) => this.analysisOf(file)?.file ?? file));
    const reached = this.reachedFrom(files);
    const out: string[] = [];
    for (const module of this.sourceFiles()) {
      const compiled = changed.has(module) ? undefined : this.transform(module);
      if (!compiled) continue;
      // (Operations that read the shared fields of a type: nothing is kept to compare with here, any change may change those lists.)
      if (compiled.operations.some((operation) => this.readsSharedFields(operation)) || this.changes(this.dependencyOf(module), changed, reached)) out.push(module);
    }
    for (const file of this.serverChanges()) if (!changed.has(file) && !out.includes(file)) out.push(file);
    return out.sort();
  }

  /**
   * With `serverComponents`: the modules whose part of what the server runs changed with the
   * last update (see `ServerGraph.signatures`) and whose output depends on it. What the server
   * runs can reach a module through values (a component handed on as a prop, a function
   * returned), which no import records.
   */
  serverChanges(): string[] {
    const before = this.serverSignatures;
    if (!this.config.serverComponents || !before) return [];
    const now = this.server().signatures();
    return [...new Set([...before.keys(), ...now.keys()])].filter((file) => before.get(file) !== now.get(file) && this.dependsOnImporters(file)).sort();
  }

  /** With `serverComponents`: whether a module's output depends on the modules importing it (see `dependencyOf`). */
  private dependsOnImporters(file: string): boolean {
    if (!this.config.serverComponents || !this.isProjectSource(file) || /\.d\.[cm]?ts$/.test(file)) return false;
    const sourceFile = this.serverSourceFile(file);
    return !!sourceFile && this.server().dependsOnImporters(sourceFile);
  }

  /**
   * The source files the tsconfig names now, against those of the program: files created
   * or deleted since (or renamed: both), which nothing may have reported. A file the compiler
   * has as an overlay (an editor's buffer of a file not on disk) or from memory (a generated
   * file without writes) is not deleted.
   */
  membership(): { created: string[]; deleted: string[] } {
    const parsed = this.api.parseConfigFile(this.config.tsconfig);
    const now = new Set(parsed.fileNames.filter((file) => !file.includes('/node_modules/')));
    const before = new Set(this.program.getRootFileNames().filter((file) => !file.includes('/node_modules/')));
    return {
      created: [...now].filter((file) => !before.has(file)),
      deleted: [...before].filter((file) => !now.has(file) && !existsSync(file) && this.overlayKeyOf(file) === undefined && !this.generatedInMemory.has(file)),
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
   * a method of an array (`pages.flatMap((page) => page.list)`), whose callback the compiler
   * follows where it is passed, the reads land in the selection of the data it is called
   * with, and nothing ever spreads the fragment. (A method of the same name of anything else
   * is not followed that way: `R.find((todo: Todo) => todo.done)`, called with the list later.)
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
    if (expression.kind !== k.PropertyAccessExpression || !ARRAY_METHODS.has((expression as Ast.PropertyAccessExpression).name.text) ||
      !analysis.isListAt((expression as Ast.PropertyAccessExpression).expression)) return true;
    return !args.some((argument) => argument.pos === node!.pos && argument.end === node!.end);
  }

  /**
   * An invalid document (TACTIQL2003) at the code its invalid part comes from: the reads of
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
    // A field of an interface a type implementing it lacks (the schema's, see operation-link.ts `incomplete`): at the read.
    if (problem.code === codes.incompleteImplementation) {
      const diagnostic = this.analysisOf(first.file)!.diagnostic('error', codes.incompleteImplementation, first.start, first.end,
        `"${first.text}" reads ${problem.message} Read it where the value is narrowed to a type that has the field (by __typename), ` +
          'or have the server\'s schema fixed.',
        { recipe: 'narrow-to-types' });
      if (others.length) diagnostic.related = others.map((site) => this.locate(site.file, site.start, site.end, `also reads it: "${site.text}"`));
      return diagnostic;
    }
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
            `that starts a query of its own. \`tactiql print ${name}\` shows the document.`
          : `Read this differently, so that the query no longer needs what GraphQL rejects. \`tactiql print ${name}\` shows the document.`,
      },
    );
    if (others.length) diagnostic.related = others.map((site) => this.locate(site.file, site.start, site.end, `also part of it: "${site.text}"`));
    return diagnostic;
  }

  /** Per snapshot: whether a fragment's function can take the keys a site passes (see `takesKeys`). */
  private canTake = new ReadingCache<FragmentIR, boolean>();

  /**
   * Whether the function owning a fragment can take the response keys a JSX site passes it
   * (see `KeyPlan` in link.ts), from its own module alone: its fragment has value arguments,
   * it is not only ever called by its name in its module (a helper, which no element
   * renders), `keyParameter` says how it takes the prop, and no read of the fields whose
   * arguments it is passed is where the keys do not reach.
   */
  private canTakeKeys(fragment: FragmentIR): boolean {
    return this.canTake.get(fragment, () => {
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
      return result;
    });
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

  /**
   * What a module's key plan reads (see `Linker.plan`), as the module's dependencies: the
   * fragments under its roots, any depth, as their analyses say. The linker keeps one plan per
   * module for the snapshot, which may first be made while another module's operation is
   * linked, so its reads are recorded here rather than where it happened to be made.
   */
  private recordKeyPlan(analysis: ModuleAnalysis, uses = this.usesOf(analysis.file)): void {
    uses.analyses.add(analysis.file);
    // The same for every operation linked in the snapshot that asks of the plan (a test-reads
    // check asks at each spread): walked once.
    let reads = this.planReads.get(analysis.file);
    if (!reads) {
      this.recordingWork.planWalks++;
      const files = new Set<string>();
      const seen = new Set<FragmentIR>();
      const visit = (root: RootIR) =>
        walkSelectionSets(root.set, (set) => {
          for (const spread of set.spreads.values()) {
            files.add(spread.file);
            const child = this.analyze(spread.file)?.fragments.get(spread.name);
            if (child && !seen.has(child)) {
              seen.add(child);
              visit(child);
            }
          }
        });
      for (const root of [...analysis.operations, ...analysis.fragments.values()]) visit(root);
      this.planReads.set(analysis.file, (reads = [...files]));
    }
    for (const file of reads) uses.analyses.add(file);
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

  /**
   * The key fields `startQuery(object)` calls ask by, by the fragment that reads the object: the call that asks
   * (`startQuery(todo) in Row`), for a field and fragment (see `emptyPartsOf`). Read from the analyses of the modules
   * whose fragments the document holds, which the link already depends on.
   */
  private askedKeys(files: readonly string[]): (fragment: string, field: string) => string | undefined {
    const asked = new Map<string, string>();
    for (const file of new Set(files)) {
      for (const query of this.analysisOf(file)?.keyedQueries() ?? []) {
        for (const fragment of query.fragments) {
          for (const key of query.keys) if (!asked.has(`${fragment}.${key}`)) asked.set(`${fragment}.${key}`, `startQuery(${query.text}) in ${query.component}`);
        }
      }
    }
    return (fragment, field) => asked.get(`${fragment}.${field}`);
  }

  /** @internal An operation's link if one was made (`link`), without making it: what an editor may answer from. */
  heldLink(operation: OperationIR): LinkedOperation | undefined {
    return this.links.get(operation);
  }

  /** Resolves the fragments an operation spreads, across modules, into one document. */
  link(operation: OperationIR): LinkedOperation {
    // Under the frame of its module's links: what linking reads of other files is recorded in `linkUses`.
    const file = this.analysisOf(operation.file)?.file ?? operation.file;
    this.linkDepth++;
    try {
      return within(frameOf(this.usesOf(file), `link:${file}`, file), () => this.linkOnce(operation));
    } finally {
      this.linkDepth--;
    }
  }

  private linkOnce(operation: OperationIR): LinkedOperation {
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
    const linking = this.linking;
    this.linking = owner.file;
    let result: LinkResult;
    // An operation only tests start is linked with every fragment; one of the app without
    // those of modules only tests import. Its module's importers say which.
    if (this.isTest(operation.file)) this.usesOf(owner.file).importers.add(operation.file);
    const test = this.testOnly(operation.file);
    // `<Later>` parts the first part already has every field of (see later.ts): spread without `@defer`.
    let empty: EmptyPart[] = [];
    let deferred: ReadonlySet<string> = new Set();
    let carried: typeof this.lastCarried;
    // A subscription whose events go into a list selects what the list's items read (see `eventSelection`).
    const events = operation.operation === 'subscription' && operation.inserts?.some((check) => check.event) ? this.eventSelection(operation, owner) : undefined;
    // A mutation whose insert puts a value in a list selects what the list's items read of the object that replaces it (see `insertedSelection`).
    const insertedInto = operation.operation === 'mutation' && operation.inserts?.length ? this.insertedSelection(operation) : undefined;
    try {
      const linker = test ? this.linker : this.appLinker;
      result = this.linkCarrying(operation, (carrying) => {
        this.carrying = carrying;
        try {
          return linker.link(events?.operation ?? insertedInto?.operation ?? operation, this.config.fragmentArguments);
        } finally {
          this.carrying = undefined;
        }
      });
      carried = this.lastCarried;
      if (operation.operation === 'query' && result.document.includes('@defer') && !result.problems.length) {
        empty = emptyPartsOf(result.document, this.schema.schema, (type) => this.identityOf(type), this.askedKeys(result.fragments.map((fragment) => fragment.file)));
        deferred = new Set(operationParts(this.schema.schema, result.document).map((part) => part.label));
        if (empty.length) result = linker.link(operation, this.config.fragmentArguments, new Set(empty.map((part) => part.label)));
      }
      // What the document holds of other modules: their fragments, as their analyses say.
      for (const fragment of result.fragments) this.linkUsesOf()!.analyses.add(fragment.file);
      // And those whose fragment was left out for an error: fixing it puts the fragment back.
      for (const file of result.failedModules) this.linkUsesOf()!.analyses.add(file);
    } finally {
      this.linking = linking;
    }
    // A read the analysis rejected (an argument it could not move to the query start, a
    // field called without its arguments) leaves the document incomplete: validating it
    // only repeats that error as a compiler bug. The error at the read is the one to fix.
    const rejected = [operation.file, ...result.fragments.map((fragment) => fragment.file)]
      .some((file) => this.analyze(file)?.diagnostics.some((diagnostic) => diagnostic.severity === 'error'));
    // Two parts with one label (`<Later>`): said below at each site, not as a document the compiler got wrong.
    const sameLabel = (problem: { code: string; message: string }) => problem.code === codes.invalidDocument && /"defer\(label:\)".*must be unique/.test(problem.message);
    const problems = (rejected ? result.problems.filter((problem) => problem.code !== codes.invalidDocument) : result.problems).filter((problem) => !sameLabel(problem));
    const diagnostics = problems.map((problem) => {
      if ((problem.code === codes.invalidDocument || problem.code === codes.incompleteImplementation) && !problem.at && problem.origins) {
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
    let retries: PartRetryWay[] = [];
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
      // A mutation's or a subscription's result comes whole: no part of it can show earlier.
      if (operation.operation !== 'query') {
        for (const part of parts) {
          const found = siteOf(part.label);
          if (!found) continue;
          const name = found.analysis.sourceText.slice(found.site.element.start + 1).match(/^[\w$.]+/)?.[0] ?? 'it';
          diagnostics.push(found.analysis.diagnostic('error', codes.laterNotBuilt, found.site.element.start, found.site.element.end,
            laterRefusal(operation.operation, name, operation.name), { recipe: 'outside-later' }));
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
                'The label is the function and component inside <Later>, after the module as fragment names have it: rename one of the functions or modules.', { recipe: 'rename' }));
            }
          }
          seen.add(part.label);
        }
        // How a `<Later>`'s retry asks each part: alone, by its object's key, or the whole query (see later.ts).
        retries = parts.map((part) => {
          const way = partRetry(this.schema, result.document, part, (type) => this.identityOf(type), (type) => this.config.refetch[type]);
          return 'retry' in way ? { label: part.label, retry: way.retry } : { label: part.label, whole: way.whole };
        });
      }
    }
    // A `<Later>` all of whose sites the first part has: it defers nothing (one with a site that brings
    // something does defer, and its other sites are simply in the first part).
    if (empty.length) {
      const files = [operation.file, ...result.fragments.map((fragment) => fragment.file)];
      const sitesOf = (label: string) => {
        for (const file of new Set(files)) {
          const analysis = this.analysisOf(file);
          const site = analysis?.laterSites.find((candidate) => candidate.label === label);
          if (analysis && site) return { analysis, site };
        }
        return undefined;
      };
      const emptyLabels = new Set(empty.map((part) => part.label));
      for (const part of empty) {
        const found = sitesOf(part.label);
        if (!found) continue;
        const { analysis, site } = found;
        const others = analysis.laterSites.filter((other) => other.later.start === site.later.start && deferred.has(other.label));
        if (!others.every((other) => emptyLabels.has(other.label))) continue;
        diagnostics.push(analysis.diagnostic('warning', codes.laterDefersNothing, site.element.start, site.element.end,
          laterDefersNothing(operation.name, site.fragment, part), { recipe: 'component-inside' }));
      }
    }
    // What tests read of an app operation's data: only what its document has (see test-reads.ts).
    if (!test && this.config.tests.length && !result.problems.length) {
      this.linking = owner.file;
      try {
        diagnostics.push(...testReadProblems(this.testReadsHost(), operation, result.document));
      } finally {
        this.linking = linking;
      }
    }
    // What the inserts of a mutation write, against what their lists' items read.
    const inserted = operation.inserts || operation.removeLists || operation.values ? this.insertDiagnostics(operation) : undefined;
    if (inserted) diagnostics.push(...inserted.diagnostics);
    if (events) diagnostics.push(...events.diagnostics);
    // An insert whose list is not asked again (`refetch: false`, the end of a `{ previous }` feed) needs an object in the result
    // to take the row's place, with every field the value writes: without, the list is asked anyway (as the runtime does, `carries`).
    const appended = (check: InsertCheck) => !!check.feed && !!check.previous && check.place === 'end';
    const carriedByResult = operation.operation === 'mutation' && operation.inserts?.some((check) => operation.refetch?.kind === 'false' || appended(check)) && !result.problems.length
      ? carriedTypes(this.schema, result.document, mergeEntities(result.entities, operation.entities) ?? {})
      : undefined;
    const carries = (type: string) => carriedByResult === undefined || carriedByResult.some((each) => each === type || this.schema.possibleTypes(type).includes(each));
    /**
     * The fields the value writes that no result carries (a field with arguments, which it selects under no key the value has,
     * unless the list reads it without them: `comments()`), and those the list reads below them (`author.avatar`, see `insertedSelection`).
     */
    const uncarried = (check: InsertCheck) => [...new Set([
      ...check.values.flatMap((value) => [...value.fields.keys()].filter((name) => !!this.schema.field(value.type, name)?.args.length && !insertedInto?.carried.get(check)?.has(name))),
      ...insertedInto?.unselected.get(check) ?? [],
    ])].sort();
    /**
     * The fields of the mutation's payload with an object of the insert's type, where it returns none itself and has more
     * than one (`both { before after }`): the run time cannot tell which takes the row's place.
     */
    const choices = (check: InsertCheck): string[] => {
      const root = [...operation.set.fields.values()][0];
      const returned = root && this.schema.mutationType ? this.schema.field(this.schema.mutationType, root.name) : undefined;
      if (!returned || isListType(getNullableType(returned.type))) return [];
      const named = getNamedType(returned.type);
      const fits = (type: string) => this.applies(type, check.type) || this.applies(check.type, type);
      if (fits(named.name) || !isObjectType(named)) return [];
      const children = Object.values(named.getFields()).filter((child) => !child.args.length && !isListType(getNullableType(child.type)) && fits(getNamedType(child.type).name));
      return children.length > 1 ? children.map((child) => child.name) : [];
    };
    /** Whether the row is the server's once the mutation succeeds: query data as the value, or an object in the result with all it writes. */
    const replaced = (check: InsertCheck) => !!check.existing || (carries(check.type) && !uncarried(check).length && !choices(check).length);
    if (carriedByResult && operation.refetch?.kind === 'false') {
      const analysis = this.analysisOf(operation.file);
      const definition = parse(result.document).definitions.find((each) => each.kind === Kind.OPERATION_DEFINITION);
      const first = definition?.selectionSet.selections.find((each) => each.kind === Kind.FIELD);
      const field = first?.kind === Kind.FIELD ? first.name.value : undefined;
      for (const check of operation.inserts ?? []) {
        // An object the server has already (query data as the value) needs none in the result.
        if (check.existing || !check.at || !analysis || appended(check)) continue;
        const two = choices(check);
        if (two.length) {
          diagnostics.push(analysis.diagnostic('warning', codes.insertAskedAnyway, check.at.start, check.at.end,
            `${check.where} inserts into ${check.into} with refetch: false, but ${field ?? 'the mutation'} returns ${two.length} objects of ${check.type} ` +
            `(${two.join(', ')}), and which takes the row's place cannot be told: the row would stay as the value wrote it, so the list is asked again ` +
            `once the mutation succeeds, whatever refetch says. Return the new ${check.type} in one field, or leave refetch: false out.`,
            { recipe: 'leave-refetch' }));
          continue;
        }
        const missing = carries(check.type) ? uncarried(check) : [];
        if (missing.length) {
          diagnostics.push(analysis.diagnostic('warning', codes.insertAskedAnyway, check.at.start, check.at.end,
            `${check.where} inserts into ${check.into} with refetch: false, but the value writes ${missing.map((name) => `${check.type}.${name}`).join(', ')}, ` +
            `which takes arguments: ${field ?? 'the mutation'} cannot return it for the row, which would keep the value's, so the list is asked again once ` +
            `the mutation succeeds, whatever refetch says. Leave refetch: false out, or leave ${missing.join(', ')} out of the value (the row shows ` +
            'the server\'s once the list is next asked).',
            { recipe: 'leave-refetch' }));
          continue;
        }
        if (carries(check.type)) continue;
        const returns = field && this.schema.mutationType ? this.schema.field(this.schema.mutationType, field)?.type : undefined;
        // A mutation that returns an object of the type, or a payload with one (a field of it that is no list).
        const returnsType = (type: GraphQLOutputType) => {
          if (isListType(getNullableType(type))) return false;
          const named = getNamedType(type);
          if (named.name === check.type) return true;
          return isObjectType(named) && Object.values(named.getFields()).some((child) => !isListType(getNullableType(child.type)) && getNamedType(child.type).name === check.type);
        };
        const other = Object.values(this.schema.schema.getMutationType()?.getFields() ?? {}).find((each) => returnsType(each.type));
        diagnostics.push(analysis.diagnostic('warning', codes.insertAskedAnyway, check.at.start, check.at.end,
          `${check.where} inserts into ${check.into} with refetch: false, but ${field ?? 'the mutation'} returns ${returns ? String(returns) : 'nothing'}, ` +
          `no ${check.type} to take the row's place: the row would stay as the value wrote it, so the list is asked again once the mutation succeeds, ` +
          `whatever refetch says. ` +
          (other ? `Call a mutation that returns the new ${check.type} (${other.name}), or leave refetch: false out.` : 'Leave refetch: false out, or return the new object from the mutation.'),
          { recipe: other ? 'return-object' : 'leave-refetch' }));
      }
    }
    // A connection whose count or cursors a page reads beside the rows: the row changes them, and the client cannot
    // write them, so its list is asked again whatever refetch says (as the runtime does, `OperationArtifact.counted`).
    const counted = (check: InsertCheck) => {
      // An event's row asks nothing, whatever a page reads: the count stays the server's until the list is next asked.
      if (operation.operation === 'subscription') return undefined;
      const read = inserted?.counted.get(check);
      return read && `${read.reader} reads ${read.what}, which the ${check.removes ? 'removed' : 'inserted'} row changes and the client cannot write`;
    };
    if (operation.refetch?.kind === 'false' && inserted?.counted.size && !result.problems.length) {
      const analysis = this.analysisOf(operation.file);
      for (const [check, read] of inserted.counted) {
        if (!check.at || !analysis) continue;
        const what = read.what.split('.')[1]!;
        diagnostics.push(analysis.diagnostic('warning', codes.insertCounted, check.at.start, check.at.end,
          `${check.where} ${check.removes ? `removes ${check.removes.join(', ') || 'an object'} from` : 'inserts into'} ${check.into} with refetch: false, but ` +
          `${read.reader} reads ${read.what} beside its rows, which the ${check.removes ? 'removed' : 'inserted'} row changes and the client cannot write ` +
          (what === 'cursor' ? '(an inserted edge has its neighbour\'s cursor until the server answers)' : read.given ? `(an inserted edge has the ${what} insert.edge gives until the server answers)` : `(it shows the server's ${what} until the server answers)`) +
          ': the list is asked again once the mutation succeeds, whatever refetch says. Leave refetch: false out (it asks the same), ' +
          `or read ${what} where no list ${check.removes ? 'a remove takes from' : 'an insert goes into'} shows it.`,
          { recipe: 'leave-refetch' }));
      }
    }
    if (operation.operation === 'query' && operation.stableUnder && !result.problems.length) this.checkStableUnder(operation, result.document, diagnostics);
    // A subscription's events change a list whose count or cursors a page reads beside the rows: an event asks nothing, so
    // the page shows the count from before them, unless its refetch asks the page's query on each event (TACTIQL1364).
    if (operation.operation === 'subscription' && inserted?.counted.size && !result.problems.length) {
      const refetch = operation.eventRefetch;
      const analysis = this.analysisOf(operation.file);
      for (const [check, read] of inserted.counted) {
        if (!check.at || !analysis) continue;
        // `refetch: ['Label']` naming the rows' type or the object that holds the list asks the queries that hold it, on each event.
        if (refetch?.kind === 'unknown' || (refetch?.kind === 'types' && [check.type, ...check.parents, ...(check.removes ?? [])].some((type) => refetch.types.includes(type)))) continue;
        const what = read.what.split('.')[1]!;
        const verb = check.removes ? 'takes each event\'s object out of' : 'puts each event\'s object into';
        diagnostics.push(analysis.diagnostic('warning', codes.eventCounted, check.at.start, check.at.end,
          `${check.where} ${verb} ${check.into}, but ${read.reader} reads ${read.what} beside its rows, which each event changes and the client ` +
          'cannot write: an event asks nothing again, so the page shows ' +
          (what === 'cursor' ? 'the neighbour\'s cursor for an inserted edge' : `the ${what} from before the events`) +
          ' until the list is next asked (a refetch, a poll, new variables). ' +
          `Refetch the list on each event (refetch: ['${check.type}']), or read ${what} where no list the events change shows it.`,
          { recipe: 'refetch-each-event' }));
      }
    }
    // The lists' readers it compared with were found among every query of the project: any
    // change can change them (see `dependencyOf`).
    if (operation.inserts?.length || operation.removeLists?.length || operation.values?.length) {
      let uses = this.linkUses.get(owner.file);
      if (!uses) this.linkUses.set(owner.file, (uses = newUses()));
      uses.anything = true;
      for (const reader of inserted?.readers ?? []) uses.analyses.add(reader);
    }
    // The feeds of `remove: { from: feed }`: where the compiler follows each.
    const removedFrom = operation.removeFeeds?.map((origin) => this.feedNames(origin));

    // The manifest's text and the id's hash are of the bytes urql sends, so a server that checks
    // a text against its id (automatic persisted queries) accepts what arrives.
    // The test fragments that read something of this operation's data, which it leaves out.
    const reads = (set: SelectionSet) => set.fields.size > 0 || set.spreads.size > 0 || set.inline.size > 0;
    const leftOut = result.leftOut
      .filter((fragment) => reads(this.standIns.get(fragment)?.set ?? fragment.set))
      .map((fragment) => ({ name: fragment.name, file: fragment.file }));
    const shorter = this.config.optimizeQueries && operation.operation === 'query' && !rejected &&
      !result.problems.length && result.native === undefined && !deferred.size
      ? shorterQuery(this.schema.schema, result.document) : undefined;
    const sent = shorter ?? asSent(result.document);
    const persistedDocument = result.native ?? sent;
    const entities = mergeEntities(result.entities, operation.entities);
    // Where the result holds the object each insert is confirmed by: null there, it inserted nothing.
    const insertedPlaces = operation.operation === 'mutation' && operation.inserts?.length && !result.problems.length
      ? insertedAt(this.schema, result.document, [...new Set(operation.inserts.map((check) => check.type))], (type) => this.identityOf(type))
      : undefined;
    // The one query whose data a list removed from is read from where the call names it (none for a
    // fragment's props, a nested feed's later pages, or data of two queries): `tactiql print` says it is asked.
    const heldBy = (check: InsertCheck) => {
      const sources = check.held?.() ?? [];
      const names = new Set(sources.map((source) => source.root.kind === 'operation' && source.root.operation === 'query' && !source.root.derived ? source.root.name : ''));
      return names.size === 1 && !names.has('') ? [...names][0] : undefined;
    };
    const linked: LinkedOperation = {
      name: operation.name,
      kind: operation.operation,
      file: operation.file,
      document: result.document,
      ...(shorter ? { optimized: true as const } : {}),
      sent,
      persistedDocument,
      id: createHash('sha256').update(persistedDocument).digest('hex'),
      variables: result.variables,
      ...(result.directiveVariables ? { directiveVariables: result.directiveVariables } : {}),
      // With the modules whose fragment was left out because they reported an error: `check` of this module names that error.
      dependencies: [...new Set([...result.fragments.map((fragment) => fragment.file), ...(inserted?.readers ?? []), ...(removedFrom?.flatMap((each) => each.files) ?? []), ...result.failedModules])].filter((file) => file !== operation.file),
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
      ...(retries.length ? { retries } : {}),
      entities,
      directResultTypes: operation.operation === 'mutation' && entities && !result.problems.length
        ? mutationResultTypes(this.schema, result.document, entities)
        : undefined,
      namedResultTypes: operation.operation === 'mutation' && entities && !result.problems.length
        ? namedResultTypes(this.schema, result.document, entities)
        : undefined,
      abstractResultTypes: operation.operation === 'mutation' && entities && !result.problems.length
        ? abstractResultTypes(this.schema, result.document, entities)
        : undefined,
      ...(operation.patchWrites ? { patch: operation.patchWrites } : {}),
      ...(operation.refetch ? { refetch: operation.refetch } : {}),
      ...(operation.insertCall ? { inserts: true } : {}),
      ...(operation.inserts?.length
        ? {
          insertsInto: insertTargets(operation.inserts, this.schema.queryType ?? 'Query', (check) => check.feed && this.feedNames(check.feed).names,
            operation.refetch?.kind === 'false' ? replaced : undefined, (check) => check.feed && (replaced(check) ? this.pagesByCursor(check.feed) : false), insertedPlaces, counted),
        }
        : {}),
      ...(insertedPlaces && Object.keys(insertedPlaces).length ? { inserted: insertedPlaces } : {}),
      ...(operation.removeCall ? { removes: operation.removeCall } : {}),
      ...(operation.removeFromFeed ? { removesFromFeed: operation.removeFromFeed } : {}),
      // Each feed it removes from, followed to its startPages(): `tactiql print` asks those alone.
      ...(removedFrom?.length && removedFrom.every((each) => each.names) ? { removesFromFeeds: [...new Set(removedFrom.flatMap((each) => each.names!))].sort() } : {}),
      // Each list read from query data it removes from (`remove: { from: issue.labels({ first: 10 }) }`): `tactiql print` asks the queries that hold it.
      ...(operation.removeLists?.length ? { removesFromLists: removeTargets(operation.removeLists, this.schema.queryType ?? 'Query', counted, heldBy) } : {}),
      // A subscription: what its event cannot bring of what queries read (`tactiql print` says it, with the way out).
      ...(result.unbrought?.length ? { unbrought: result.unbrought } : {}),
      // The lists asked again whatever refetch says: a page reads their count or cursors (TACTIQL1363).
      ...(() => {
        const asks = { ...(operation.inserts?.some((check) => counted(check)) ? { insert: true as const } : {}), ...(operation.removeLists?.some((check) => counted(check)) ? { remove: true as const } : {}) };
        return Object.keys(asks).length ? { counted: asks } : {};
      })(),
      annotated: result.annotated,
      feed: operation.feed && { type: operation.feed.type, via: operation.feed.via, parent: operation.feed.parent, path: operation.route?.path },
      pagedBy: operation.operation === 'query' && !result.problems.length && owner.isFeed(operation)
        ? pagedArguments(result.document, pageLists(this.schema, result.document, (type) => this.identityOf(type)))
        : undefined,
      ...(operation.operation === 'query' && owner.isPreviousFeed(operation) ? { direction: 'previous' as const } : {}),
      ...(() => {
        // A query's own, as its definition writes it, with the arguments down to its lists.
        if (operation.operation === 'query' && operation.stableUnder && !owner.isFeed(operation) && !result.problems.length) {
          return { stableUnder: operation.stableUnder.fields, listedBy: pagedArguments(result.document, pageLists(this.schema, result.document, (type) => this.identityOf(type))) };
        }
        const stable = operation.operation === 'query' && owner.isPages(operation) ? owner.stableUnderOf(operation) : undefined;
        return stable === undefined || stable === 'unknown' ? {} : { stableUnder: stable };
      })(),
      ...(test ? { test: true as const } : {}),
      ...(leftOut.length ? { leftOut } : {}),
      diagnostics,
    };
    if (carried) this.carried.set(linked, carried);
    else if (result.sharedReads?.size) this.sharedReads.set(linked, result.sharedReads);
    this.links.set(operation, linked);
    if (result.routes.length) {
      linked.routes = result.routes.map((route) => ({ feed: route.feed.name, path: route.path, pages: this.link(route.pages), operation: route.pages, bind: route.bind }));
      for (const route of linked.routes) diagnostics.push(...route.pages.diagnostics);
    }
    this.linkBindings.set(linked, { bindings: result.bindings, specialized: result.specialized });
    // What a guard the query cannot keep covers (TACTIQL1342) is made when asked (`notes`), from the linked document.
    if (!rejected && !result.problems.length) this.noted.set(linked, operation);
    return linked;
  }

  /**
   * A query's `stableUnder` against its lists (TACTIQL1373): each field it names is one of the
   * items of a list of objects with key fields the query has, of their type or one it can be
   * (an error otherwise, a typo would read as stable); one the list does not select is a
   * warning, as the list then shows nothing of it. A query with no such list has nothing to leave alone.
   */
  private checkStableUnder(operation: OperationIR, document: string, diagnostics: Diagnostic[]): void {
    const analysis = this.analysisOf(operation.file);
    const declared = operation.stableUnder;
    if (!analysis || !declared) return;
    const places = queryPlaces(this.schema, document, (type) => this.identityOf(type), this.config.refetch);
    const items = [...places.open.keys()].filter((type) => rootList(places, type)).sort();
    const at = (message: string, recipe: 'field-of-type' | 'leave-out' | 'selected-field', severity: 'error' | 'warning' = 'error') =>
      diagnostics.push(analysis.diagnostic(severity, codes.stableUnderUnread, declared.start, declared.end, message, { recipe }));
    if (!items.length) {
      at(`${operation.name} declares stableUnder, and has no list it can leave alone: a list of objects with key fields at the query's root, ` +
        'one with arguments, or one under an object without key fields. After a mutation it is asked as the rule says for what it holds, ' +
        'and stableUnder changes nothing: leave it out, or declare it on the query that shows the list.', 'leave-out');
      return;
    }
    const types = (type: string) => (this.schema.isAbstract(type) ? this.schema.possibleTypes(type) : [type]);
    const lists = items.join(', ');
    for (const field of declared.fields) {
      const owners = items.filter((type) => types(type).some((each) => !!this.schema.field(each, field)));
      if (!owners.length) {
        at(`${operation.name} declares stableUnder naming ${field}, which ${items.length > 1 ? 'none of its lists\' items has' : `its list's ${lists} does not have`}: ` +
          `as written it says nothing of ${lists}, and a change of the field meant would ask the list again. Name a field of ${lists}` +
          `${this.schema.nearestField(items.flatMap(types), field)}.`, 'field-of-type');
        continue;
      }
      const shown = owners.some((type) => this.identityOf(type).includes(field) ||
        (selectionsOn(this.schema, document, type, (each) => this.identityOf(each)) ?? []).some((entry) => /^[_A-Za-z][_0-9A-Za-z]*/.exec(entry)?.[0] === field));
      if (!shown) {
        at(`${operation.name} declares stableUnder naming ${owners.join(', ')}.${field}, which its list does not select: a mutation that changes it leaves ` +
          'the list alone and the screen shows nothing of it. That is right where the list\'s filter and order do not depend on it; check the name ' +
          'is the one meant, as a typo of a field the list shows would leave that field out of stableUnder.', 'selected-field', 'warning');
      }
    }
  }

  /** The artifact compiled code holds for an operation (`{ kind, name, id, document, ... }`). */
  private artifact(operation: OperationIR, linked: LinkedOperation, options: { strip: boolean; verify: boolean; pages: boolean }): Record<string, unknown> {
    if (linked.derived) {
      // Its pages are sent by the route each parent's result notes on the entity (see `routes`).
      return { kind: linked.kind, name: linked.name, feed: { path: [], keys: operation.feed?.keys ?? [], type: operation.feed?.type, via: 'path' } };
    }
    const artifact: Record<string, unknown> = { kind: linked.kind, name: linked.name, id: linked.id };
    // The variables of the config's operation directives: the runtime gives them the client's values.
    const directives = linked.directiveVariables?.length
      ? Object.fromEntries(linked.directiveVariables.map((variable) => [variable.name, [variable.directive, variable.argument]] as const))
      : undefined;
    if (directives) artifact.directives = directives;
    if (!options.strip) artifact.document = linked.sent;
    else if (linked.kind === 'query') {
      // Without its document, the runtime still finds the lists an insert goes into by their arguments.
      const fields = listFieldsOf(linked.sent, this.schema.schema);
      if (fields) artifact.fields = fields;
    }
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
    // An insert's object, by where the result holds it: null at each, the call inserted nothing.
    if (linked.inserted) artifact.inserted = Object.fromEntries(Object.entries(linked.inserted).map(([type, place]) => [type, place.paths]));
    // Lists asked again whatever refetch says: a page reads what the row changes and the client cannot write.
    if (linked.counted) artifact.counted = linked.counted;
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
      // A query's own stableUnder, and what its lists are asked by (see `stays` in the runtime's rule).
      if (linked.listedBy && Array.isArray(linked.stableUnder)) {
        artifact.stableUnder = linked.stableUnder;
        if (linked.listedBy.length) artifact.pagedBy = linked.listedBy;
      }
      if (linked.guards.length) artifact.guards = linked.guards;
      // Its parts (`@defer`): where each arrives, for the runtime to tell a first part from the answer.
      // A part's retry (see later.ts): its operation, and what the runtime reads off the part's object.
      if (linked.parts?.length) {
        artifact.parts = linked.parts.map((part) => {
          const retry = linked.retries?.find((way) => way.label === part.label)?.retry;
          return retry ? { ...part, retry: { name: retry.name, id: retry.id, ...(directives ? { directives } : {}), ...(options.strip ? {} : { document: retry.sent }), by: retry.by, keys: retry.keys, variables: retry.variables } } : part;
        });
      }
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
   * The operations of a module, linked, without compiling it (the manifest of a project):
   * none for a module with an error, whose operations no build could ship.
   */
  operationsOf(file: string): LinkedOperation[] {
    const analysis = this.analyze(file);
    if (!analysis || analysis.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return [];
    const operations = analysis.operations.map((operation) => this.link(operation));
    return operations.some((operation) => operation.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) ? [] : sentOperations(operations);
  }

  /**
   * Compiles one module: `startQuery()` calls receive their operation and variables,
   * executor calls (`mutation.addTodo(args)`) become `mutation(operation, "addTodo",
   * variables)`, and calls of fields with arguments become reads of the aliased
   * response key.
   */
  transform(file: string, code?: string, options: TransformOptions = {}): TransformResult | undefined {
    try {
      return during({ task: 'compiling', file }, () => this.transformModule(file, code, options));
    } catch (error) {
      // Thrown part way (the checker failed outside a module's analysis, or tactiql did): what it computed is dropped, so
      // the next compile starts from the start rather than from half a result.
      if (!(error instanceof CheckerEnded)) this.bind();
      throw error;
    }
  }

  private transformModule(file: string, given: string | undefined, options: TransformOptions): TransformResult | undefined {
    // A bundler may give the module with its byte order mark (Vite does to a plugin that runs first): it is compiled
    // without it, as the checker reads it, and its map points into the text given (see `compileModule`).
    const code = given === undefined ? undefined : sourceText(given);
    // A bundler may hand the module over by another name than the program's: its real path, where the program knows it
    // through a symlinked folder the tsconfig's `include` walks into (see file-identity.ts). Served as written, it would
    // pass its children no response keys, and they would read another site's.
    let known = file;
    let analysis = this.analyze(file);
    if (!analysis && (known = this.knownName(file)) !== file) analysis = this.analyze(known);
    if (!analysis && code !== undefined && this.isProjectSource(known) && existsSync(known)) {
      // A file the checker has not heard of yet, typically one that was just created.
      this.update({ created: [known] });
      analysis = this.analyze(known);
    }
    if (!analysis) return code !== undefined && this.isProjectSource(file) ? this.outsideProgram(file, code) : undefined;
    if (code !== undefined && code !== analysis.sourceText) {
      this.update({ overlay: { [analysis.file]: code } });
      analysis = this.analyze(analysis.file);
      if (!analysis) return undefined;
    }
    const analysed = analysis;
    return within(this.outputFrame(analysed.file), () => {
      // What the analysis computed, read here as its plain fields: owed as its frame owes it.
      entered(analysed.file);
      return this.compileModule(file, analysed, options, given !== undefined && hasByteOrderMark(given) ? given : undefined);
    });
  }

  /**
   * A module's compiled output, under its output frame (`outputFrame`). `marked`: the text the module was given in,
   * which starts with a byte order mark: the map's sources are that text, and its first line's columns count the mark.
   */
  private compileModule(file: string, analysis: ModuleAnalysis, options: TransformOptions, marked?: string): TransformResult | undefined {
    const operations = analysis.operations.map((operation) => this.link(operation));
    const diagnostics = this.shown(unique([...this.ownDiagnostics(analysis, undefined, options.stripDocuments ?? this.config.persisted?.stripDocuments === true), ...operations.flatMap((operation) => operation.diagnostics)]));
    // Computed when the module is done: rewriting it can still ask about other modules.
    const watching = this.dependsOnImporters(analysis.file) ? { watchesProject: true as const } : {};
    const done = <T extends { code: string | undefined }>(result: T, written: ReadonlySet<string> = new Set()) => {
      // By the program's name: the uses are recorded under it, whatever name the tool handed the module over by.
      const depends = this.dependencyOf(analysis.file);
      // A tool that only knows files is given every file a dispatched call's next implementation may be written in.
      const dependencies = depends.dispatched ? [...new Set([...depends.files, ...this.callerIndex().projectFiles()])].filter((other) => other !== analysis.file).sort() : depends.files;
      const names = new Set([...written].map((other) => this.baseNameKey(other)));
      // An operation's artifact holds its name, its id and its document, which spreads fragments by theirs, and a
      // diagnostic can name a fragment of another module (TACTIQL1110 names the one a component it renders spreads):
      // every module name its analysis and linking asked for (`depends.baseNames`).
      if ((result.code !== undefined && operations.length) || diagnostics.length) for (const name of depends.baseNames) names.add(name);
      return { ...result, dependencies, depends, namesInCode: [...names].sort(), ...watching };
    };
    // What compiled code needs of the generated module's runtime comes from the core where it
    // can: a module that only calls `connect` is rewritten for that alone.
    const imports = analysis.importEdits(connectRuntimeOf(this.config));
    // Development builds wrap what a client component receives from a server component again (see `ServerGraph.snapshotEdits`).
    const snapshots = options.verify && this.config.serverComponents ? this.server().snapshotEdits(this.serverSourceFile(analysis.file)!, SNAPSHOT_BINDING) : [];
    this.recordKeyPlan(analysis);
    const keySites = this.keySites(analysis);
    const keyed = keySites.constants.size > 0 || keySites.takers.size > 0;
    // Live queries a hot update disposes with the module (see `TransformOptions.hot`).
    const lives = options.hot ? analysis.moduleLives() : [];
    // A module that reads `api.accept` or one of the api's calls (`api.preload`) without an operation
    // of its own still installs what runs them.
    const features = this.featuresFrom();
    const ofApi = features ? analysis.readsOfApi() : { accept: false, calls: false };
    const accepts = ofApi.accept;
    if (!operations.length && !analysis.edits.length && !imports.length && !snapshots.length && !keyed && !lives.length && !analysis.laterSites.length && !accepts && !ofApi.calls && !(options.verify && analysis.ownFields.size)) {
      return done({ code: undefined, map: undefined, operations: sentOperations(operations), diagnostics });
    }

    // Code with errors is not rewritten: its edits may not even be well-formed (a field
    // call nested in another field call's arguments), and the diagnostics are what matter.
    if (diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
      return done({ code: undefined, map: undefined, operations: sentOperations(operations), diagnostics });
    }

    const strip = options.stripDocuments ?? this.config.persisted?.stripDocuments === true;
    const verify = !!options.verify;
    let declarations = '';
    const linkedOf = new Map(analysis.operations.map((operation, index) => [operation, operations[index]!]));
    // An artifact that names many types at its interface and union positions is written compact,
    // with the module's lists of types (see compact.ts); the core runtime expands it.
    const core = coreRuntimeOf(this.config.runtime);
    const lists = new TypeLists();
    let compacted = false;
    for (const operation of analysis.operations) {
      const linked = linkedOf.get(operation)!;
      const artifact = this.artifact(operation, linked, { strip, verify, pages: analysis.isFeed(operation) });
      const written = core ? writeArtifact(artifact, lists, analysis.binding('$tactiqlArtifact'), analysis.binding('$tactiqlTypes')) : undefined;
      if (written?.compact) compacted = true;
      declarations += `const ${analysis.artifactBinding(operation)} = ${written?.code ?? JSON.stringify(artifact)};`;
    }
    if (compacted) {
      declarations = `import { compactArtifact as ${analysis.binding('$tactiqlArtifact')} } from ${JSON.stringify(core)};const ${analysis.binding('$tactiqlTypes')} = ${JSON.stringify(lists.lists)};` + declarations;
    }
    // The runtime's features this module's operations need, installed above them (see features.ts of the runtime): an
    // app loads a feature in the chunks of the modules that use it. An import that only runs a module would be dropped by a
    // bundler (the runtime has no side effects), so the install is a call.
    if (features && analysis.operations.some((operation) => analysis.isFeed(operation))) {
      const install = analysis.binding('$tactiqlFeeds');
      declarations = `import { installFeeds as ${install} } from ${JSON.stringify(`${features}/feeds`)};${install}();` + declarations;
    }
    // Mutations, subscriptions and `api.accept()` patch what is on screen: the store of mutations does.
    if (features && (accepts || analysis.operations.some((operation) => operation.operation !== 'query'))) {
      const install = analysis.binding('$tactiqlMutations');
      declarations = `import { installMutations as ${install} } from ${JSON.stringify(`${features}/mutations`)};${install}();` + declarations;
    }
    // `insert` and `remove` show an object in a list and take it out: the lists' part of the store does.
    if (features && analysis.operations.some((operation) => operation.changesLists)) {
      const install = analysis.binding('$tactiqlLists');
      declarations = `import { installLists as ${install} } from ${JSON.stringify(`${features}/lists`)};${install}();` + declarations;
    }
    // An optimistic value and `patch` show what a call writes while it runs: the written values' part of the store does.
    if (features && analysis.operations.some((operation) => operation.optimistic || operation.patch)) {
      const install = analysis.binding('$tactiqlPatches');
      declarations = `import { installPatches as ${install} } from ${JSON.stringify(`${features}/patches`)};${install}();` + declarations;
    }
    // `api.preload()`, `api.pages()`, `api.watch()` and `api.setDirectives()` run outside a render: what runs them does.
    if (ofApi.calls) {
      const install = analysis.binding('$tactiqlApiCalls');
      declarations = `import { installApiCalls as ${install} } from ${JSON.stringify(`${features}/api-calls`)};${install}();` + declarations;
    }
    // A query with parts (a deferred fragment spread, for `<Later>`) is answered in parts: what follows them does.
    if (features && [...linkedOf.values()].some((linked) => linked.parts?.length)) {
      const install = analysis.binding('$tactiqlLater');
      declarations = `import { installLater as ${install} } from ${JSON.stringify(`${features}/later`)};${install}();` + declarations;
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
        'tactiql cannot rewrite this expression together with the call around it. Move the inner call into its own ' +
        'variable (const result = ...;) and use the variable instead.'));
      return done({ code: undefined, map: undefined, operations: sentOperations(operations), diagnostics });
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
      output.append(`\nif (import.meta.hot) { import.meta.hot.data.tactiqlLive${stop}; import.meta.hot.data.tactiqlLive = [${lives.join(', ')}]; ` +
        `import.meta.hot.prune((data) => data.tactiqlLive${stop}); }\n`);
    }

    // A client component's fragment checked again names it after this module.
    const written = new Set(analysis.namesWritten);
    if (snapshots.length) written.add(analysis.file);
    return done({
      code: output.toString(),
      map: marked === undefined ? output.generateMap({ hires: true, source: analysis.file, includeContent: true }) : markedMap(output, analysis.file, marked),
      operations: sentOperations(operations),
      diagnostics,
    }, written);
  }

  /** The paths to what a part brings on an object, which tell it is in (see `partKeys`). */
  laterKeys(site: LaterSite): readonly (readonly string[])[] {
    const fragment = this.analyze(site.file)?.fragments.get(site.fragment);
    if (!fragment) return [];
    return partKeys(fragment, (name, file) => this.analyze(file)?.fragments.get(name), (type) => this.identityOf(type), (type, field) => this.schema.field(type, field)?.type);
  }

  /**
   * What each analysis and each module's links read of other files' text in this snapshot, which
   * analyses and links they entered, and the files read with none running (see text-reads.ts).
   */
  textReads(): { analyses: ReadonlyMap<string, TextReads>; links: ReadonlyMap<string, TextReads>; outputs: ReadonlyMap<string, TextReads>; unattributed: ReadonlyMap<string, number> } {
    const of = (uses: ReadonlyMap<string, Uses>) => new Map([...uses].map(([file, { texts, entered }]) => [file, { texts, entered }]));
    return { analyses: of(this.analysisUses), links: of(this.linkUses), outputs: of(this.outputUses), unattributed: this.unattributed };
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

  /** What runs code on the server, for TACTIQL1185: `the route handler GET of src/app/api/route.ts`. */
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
    entered(WHOLE_PROJECT);
    return (this.serverGraph ??= new ServerGraph(this));
  }

  /** A module's source file to ask the server graph about: read for the graph, which reads every file (`WHOLE_PROJECT`). */
  private serverSourceFile(file: string): Ast.SourceFile | undefined {
    const graph = this.server();
    return within(graph.frame, () => this.sourceFileOf(file));
  }

  /**
   * TACTIQL1271, a note of a dev server: a function whose body starts with 'use cache: private'
   * runs a definition (api.fetch, api.preload) and keeps its entry for a `stale` under 30 s,
   * which Next.js leaves out of every prefetch. The `stale` is what its `cacheLife()` call
   * says where the compiler can read it (a number written in the call, a profile of Next.js
   * or of next.config), else the `default` profile's; a value it cannot read says nothing.
   */
  cacheLifeNotes(file: string): Diagnostic[] {
    const analysis = this.analyze(file);
    if (!analysis) return [];
    // Part of the module's output: what it reads, the module's output frame owes.
    return within(this.outputFrame(analysis.file), () => {
      entered(analysis.file);
      return this.cacheLifeNotesOf(analysis);
    });
  }

  private cacheLifeNotesOf(analysis: ModuleAnalysis): Diagnostic[] {
    const next = this.config.next;
    const sourceFile = this.sourceFileOf(analysis.file);
    if (!this.config.serverComponents || !next || !sourceFile || !sourceFile.text.includes('use cache: private')) return [];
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
          `// tactiql-ignore ${codes.privateCacheNotPrefetched} on the line before.`));
      }
    };
    visit(sourceFile);
    return this.shown(out);
  }

  /** With `serverComponents`: hooks in a server module (TACTIQL1185), a client made at its top level (TACTIQL1186). */
  private serverDiagnostics(analysis: ModuleAnalysis): Diagnostic[] {
    if (!this.config.serverComponents) return [];
    const out: Diagnostic[] = [];
    for (const finding of this.server().findings(this.serverSourceFile(analysis.file)!)) {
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
  /**
   * Graphcache normalizes a result by the query document of the operation: with
   * `stripDocuments` the compiled operations carry none, and it cannot write them. Said at
   * the import of `@urql/exchange-graphcache` in the builds that strip (`strip`: those of
   * this transform, or for a check of the project the config's setting).
   *
   * Without `graphcache` in the config the project is compiled for urql's document cache:
   * a module of the app that imports Graphcache is a warning, since what `tactiql print` says of
   * the queries a mutation asks again is then the other cache's rule (not in tests, and not with
   * `graphcache: false`, which says the import is meant).
   */
  private graphcacheDiagnostics(analysis: ModuleAnalysis, strip: boolean | 'production'): Diagnostic[] {
    const unsaid = this.config.graphcache === undefined && !this.isTest(analysis.file);
    if (!strip && !unsaid) return [];
    const source = this.sourceFileOf(analysis.file);
    // By its name, or by where a path mapping takes it. A type is no part of the app that runs.
    const mapped = new Set(source?.imports.length
      ? this.callerIndex().resolvedImportsOf(analysis.file).filter(({ target }) => target?.includes('/node_modules/@urql/exchange-graphcache/')).map(({ specifier }) => specifier) : []);
    const node = source?.imports.find((specifier) => {
      const { text } = specifier as Ast.StringLiteral;
      return (/^(@urql\/exchange-graphcache|@tactiql\/runtime\/graphcache)(\/|$)/.test(text) || mapped.has(text)) && !this.importsTypesOnly(specifier);
    });
    if (!node) return [];
    const at = [node.end - (node as Ast.StringLiteral).text.length - 2, node.end] as const;
    const found: Diagnostic[] = unsaid ? [analysis.diagnostic('warning', codes.graphcacheUnsaid, at[0], at[1],
      "This module sets up Graphcache, and the config does not say the app runs on it: it is compiled for urql's document cache, so graphql.cache.ts is not written " +
      'and "tactiql print" names the queries a mutation asks again by the wrong cache\'s rule. Add graphcache: true to tactiql.config.ts (graphcache: false when the app\'s client keeps the document cache).',
      { recipe: 'say-graphcache' })] : [];
    if (!strip) return found;
    const setting = this.config.persisted?.stripDocuments === 'production' ? "stripDocuments: 'production'" : 'stripDocuments: true';
    return [...found, analysis.diagnostic('error', codes.stripWithGraphcache, at[0], at[1],
      `Graphcache needs the query documents to normalize results, and ${setting} leaves them out of the compiled operations${strip === 'production' ? ' of production builds' : ''}. ` +
      "Set persisted.stripDocuments to false and send ids with @urql/exchange-persisted (generateHash: persistedHash), which keeps the documents for the cache.")];
  }

  /** Whether what a module specifier is of leaves nothing in the code that runs: `import type`, `{ type A }`, `import('x').A`. */
  private importsTypesOnly(specifier: Ast.Node): boolean {
    const k = this.backend.ast.SyntaxKind;
    const { parent } = specifier;
    if (!parent) return false;
    if (parent.kind === k.LiteralType) return true;
    const only = (named: Ast.Node | undefined) =>
      (named?.kind === k.NamedImports || named?.kind === k.NamedExports) && (named as Ast.NamedImports).elements.length > 0 && (named as Ast.NamedImports).elements.every((element) => element.isTypeOnly);
    if (parent.kind === k.ImportDeclaration) {
      const clause = (parent as Ast.ImportDeclaration).importClause;
      return !!clause && (clause.phaseModifier === k.TypeKeyword || (!clause.name && only(clause.namedBindings)));
    }
    if (parent.kind === k.ExportDeclaration) return (parent as Ast.ExportDeclaration).isTypeOnly || only((parent as Ast.ExportDeclaration).exportClause);
    return false;
  }

  /**
   * Relative imports whose spelling differs from the file's name on disk only in case
   * (`./todorow` for `TodoRow.tsx`): on a case-insensitive volume the import works, but the
   * checker then knows the module by the spelling it saw first, which names its fragments
   * (a build session starts it again when the module with the import changes, see
   * `miscasedImports`). Reported rather than corrected: on a case-sensitive volume the
   * import does not resolve.
   */
  /**
   * TACTIQL2008: where a module does not parse, with the parser's message: once per module, at the
   * first error (what follows it is the parser's recovery). Its reads are then a guess.
   */
  private parseDiagnostics(analysis: ModuleAnalysis, byFile?: ReadonlyMap<string, readonly Sync.Diagnostic[]>): Diagnostic[] {
    const found = (byFile ? byFile.get(analysis.file) ?? [] : this.program.getSyntacticDiagnostics(analysis.file)).filter((each) => each.category === 1);
    const first = found[0];
    if (!first) return [];
    const more = found.length > 1 ? ` (and ${found.length - 1} more after it)` : '';
    return [analysis.diagnostic('error', codes.unparsable, first.pos, Math.max(first.end, first.pos),
      `${relative(this.config.root, analysis.file)} does not parse: ${first.text.replace(/\.$/, '')}${more}. Its reads cannot be followed until it does.`)];
  }

  /**
   * A module's own diagnostics, besides those of its operations: its analysis's, and the checks
   * of its text the compiler makes itself. What they read of other files is recorded for the
   * module's output frame.
   */
  private ownDiagnostics(analysis: ModuleAnalysis, parsed: ReadonlyMap<string, readonly Sync.Diagnostic[]> | undefined, stripDocuments: boolean | 'production'): Diagnostic[] {
    // Once per snapshot: a whole check gives `parsed`, a module's own check asks for the same parse errors itself.
    return [...this.ownInSnapshot.get(`${analysis.file}\0${stripDocuments}`, () => within(this.outputFrame(analysis.file), () => {
      // `analysis.diagnostics` is what the analysis computed: owed as its frame owes it.
      entered(analysis.file);
      // The spread links the component, which need not be the module that gave it a comparator.
      // Record the dependency even when the comparator is safe now. Its next edit can change that.
      const imported: Diagnostic[] = [];
      for (const [file, sites] of analysis.importedMemos) {
        const owner = this.analyze(file);
        if (!owner) continue;
        entered(owner.file);
        for (const site of sites) {
          const problem = owner.memoProblems.get(site);
          if (problem) imported.push(problem);
        }
      }
      // Only include reads inside a function this module gives a getter to.
      // A broken sibling in the same file need not be part of this screen.
      const readers = analysis.getterReaders.map((reader) => ({ reader, caller: analysis }));
      const seen = new Set<string>();
      for (const { reader, caller } of readers) {
        const { file, start, end } = reader;
        const key = file + ':' + start;
        const owner = file === analysis.file ? analysis : this.analyze(file);
        if (!owner) continue;
        if (file !== analysis.file) entered(owner.file);
        imported.push(...owner.getterProblems(reader, caller));
        if (file === analysis.file || seen.has(key)) continue;
        seen.add(key);
        for (const problem of owner.diagnostics) {
          if (problem.start < start || problem.end > end) continue;
          if (problem.code === codes.callbackReturn || problem.code === codes.typedAny ||
              problem.code === codes.untraceable && problem.recipe === 'pass-as-parameter') imported.push(problem);
        }
        for (const next of owner.getterReaders) if (next.site >= start && next.site < end) readers.push({ caller: owner, reader: next });
      }
      return [
        ...this.parseDiagnostics(analysis, parsed), ...analysis.diagnostics, ...imported, ...this.fixtureDiagnostics(analysis), ...this.serverDiagnostics(analysis),
        ...this.casingDiagnostics(analysis), ...this.linkDiagnostics(analysis), ...this.graphcacheDiagnostics(analysis, stripDocuments),
      ];
    }))];
  }

  /** What a module no schema data can be in still says (see `schemaModules`): the checks of its text, without its analysis. */
  private textDiagnostics(analysis: ModuleAnalysis, parsed: ReadonlyMap<string, readonly Sync.Diagnostic[]>, stripDocuments: boolean | 'production'): Diagnostic[] {
    return within(this.outputFrame(analysis.file), () => [
      ...this.parseDiagnostics(analysis, parsed), ...this.serverDiagnostics(analysis), ...this.casingDiagnostics(analysis),
      ...this.linkDiagnostics(analysis), ...this.graphcacheDiagnostics(analysis, stripDocuments),
    ]);
  }

  private casingDiagnostics(analysis: ModuleAnalysis): Diagnostic[] {
    const source = this.sourceFileOf(analysis.file);
    if (!source) return [];
    const out: Diagnostic[] = [];
    const named: string[] = [];
    for (const node of source.imports) {
      const specifier = (node as Ast.StringLiteral).text;
      if (!specifier.startsWith('./') && !specifier.startsWith('../')) continue;
      const written = importedFile(dirname(analysis.file), specifier);
      if (!written) continue;
      let real: string;
      try {
        real = realpathSync.native(written);
        if (real === realpathSync(written)) continue;
      } catch {
        continue;
      }
      // Only the case differs (not a symlink): the spelling on disk, as the import would say it.
      if (real.toLowerCase() !== realpathSync(written).toLowerCase()) continue;
      named.push(written);
      const fixed = casedSpecifier(specifier, written, real);
      const end = node.end;
      out.push(analysis.diagnostic('error', codes.importCasing, end - specifier.length - 2, end,
        `The import "${specifier}" names ${relative(dirname(analysis.file), real)} in other case. Write "${fixed}": the module is otherwise known by two names, and its fragments are named after the one the checker met first.`));
    }
    // Kept when the import is fixed: the checker knows the file by that name still.
    if (named.length) this.miscased.set(analysis.file, [...new Set([...(this.miscased.get(analysis.file) ?? []), ...named])]);
    return out;
  }

  /**
   * TACTIQL1262: a module the program holds under more than one name, through a folder linked into the project twice (or
   * linked and included as well), at the start of each. TACTIQL1263: in a module of a linked folder, a relative import
   * the checker resolves from the link's path to another file than a bundler does from the real path, at the import.
   */
  private linkDiagnostics(analysis: ModuleAnalysis): Diagnostic[] {
    const links = this.onDiskLinks ??= new ProgramLinks(this.projectFiles());
    const file = analysis.file;
    const named = (path: string) => relative(this.config.root, path);
    const out: Diagnostic[] = [];
    const twins = links.twinsOf(file);
    if (twins.length) {
      const names = [file, ...twins].map(named).sort();
      out.push(analysis.diagnostic('error', codes.fileTwoNames, 0, 0,
        `The program holds ${named(links.onDisk(file))} under ${names.length} names, ${names.slice(0, -1).join(', ')} and ${names.at(-1)}, through folders linked to it: ` +
        'each is analyzed on its own, and a bundler, which takes the module by its real path, runs one of them. Link the folder into the project once.'));
    }
    const directory = dirname(file);
    const real = links.realDirectory(directory);
    if (real === directory) return out;
    for (const node of this.sourceFileOf(file)?.imports ?? []) {
      const specifier = (node as Ast.StringLiteral).text;
      if (!specifier.startsWith('./') && !specifier.startsWith('../')) continue;
      const checked = importedFile(directory, specifier);
      const bundled = checked && importedFile(real, specifier);
      if (!checked || !bundled || sameFile(checked, bundled)) continue;
      out.push(analysis.diagnostic('error', codes.importLeavesLink, node.end - specifier.length - 2, node.end,
        `The import "${specifier}" leaves a linked folder: the type checker, which knows this module as ${named(file)}, takes it as ${named(checked)}, and a bundler, ` +
        `which takes the module by its real path (${named(links.onDisk(file))}), as ${named(bundled)}. Import it by a path both resolve alike, such as an alias of the tsconfig's "paths".`));
    }
    return out;
  }

  /**
   * TACTIQL1265, for a module a bundler hands over that the program does not hold: an error at each name it imports from
   * TactiQL's runtime or the generated schema module that it must be compiled to use (see compiled-entries.ts), and
   * otherwise nothing to compile (it runs as written).
   */
  private outsideProgram(file: string, code: string): TransformResult | undefined {
    const output = this.config.output;
    const generated = [output, companionPath(output, 'cache'), companionPath(output, 'testing')];
    const stem = (path: string) => basename(path).replace(/\.[cm]?[jt]sx?$/, '');
    const fromTactiql = (specifier: string) => specifier.startsWith('.')
      ? generated.some((path) => { const found = importedFile(dirname(file), specifier); return found !== undefined && sameFile(found, path); })
      : specifier === '@tactiql/runtime' || specifier.startsWith('@tactiql/runtime/') ||
        // An alias of the generated module (`~/graphql`): not a package, which is a bare name or a scope's.
        (specifier.includes('/') && !/^@[\w-]/.test(specifier) && generated.some((path) => stem(specifier) === stem(path)));
    const imports = compiledEntryImports(code, fromTactiql, /\.[cm]?[jt]sx$/.test(file), this.backend);
    if (!imports.length) return undefined;
    const tsconfig = relative(this.config.root, this.config.tsconfig);
    const diagnostics = imports.map(({ name, entry, specifier, start, end }) => {
      const before = code.slice(0, start).split('\n');
      const use = name === 'mock' ? 'mock(), whose fixtures the compiler checks against what the components read' : `${entry}(), which runs only compiled`;
      return enrich({
        severity: 'error', code: codes.outsideProgram, file, start, end, line: before.length, column: before.at(-1)!.length + 1,
        message: `${relative(this.config.root, file)} imports ${name} from "${specifier}" for ${use}, and the program of ${tsconfig} does not hold it: ` +
          `the compiler cannot compile it or follow its reads. Add it to the "include" of ${tsconfig}. If it belongs to another tsconfig (a test's), ` +
          `set the tactiql config's "tsconfig" to one whose "include" holds both the app and this file.`,
      });
    });
    const depends: ModuleDependencies = { files: [], importersOf: [], anything: false, names: [], baseNames: [], dispatched: false };
    return { code: undefined, map: undefined, operations: [], dependencies: [], depends, namesInCode: [], diagnostics };
  }

  /**
   * The files a module's imports have named in other case since this compiler started
   * (TACTIQL1260), spelled as the imports spell them: the checker may know them by that name.
   */
  miscasedImports(file: string): readonly string[] {
    return this.miscased.get(this.analysisOf(file)?.file ?? file) ?? [];
  }

  private fixtureDiagnostics(analysis: ModuleAnalysis): Diagnostic[] {
    const out: Diagnostic[] = [];
    for (const site of analysis.fixtures) {
      if (site.mock) continue;
      const fragment = this.analyze(site.file)?.fragments.get(site.fragment);
      const read = fragment && this.aliasedRead(fragment.set, new Set([fragment.name]));
      if (!read) continue;
      out.push(analysis.diagnostic('error', codes.fixtureNeedsMock, site.start, site.end,
        `This object is passed to ${site.callee} as ${site.on} data, and ${read.where} reads "${read.field}" with arguments: compiled, it ` +
        `reads "${read.key}", which a plain object does not have. Wrap it in mock<${site.on}>(...) from @tactiql/runtime/testing, ` +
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
   * from their syntax: what `tactiql check` points at. No type is asked for, and no module is
   * analysed that a check of the project does not analyse (`schemaModules`): in a large app most
   * modules hold no schema data, and to analyse each one for this line took more memory than Node has.
   */
  topics(files?: readonly string[]): Topic[] {
    const region = files ? undefined : new Set(this.schemaModules());
    return topicsIn({
      kind: this.backend.ast.SyntaxKind,
      serverComponents: this.config.serverComponents,
      sourceFileOf: (file) => this.sourceFileOf(file),
      compiled: (file) => (!region || region.has(file) ? this.compiledTopics(file) : []),
    }, files ?? this.sourceFiles());
  }

  /**
   * The topics a module's compiled operations say: one that reads an object again by its key
   * (`startQuery(todo)`, again), one whose document has parts (later-parts), which its syntax
   * alone cannot tell (the object's type, a <Later> in another module).
   */
  private compiledTopics(file: string): Topic[] {
    const analysis = this.analyze(file);
    if (!analysis) return [];
    const found: Topic[] = [];
    if (analysis.keyedQueries().length) found.push('again');
    if (analysis.laterSites.length || analysis.operations.some((operation) => this.link(operation).parts?.length)) found.push('later-parts');
    return found;
  }

  /**
   * What `check` reports of one module before it links any operation: what its own analysis
   * finds, and its parse error. An editor's first answer while typing; `check([file])` also has
   * the problems of its operations and of those its reads are part of. Undefined when the file is
   * not a module of the project.
   */
  moduleDiagnostics(file: string): Diagnostic[] | undefined {
    const analysis = this.analyze(file);
    if (!analysis) return undefined;
    // In the frame `ownDiagnostics` reads in (the module's output frame): what these read of other files is the module's.
    return this.shown(unique(within(this.outputFrame(analysis.file), () => {
      // `analysis.diagnostics` is what the analysis computed: owed as its frame owes it.
      entered(analysis.file);
      return [...this.parseDiagnostics(analysis), ...analysis.diagnostics];
    })));
  }

  check(files?: readonly string[], options: CheckOptions = {}): CheckResult {
    // The same question of the same snapshot is a lookup: what it answered, by the files it was given (none: the whole
    // project), in arrays of its own for a caller that changes them. A check that throws keeps nothing: one that is
    // cancelled throws before it answers. `cancelled` does not change an answer, so it is not part of the key.
    return copyCheck(this.checksInSnapshot.get(files ? JSON.stringify(files) : '', () => this.cancellable(options.cancelled, () => this.checkFiles(files))));
  }

  /**
   * `check(files)` in steps: a step analyses one module of what it checks, finds its own diagnostics, or links one of
   * their operations, in the order the check does (the modules the operations are made of after the module, when `files` is given); the check
   * then finds them done. Before an operation is linked, the modules of the fragments it spreads are analysed, one a
   * step, and so are those the index of reads by type would analyse for a subscription's event or a shared mutation
   * result (`sharedFields`): its link analyses no module but those, in the end, it finds some other way.
   */
  *checkSteps(files?: readonly string[]): Steps<CheckResult> {
    const queue = files ? [...files] : [...this.schemaModules()];
    const visited = new Set<string>();
    const spread = new Set<string>();
    for (let index = 0; index < queue.length; index++) {
      yield;
      const analysis = this.analyze(queue[index]!);
      if (!analysis || visited.has(analysis.file)) continue;
      visited.add(analysis.file);
      // Its own diagnostics: a check of some modules asks for each one's parse errors (the whole project's are one request).
      if (files) {
        yield;
        this.ownDiagnostics(analysis, undefined, this.config.persisted?.stripDocuments ?? false);
      }
      for (const operation of analysis.operations) {
        yield* this.spreadModulesSteps(operation, spread);
        const shared = operation.operation === 'subscription' ? this.config.subscriptionResults === 'shared' : operation.operation === 'mutation' && this.config.mutationResults === 'shared';
        // A mutation's result that carries what every query reads links every query first: one a step.
        if (shared) yield* operation.operation === 'mutation' ? this.projectQueriesSteps() : this.sharedFieldsSteps();
        yield;
        const linked = during({ task: 'linking', operation: operation.name, file: operation.file }, () => this.link(operation));
        if (files) queue.push(...linked.dependencies);
      }
    }
    yield;
    return this.check(files);
  }

  /** The modules of the fragments a root spreads, and of those they spread, analysed one a step (`seen`: those done). */
  private *spreadModulesSteps(root: OperationIR | FragmentIR, seen: Set<string>): Steps<void> {
    const spreads: SpreadNode[] = [];
    walkSelectionSets(root.set, (set) => spreads.push(...set.spreads.values()));
    for (const each of spreads) {
      const key = `${each.file}\0${each.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      yield;
      const fragment = this.analyze(each.file)?.fragments.get(each.name);
      if (fragment) yield* this.spreadModulesSteps(fragment, seen);
    }
  }

  /** Whether the index of reads by type has modules to analyse before its next answer (see `sharedFieldsSteps`). */
  get sharedFieldsStale(): boolean {
    return this.queryFields.stale;
  }

  /** The modules the index of reads by type analyses when it is next asked (`sharedFields`), analysed one a step. */
  *sharedFieldsSteps(): Steps<void> {
    for (const file of this.queryFields.pending(() => this.schemaModules())) {
      yield;
      this.analyze(file);
    }
  }

  /** Runs `run` with `cancelled` asked (see `CheckOptions`), as well as what an enclosing call asks. */
  private cancellable<T>(cancelled: (() => boolean) | undefined, run: () => T): T {
    if (!cancelled) return run();
    const outer = this.cancelled;
    this.cancelled = outer ? () => outer() || cancelled() : cancelled;
    try {
      return run();
    } finally {
      this.cancelled = outer;
    }
  }

  /**
   * Stops a check that is cancelled (`CheckOptions`). Inside an analysis or a link what is under way is
   * half done: everything derived from the checker is dropped first, as after an analysis that failed.
   */
  private checkpoint(): void {
    if (!this.cancelled?.()) return;
    if (this.analyzing > 0 || this.linkDepth > 0) this.bind();
    throw new CheckCancelled();
  }

  /**
   * The modules schema data can be in (see `CallerIndex.schemaRegion`), in the order of `sourceFiles`; every module where
   * imports do not tell. The rest is never analysed for a check of the project. One of them can still get data by a
   * way no import shows (it adds itself to a list the region runs): the read or the refusal is then the region's, at
   * the place the data leaves it, so the module itself has nothing to say.
   */
  schemaModules(): readonly string[] {
    return this.perSnapshot('schemaModules', () => {
      const region = this.callerIndex().schemaRegion(this.config.output);
      return region ? this.sourceFiles().filter((file) => region.has(file)) : this.sourceFiles();
    });
  }

  /**
   * The modules a read of the project's operations can be in: those schema data can be in and, once a check of the
   * project is made, those its analyses looked into (a function the project hands to a list by a way no import shows
   * reads what the list is run with), and those that can read a member of a type of the project's own the data was
   * handed to: they name the member, and import the module declaring it. Before a check, every module.
   */
  readingModules(): readonly string[] {
    if (!this.checkedWhole()) return this.sourceFiles();
    return this.perSnapshot('readingModules', () => {
      const region = this.schemaModules();
      const sources = this.sourceFiles();
      if (region.length === sources.length) return sources;
      const reached = new Set(region);
      for (const file of reached) {
        for (const uses of [this.analysisUses, this.linkUses, this.outputUses]) for (const other of uses.get(file)?.analyses ?? []) reached.add(other);
      }
      const paths = new Map(sources.map((file) => [this.sourceFileOf(file)?.path as string | undefined, file]));
      // By member name: the modules declaring it, or any module, for a member declared outside the project's.
      const members = new Map<string, Set<string> | 'any'>();
      for (const file of region) {
        for (const { field, declarations } of this.analyses.get(file)?.structural ?? []) {
          for (const declaration of declarations) {
            const known = members.get(field);
            const declares = paths.get(declaration.slice(0, declaration.lastIndexOf(':')));
            if (known === 'any') continue;
            if (!declares) members.set(field, 'any');
            else if (known) known.add(declares);
            else members.set(field, new Set([declares]));
          }
        }
      }
      const importers = new Map<string, ReadonlySet<string>>();
      for (const [field, declaring] of members) {
        const files = declaring === 'any' ? undefined : [...declaring].sort();
        const key = files?.join('\n') ?? '';
        let known = importers.get(key);
        if (files && !known) importers.set(key, (known = new Set(this.importersOf(files))));
        for (const file of this.callerIndex().filesContaining(field)) if (!known || known.has(file)) reached.add(file);
      }
      return sources.filter((file) => reached.has(file));
    });
  }

  private checkFiles(files: readonly string[] | undefined): CheckResult {
    if (files) return this.checkModules(files);
    const result = this.checkModules(this.sourceFiles(), new Set(this.schemaModules()));
    // Kept for the snapshot: which operations include a fragment is then a filter of these (`operationsIncluding`).
    this.snapshotData.set(WHOLE_CHECK, result);
    return result;
  }

  /** Checks the modules given, and what their operations depend on; with `whole`, the project's, analysing those of `whole`. */
  private checkModules(files: readonly string[], whole?: ReadonlySet<string>): CheckResult {
    const diagnostics: Diagnostic[] = [];
    const operations: LinkedOperation[] = [];
    const stubs: LinkedOperation[] = [];
    // Every fragment and operation by name, to report two of one name after the loop (see `duplicateNames`).
    const named = new Map<string, { root: OperationIR | FragmentIR; analysis: ModuleAnalysis }[]>();
    const name = (key: string, root: OperationIR | FragmentIR, analysis: ModuleAnalysis) => {
      const group = named.get(key);
      if (group) group.push({ root, analysis });
      else named.set(key, [{ root, analysis }]);
    };
    const elsewhere = (root: OperationIR | FragmentIR) =>
      ({ related: [this.locate(root.file, root.start, root.end, `the other "${root.name}"`)] });

    const queue = [...files];
    // The whole project's parse errors in one request, by file (a module's own, when only some are checked).
    let parsed: Map<string, Sync.Diagnostic[]> | undefined;
    if (whole) {
      parsed = new Map();
      for (const each of this.program.getSyntacticDiagnostics(queue)) {
        const list = parsed.get(each.fileName ?? '');
        if (list) list.push(each);
        else parsed.set(each.fileName ?? '', [each]);
      }
    }
    const visited = new Set<string>();
    for (let index = 0; index < queue.length; index++) {
      this.checkpoint();
      if (whole && !whole.has(queue[index]!)) {
        const module = this.analysisOf(queue[index]!);
        if (module) diagnostics.push(...this.textDiagnostics(module, parsed!, this.config.persisted?.stripDocuments ?? false));
        continue;
      }
      const analysis = this.analyze(queue[index]!);
      if (!analysis || visited.has(analysis.file)) continue;
      visited.add(analysis.file);
      diagnostics.push(...this.ownDiagnostics(analysis, parsed, this.config.persisted?.stripDocuments ?? false));
      for (const fragment of analysis.fragments.values()) {
        // `Foo.test.tsx` and `Foo.tsx` make the same names: the test's reads are never in the app's
        // documents (see `appLinker`), and a test's own query that uses both is reported where it is linked.
        name(`fragment:${this.testOnly(fragment.file) ? 'test' : 'app'}:${fragment.name}`, fragment, analysis);
      }
      for (const operation of analysis.operations) {
        name(`operation:${operation.name}`, operation, analysis);
        this.checkpoint();
        const linked = during({ task: 'linking', operation: operation.name, file: operation.file }, () => this.link(operation));
        diagnostics.push(...linked.diagnostics);
        // A feed read again by each parent's path is never sent: its routes' pages operations are (`unsent`).
        if (linked.derived) stubs.push(linked);
        else operations.push(linked);
        // A route's pages operation, by its own name (\`tactiql print\`), once however many parents share it.
        for (const route of linked.routes ?? []) if (!operations.includes(route.pages)) operations.push(route.pages);
        if (!whole) queue.push(...linked.dependencies);
      }
    }

    diagnostics.push(...this.duplicateNames(named, elsewhere));
    diagnostics.push(...this.duplicateDefinitions(operations));
    // Reads that land in no operation of the project, of a function handed on as a value (see orphan-reads.ts). In a
    // frame of its own: what it reads of the modules' text is the whole check's, which is not kept past their texts.
    if (whole) {
      const checked = [...visited].flatMap((file) => this.analyses.get(file) ?? []);
      diagnostics.push(...within(ownFrame(), () => orphanReads(this, checked, [...operations, ...stubs], diagnostics)));
    }
    const graphcache = this.graphcacheDiagnostic();
    if (graphcache) diagnostics.push(enrich(graphcache));

    const fed = !whole ? this.operationsFedBy(files).filter((operation) => !operations.includes(operation)) : [];
    for (const operation of fed) diagnostics.push(...operation.diagnostics);

    const unsent = stubs.map((stub): UnsentOperation => ({
      name: stub.name, kind: 'query', file: stub.file, variables: stub.variables, feed: stub.feed!,
      sentBy: [...new Set(operations.flatMap((operation) => (operation.routes ?? []).filter((route) => route.feed === stub.name).map((route) => route.pages.name)))].sort(),
    }));
    return { diagnostics: this.shown(unique(diagnostics)), operations, fed, manifest: manifestOf(operations), unsent };
  }

  /** @internal The whole check made of this snapshot, if one was: every operation of the project, linked. */
  checkedWhole(): CheckResult | undefined {
    return this.snapshotData.get(WHOLE_CHECK) as CheckResult | undefined;
  }

  /** The operation each linked query was linked from, for its notes. */
  private noted = new WeakMap<LinkedOperation, OperationIR>();
  private notesOf = new WeakMap<LinkedOperation, Diagnostic[]>();

  /**
   * The notes of operations (TACTIQL1342: what a guard the query cannot keep covers is fetched
   * whatever it says), as the project shows them. Not in `transform` or `check`'s diagnostics:
   * the code is right as it is, and they cost a walk of every spread, so they are made only for
   * who asks (`tactiql check`, a dev server's save).
   */
  notes(operations: readonly LinkedOperation[]): Diagnostic[] {
    const out: Diagnostic[] = [];
    for (const operation of operations) {
      const ir = this.noted.get(operation);
      if (!ir) continue;
      let notes = this.notesOf.get(operation);
      if (!notes) this.checkpoint();
      if (!notes) this.notesOf.set(operation, notes = [...guardNotes(this, ir, operation), ...keyedNotes(this, ir, operation)]);
      out.push(...notes);
    }
    return this.shown(unique(out));
  }

  /**
   * The notes of what `check(files)` checked: those of its operations, and those of the operations elsewhere
   * that these modules' reads are part of (`fed`) where they land in these modules. A definition's
   * (`defineQuery`) list rendered here as rows that each read their object again is TACTIQL1349 here,
   * where the definition's own module may not be checked.
   */
  checkedNotes(checked: CheckResult, files?: readonly string[], options: CheckOptions = {}): Diagnostic[] {
    return this.cancellable(options.cancelled, () => this.notesOfChecked(checked, files));
  }

  private notesOfChecked(checked: CheckResult, files: readonly string[] | undefined): Diagnostic[] {
    const own = this.notes(checked.operations);
    if (!files) return own;
    const named = new Set(files.map((file) => this.analyze(file)?.file ?? file));
    const fed = this.notes(checked.fed).filter((note) => named.has(note.file) &&
      !own.some((other) => other.code === note.code && other.file === note.file && other.start === note.start));
    return [...own, ...fed];
  }

  /**
   * The diagnostics the project shows: without the notes and warnings its config turns off
   * (`diagnostics: { TACTIQL1342: 'off' }`), and those under a `tactiql-ignore <code>` comment on
   * the line before (or at the end of their line); those it makes errors (`{ TACTIQL1372: 'error' }`)
   * as errors. Errors are always shown. The one place a severity is decided: the editor, a dev
   * server, the plugins and `tactiql check` all report what this returns.
   */
  shown(diagnostics: readonly Diagnostic[]): Diagnostic[] {
    const off = this.config.off ?? new Set<string>();
    const raised = this.config.raised;
    const kept = diagnostics.filter((diagnostic) => {
      if (diagnostic.severity === 'error') return true;
      if (off.has(diagnostic.code)) return false;
      const text = this.analysisOf(diagnostic.file)?.sourceText;
      if (!text || !text.includes('tactiql-ignore')) return true;
      const lines = text.split('\n');
      const ignores = (line: string | undefined) => !!line && new RegExp(`tactiql-ignore\\b[^\\n]*\\b${diagnostic.code}\\b`).test(line);
      return !ignores(lines[diagnostic.line - 2]) && !ignores(lines[diagnostic.line - 1]);
    });
    if (!raised?.size) return kept;
    return kept.map((diagnostic) => (diagnostic.severity !== 'error' && raised.has(diagnostic.code) ? { ...diagnostic, severity: 'error' as const } : diagnostic));
  }

  /**
   * Definitions whose own bodies select the same root fields with the same arguments,
   * computed from their argument the same way, under the same conditions (before what
   * their readers add): the same query written twice. Each would be its own request and
   * cache entry, and fetch what the readers of the other read. Anything that differs
   * (a variable's expression, an `@include`) is a different query, and is not reported.
   */
  /**
   * Two fragments or operations of one name (TACTIQL2001): the first by file and position stands,
   * and each other one is reported, whichever order the modules were checked in.
   */
  private duplicateNames(named: ReadonlyMap<string, readonly { root: OperationIR | FragmentIR; analysis: ModuleAnalysis }[]>,
    elsewhere: (root: OperationIR | FragmentIR) => Pick<Diagnostic, 'related'>): Diagnostic[] {
    const out: Diagnostic[] = [];
    for (const [key, group] of named) {
      const [first, ...others] = [...group].sort((a, b) => (a.root.file < b.root.file ? -1 : a.root.file > b.root.file ? 1 : a.root.start - b.root.start));
      const kind = key.startsWith('fragment:') ? 'Fragment' : 'Operation';
      for (const { root, analysis } of others) {
        // A fragment made twice by one module is one fragment (its places); of operations, each counts.
        if (kind === 'Fragment' && root.file === first!.root.file) continue;
        out.push(Object.assign(analysis.diagnostic('error', codes.duplicateName, root.start, root.end,
          `${kind} "${root.name}" is also produced by ${relative(this.config.root, first!.root.file)}. Rename one of the functions or modules.`, { recipe: 'rename' }), elsewhere(first!.root)));
      }
    }
    return out;
  }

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
    // In the order of the source, by file and then position: the first of two is kept, whichever
    // order the program lists its files in (which an edit can change).
    const definitions = operations.flatMap((linked) => {
      const operation = this.analyze(linked.file)?.operations.find((candidate) => candidate.name === linked.name);
      return operation?.definition && operation.set.fields.size ? [{ linked, operation }] : [];
    }).sort((a, b) => (a.operation.file < b.operation.file ? -1 : a.operation.file > b.operation.file ? 1 : a.operation.start - b.operation.start));
    for (const { linked, operation } of definitions) {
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
      // Two definitions of one name in different modules are told apart by their module: by its file name, or by its path
      // from the project's root where the file names are the same too (features/inbox/queries.ts, features/archive/queries.ts).
      const same = operation.definition === other.definition;
      const apart = basename(operation.file) !== basename(other.file);
      const moduleOf = (file: string) => (apart ? basename(file) : relative(this.config.root, file).split(sep).join('/'));
      const self = `"${operation.definition}"${same ? ` of ${moduleOf(operation.file)}` : ''}`;
      const kept = `"${other.definition}"${same ? ` of ${moduleOf(other.file)}` : ''}`;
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
          if (!linked.derived && linked.fragments.some((fragment) => canonical.has(fragment.file))) out.add(linked);
        }
      }
    }
    return [...out];
  }
}

/** A check's result in arrays (and a manifest) of its own: the operations and diagnostics are shared. */
/** What a mutation linked under urql's document cache carried for other queries (see `Compiler.linkCarrying`). */
interface Carried {
  readonly first: LinkResult;
  readonly entities: LinkedOperation['entities'];
  readonly fields: ReadonlyMap<string, readonly string[]>;
}

/** Whether two answers of `carriedBy` are the same: the same fields, sorted, for the same types. */
function sameCarried(now: ReadonlyMap<string, readonly string[]>, before: ReadonlyMap<string, readonly string[]>): boolean {
  if (now.size !== before.size) return false;
  for (const [type, names] of before) {
    const fields = now.get(type);
    if (!fields || fields.length !== names.length || fields.some((name, i) => name !== names[i])) return false;
  }
  return true;
}

function copyCheck(result: CheckResult): CheckResult {
  return { diagnostics: [...result.diagnostics], operations: [...result.operations], fed: [...result.fed], manifest: { ...result.manifest }, unsent: [...result.unsent] };
}

/**
 * The file a tsconfig's `extends` names, as TypeScript finds it: a path (`.json` may be left
 * out), or a package's file or its `tsconfig.json`, looked up from the tsconfig's directory.
 * Undefined when there is none (yet): the tsconfig itself is a dependency, and so is
 * `node_modules` through it.
 */
function resolveTsconfig(from: string, base: string): string | undefined {
  if (base.startsWith('.') || base.startsWith('/') || /^[A-Za-z]:[\\/]/.test(base)) {
    const path = resolve(dirname(from), base);
    return [path, `${path}.json`].find((candidate) => existsSync(candidate) && !isDirectory(candidate));
  }
  const require = createRequire(from);
  for (const candidate of [base, `${base}.json`, `${base}/tsconfig.json`]) {
    try {
      return require.resolve(candidate);
    } catch {}
  }
  return undefined;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

const IMPORTED = ['', '.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'];

/** The file a relative import names, spelled as the import spells it (TypeScript's `./a.js` for `a.ts` included). */
function importedFile(directory: string, specifier: string): string | undefined {
  const base = resolve(directory, specifier);
  const stem = base.replace(/\.[cm]?jsx?$/, '');
  const candidates = [...IMPORTED.map((extension) => base + extension), ...IMPORTED.slice(1).map((extension) => stem + extension), ...IMPORTED.slice(1).map((extension) => join(base, `index${extension}`))];
  return candidates.find((candidate) => existsSync(candidate) && !isDirectory(candidate));
}

/** An import's specifier with the case of the file it names on disk. */
function casedSpecifier(specifier: string, written: string, real: string): string {
  const segments = specifier.split('/');
  const writtenParts = written.split(sep);
  const realParts = real.split(sep);
  // The specifier's segments are the path's last ones, but for an extension or index left out.
  let index = realParts.length - 1;
  if (writtenParts[index]?.toLowerCase().startsWith('index.') && !segments[segments.length - 1]!.toLowerCase().startsWith('index')) index--;
  for (let segment = segments.length - 1; segment >= 0 && index >= 0; segment--, index--) {
    const part = segments[segment]!;
    if (part === '.' || part === '..') break;
    const on = realParts[index]!;
    segments[segment] = on.toLowerCase().startsWith(part.toLowerCase()) ? on.slice(0, part.length) : part;
  }
  return segments.join('/');
}

/**
 * TACTIQL1345: a `<Later>` whose every site the first part already has. Says why: the reads outside
 * `<Later>` of its fields (and where), or, when it selects nothing else, the key fields the compiler adds.
 */
function laterDefersNothing(operation: string, fragment: string, part: EmptyPart): string {
  const keys = part.fields.filter((field) => field.key && field.asked === undefined).map((field) => field.name);
  const by = new Map<string, string[]>();
  const asked = new Map<string, string[]>();
  for (const field of part.fields) {
    if (field.asked !== undefined) {
      asked.set(field.asked, [...(asked.get(field.asked) ?? []), field.name]);
      continue;
    }
    if (field.key) continue;
    const where = field.by === undefined ? `in ${operation} itself` : `by ${field.by}`;
    by.set(where, [...(by.get(where) ?? []), field.name]);
  }
  const list = (names: readonly string[]) => names.join(', ');
  const reasons = [
    ...[...by].map(([where, names]) => `${list(names)} ${names.length > 1 ? 'are' : 'is'} also read outside <Later>, ${where}`),
    // What startQuery(object) asks by: what its component needs to start its own request.
    ...[...asked].map(([call, names]) => `${list(names)} ${names.length > 1 ? 'are the keys' : 'is the key'} ${call} asks by: it starts its own request with ${names.length > 1 ? 'them' : 'it'}`),
    // A key the compiler adds itself is no read outside, and said only when nothing else is there.
    ...(keys.length && !by.size ? [`${list(keys)} ${keys.length > 1 ? 'are key fields' : 'is a key field'}, which the compiler selects with every object`] : []),
  ];
  const why = reasons.length ? reasons.join('; ') : 'it selects only __typename, which the compiler selects with every object';
  return `<Later> defers nothing in ${operation}: everything ${fragment} selects comes with the first part (${why}). ` +
    'Read the slow fields only inside <Later>, or render the component without <Later>.';
}

/** The map of a module given with a byte order mark (see `compileModule`): into that text, its first line one column on. */
function markedMap(output: MagicString, file: string, given: string): SourceMap {
  const decoded = output.generateDecodedMap({ hires: true, source: file, includeContent: true });
  const mappings = decoded.mappings.map((line) => line.map((segment) => (segment.length >= 4 && segment[2] === 0 ? [segment[0], segment[1]!, 0, segment[3]! + 1, ...segment.slice(4)] : segment)));
  return new SourceMapOf({ ...decoded, mappings: mappings as typeof decoded.mappings, sourcesContent: [given] });
}
