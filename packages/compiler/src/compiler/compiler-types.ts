/**
 * What a compiler hands its callers and keeps between edits: the results of a check, a transform and a link, their
 * options, and the functions on them that need no compiler.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { getNamedType, getNullableType, isCompositeType, isListType, isObjectType, Kind, parse, print, TypeInfo, visit, visitWithTypeInfo, type GraphQLSchema, type SelectionNode } from 'graphql';
import MagicString, { SourceMap as SourceMapOf, type SourceMap } from 'magic-string';
import type { Fields } from '../link/shared-fields.ts';
import { type Consumer } from '../analysis/analysis-results.ts';
import { CORE_RUNTIME, generateSchemaModule, SIGNALS_RUNTIME } from '../schema/codegen.ts';
import { companionPath, generateGraphcacheModule, generateTestingModule } from '../schema/companions.ts';
import { codegenWork, generatedInputs, generatedUpToDate, recordGenerated } from '../schema/generated-record.ts';
import { type ResolvedConfig } from '../project/config.ts';
import { type EmptyPart, type OperationPart, type PartRetryWay } from '../link/later.ts';
import { codes, type Diagnostic } from '../diagnostics/diagnostics.ts';
import { operationDirectivesOf, type DirectiveVariable } from '../schema/directives.ts';
import type { RefetchOption } from '../analysis/mutation-options.ts';
import { keysProblems } from '../analysis/optimistic.ts';
import { type QueryPlaces } from '../link/query-places.ts';
import type { InsertTarget } from '../link/list-asks.ts';
import type { LazyLoad } from '../link/lazy-code.ts';
import { type SkipInfo } from '../link/skip.ts';
import { type FieldNode, type OperationIR, type OperationType, type RootIR, type SelectionSet, type VariableDef } from '../ir.ts';
import { type LinkResult } from '../link/link.ts';
import { SchemaModel } from '../schema/schema.ts';
import { type ServerOrigin } from '../project/server.ts';
import '../analysis/analysis-frames.ts';
import { ownFrame, within, type ReadFrame } from '../checker/text-reads.ts';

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
export function listFieldsOf(document: string, schema: GraphQLSchema): string | undefined {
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
   * The response keys `sent` gives fields whose key in `document` would have two shapes (types of a union that
   * return one field differently), by the key the code reads each by: the runtime puts those back in every result.
   */
  names?: Readonly<Record<string, string>> | undefined;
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
  /** A query: the code of lazy components it renders for certain, imported as it is sent (see link/lazy-code.ts). */
  loads?: readonly LazyLoad[] | undefined;
  /** The parts of its response (`@defer` of a fragment spread inside `<Later>`), in document order (see later.ts). */
  parts?: readonly OperationPart[] | undefined;
  /** A query with parts: how a `<Later>`'s retry asks each, by label (see later.ts `partRetry`). */
  retries?: readonly PartRetryWay[] | undefined;
  /**
   * A mutation or subscription: the objects with key fields its result can hold, by
   * typename: their key fields, and the fields it writes on the same objects on screen.
   */
  entities?: Readonly<Record<string, { keys: readonly string[]; fields: readonly string[]; objects?: readonly string[] }>> | undefined;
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
  /** Whether it was compiled from its text alone (see `TransformOptions.text`). */
  fromText?: true;
  /**
   * Where `TransformOptions.text` is given: whether the module hands on a function that returns data (`handsOnGetter`), or
   * would if any module had an error. Another module may then keep it and say something of what it returns.
   */
  handsGetter?: 'always' | 'with errors';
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

/** What a module's output was made from besides its own text (see `Compiler.outputReads`). */
export interface OutputReads {
  /** The snapshot it was made in (`Compiler.generation`). */
  readonly generation: number;
  /** The files whose text it was made from. */
  readonly files: ReadonlySet<string>;
  /** The names its searches of the project's files looked for (`NAMED`); undefined when one was for no name. */
  readonly named: ReadonlySet<string> | undefined;
}

/** What a frame read, for `EditEffect`; `question`: one of a module's questions (`AnalysisHost.frameOfQuestion`), which falls unsaid. */
export interface RecordedFrame extends TextReads {
  readonly file: string;
  readonly question?: true;
}

/** What `update` notes before the program changes, for `EditEffect`. */
export interface PendingEdit {
  readonly changed: readonly string[];
  /** The program's files before the change: a file that joins or leaves it makes every frame fall. */
  readonly program: ReadonlySet<string>;
  readonly frames: ReadonlyMap<string, RecordedFrame>;
  readonly everything?: string;
  /** Each changed file's importers at any depth, itself included, in the program before. */
  readonly importers: ReadonlyMap<string, readonly string[]>;
  readonly digests: ReadonlyMap<string, string>;
  /**
   * What each module read by type in the snapshot before (`SharedFields.readings`), to compare when `lastEdit` is asked.
   * Kept only when a frame entered an answer of the index of reads (`fieldsOn`, `readersOf`).
   */
  readonly readings?: ReadonlyMap<string, Fields>;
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
export function onlyTrivia(text: string, from: number): boolean {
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
export const declaresItsText = (file: string) => /\.d\.[cm]?ts$/.test(file) || !/\.[cm]?[jt]sx?$/.test(file);

export interface Uses {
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

export function newUses(): Uses {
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
export const WHOLE_CHECK = 'wholeCheck';

/** The key of the modules that check left out, which had nothing to say but what their text says. */
export const LEFT_OUT = 'leftOut';

/**
 * An `entered` id for what queries and fragments read on a type, across the project (`sharedFields`, `readsOn`,
 * `argumentsRead`): a frame that entered it falls when an edit changes what a module reads on that type.
 */
export const FIELDS_ON = 'fields:';

export const fieldsOn = (type: string) => `${FIELDS_ON}${type}`;
/** The same for which modules select a field of a name, on any type (`ProjectQueries.readsOf`). */
export const READERS_OF = 'readers:';

export const readersOf = (field: string) => `${READERS_OF}${field}`;

/**
 * What the index of reads by type (`SharedFields`) asks to answer for a type: the analysis of every module, in a frame
 * of its own, so the frame that asked owes `fieldsOn(type)` for them and not each module's analysis.
 */
export const indexReads = <T>(run: () => T): T => within(ownFrame(), run);

/**
 * An `entered` id for what a mutation's result carries for the project's queries under urql's document cache
 * (`carriedBy`): a frame that entered it falls when that answer changes (`Compiler.carriedInSnapshot`).
 */
export const CARRIED = 'carried';

/** The frame of an analysis (`id` its module) or a link (`link:` and its module), recording into its uses. */
export function frameOf(uses: Uses, id: string, file: string): ReadFrame {
  return (uses.frame ??= { id, file, analysis: id === file, texts: uses.texts, entered: uses.entered });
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
   * Builds that are not for production, where the runtime's guard throws for a read of what the response does not have:
   * tell it what is no field of the operation (what a custom scalar holds, the app's own members on the data).
   * `verify` includes it.
   */
  guard?: boolean;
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
  /**
   * A build that compiles each module once: where a check of the whole project was made of this snapshot, a module it
   * left out (see `schemaModules`) is compiled from its text, as the check read it. Not where a later change is compared
   * with what the module depended on, nor with `verify` or `guard`: its analysis tells those what they check.
   */
  once?: boolean;
  /**
   * A dev server that sends a module again when it has more to say (see `TextModules` in build/text-modules.ts): a module
   * no type of the schema can be in (see `schemaModules`) is compiled from its text, unless it hands an object on where the
   * compiler cannot follow it. The result says so (`fromText`). False compiles it whole, in such a server all the same.
   */
  text?: boolean | undefined;
}

/** What modules hand their data to (`Compiler.handedMembers`, `Compiler.handedBy`), to find the reads of it elsewhere. */
export interface HandedMembers {
  /** The modules handing it on. */
  readonly modules: readonly string[];
  /** The names of the members it is handed to. */
  readonly names: ReadonlySet<string>;
  /** The modules nothing of the schema landed in: all that can be read there is one of those members. */
  readonly left: ReadonlySet<string>;
}

/** Strings in the order of their UTF-16 code units, whatever the locale. */
export const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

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
export function selectedPaths(document: string): Set<string> {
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
export const ARRAY_METHODS = new Set([
  'map', 'flatMap', 'filter', 'find', 'findLast', 'findIndex', 'findLastIndex', 'some', 'every', 'forEach',
  'reduce', 'reduceRight', 'sort', 'toSorted',
]);

/** A problem at a spread site shows up for every operation that includes it: report it once. */
/** Spreads print in the order they are added: keep it independent of the search order. */
export function sortConsumers(found: ReadonlyMap<string, Consumer & { start: number }>): Consumer[] {
  return [...found.values()]
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.start - b.start))
    .map(({ file, base, start }) => ({ file, base, start }));
}

export function unique(diagnostics: readonly Diagnostic[]): Diagnostic[] {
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
  return {
    module: { path: config.output, options: { runtime: config.runtime, scalars: config.scalars, keyFields: config.keyFields, keys: config.keys, signals: config.signals, ...(Object.keys(config.operationDirectives).length ? { operationDirectives: config.operationDirectives } : {}) } },
    cache: config.graphcache
      ? { path: companionPath(config.output, 'cache'), options: { keyFields: config.keyFields, keys: config.keys, schema: config.graphcache === 'schema' } }
      : undefined,
    // A type-only import, with the extension every module resolution of TypeScript maps back (`nodenext` needs one).
    testing: coreRuntimeOf(config.runtime)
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

/** What compiled development code calls the runtime's `guardSnapshot` (see `ServerGraph.snapshotEdits`). */
export const SNAPSHOT_BINDING = '$tactiqlSnapshot';

/**
 * The framework-free core of a runtime of the `@tactiql/runtime` family (`/react`,
 * `/preact`): what `connect` is imported from in compiled code. Undefined for a runtime
 * of another package, whose exports the compiler cannot vouch for.
 */
export function coreRuntimeOf(runtime: string): string | undefined {
  return runtime === CORE_RUNTIME || runtime.startsWith(`${CORE_RUNTIME}/`) ? CORE_RUNTIME : undefined;
}

/** Where compiled code takes `connect` from: the signals entry with `signals: true` (its `connect` has `live`), else the core. */
export function connectRuntimeOf(config: ResolvedConfig): string | undefined {
  return config.signals ? SIGNALS_RUNTIME : coreRuntimeOf(config.runtime);
}

/** A field a query or fragment of the project selects: the set it is in, its root, and the response keys from the root to it. */
export interface ListRead {
  readonly owner: SelectionSet;
  readonly field: FieldNode;
  readonly root: RootIR;
  readonly path: readonly string[];
}

/** What query data selects, per type it can be: its fields by response key, and what each selects below. */
export interface DataView {
  /** `when`: the field is selected only under a condition, which says which. */
  fields(type: string): ReadonlyMap<string, { readonly name: string; readonly nested: DataView; readonly when?: string | undefined }>;
}

/** Selections of a list's items, with the root they are in and the path to them, for naming who reads a field. */
export interface Source {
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
export interface ConnectionReads {
  readonly counted: { readonly what: string; readonly reader: Source }[];
  readonly edge: { readonly what: string; readonly reader: Source }[];
  /** The list's edge type, where it is a connection with edges. */
  edgeType?: string | undefined;
}

/** The objects of a result, with those the options of the call name (`remove`, `insert`, typed patches) added. */
export function mergeEntities(
  result: LinkedOperation['entities'],
  options: OperationIR['entities'],
): LinkedOperation['entities'] {
  if (!options) return result;
  const out: Record<string, { keys: readonly string[]; fields: readonly string[]; objects?: readonly string[] }> = { ...result };
  for (const [name, entry] of Object.entries(options)) out[name] ??= entry;
  return Object.fromEntries(Object.keys(out).sort().map((name) => [name, out[name]!]));
}

/** Whether what starts the server running code is a React component (a page, a layout, a route of another framework). */
export function isComponentOrigin(origin: ServerOrigin): boolean {
  if (origin.kind === 'module') return true;
  if (origin.kind === 'route handler' || origin.kind === 'server action' || origin.kind === 'proxy' || origin.kind === 'instrumentation' || origin.kind === 'metadata') return false;
  return origin.name === 'default' || origin.name === 'top-level code';
}

/** What starts the server running code, as the place to fetch data in instead of a hook. */
export function originNoun(origin: ServerOrigin): string {
  switch (origin.kind) {
    case 'route handler': return 'a route handler';
    case 'server action': return 'a server action';
    case 'proxy': return 'the proxy';
    case 'instrumentation': return 'instrumentation';
    default: return `a function ${origin.kind === 'entry' || origin.kind === 'unimported' ? 'the framework' : 'Next.js'} calls on the server`;
  }
}

/** The package whose forms the form rule follows (`formMade`). */
export const FORM_PACKAGE = 'react-hook-form';

/** A check's result in arrays (and a manifest) of its own: the operations and diagnostics are shared. */
/** What a mutation linked under urql's document cache carried for other queries (see `Compiler.linkCarrying`). */
export interface Carried {
  readonly first: LinkResult;
  readonly entities: LinkedOperation['entities'];
  readonly fields: ReadonlyMap<string, readonly string[]>;
}

/** Whether two answers of `carriedBy` are the same: the same fields, sorted, for the same types. */
export function sameCarried(now: ReadonlyMap<string, readonly string[]>, before: ReadonlyMap<string, readonly string[]>): boolean {
  if (now.size !== before.size) return false;
  for (const [type, names] of before) {
    const fields = now.get(type);
    if (!fields || fields.length !== names.length || fields.some((name, i) => name !== names[i])) return false;
  }
  return true;
}

export function copyCheck(result: CheckResult): CheckResult {
  return { diagnostics: [...result.diagnostics], operations: [...result.operations], fed: [...result.fed], manifest: { ...result.manifest }, unsent: [...result.unsent] };
}

/**
 * The file a tsconfig's `extends` names, as TypeScript finds it: a path (`.json` may be left
 * out), or a package's file or its `tsconfig.json`, looked up from the tsconfig's directory.
 * Undefined when there is none (yet): the tsconfig itself is a dependency, and so is
 * `node_modules` through it.
 */
export function resolveTsconfig(from: string, base: string): string | undefined {
  if (base.startsWith('.') || base.startsWith('/') || /^[A-Za-z]:[\\/]/.test(base)) {
    const path = resolve(dirname(from), base);
    return [path, `${path}.json`].find((candidate) => existsSync(candidate) && !isDirectory(candidate));
  }
  const require = createRequire(from);
  for (const candidate of [base, `${base}.json`, `${base}/tsconfig.json`]) {
    try {
      return require.resolve(candidate);
    } catch {
      // Not under this name: the next one.
    }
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
export function importedFile(directory: string, specifier: string): string | undefined {
  const base = resolve(directory, specifier);
  const stem = base.replace(/\.[cm]?jsx?$/, '');
  const candidates = [...IMPORTED.map((extension) => base + extension), ...IMPORTED.slice(1).map((extension) => stem + extension), ...IMPORTED.slice(1).map((extension) => join(base, `index${extension}`))];
  return candidates.find((candidate) => existsSync(candidate) && !isDirectory(candidate));
}

/** An import's specifier with the case of the file it names on disk. */
export function casedSpecifier(specifier: string, written: string, real: string): string {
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
export function laterDefersNothing(operation: string, fragment: string, part: EmptyPart): string {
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
export function markedMap(output: MagicString, file: string, given: string): SourceMap {
  const decoded = output.generateDecodedMap({ hires: true, source: file, includeContent: true });
  const mappings = decoded.mappings.map((line) => line.map((segment) => (segment.length >= 4 && segment[2] === 0 ? [segment[0], segment[1]!, 0, segment[3]! + 1, ...segment.slice(4)] : segment)));
  return new SourceMapOf({ ...decoded, mappings: mappings as typeof decoded.mappings, sourcesContent: [given] });
}
