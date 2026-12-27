/**
 * `ModuleAnalysis`: what is known of one module while it is analysed, and the ways in from outside.
 * The analysis itself is functions that take it (`mod`), a file per subject; `drive.ts` runs them.
 * Code of this folder's neighbours calls those functions; code outside `analysis/`, and one module's
 * analysis asking another's, calls the methods here, which run under the module's frame
 * (`analysis-frames.ts`). ARCHITECTURE.md, beside `src`, says which folder holds what.
 */
import type { Code, Diagnostic, ExtraArgs, Severity } from '../../diagnostics/diagnostics.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import type { AmbientRead, AnalysisHost, CallLike, Callback, Capture, CheckedRead, DefinitionUse, FieldSite, FnNode, FormUses, GetterReader, Guard, Narrowing, OperationMeta, PagesMeta, ParamPath, Place, PropertyValues, SignalSite, StaleWrite, Target, Value, WindowCall, Write } from '../analysis-types.ts';
import type { SchemaModel } from '../../schema/schema.ts';
import type { TypeFacts } from '../../checker/facts.ts';
import type { AmbientWrite, FeedOrigin, FragmentIR, OperationIR, PassedValues, RootIR, SelectionSet, VariableDef } from '../../ir.ts';
import type { ArgumentSite, ClonedProps, DataContext, Edit, ElementReach, Entry, FixtureSite, GuardContext, KeyRewrites, KeySites, KeyedQuery, LaterSite, LineCall, LiveQuery, Member, OpaqueRun, Passed, ReadProvenance, Returned, StructuralSelection } from '../analysis-results.ts';
import type { FieldWriteCycles, FieldWrites } from '../field-writes.ts';
import type { CopyHooks, LeafHooks } from '../builtins.ts';
import { OwedMap, OwedSet, oweFields, type Lazy } from '../../checker/text-reads.ts';
import type { HandedCall } from '../bindings/container-puts.ts';
import type { FillNames } from '../bindings/fill-names.ts';
import type { BindingRound } from '../bindings/held-state.ts';
import type { ReducerUse } from '../bindings/reducers.ts';
import type { Called, Effects } from '../generic-effects.ts';
import type { ElementPropRead } from '../element-props.ts';
import type { Loaded } from '../../project/loader.ts';
import type { KeyRefusal, KeyRefusalCause } from '../../link/link.ts';
import { againDeclarations, artifactBindingOf, bindingOf, fragmentFunction, isFeed, isListAt, isPages, isPreviousFeed, keyParameter, keyReadsProblem, keyRewrites, laterEdits, rewrites, stableUnderOf, verifyDeclarations } from './compiled-calls.ts';
import { ambientImports, ambientVariables, importEdits } from './compiled-imports.ts';
import { ambientOf } from '../ambient-values.ts';
import { argumentsIn, renderWrites } from '../argument-sites.ts';
import { askedAt, failurePlace, markFailed, run } from './drive.ts';
import { handsOnGetter, resultCalled } from '../callbacks/handed-getters.ts';
import { handsLooseObject } from '../callbacks/loose-objects.ts';
import { callbacksPassed, contextFeeds, feedOriginOf, feedsPassed } from '../callbacks/feed-callbacks.ts';
import { calledFunctions } from '../returns/returned-values.ts';
import { callersOf, consumerBase } from '../returns/consumers.ts';
import { callsIn, carriedTypesAt, firstReads, fixtureSlotOf, liveFixtureOf, ownerOf, plainReadsIn, readAt, readsIn, readsLandingAt, readsOf, stateOf, untracedTypes, untypedReadsIn, variableOrigin, type FragmentOwner } from '../provenance.ts';
import { clonedProps, memberFunctions, membersNamed } from '../callbacks/member-writes.ts';
import { computedOf, computedReadersOf, liveAliasOf, liveOf, liveReadersOf, livesOf, moduleLives } from '../queries-as-signals.ts';
import { contextFunctions, contextReadersOf, dataContext, dataContextOf, providesContext } from '../contexts/context-shapes.ts';
import { dataPropsOf, elementPropErrors, readsElementProps } from '../packages/filled-containers.ts';
import { definitionOf, definitionUse } from '../operations/definition-operations.ts';
import { diagnosticAt, insertion, sourceText } from '../syntax-helpers.ts';
import { dynamicLoadOf, writesList } from '../spreads/picked-values.ts';
import { elementReach } from '../places/element-reach.ts';
import { enclosingFunctions, handedAt, passedReason, readContext, siteContext, takesSignal } from '../owners/owner-guards.ts';
import { entryOf, propsOf, screenOf } from '../owners/entries.ts';
import { fieldWrites } from '../places/called-classes.ts';
import { functionMemberNames, providedFunctionContexts } from '../callbacks/bound-callbacks.ts';
import { genericEffects } from '../packages/generic-summaries.ts';
import { getterProblems } from '../packages/getters.ts';
import { getterSources } from '../callbacks/parameter-paths.ts';
import { guardSourcesOf, movableGuardFix } from '../hoisting/root-guards.ts';
import { heldValues, mapUseIn, returnedValues } from '../spreads/held-values.ts';
import { keyedQueries } from '../operations/pages-operations.ts';
import { keysAt } from '../resolution/read-keys.ts';
import { lazyComponent } from '../callbacks/loaded-components.ts';
import { literalBinders } from '../callbacks/function-values.ts';
import { looseEffects } from '../packages/loose-places.ts';
import { looseGifts, looseMemberErrors, looseName, looseNames, looseUses, widenedGifts, type IsLooseName, type LooseGift, type LooseGifts, type LooseMember, type LooseUse } from '../packages/unnamed-members.ts';
import { namedBy, originsAt, refersTo, type Holder, type Origins } from '../callbacks/function-origins.ts';
import { handedOn, type HandedOn } from '../positions/handed-on.ts';
import type { Widened } from '../positions/widened-types.ts';
import { parameterDefault } from '../module-syntax.ts';
import { readsOfApi } from '../operations/executor-calls.ts';
import { rendersAt } from '../spreads/rendered-sites.ts';
import { resultUse } from '../spreads/list-writes.ts';
import { runsOpaque } from '../writes/opaque-runs.ts';
import { signalRead } from '../returns/settled-bindings.ts';
import type { Place as StructurePlace } from '../packages/structured-data.ts';
import { summaryOf } from '../returns/summaries.ts';
import { CLONE, FOLLOWING, NO_KEYS } from '../analyze-tables.ts';

/**
 * The fields no frame owes anything for finding (see `oweFields`): each holds nothing read of a file, or only what the
 * code running now put there.
 */
const APART: ReadonlySet<string> = new Set([
  // What the analysis is made with.
  'file', 'moduleName', 'sourceFile', 'kind', 'host', 'checker', 'schema', 'facts',
  // Has records of its own.
  'writeCycles',
  // Where a failure of the checker is said.
  'lastAsked',
  // What the checker answered: types, signatures and symbols, whose nodes are recorded where they resolve.
  'types', 'signatures', 'symbols', 'receiverTypes',
  // Whether what will be asked was asked for ahead.
  'returnsFetched', 'calleesFetched',
  // Compared before and after one computation, or set while it runs.
  'cycles', 'unknownYet', 'heldPartials', 'anewPartials', 'inRounds', 'preparing', 'throwingWalk',
]);

/**
 * The maps and sets a frame that finds nothing in owes nothing for (see `oweFields`): it works the answer out there and
 * then, reading what that takes, or they hold what is being worked out now. Finding nothing in any other owes the whole
 * analysis: they record what some other part of it came upon (`rejectedPages`), which an edit elsewhere can make it come upon.
 */
const WORKED: ReadonlySet<string> = new Set([
  'ambientReads', 'anewSettled', 'callbacks', 'changeables', 'comparators', 'containedBindings', 'copies', 'copyTypes', 'dataContexts',
  'dataPut', 'dataTypes', 'definitionUses', 'erasures', 'escapes', 'fieldSites', 'fieldSummaries', 'filledByOthers', 'fillSearches',
  'handedOnIn', 'heldStates', 'hoistable', 'lazyComponents', 'lives', 'looseSummaries', 'opaqueRuns', 'passedCache', 'places',
  'reassignments', 'reducerUses', 'refChanges', 'replacedPaths', 'sealed', 'settledBindings', 'signalMembers', 'staleWrites', 'summaries', 'takenIn',
  'throwingBodies', 'throwingCalls', 'values', 'variableNames', 'windowCalls', 'writes',
  // What is being worked out.
  'bodiesInProgress', 'checkingListWrites', 'helpersFilling', 'opaqueComputing', 'resolving', 'statesResolving', 'throwingWaiting',
]);

/** What is known of one module: the state its analysis fills in, and the ways into the analysis from outside it. */
export class ModuleAnalysis {
  readonly file: string;
  readonly moduleName: string;
  readonly diagnostics: Diagnostic[] = [];
  reported = new OwedMap<string, Diagnostic>();
  readonly sourceFile: Ast.SourceFile;
  readonly kind: typeof Ast.SyntaxKind;
  readonly host: AnalysisHost;
  readonly checker: Sync.Checker;
  readonly schema: SchemaModel;
  readonly facts: TypeFacts;
  /** The node the analysis last asked the checker about, or found its answer for: where a failure of the checker is said (see `checker-failure.ts`). */
  lastAsked: Ast.Node | undefined;
  types = new Map<string, Sync.Type>();
  signatures = new Map<string, Sync.Signature>();
  symbols = new Map<string, Sync.Symbol | null>();
  /** How far uses of each name or property path (`q.viewer`) may narrow it, by path: see `narrowingOf`. */
  narrowings: Map<string, Narrowing> | undefined;
  /** Return types of schema methods, list types and non-nullable types, by type id. */
  receiverTypes = new Map<string, Sync.Type | null>();
  /** `ambientOf` by expression. */
  ambientReads = new OwedMap<string, AmbientRead | undefined>();
  /** The calls `calleeBodies` is finding the functions of, with those found so far (a call that comes back to itself). */
  readonly bodiesInProgress = new OwedMap<string, { fns: FnNode[]; again: boolean }>();
  /** `reassigned`, by declaration. */
  reassignments = new OwedMap<string, Ast.Node[] | 'unknown'>();
  propertyWrites: Map<string, { access: Ast.PropertyAccessExpression; value: Ast.Node | undefined }[]> | undefined;
  readonly fragments = new OwedMap<string, FragmentIR>();
  /** The accesses `reportAddedMember` reported, once each. */
  readonly reportedAdded = new OwedSet<string>();
  accessesInModule: readonly Ast.PropertyAccessExpression[] | undefined;
  /** Consumer fragments: reads of data a called function's query fetches, by the function's name. */
  consumers = new OwedMap<FragmentIR, string>();
  /** Consumer fragments of what a definition returns. */
  definitionConsumers = new OwedSet<FragmentIR>();
  /** Live queries of this module by the key of their declaration (see `liveOf`). */
  lives = new OwedMap<string, LiveQuery | null>();
  /** Reader fragments of live queries, with the name of the live query. */
  liveReaders = new OwedMap<FragmentIR, string>();
  /** Reader fragments of live queries and of other modules' computed signals, with the named function they are read in. */
  signalReaders = new OwedMap<FragmentIR, string | undefined>();
  signalSiteMap: Map<string, SignalSite> | undefined;
  /** Consumer fragments of the whole of what `startQuery(definition, arg)` returned, directly or through hooks. */
  wholeResults = new OwedSet<FragmentIR>();
  /** The module of the definition (or function) whose operation a consumer fragment is spread into: where `insert: { into }` finds its list. */
  consumerOrigins = new OwedMap<FragmentIR, string>();
  /** Where in what a definition returns a live query's reader fragment reads: `['todo']` of `{ todo, me }`, empty for all of it. */
  livePaths = new OwedMap<FragmentIR, readonly string[]>();
  /** Modules whose queries spread this module's consumer fragments. */
  readonly feeds = new OwedSet<string>();
  /** Places of expressions, by node and path (see `placeOf`). */
  places = new OwedMap<string, Place | null>();
  /** Declarations `readRoots` found, by key. */
  rootDeclarations = new OwedMap<string, Ast.Node>();
  /** See `binaryOperators`. */
  computedOperators: ReadonlyMap<number, string> | undefined;
  /** Whether a binding's object (`deep`: or anything in it) is only reached through the binding (see `contained`). */
  containedBindings = new OwedMap<string, boolean>();
  fieldSummaries = new OwedMap<string, FieldWrites>();
  /** Writes by property name in a function or module (see `fieldSitesIn`). */
  fieldSites = new OwedMap<string, { sites: readonly FieldSite[]; pending: ReadonlySet<string> }>();
  operationMeta = new OwedMap<OperationIR, OperationMeta>();
  /** The function each fragment belongs to; its non-schema slots are fragment arguments. */
  fragmentFns = new OwedMap<FragmentIR, FnNode>();
  guards = new OwedMap<FragmentIR, Map<string, Guard>>();
  /** Where each guard of a fragment is written, by its key (see `guardOf`). */
  fragmentGuardSites = new OwedMap<FragmentIR, Map<string, { start: number; end: number }[]>>();
  passedCache = new OwedMap<string, PassedValues>();
  /** The elements that may reach a clone, by where they start (see `PassedValues.leaves`). */
  readonly leaving = new OwedMap<number, Ast.Node>();
  /** Consumer fragments of what a function of the module that starts a query returns. */
  callConsumers = new OwedSet<FragmentIR>();
  /** Getters and setters defined on objects of this module, by the object's declaration (see `definedAccessorsOf`). */
  definedAccessors: Map<string, FnNode[] | 'unknown'> | undefined;
  /** What the built-in classifiers (builtins.ts) ask of this analysis, made once. */
  builtinHooks: (CopyHooks & LeafHooks) | undefined;
  /** Whether a local object never escaped, by declaration (see `neverEscaped`). */
  escapes = new OwedMap<string, boolean>();
  /** The paths below a local object that are assigned new objects, by declaration (see `neverEscaped`). */
  replacedPaths = new OwedMap<string, readonly (readonly string[])[]>();
  /** The calls a function makes while it runs, by function (see `callsIn`). */
  windowCalls = new OwedMap<string, readonly { call: WindowCall; site: Ast.Node }[]>();
  coercing: Set<number> | undefined;
  staleWrites = new OwedMap<string, StaleWrite | null>();
  /** Whether running a function may call code out of sight, and those being answered (see `runsOpaque`). */
  opaqueRuns = new OwedMap<string, { opaque: boolean; handed: ReadonlySet<number> }>();
  opaqueComputing = new OwedSet<string>();
  /** The names this module declares bindings of (see `declaresName`). */
  declaredNames: Set<string> | undefined;
  /** Variables of mutation/subscription arguments, evaluated where they are written. */
  inPlace = new OwedMap<VariableDef, Ast.Node>();
  /** The expression a variable was first computed from, where there was one (see `variableOrigin`). */
  variableNodes = new OwedMap<VariableDef, Ast.Node>();
  /** `startPages()` calls whose second function's destructured page parameter a variable reads (see `pageParamText`). */
  nextBound = new OwedSet<PagesMeta>();
  hoistable = new OwedMap<string, boolean>();
  /** Whether a call may throw (see `callMayThrow`), by call. */
  throwingCalls = new OwedMap<string, boolean>();
  /** Whether a function's code may throw (see `bodyMayThrow`), by body. */
  throwingBodies = new OwedMap<string, boolean>();
  /** The bodies being walked, outermost first. */
  throwingWalk: string[] = [];
  /** Bodies walked whose answer waits on the walk at this index of `throwingWalk` (a cycle), in the order they ended. */
  throwingWaiting = new OwedMap<string, number>();
  readonly operations: OperationIR[] = [];
  /** The guards each condition `conditionOf` builds tests, in the order they hold. */
  conjuncts = new OwedMap<string, readonly string[]>();
  /** The variable name of a guard (`!!(shown.value)` → `shown`), by its text. */
  guardNames = new OwedMap<string, string>();
  /** Where each guard is written (see `guardPart`), by its text. */
  guardSites = new OwedMap<string, { start: number; end: number }[]>();
  /** The guards each `@include` variable of an operation or argument of a fragment tests, where they are written (see `guardSourcesOf`). */
  guardVariables = new OwedMap<RootIR, Map<string, { start: number; end: number }[]>>();
  /** Functions of `startPages()` rejected for their shape (TACTIQL1063), by node key. */
  rejectedPages = new OwedSet<string>();
  /** A `startQuery(todo)` compiles to the runtime's `again` (see `againDeclarations`). */
  usesAgain = false;
  collected:
    | { accesses: Ast.Node[]; bindings: Ast.BindingElement[]; stores: Ast.BinaryExpression[]; calls: CallLike[]; tags: Ast.TaggedTemplateExpression[]; flows: Ast.Node[]; casts: Ast.Node[]; tests: Ast.Node[]; thrown: Ast.Node[] }
    | undefined;
  preparing = false;
  definitionUses = new OwedMap<string, DefinitionUse | null>();
  /**
   * The feed definitions this module starts with a `stableUnder` (`startPages(todoFeed, { stableUnder: ['status'] })`),
   * by the definition's module and name: the option is the start's, and the operation is the definition's module's.
   */
  readonly stableStarts: { readonly file: string; readonly definition: string; readonly fields: readonly string[] }[] = [];
  operationsByCall = new OwedMap<string, OperationIR | null>();
  /** Members read off a mutation's promise already reported, by node (see `followPromise`, `promiseTyped`). */
  promiseReported = new OwedSet<string>();
  /** Rewrites of field-with-arguments calls into reads of their response key; see `rewrites()` for all of them. */
  readonly edits: Edit[] = [];
  /** Field reads that name a list for `insert.into` (see `listOptions`): not reads, nothing is selected for them. */
  notReads = new OwedSet<string>();
  /** The nodes of `insert.into` and `remove.from`: places, never data handed on (see `checkSerialized`). */
  placeOptions = new OwedSet<string>();
  /** Schema data handed to `remove` or `insert` whose key fields the runtime reads: selected where it comes from. */
  keyReads: Ast.Node[] = [];
  /** Lists `insert.into` names with arguments known at runtime: read as usual, and named by the response key that gives. */
  keyedReads: { access: Ast.Node; emit: (key: string | undefined, paths: readonly string[] | undefined, fields?: readonly string[]) => void }[] = [];
  aliasEdits = new OwedMap<string, Edit>();
  checkedReads = new OwedMap<string, CheckedRead>();
  /**
   * Reads of fields whose arguments were rejected (TACTIQL1002, TACTIQL1003): the field is
   * not selected, and what is read from it would only repeat that error as TACTIQL1001.
   */
  rejectedFields = new OwedSet<string>();
  /** Argument expressions of the module and what each becomes, for `tactiql why`. */
  readonly argumentSites: ArgumentSite[] = [];
  /**
   * Where a consumer fragment's data reaches the function reading it (see `readerWindow`):
   * the call of the hook whose query it reads, or the context read (`useContext(Ctx)`).
   */
  readerStarts = new OwedMap<FragmentIR, { node: Ast.Node; context: boolean }>();
  /** Reader fragments of contexts that carry schema data, by the context's name (see `contextFragment`). */
  contextReaders = new OwedMap<FragmentIR, string>();
  /** Declarations holding a method taken off `connect(client)`, reported as TACTIQL1120. */
  takenMethods = new OwedSet<string>();
  provenance = new OwedMap<string, ReadProvenance>();
  /** Fields selected for structural types this module passes schema data to, for `why`. */
  readonly structural: StructuralSelection[] = [];
  firstReadsOf: Map<SelectionSet, number> | undefined;
  /** memo comparators found, by function: why their parameters are not followed (see `comparatorWhy`). */
  comparators = new OwedMap<string, string | undefined>();
  dataTypes = new OwedMap<string, Sync.Type>();
  handed: Map<string, Ast.Identifier[]> | undefined;
  retyped: Set<string> | undefined;
  callbacks = new OwedMap<string, Callback | null>();
  entries = new OwedMap<string, Entry | null>();
  functions: FnNode[] = [];
  ownTypes: Set<string> | undefined;
  boundNames: Map<string, string> | undefined;
  propertyOrdinals: Map<string, string> | undefined;
  nestedOrdinals: Map<string, string> | undefined;
  /** Call arguments whose indexed reads were checked in the helper at this call site. */
  indexedInputs = new OwedSet<string>();
  /** Data handed to a parameter with any below it that `anyParameter` reported at the parameter: not reported again where it is passed. */
  anyHandedAt = new OwedSet<string>();
  erasures = new OwedMap<string, string | null>();
  /** JSX tags given schema data whose component the compiler could not tell (TACTIQL1055), by start: said by TACTIQL1345 inside `<Later>`. */
  unknownTags = new OwedMap<number, string>();
  /** Calls handing a function a possible getter of query data, with the body it may read the data in. */
  readonly getterReaders: GetterReader[] = [];
  /** Contexts that carry schema data, by the key of their declaration (`null`: not one). */
  dataContexts = new OwedMap<string, DataContext | null>();
  contextBaseNames: Map<string, string> | undefined;
  hookNames: ReadonlySet<string> | undefined;
  /** The member path of the context's value each reader fragment reads at, joined. */
  contextReaderPaths = new OwedMap<FragmentIR, string>();
  /** Functions of this module with no fragments of their own that are the child of `<Ctx.Consumer>` elements, by key. */
  consumerFunctions: Map<string, Ast.Node[]> | undefined;
  /** The reasons `heldLoosely` gave, each with the container it names: a read of a field through any type says them (see `resolveMember`). */
  looseWhys = new OwedMap<string, string>();
  /** TACTIQL1001 diagnostics by the origin of the data they lost (see `groupUntraced`). */
  untracedOrigins = new OwedMap<Diagnostic, string>();
  values = new OwedMap<string, Value>();
  resolving = new OwedSet<string>();
  /** Bumped whenever a cycle cuts resolution short; values computed meanwhile are not cached. */
  cycles = 0;
  /** Bumped whenever a binding is read for its own value while nothing is known of it: what is read of it is not known either. */
  unknownYet = 0;
  /** Where fields written anew that read themselves are written, once worked out: `values` holds what they are. */
  readonly anewSettled = new OwedSet<string>();
  /**
   * Whether what this module compiles to depends on modules it need not reach through imports: a call runs what every
   * implementation of the project a type admits does (see `memberImplementations`), or a computed key is what the calls of
   * its function pass (see `keysPassed`).
   */
  typeDispatched = false;
  /** Where `reportWideKey` said a key names too many fields: the key, the type it suggests, the line (a value taken by it is said by `checkSerialized`). */
  narrowedKeys = new OwedMap<string, { key: string; narrow: string; line: number }>();
  /** Keys `keysOfType` took from the calls of a function (`keysPassed`), not from the key's type. */
  typeDispatchedBy = new WeakSet<Ast.Node>();
  /** Bumped whenever a state still being worked out is read before all of it is known (see `heldState`). */
  heldPartials = 0;
  /** The states of `useState` whose values are being worked out (see `heldState`). */
  statesResolving = new OwedMap<string, Value>();
  /** Whether bindings set from their own value are being resolved in rounds (see `resolveDeclaration`). */
  inRounds = false;
  /** How often a field written anew was read before all of it was known: what is made of it is not kept as complete. */
  anewPartials = 0;
  /** The fields written anew being worked out together, as a binding set from its own value is (see `resolveDeclaration`). */
  writing: { known: ReadonlyMap<Ast.Node | Lazy<Value>, Value>; found: Map<Ast.Node | Lazy<Value>, Value>; again: Set<Ast.Node | Lazy<Value>> } | undefined;
  /** The paths a library call names of data the compiler cannot trace (`get(row, 'author.name')`), by the data's start: said with its TACTIQL1001, in the plain rows of the fix (`libraryCallbackMessage`). */
  readonly untracedNames = new OwedMap<number, readonly string[]>();
  /** Why the state of a `useState` is not followed, by its holder's key (see `heldState`). */
  stateRefusals = new OwedMap<string, string>();
  /** The reads `checkClassMethods` reported, for the diagnostic of their class. */
  readonly classReads = new OwedSet<string>();
  /** The calls `fieldCalledApart` reported. */
  readonly saidApart = new OwedSet<string>();
  /** The tests `followPresence` compiles, whose object the call that makes them reads nothing else of. */
  readonly followedTests = new OwedSet<string>();
  sealed = new OwedMap<string, boolean>();
  /** Names this module assigns to anywhere; bindings with other names are never written. */
  writtenNames: Set<string> | undefined;
  writes = new OwedMap<string, readonly Write[]>();
  /** Functions whose fills of a parameter are being worked out (see `helperFills`). */
  helpersFilling = new OwedSet<FnNode>();
  /** See `handedTo` and `filledElsewhere`. */
  callsHanding: Map<string, HandedCall[]> | undefined;
  readonly filledByOthers = new OwedMap<string, boolean>();
  fillNames: FillNames | undefined;
  /** See `namesGiven`. */
  givenNames: Set<string> | undefined;
  fillSearches = new OwedMap<string, 'none' | 'local' | 'references'>();
  /**
   * What `fillsOf` took as put into a package's object it follows (see `checkPackageFills`), with the call that made the
   * object, whose keys are read of it too (see `filledKeys`).
   */
  readonly packageFills = new OwedMap<string, Ast.Node | undefined>();
  /** The call that made the package's object whose fills `fillsOf` is finding. */
  fillMadeBy: Ast.Node | undefined;
  readonly takenIn = new OwedMap<string, 'direct' | 'hidden' | 'none'>();
  /** See `changeableAt`, by type id. */
  changeables = new OwedMap<number, boolean>();
  /** See `refChangedInPlace`. */
  refChanges = new OwedMap<Ast.Node, boolean>();
  /** The bindings set from their own value being resolved now (see `resolveDeclaration`). */
  round: BindingRound | undefined;
  /** What `heldState` found for each state, null when it is not followed. */
  heldStates = new OwedMap<string, Value | null>();
  /** The states `heldStates` follows, by the same key. */
  heldElements = new OwedMap<string, Ast.BindingElement>();
  /** Why what a Map, a ref or state keeps is not followed, by the node `mapValues`, `refValues` or `boundValues` gives as unknown. */
  keptLost = new OwedMap<string, string>();
  /** See `setterNames`. */
  setters: ReadonlySet<string> | undefined;
  /** The `useReducer` calls of this module by the reducer function each is handed (see `reducerSite`). */
  reducerCalls: Map<FnNode, Ast.CallExpression[]> | undefined;
  /** What `reducerUse` found for each `useReducer` call, by its key: a string says why it is not followed. */
  reducerUses = new OwedMap<string, ReducerUse | string>();
  /** Whether a property name (`value`, `peek`) is a member of a signal (see `isSignalMember`). */
  signalMembers = new OwedMap<string, boolean>();
  /** What each binding set from its own value holds, once complete. */
  readonly settledBindings = new OwedMap<string, Value>();
  /** For `copyOf`: by type id. */
  copyTypes = new OwedMap<number, readonly string[]>();
  summaries = new OwedMap<string, readonly Returned[]>();
  /** Whether `summaryOf` has asked for the types of what every function of the module returns. */
  returnsFetched = false;
  /** Data of this module's own queries that functions return, by function and member path. */
  ownReturns = new OwedMap<string, Map<string, { path: readonly string[]; targets: Target[]; site: Ast.Node }>>();
  /** Whether the symbols of all callees were fetched (see `callersOf`). */
  calleesFetched = false;
  callsByTarget?: ReadonlyMap<string, readonly (Ast.CallExpression | Ast.TaggedTemplateExpression)[]> | null;
  bases: Map<string, string> | undefined;
  /** `looseEffects` by function, parameter, path and whether the data is a list; null while it is being walked. */
  looseSummaries = new OwedMap<string, Effects | null>();
  /** `handedOn` by function. */
  handedOnIn = new OwedMap<string, readonly HandedOn[]>();
  /** The functions of the project the data being handed over goes to (see `selectExpected`). */
  handingTo: readonly FnNode[] = [];
  /** The parameter of `handingTo` it is handed at, where that one types it any and the type the call is made by does not (see `handPastType`). */
  handingAt: number | undefined;
  /** The values typed with some of a schema type's fields that a field with arguments is called of, and the functions that do: said there (see `calledOfPick`). */
  readonly calledPicks = new OwedSet<string>();
  /** What was said where data is passed to a function that takes it typed so, by the function: its own call of the field says it better. */
  readonly passedPicks = new OwedMap<string, { site: Ast.Node; said: Diagnostic }[]>();
  /** `widenedTypes` by type and functions, and those of the type being selected now. */
  widened = new OwedMap<string, { widened: Widened | undefined; returned: boolean }>();
  widening: Widened | undefined;
  /** While data is selected for a place (`selectExpected`), the types around the one selected now, each with the schema types of the data there; undefined once it is known to nest too deep. */
  nesting: Set<string> | undefined;
  /** A number for each of them, for `selectedExpected`. */
  readonly widenings = new OwedMap<Widened, number>();
  /** Schema data put where `any` stands in the type of the place: reported after the other checks (see `reportAnyInside`). */
  anyPending: Ast.Node[] = [];
  /** The setter and dispatch calls `checkAnyState` reported: what they are given is not TACTIQL1352's. */
  anyStateCalls = new OwedSet<string>();
  /** What `libraryKeys` said of a key or a field read by key, once. */
  readonly reportedKeys = new OwedSet<string>();
  /** Whether a call makes a form of schema data (see `formMade`), by call. */
  formsMade = new OwedMap<string, boolean>();
  /** How each form of this module is used (see `formUses`), by the call that makes it. */
  forms = new OwedMap<string, FormUses>();
  /** For `formCallbackSite`: the names this module hands to a call or element as written, by one walk of its text. */
  formHandedNames: Set<string> | undefined;
  /** For `formsPossible`. */
  formsGate: boolean | undefined;
  /** For `structurePlaces`: where each function's type parameters stand inside what it takes, by function and parameter. */
  readonly structurePlaces = new OwedMap<FnNode, Map<number, readonly StructurePlace[]>>();
  readonly calledFlows = new OwedMap<FnNode, Map<number, { index: number; items: boolean; called: Called } | null>>();
  /** Schema data handed whole to a place typed `any` or `unknown` (see `checkSerialized`). */
  /** Data handed whole to code that reads what it likes of it; `keyed` when that code reads it by any key (`Record<string, unknown>`). */
  serialized: { expression: Ast.Node; targets: readonly Target[]; keyed?: boolean }[] = [];
  /** The app's own optional members of schema data read here, by name (see `collectOwnFields`). */
  readonly ownFields = new OwedSet<string>();
  setIds = new OwedMap<SelectionSet, number>();
  /** Ids of what copies of data write anew, for the same memo (see `targetId`). */
  writtenIds = new OwedMap<NonNullable<Target['written']>, number>();
  selectedExpected = new OwedSet<string>();
  // A signature's references need not include calls through an alias, .bind or .apply.
  // Keep the unresolved reads to check against the arguments the caller actually passed.
  readonly getterUses: { body: number; index: number; path: readonly string[]; check: (owner: FnNode) => Diagnostic | undefined }[] = [];
  /** Values put into a Map, Set or list typed loosely (see `putIntoContainer`), whose key may be read for the put alone. */
  putLoosely = new OwedSet<string>();
  /** What `fillingFunctions` found, once. */
  fillers: ReadonlySet<string> | undefined;
  elementReads?: readonly ElementPropRead[];
  propsOfData?: ReadonlySet<string>;
  /** See `wholeReaderOf`. */
  readerNames?: ReadonlySet<string>;
  /** See `looseNames`. */
  namesOfLoose?: ReadonlyMap<string, readonly Ast.Node[]>;
  /** Data handed to a place typed loosely that `followLoose` followed, and what the walk saw put into an object there. */
  readonly followedLoosely = new OwedSet<Ast.Node>();
  readonly keptLoosely: LooseGift[] = [];
  /** The schema types of values of this module put into members of a loose name, by the value. */
  readonly dataPut = new OwedMap<Ast.Node, readonly string[]>();
  /** `genericEffects` by function, parameter and whether the data is its items; null while it is being walked. */
  genericSummaries = new OwedMap<string, Effects | null>();
  /** Fixtures passed to fragment parameters (see `FixtureSite`). */
  readonly fixtures: FixtureSite[] = [];
  /** Where `sayAlsoHolds` reported a copy. */
  readonly saidAlsoHolds = new OwedSet<number>();
  /** Members this module writes, by name (see `membersNamed`). */
  members: Map<string, Member[]> | undefined;
  readonly computedWrites: Member[] = [];
  /** The names this module calls `cloneElement` by (`import { cloneElement as clone }`). */
  readonly clones = new OwedSet([CLONE]);
  cloned: ClonedProps | undefined;
  /** What `memberImplementations` found for a callee. */
  implementations = new OwedMap<string, Passed | undefined>();
  readonly lazyComponents = new OwedMap<Ast.CallExpression, { fn: FnNode; loaded: Loaded } | 'unread' | undefined>();
  /** The functions of the project being followed into for what they return (see `returnedFunctions`), outermost first. */
  returnChain: FnNode[] = [];
  /** What each call returns (see `returnedFunctions`), or `FOLLOWING` while it is being found. */
  returnedByCall = new OwedMap<string, (Passed & { unknown?: Ast.Node }) | undefined | typeof FOLLOWING>();
  /**
   * Of `feeds`, the modules this one passes functions to that they call with schema data
   * (`<Row onSelect={pick} />`): their fragments spread what those functions read, whatever
   * this module's own fragments hold (see scope.ts).
   */
  readonly callbackFeeds = new OwedSet<string>();
  /** `heldCallbackPaths`, by type id and depth. */
  heldPaths = new OwedMap<string, string[][]>();
  /** A failed comparison by the position of its memo call, for a screen that imports this wrapper. */
  readonly memoProblems = new OwedMap<number, Diagnostic>();
  /** What `libraryCopy` found of a call, once. */
  readonly copies = new OwedMap<string, readonly string[] | 'unrelated' | undefined>();
  /** Fragment spreads inside `<Later>` (see `LaterSite`). */
  readonly laterSites: LaterSite[] = [];
  /** What sites inside `<Later>` that are refused (TACTIQL1346) are given: no read of a part either. */
  laterWays: { start: number; end: number; later: number }[] = [];
  /** Labels of the sites inside `<Later>`, by element start and fragment (see `laterLabel`). */
  laterLabels = new OwedMap<string, string>();
  /** A memo call in another module can wrap a third module's fragment. Only its own comparison applies here. */
  readonly importedMemos = new OwedMap<string, Set<number>>();
  actionNames: Map<string, string> | undefined;
  /** `actionOf`, by expression and path. */
  actions = new OwedMap<string, readonly FnNode[] | null>();
  /** Declarations whose uses are being checked for writes in this module (see `listWrite`). */
  checkingListWrites = new OwedSet<string>();
  variableNames = new OwedMap<Ast.VariableDeclaration, Ast.Node[] | undefined>();
  /** The handle of each `const` declared with `startQuery(definition, ...)` a helper is called on (see `definitionHelper`). */
  readonly definitionHandles = new OwedMap<string, string>();
  /** Helper arguments already compiled against a handle. */
  readonly handledHelpers = new OwedSet<string>();
  /** Names the transform introduces, made unique in this module (see `bindingOf`). */
  bindings = new OwedMap<string, string>();
  /** The imports compiled code adds for ambient values, by binding (see `ambientName`). */
  ambientImported = new OwedMap<string, { name: string; from: string; specifier: string }>();
  /** What each ad-hoc query's callback captures (see `adhocCaptures`). */
  captures = new OwedMap<string, Capture[]>();
  /** The names an `api.query()` callback reads from around the call that it uses whole, which are not copied (see `adhocCaptures`). */
  capturedWhole = new OwedMap<string, Map<string, Ast.Node>>();
  /** Per `api.query()` callback, the paths of each declaration around the call whose object is copied as it is (see `readsLiveCapture`). */
  capturedLive = new OwedMap<string, Map<string, string[][]>>();
  /** The `this` an `api.query()` callback reads that is copied at the call: the name of the copy, and each `this` to rename. */
  thisReads = new OwedMap<string, { name: string; nodes: Ast.Node[] }>();
  /** Whether `rewrites(..., true)` checks a state (see `heldEdits`). */
  checksHeld = false;
  /** The source with its Unicode escapes decoded, for `bindingOf`; computed once, when first needed. */
  decoded: string | undefined;
  /** Whether the last `rewrites(..., true)` holds a receiver in `RECEIVER_BINDING`. */
  holdsReceiver = false;
  /**
   * The modules whose names (`AnalysisHost.moduleName`) the edits of the last `rewrites()` and `laterEdits()` write
   * into the code: the operations and fragments a checked read names (`verifyEdit`), the labels of `<Later>` parts.
   */
  readonly namesWritten = new OwedSet<string>();
  /** The bindings reads look their keys up in, for the `rewrites()` under way (see `keyRewrites`). */
  lookups: ReadonlyMap<string, string> = new Map();
  keyParameters = new OwedMap<FragmentIR, { read: string; edits: Edit[] } | { reason: string; cause: KeyRefusalCause }>();
  /** Subscription calls whose operation joined an earlier call's (`OperationIR.sharedWith`): compiled with its artifact and variables. */
  readonly sharedCalls: OperationIR[] = [];
  ran = false;
  /** Completed summaries live with the module. Recursion can cross into any module of this compiler. */
  readonly writeCycles: FieldWriteCycles;

  constructor(host: AnalysisHost, sourceFile: Ast.SourceFile, writeCycles: FieldWriteCycles) {
    this.sourceFile = sourceFile;
    this.file = sourceFile.fileName;
    this.moduleName = host.moduleName(this.file);
    this.kind = host.backend.ast.SyntaxKind;
    this.host = host;
    this.checker = host.checker;
    this.schema = host.schema;
    this.facts = host.facts;
    this.writeCycles = writeCycles;
    oweFields(this, this.file, APART, WORKED);
  }

  againDeclarations(runtime: string): string {
    return againDeclarations(this, runtime);
  }

  ambientImports(): string {
    return ambientImports(this);
  }

  ambientOf(expression: Ast.Node): AmbientRead | undefined {
    return ambientOf(this, expression);
  }

  ambientVariables(variables: readonly VariableDef[]): VariableDef[] {
    return ambientVariables(this, variables);
  }

  argumentsIn(start: number, end: number): ArgumentSite[] {
    return argumentsIn(this, start, end);
  }

  artifactBinding(operation: OperationIR): string {
    return artifactBindingOf(this, operation);
  }

  askedAt(): number {
    return askedAt(this);
  }

  binding(base: string): string {
    return bindingOf(this, base);
  }

  callbacksPassed(node: CallLike, index: number, path: readonly string[], forResult: boolean): Passed {
    return callbacksPassed(this, node, index, path, forResult);
  }

  calledFunctions(expression: Ast.Node, depth = 0): FnNode[] | undefined {
    return calledFunctions(this, expression, depth);
  }

  callersOf(fn: FnNode): { base: string; start: number }[] {
    return callersOf(this, fn);
  }

  callsIn(start: number, end: number): LineCall[] {
    return callsIn(this, start, end);
  }

  carriedTypesAt(start: number, end: number): readonly string[] {
    return carriedTypesAt(this, start, end);
  }

  clonedProps(): ClonedProps {
    return clonedProps(this);
  }

  computedOf(declaration: Ast.VariableDeclaration): FnNode | undefined {
    return computedOf(this, declaration);
  }

  computedReadersOf(fn: FnNode): { base: string; start: number }[] {
    return computedReadersOf(this, fn);
  }

  consumerBase(call: Ast.CallExpression | Ast.TaggedTemplateExpression, fn: FnNode): string | undefined {
    return consumerBase(this, call, fn);
  }

  contextFeeds(declaration: Ast.VariableDeclaration, path: readonly string[]): FeedOrigin {
    return contextFeeds(this, declaration, path);
  }

  contextFunctions(declaration: Ast.VariableDeclaration, path: readonly string[]): Passed {
    return contextFunctions(this, declaration, path);
  }

  contextReadersOf(declaration: Ast.VariableDeclaration): { base: string; start: number }[] {
    return contextReadersOf(this, declaration);
  }

  dataContext(node: Ast.Node): DataContext | undefined {
    return dataContext(this, node);
  }

  dataContextOf(variable: Ast.VariableDeclaration): DataContext | undefined {
    return dataContextOf(this, variable);
  }

  dataProps(): ReadonlySet<string> {
    return dataPropsOf(this);
  }

  definitionOf(expression: Ast.Node): (Ast.ArrowFunction | Ast.FunctionExpression) | undefined {
    return definitionOf(this, expression);
  }

  definitionUse(call: Ast.CallExpression): DefinitionUse | undefined {
    return definitionUse(this, call);
  }

  diagnostic<C extends Code | ''>(severity: Severity, code: C, start: number, end: number, message: string, ...rest: ExtraArgs<C>): Diagnostic {
    return diagnosticAt(this, severity, code, start, end, message, ...rest);
  }

  dynamicLoadOf(file: string): Ast.Node | undefined {
    return dynamicLoadOf(this, file);
  }

  elementPropErrors(given?: ReadonlySet<string>): Diagnostic[] {
    return elementPropErrors(this, given);
  }

  elementReach(start: number): ElementReach {
    return elementReach(this, start);
  }

  enclosingFunctions(offset: number): string[] {
    return enclosingFunctions(this, offset);
  }

  entryOf(fn: FnNode): Entry | undefined {
    return entryOf(this, fn);
  }

  failurePlace(): { start: number; end: number } {
    return failurePlace(this);
  }

  feedOriginOf(node: Ast.Node): FeedOrigin {
    return feedOriginOf(this, node);
  }

  feedsPassed(node: CallLike, index: number, path: readonly string[]): FeedOrigin {
    return feedsPassed(this, node, index, path);
  }

  fieldWrites(fn: FnNode): FieldWrites {
    return fieldWrites(this, fn);
  }

  firstReads(): ReadonlyMap<SelectionSet, number> {
    return firstReads(this);
  }

  fixtureSlotOf(fragment: FragmentIR): { index: number; property: string | undefined; list: number; boxes?: string[] } | undefined {
    return fixtureSlotOf(this, fragment);
  }

  fragmentFunction(fragment: FragmentIR): FnNode | undefined {
    return fragmentFunction(this, fragment);
  }

  functionMemberNames(): string[] {
    return functionMemberNames(this);
  }

  genericEffects(fn: FnNode, index: number, items: boolean, depth: number, called?: Called): Effects | undefined {
    return genericEffects(this, fn, index, items, depth, called);
  }

  getterProblems(reader: GetterReader, caller: ModuleAnalysis): Diagnostic[] {
    return getterProblems(this, reader, caller);
  }

  getterSources(reader: GetterReader, use: Pick<ParamPath, 'index' | 'path'>): FnNode[] {
    return getterSources(this, reader, use);
  }

  guardSourcesOf(root: string, variable: string): readonly { start: number; end: number; text: string }[] {
    return guardSourcesOf(this, root, variable);
  }

  handedAt(start: number, end: number): { start: number; end: number } {
    return handedAt(this, start, end);
  }

  heldValues(variable: Ast.VariableDeclaration, name: string, depth: number): PropertyValues | undefined {
    return heldValues(this, variable, name, depth);
  }

  importEdits(core: string | undefined): Edit[] {
    return importEdits(this, core);
  }

  get insertion(): { at: number; before: string; after: string } {
    return insertion(this);
  }

  isFeed(operation: OperationIR): boolean {
    return isFeed(this, operation);
  }

  isListAt(node: Ast.Node): boolean {
    return isListAt(this, node);
  }

  isPages(operation: OperationIR): boolean {
    return isPages(this, operation);
  }

  isPreviousFeed(operation: OperationIR): boolean {
    return isPreviousFeed(this, operation);
  }

  keyParameter(fragment: FragmentIR): { read: string; edits: Edit[] } | { reason: string; cause: KeyRefusalCause } {
    return keyParameter(this, fragment);
  }

  keyReadsProblem(fragment: FragmentIR, keys: ReadonlySet<string>): KeyRefusal | undefined {
    return keyReadsProblem(this, fragment, keys);
  }

  keyRewrites(sites: KeySites): KeyRewrites {
    return keyRewrites(this, sites);
  }

  keyedQueries(): KeyedQuery[] {
    return keyedQueries(this);
  }

  keysAt(call: Ast.CallExpression, index: number, fallback: Ast.Node | undefined): string[] | undefined {
    return keysAt(this, call, index, fallback);
  }

  laterEdits(edits: readonly Edit[], keysOf: (site: LaterSite) => readonly (readonly string[])[]): Edit[] {
    return laterEdits(this, edits, keysOf);
  }

  lazyComponent(call: Ast.CallExpression): { fn: FnNode; loaded: Loaded } | 'unread' | undefined {
    return lazyComponent(this, call);
  }

  literalBinders(fn: FnNode, index: number, path: readonly string[]): Passed {
    return literalBinders(this, fn, index, path);
  }

  liveAliasOf(declaration: Ast.Node): LiveQuery | undefined {
    return liveAliasOf(this, declaration);
  }

  liveFixtureOf(fragment: FragmentIR): { live: string; list: boolean; path: readonly string[]; partList: boolean } | undefined {
    return liveFixtureOf(this, fragment);
  }

  liveOf(declaration: Ast.VariableDeclaration): LiveQuery | undefined {
    return liveOf(this, declaration);
  }

  liveReadersOf(declaration: Ast.VariableDeclaration): { base: string; start: number }[] {
    return liveReadersOf(this, declaration);
  }

  livesOf(fn: FnNode): Ast.VariableDeclaration[] {
    return livesOf(this, fn);
  }

  handedOn(fn: FnNode): readonly HandedOn[] {
    return handedOn(this, fn);
  }

  looseEffects(fn: FnNode, index: number, path: readonly string[], items: boolean, depth: number): Effects | undefined {
    return looseEffects(this, fn, index, path, items, depth);
  }

  looseGifts(isLoose: IsLooseName): LooseGifts {
    return looseGifts(this, isLoose);
  }

  looseMemberErrors(gifts: readonly LooseGift[], uses: readonly LooseUse[]): Diagnostic[] {
    return looseMemberErrors(this, gifts, uses);
  }

  looseName(name: string): boolean {
    return looseName(this, name);
  }

  looseNames(): Iterable<string> {
    return looseNames(this).keys();
  }

  looseUses(members: readonly LooseMember[]): readonly LooseUse[] {
    return looseUses(this, members);
  }

  mapUseIn(variable: Ast.VariableDeclaration): { node: Ast.Node; changed: boolean } | 'unseen' | undefined {
    return mapUseIn(this, variable);
  }

  markFailed(at: { start: number; end: number }, message: string): ModuleAnalysis {
    return markFailed(this, at, message);
  }

  memberFunctions(entry: Member): Passed {
    return memberFunctions(this, entry);
  }

  membersNamed(name: string): readonly Member[] {
    return membersNamed(this, name);
  }

  moduleLives(): string[] {
    return moduleLives(this);
  }

  movableGuardFix(operation: OperationIR, start: number, end: number): string | undefined {
    return movableGuardFix(this, operation, start, end);
  }

  originsAt(holder: Holder, at?: Ast.Node): Origins {
    return originsAt(this, holder, at);
  }

  namedBy(value: Ast.Node): Ast.Node | undefined {
    return namedBy(this, value);
  }

  refersTo(name: Ast.Node, declaration: Ast.Node): boolean {
    return refersTo(this, name, declaration);
  }

  ownerOf(fragment: FragmentIR): FragmentOwner {
    return ownerOf(this, fragment);
  }

  parameterDefault(fn: FnNode, index: number, path: readonly string[]): Passed & { unknown?: Ast.Node } | undefined {
    return parameterDefault(this, fn, index, path);
  }

  passedReason(root: RootIR, start: number, end: number): string | undefined {
    return passedReason(this, root, start, end);
  }

  /** Whether anything of the schema landed here so far: a read, a fragment, or data handed to a type of the project's own. */
  holdsData(): boolean {
    return this.provenance.size > 0 || this.fragments.size > 0 || this.structural.length > 0;
  }

  handsLooseObject(): boolean {
    return handsLooseObject(this);
  }

  handsOnGetter(clean: boolean): boolean {
    return handsOnGetter(this, clean);
  }

  plainReadsIn(start: number, end: number, fields?: ReadonlySet<string>): { start: number; end: number; at: number; callEnd: number | undefined; field: string; declarations: string[] }[] {
    return plainReadsIn(this, start, end, fields);
  }

  propsOf(name: string): { name: string; type: string; value?: string }[] {
    return propsOf(this, name);
  }

  providedFunctionContexts(): Ast.VariableDeclaration[] {
    return providedFunctionContexts(this);
  }

  providesContext(declaration: Ast.VariableDeclaration): boolean {
    return providesContext(this, declaration);
  }

  readAt(offset: number): ReadProvenance | undefined {
    return readAt(this, offset);
  }

  readContext(offset: number, arguments_ = false): GuardContext {
    return readContext(this, offset, arguments_);
  }

  readsElementProps(): boolean {
    return readsElementProps(this);
  }

  readsIn(start: number, end: number): ReadProvenance[] {
    return readsIn(this, start, end);
  }

  readsLandingAt(root: string, path: readonly string[]): ReadProvenance[] {
    return readsLandingAt(this, root, path);
  }

  readsOf(root: RootIR): ReadProvenance[] {
    return readsOf(this, root);
  }

  readsOfApi(): { accept: boolean; calls: boolean } {
    return readsOfApi(this);
  }

  renderWrites(fn: FnNode): AmbientWrite[] {
    return renderWrites(this, fn);
  }

  rendersAt(root: RootIR, start: number, end: number): 'always' | 'guarded' | undefined {
    return rendersAt(this, root, start, end);
  }

  resultCalled(call: Ast.CallExpression): boolean {
    return resultCalled(this, call);
  }

  resultUse(call: Ast.CallExpression): Ast.Node | undefined {
    return resultUse(this, call);
  }

  returnedValues(fn: FnNode, name: string, depth: number): PropertyValues | undefined {
    return returnedValues(this, fn, name, depth);
  }

  rewrites(variablesOf: (operation: OperationIR) => readonly VariableDef[] = (operation) => operation.variables, verify = false, keys: KeyRewrites = NO_KEYS): Edit[] {
    return rewrites(this, variablesOf, verify, keys);
  }

  run(): ModuleAnalysis {
    return run(this);
  }

  runsOpaque(fn: FnNode, depth: number): OpaqueRun {
    return runsOpaque(this, fn, depth);
  }

  screenOf(name: string): { operations: OperationIR[]; references: { file: string; name: string; definition: boolean }[] } | undefined {
    return screenOf(this, name);
  }

  signalRead(expression: Ast.Node): Ast.Node | undefined {
    return signalRead(this, expression);
  }

  siteContext(root: RootIR, start: number, end: number): GuardContext {
    return siteContext(this, root, start, end);
  }

  get sourceText(): string {
    return sourceText(this);
  }

  stableUnderOf(operation: OperationIR): readonly string[] | 'none' | 'unknown' | undefined {
    return stableUnderOf(this, operation);
  }

  stateOf(start: number, end: number): { name: string; start: number } | undefined {
    return stateOf(this, start, end);
  }

  summaryOf(fn: FnNode): readonly Returned[] {
    return summaryOf(this, fn);
  }

  takesSignal(fragment: FragmentIR): boolean {
    return takesSignal(this, fragment);
  }

  untracedTypes(start: number, end: number): readonly string[] {
    return untracedTypes(this, start, end);
  }

  untypedReadsIn(start: number, end: number): { at: number; text: string; name: string; diagnostic: Diagnostic }[] {
    return untypedReadsIn(this, start, end);
  }

  variableOrigin(operation: OperationIR, variable: VariableDef): string {
    return variableOrigin(this, operation, variable);
  }

  verifyDeclarations(runtime: string, verify: boolean): string {
    return verifyDeclarations(this, runtime, verify);
  }

  widenedGifts(names: ReadonlySet<string>): readonly LooseGift[] {
    return widenedGifts(this, names);
  }

  writesList(variable: Ast.VariableDeclaration): Ast.Node | undefined {
    return writesList(this, variable);
  }
}
