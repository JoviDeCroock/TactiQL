/**
 * A module's analysis: `ModuleAnalysis` follows what each component and function reads and
 * writes the operations from it. Its class is the top of a chain; each file below holds one
 * layer, extends the one above it, and declares what it calls further down the list as
 * abstract members (kept true by each move out of this file):
 *
 * 1. `syntax-helpers.ts`, `SyntaxHelpers`: the syntax of the module alone (wrappers, calls,
 *    function nodes, literal keys, names) and how a diagnostic is reported.
 * 2. `checker-access.ts`, `CheckerAccess`: what the analysis asks the type checker, fetched in
 *    batches and kept, and the reads that only need those answers.
 * 3. `analysis-surface.ts`, `AnalysisSurface`: what two or more of the sections above call
 *    in the rest of the analysis, declared once (a call only one section makes is declared
 *    in that section).
 * 4. `ambient-values.ts`, `AmbientValues`: what every operation can compute for itself (a
 *    module-level `const` or signal, a context's value, an import).
 * 5. `fragment-arguments.ts`, `FragmentArguments`: parameters of a fragment function that are
 *    not schema data, and the project functions a call runs.
 * 6. `queries-as-signals.ts`, `QueriesAsSignals`: live queries held in module-level `const`s
 *    (`api.live(definition, arg)`), the signals they and computed signals give, and the
 *    fragments of the functions that read them.
 * 7. `places.ts`, `Places`: which object an expression reaches, where the compiler can tell
 *    for certain, and what rests on it (field writes, whether a value differs where the query
 *    starts, a fragment's slots, defaults and guards).
 * 8. `write-rule.ts`, `WriteRuleAnalysis`: the write rule (a write between the query start and
 *    the read that lands on the value read is an error; one that may reach a guard widens it)
 *    and what code may run unseen in between (implicit runs, package calls, opaque calls).
 * 9. `hoisting.ts`, `Hoisting`: the expressions that become operation variables, the guards
 *    of a fragment's reads, and whether code between the query start and a read may throw.
 * 10. `operations.ts`, `Operations`: the calls that make an operation (`api.query()`,
 *    `defineQuery()` and its uses, feeds, keyed and nested queries, executors) and the
 *    promise an operation gives.
 * 11. `selections.ts`, `Selections`: selecting a field in the targets a read reaches
 *    (`selectField`), and the rewrite of a field call into a read of its response key.
 * 12. `module-syntax.ts`, `ModuleSyntax`: more of the module's syntax alone: the property a
 *    name spells, the names of accesses, functions, elements and classes, a parameter's
 *    default.
 * 13. `argument-sites.ts`, `ArgumentSites`: the arguments of a field call: constants and folded
 *    values, ambient values (a module-level binding, a context's value), and where those are
 *    written and provided.
 * 14. `provenance.ts`, `Provenance`: what `tactiql why` and the editor ask of a read: where it
 *    lands, what it was given, the reads of a module or a range, and the checks of the
 *    generated module's API methods.
 * 15. `fragment-owners.ts`, `FragmentOwners`: which functions own fragments: the callbacks,
 *    props and parameters schema data is handed to, why a read is guarded or passed, and the
 *    slot a fragment fills.
 * 16. `typed-positions.ts`, `TypedPositions`: every place a value is handed on with a type of
 *    its own: flows into library code, erasures (`any`, untyped calls and tags, undeclared
 *    props), and why a value is `any`.
 * 17. `context-data.ts`, `ContextData`: schema data passed through a context: its shape, its
 *    providers and readers, consumer elements and children, and the checks of context uses.
 * 18. `resolution.ts`, `Resolution`: where the data in an expression comes from (`resolve`):
 *    merged and lost values, members, keys, casts, and why a read cannot be followed.
 * 19. `binding-writes.ts`, `BindingWrites`: bindings assigned after their declaration: the
 *    writes a binding has, destructured and pattern writes, and the containers a package fills.
 * 20. `return-summaries.ts`, `ReturnSummaries`: what calls of project functions give back: a
 *    function's return summary, the callees and callers of a call, consumer bases, and signal
 *    and state hooks.
 * 21. This file, `ModuleAnalysis`: everything else.
 *
 * Modules moved out of this file without a class: `module-names.ts` (the names a module's
 * operations and fragments start with), `node-keys.ts` (identities of nodes across the
 * program), `analysis-types.ts` (the analysis's own types), `analysis-results.ts` (what it
 * hands the compiler, the linker and `tactiql why`), `analyze-tables.ts` (constant tables),
 * `analyze-functions.ts` (pure helpers), `analyze-messages.ts` (what its diagnostics say),
 * `builtins.ts` (the language's built-ins as the analysis knows them).
 */
import { isOwnPackagePath, ownPackageOf, tactiqlPackageOf } from './own-packages.ts';
import { basename, dirname, relative } from 'node:path';
import {
  getNamedType,
  getNullableType,
  isCompositeType,
  isInputObjectType,
  isListType,
  isNonNullType,
  parseType,
  print,
  typeFromAST,
  type GraphQLField,
  type GraphQLInputObjectType,
  type GraphQLInputType,
} from 'graphql';
import type { Ast, Sync } from './backend.ts';
import { CONNECT, DEFINE_PAGES, DEFINE_QUERY, ERRORS_OF, IS_REFRESHING, IS_STALE, LATER, REFETCH, START_PAGES, START_QUERY, USE_ACTION } from './codegen.ts';
import { loadedBy, loaderArgument, loadsModule, replacedBy, type Loaded } from './loader.ts';
import { childColumns, type ChildInstance, type ChildProp } from './children-columns.ts';
import { codes, type Code, type Diagnostic, type RecipeId } from './diagnostics.ts';
import type { KeyRefusal, KeyRefusalCause } from './link.ts';
import type { FieldWriteCycles } from './field-writes.ts';
import { checkBody, CALL_DEPTH, type Builtin, type Effects, type EffectKey, type GenericFn, type LooseRelations, type Relations, type Unresolved } from './generic-effects.ts';
import { holderStarts } from './loose-flows.ts';
import { alternatives, listed, MUTATION_OPTIONS, optimisticShape, patchShape, readOptions, refetchOption, type ListOptionsHost, type OptimisticHost } from './optimistic.ts';
import {
  artifactBinding,
  mergeCondition,
  walkSelectionSets,
  type Condition,
  type FragmentIR,
  type FeedOrigin,
  type OperationIR,
  type RootIR,
  type SelectionSet,
  type VariableDef,
  type AmbientBinding,
  type AmbientSource,
  ambientBindingKey,
  KEYS_PROP,
  LATER_PROP,
} from './ir.ts';
import {
  ARRAY_MUTATORS,
  ARRAY_READS,
  isExternalPath,
  isPackagePath,
  ITEM_CALLBACKS,
  ITEM_RESULTS,
  MAP_READS,
  OBJECT_MUTATORS,
  REFLECT_MUTATORS,
  ROW_MEMBERS,
  isLanguageLibPath,
  takesAsValue,
} from './builtins.ts';
import { graphqlName, moduleNameOf } from './module-names.ts';
import { keyOf, same } from './node-keys.ts';
import { nearestNames } from './nearest-names.ts';
import { ReturnSummaries } from './return-summaries.ts';
import type {
  AmbientRead, AnalysisHost, CallLike,
  Capture, CheckedRead, FnNode, Input, Narrowing,
  OperationMeta, ParamPath, PropertyValues,
  Target, Value, Write, FormKey, FormUses, SinkContext,
} from './analysis-types.ts';
import {
  checkedPaths, lookupText, lazyValue, mergeFeedOrigins, outermost,
  passedKey, readableWithout, simplifyGuards,
  within,
} from './analyze-functions.ts';
import { framed, type Lazy } from './text-reads.ts';
import {
  AGAIN_BINDING, ANY_MEMBER, BUILTIN_WRITES, CALLS_DEEP, COMPUTED_KEY, CYCLE,
  ELEMENT, ELEMENT_PARAMETERS, EMPTY, FOLLOWING,
  DEFAULT_KEY_NAMES, HELD_BINDING, HOOKS_THAT_DO_NOT_THROW, IS_TEMPORARY_BINDING, KEYS_BINDING,
  MAP_KEYED, MAX_CALLBACK_HOPS, NO_KEYS, OPERATION_ENTRIES,
  PAGE_PARAM, PICKED_ELEMENT, PRESENCE, PROTOTYPE, QUIET_ANY_CALLEES,
  ASSERTION_PACKAGES, RECEIVER_BINDING, REPORTED, SAME_ELEMENTS,
  THIS_BINDING, UNKNOWN_PASSED, VERIFY_BINDING,
  WATCHED_IMPORTS, WHOLE_READERS, WIDE_KEY,
} from './analyze-tables.ts';
import { laterRefusal, typeImport } from './analyze-messages.ts';
import type {
  Slot, Entry, Edit, KeySites, KeyRewrites, Member, Binders, Passed, Consumer, LaterSite, FixtureSite,
} from './analysis-results.ts';

export { laterRefusal } from './analyze-messages.ts';
export { moduleNameOf, moduleNamesFor, moduleParts } from './module-names.ts';
export { same } from './node-keys.ts';
export type {
  FnNode, CallLike, CheckedRead, AnalysisHost, PropertyValues, Target, Value, AmbientValueRead,
  AmbientRead, Throwing, Narrowing, WritesOfType, CalleeTarget,
} from './analysis-types.ts';
export { pathText, consumerName, consumerNameOn } from './analyze-functions.ts';
export { ELEMENT, PROTOTYPE, ANY_MEMBER, MAX_CALLBACK_HOPS } from './analyze-tables.ts';
export type {
  Slot, Entry, Edit, KeySites, KeyRewrites, Member, Binders, Passed, Consumer, ReturnStep, Returned,
  Lost, LiveQuery, DataContext, OpaqueRun, GuardContext, KeyedQuery, LaterSite, FixtureSite,
  ArgumentSite, ReadProvenance, StructuralSelection, LineCall,
} from './analysis-results.ts';

export class ModuleAnalysis extends ReturnSummaries {
  /** The handle of each `const` declared with `startQuery(definition, ...)` a helper is called on (see `definitionHelper`). */
  private readonly definitionHandles = new Map<string, string>();
  /** Helper arguments already compiled against a handle. */
  private readonly handledHelpers = new Set<string>();


  private ran = false;
  /** Whether `rewrites(..., true)` checks a state (see `heldEdits`). */
  private checksHeld = false;
  /** What each ad-hoc query's callback captures (see `adhocCaptures`). */
  private captures = new Map<string, Capture[]>();
  /** The names an `api.query()` callback reads from around the call that it uses whole, which are not copied (see `adhocCaptures`). */
  private capturedWhole = new Map<string, Map<string, Ast.Node>>();
  /** The `this` an `api.query()` callback reads that is copied at the call: the name of the copy, and each `this` to rename. */
  private thisReads = new Map<string, { name: string; nodes: Ast.Node[] }>();
  /** Schema data handed whole to a place typed `any` or `unknown` (see `checkSerialized`). */
  /** Data handed whole to code that reads what it likes of it; `keyed` when that code reads it by any key (`Record<string, unknown>`). */
  private serialized: { expression: Ast.Node; targets: readonly Target[]; keyed?: boolean }[] = [];
  /** Names the transform introduces, made unique in this module (see `binding`). */
  private bindings = new Map<string, string>();
  /** The source with its Unicode escapes decoded, for `binding`; computed once, when first needed. */
  private decoded: string | undefined;
  /** Whether the last `rewrites(..., true)` holds a receiver in `RECEIVER_BINDING`. */
  private holdsReceiver = false;
  /**
   * The modules whose names (`AnalysisHost.moduleName`) the edits of the last `rewrites()` and `laterEdits()` write
   * into the code: the operations and fragments a checked read names (`verifyEdit`), the labels of `<Later>` parts.
   */
  readonly namesWritten = new Set<string>();
  /** What `libraryKeys` said of a key or a field read by key, once. */
  private readonly reportedKeys = new Set<string>();
  /** What `libraryCopy` found of a call, once. */
  private readonly copies = new Map<string, readonly string[] | 'unrelated' | undefined>();
  private setIds = new Map<SelectionSet, number>();
  private selectedExpected = new Set<string>();
  /** `genericEffects` by function, parameter and whether the data is its items; null while it is being walked. */
  private genericSummaries = new Map<string, Effects | null>();
  /** `looseEffects` by function, parameter, path and whether the data is a list; null while it is being walked. */
  private looseSummaries = new Map<string, Effects | null>();
  /** Completed summaries live with the module. Recursion can cross into any module of this compiler. */
  protected readonly writeCycles: FieldWriteCycles;
  /** Fixtures passed to fragment parameters (see `FixtureSite`). */
  readonly fixtures: FixtureSite[] = [];
  /** Fragment spreads inside `<Later>` (see `LaterSite`). */
  readonly laterSites: LaterSite[] = [];
  /** The `<Later>` elements of the module, by the start of their opening tag. */
  private laterElements = new Map<number, Ast.JsxElement>();
  /** What sites inside `<Later>` that are refused (TACTIQL1346) are given: no read of a part either. */
  private laterWays: { start: number; end: number; later: number }[] = [];
  /** Labels of the sites inside `<Later>`, by element start and fragment (see `laterLabel`). */
  private laterLabels = new Map<string, string>();
  /** The imports compiled code adds for ambient values, by binding (see `ambientName`). */
  private ambientImported = new Map<string, { name: string; from: string; specifier: string }>();
  /**
   * Of `feeds`, the modules this one passes functions to that they call with schema data
   * (`<Row onSelect={pick} />`): their fragments spread what those functions read, whatever
   * this module's own fragments hold (see scope.ts).
   */
  readonly callbackFeeds = new Set<string>();
  /** Whether a call makes a form of schema data (see `formMade`), by call. */
  private formsMade = new Map<string, boolean>();
  /** How each form of this module is used (see `formUses`), by the call that makes it. */
  private forms = new Map<string, FormUses>();
  /** For `formCallbackSite`: the names this module hands to a call or element as written, by one walk of its text. */
  private formHandedNames: Set<string> | undefined;
  /** For `formsPossible`. */
  private formsGate: boolean | undefined;
  /** Schema data put where `any` stands in the type of the place: reported after the other checks (see `reportAnyInside`). */
  private anyPending: Ast.Node[] = [];
  private variableNames = new Map<Ast.VariableDeclaration, Ast.Node[] | undefined>();
  /** Declarations whose uses are being checked for writes in this module (see `listWrite`). */
  private checkingListWrites = new Set<string>();
  /** Members this module writes, by name (see `membersNamed`). */
  private members: Map<string, Member[]> | undefined;
  /** What `memberImplementations` found for a callee. */
  private implementations = new Map<string, Passed | undefined>();
  private actionNames: Map<string, string> | undefined;
  /** `actionOf`, by expression and path. */
  private actions = new Map<string, FnNode[] | null>();

  constructor(host: AnalysisHost, sourceFile: Ast.SourceFile, writeCycles: FieldWriteCycles) {
    super(host, sourceFile);
    this.writeCycles = writeCycles;
  }

  // ---------------------------------------------------------------------------
  // Fragment spreads: passing data into another function
  // ---------------------------------------------------------------------------

  protected functionFromDeclaration(node: Ast.Node | undefined, depth = 0): FnNode | undefined {
    if (!node || depth > 4) return undefined;
    const k = this.kind;
    // An overload signature runs its implementation.
    if (this.isFnNode(node)) return node.body ? node : this.implementationOf(node);
    if (node.kind === k.VariableDeclaration) {
      const initializer = (node as Ast.VariableDeclaration).initializer;
      return initializer ? this.functionFromExpression(initializer, depth + 1) : undefined;
    }
    // `export default memo(Details)`.
    if (node.kind === k.ExportAssignment) return this.functionFromExpression((node as Ast.ExportAssignment).expression, depth + 1);
    // `const [run, pending] = useAction(fn)`: calling `run` runs `fn`, and resolves to what it returns.
    if (node.kind === k.BindingElement && node.parent?.kind === k.ArrayBindingPattern && (node.parent as Ast.ArrayBindingPattern).elements[0] === node) {
      const declaration = node.parent.parent;
      const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      const call = initializer && this.skipOuter(initializer);
      if (call?.kind === k.CallExpression && this.isUseAction(call as Ast.CallExpression)) {
        const action = (call as Ast.CallExpression).arguments[0];
        const fn = action && this.unbound(this.skipOuter(action));
        return fn ? this.functionFromExpression(fn, depth + 1) : undefined;
      }
    }
    return undefined;
  }

  /**
   * The name of a function given to `useAction(fn)`: the action is called through `run`,
   * so its parameters get fragments as a named function's do, from what the calls of
   * `run` pass. It goes by the function it is written in and by `run`'s name
   * (`<Component>_<run>`, `<Component>_action` when the tuple is kept whole), with an
   * ordinal when another action of this module goes by the same, so the locals of
   * different functions never collide. Only syntax goes into it.
   */
  protected actionName(fn: FnNode): string | undefined {
    if (!this.actionCall(fn)) return undefined;
    if (!this.actionNames) {
      this.actionNames = new Map();
      const counts = new Map<string, number>();
      this.prepare();
      for (const other of [...this.functions].sort((a, b) => a.pos - b.pos)) {
        const call = this.actionCall(other);
        if (!call) continue;
        const base = `${this.ownerName(other) ?? this.moduleName}_${this.actionRunName(call) ?? 'action'}`;
        const ordinal = (counts.get(base) ?? 0) + 1;
        counts.set(base, ordinal);
        this.actionNames.set(keyOf(other), ordinal > 1 ? `${base}_${ordinal}` : base);
      }
    }
    return this.actionNames.get(keyOf(fn));
  }

  /** The `useAction(fn)` call a function literal is given to. */
  protected actionCall(fn: FnNode): Ast.CallExpression | undefined {
    const k = this.kind;
    if (!this.isFunctionLiteral(fn)) return undefined;
    let node: Ast.Node = fn;
    while (node.parent && (node.parent.kind === k.ParenthesizedExpression || node.parent.kind === k.AsExpression || node.parent.kind === k.SatisfiesExpression)) node = node.parent;
    const call = node.parent;
    if (!call || call.kind !== k.CallExpression || !same((call as Ast.CallExpression).arguments[0], node)) return undefined;
    return this.isUseAction(call as Ast.CallExpression) ? call as Ast.CallExpression : undefined;
  }

  /** `run` in `const [run] = useAction(fn)`. */
  private actionRunName(call: Ast.CallExpression): string | undefined {
    const k = this.kind;
    let held: Ast.Node = call;
    while (held.parent && (held.parent.kind === k.ParenthesizedExpression || held.parent.kind === k.AsExpression || held.parent.kind === k.SatisfiesExpression)) held = held.parent;
    const declaration = held.parent;
    if (declaration?.kind !== k.VariableDeclaration || (declaration as Ast.VariableDeclaration).name.kind !== k.ArrayBindingPattern) return undefined;
    const run = ((declaration as Ast.VariableDeclaration).name as Ast.ArrayBindingPattern).elements[0];
    const name = run?.kind === k.BindingElement ? (run as Ast.BindingElement).name : undefined;
    return name?.kind === k.Identifier ? (name as Ast.Identifier).text : undefined;
  }

  /**
   * The function given to `useAction(fn)` when `expression` is its `run`, however it got
   * here: destructured where `useAction` is called (`const [run] = useAction(fn)`), the
   * tuple kept whole and indexed (`action[0]`) or destructured later (`const [run] =
   * action`), or returned from a hook of the project (`return run`, `return { run, pending }`,
   * `return [run, pending] as const`, `return useAction(fn)`) and taken from its call there.
   * `path` is where in `expression`'s value `run` is (`[0]` for the tuple itself). Only
   * `const` declarations are followed, and a hook only when every `return` hands back
   * the same action.
   */
  private actionOf(expression: Ast.Node, path: readonly (string | number)[] = [], depth = 0): FnNode | undefined {
    const found = this.actionsOf(expression, path, depth);
    return found?.length === 1 ? found[0] : undefined;
  }

  /**
   * The functions given to `useAction(fn)` that `expression` may run (see `actionOf`):
   * also one of several, as a conditional, `??` or `||` holds them, or a hook returns
   * them (`return flag ? remove : archive`, an early `return` of another), with what a
   * hook returns of its parameters taken from what its call passes (`own ?? fallback`
   * with `own` not passed is `fallback`). Undefined when any of them cannot be followed;
   * empty when none runs (`undefined`).
   */
  protected actionsOf(expression: Ast.Node, path: readonly (string | number)[] = [], depth = 0, calls: readonly Ast.CallExpression[] = []): FnNode[] | undefined {
    if (depth > 8) return undefined;
    const memo = `${keyOf(expression)}:${path.join('.')}:${calls.map(keyOf).join(',')}`;
    if (this.actions.has(memo)) return this.actions.get(memo) ?? undefined;
    this.actions.set(memo, null);
    const found = this.actionsOfUncached(expression, path, depth, calls);
    this.actions.set(memo, found ?? null);
    return found;
  }

  private actionsOfUncached(expression: Ast.Node, path: readonly (string | number)[], depth: number, calls: readonly Ast.CallExpression[]): FnNode[] | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    const all = (nodes: readonly Ast.Node[], at: readonly (string | number)[], into: readonly Ast.CallExpression[] = calls): FnNode[] | undefined => {
      const out: FnNode[] = [];
      for (const item of nodes) {
        const found = this.actionsOf(item, at, depth + 1, into);
        if (!found) return undefined;
        for (const fn of found) if (!out.some((other) => same(other, fn))) out.push(fn);
      }
      return out;
    };
    // `undefined`, `null`: no function runs.
    if ((node.kind === k.Identifier && (node as Ast.Identifier).text === 'undefined') || node.kind === k.NullKeyword) return [];
    // `flag ? remove : archive`, `own ?? fallback`.
    const branches = this.valueBranches(node);
    if (branches && node.kind !== k.CallExpression) return all(branches, path);
    if (node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      if (this.isUseAction(call)) {
        if (path.length !== 1 || path[0] !== 0 || !call.arguments[0]) return undefined;
        const action = this.unbound(this.skipOuter(call.arguments[0]));
        if (!action) return undefined;
        if (this.isFunctionLiteral(action)) return [action];
        const fn = action.kind === k.Identifier || action.kind === k.PropertyAccessExpression ? this.functionFromExpression(action) : undefined;
        return fn ? [fn] : undefined;
      }
      // `remove.bind(null)`: the same function, run with another `this` (which `run` does not read). With
      // arguments bound too, what a call passes lands on other parameters: not followed.
      const bound = this.calleeMember(call.expression);
      if (bound?.name === 'bind' && call.arguments.length <= 1 && !path.length) return this.actionsOf(bound.receiver, path, depth + 1, calls);
      if (this.isExternalCall(call)) return undefined;
      // A hook of the project: what each of its `return`s hands back, its parameters being what this call passes. Of every
      // hook the callee may be (`const useIt = flag ? useAdd : useAddDone`), not the one its type was made from.
      // (Not `calleeBodies`, whose following of a member call through what its receiver holds asks every module: a hook's
      // module would depend on all of them, see `foreignHeld`.)
      const hooks = this.hooksCalled(call);
      if (!hooks.length || calls.length > 4) return undefined;
      const returns = hooks.flatMap((hook) => this.returnsOf(hook));
      return returns.length && hooks.every((hook) => this.returnsOf(hook).length) ? all(returns, path, [...calls, call]) : undefined;
    }
    if (node.kind === k.ArrayLiteralExpression) {
      const index = path[0];
      const element = typeof index === 'number' ? (node as Ast.ArrayLiteralExpression).elements[index] : undefined;
      return element && element.kind !== k.SpreadElement ? this.actionsOf(element, path.slice(1), depth + 1, calls) : undefined;
    }
    if (node.kind === k.ObjectLiteralExpression) {
      const name = path[0];
      if (typeof name !== 'string') return undefined;
      for (const property of (node as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.ShorthandPropertyAssignment && this.nameOfProperty((property as Ast.ShorthandPropertyAssignment).name) === name) {
          return this.actionsOf((property as Ast.ShorthandPropertyAssignment).name, path.slice(1), depth + 1, calls);
        }
        if (property.kind === k.PropertyAssignment && this.nameOfProperty((property as Ast.PropertyAssignment).name) === name) {
          return this.actionsOf((property as Ast.PropertyAssignment).initializer, path.slice(1), depth + 1, calls);
        }
      }
      return undefined;
    }
    if (node.kind === k.ElementAccessExpression) {
      const access = node as Ast.ElementAccessExpression;
      const key = this.skipOuter(access.argumentExpression);
      const segment = key.kind === k.NumericLiteral ? Number((key as Ast.NumericLiteral).text)
        : key.kind === k.StringLiteral || key.kind === k.NoSubstitutionTemplateLiteral ? (key as Ast.StringLiteral).text : undefined;
      return segment === undefined ? undefined : this.actionsOf(access.expression, [segment, ...path], depth + 1, calls);
    }
    if (node.kind === k.PropertyAccessExpression) {
      const access = node as Ast.PropertyAccessExpression;
      const name = this.nameOfProperty(access.name);
      return name === undefined ? undefined : this.actionsOf(access.expression, [name, ...path], depth + 1, calls);
    }
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (!declaration) return undefined;
    // A parameter of a hook this is followed into from a call: what the call passes (nothing: no function).
    if (declaration.kind === k.Parameter && !path.length) {
      const owner = declaration.parent;
      const call = [...calls].reverse().find((candidate) => this.calleeBodies(candidate).some((fn) => same(fn, owner)));
      if (!call || (declaration as Ast.ParameterDeclaration).dotDotDotToken || (declaration as Ast.ParameterDeclaration).name.kind !== k.Identifier) return undefined;
      const index = (owner as FnNode).parameters.indexOf(declaration as Ast.ParameterDeclaration);
      const arg = call.arguments[index];
      if (!arg) return (declaration as Ast.ParameterDeclaration).initializer ? this.actionsOf((declaration as Ast.ParameterDeclaration).initializer!, path, depth + 1, calls) : [];
      if (arg.kind === k.SpreadElement) return undefined;
      return this.actionsOf(arg, path, depth + 1, calls.slice(0, calls.indexOf(call)));
    }
    if (declaration.kind === k.VariableDeclaration) {
      const variable = declaration as Ast.VariableDeclaration;
      if (variable.name.kind !== k.Identifier || !variable.initializer || !this.isConstName(variable.name)) return undefined;
      return this.actionsOf(variable.initializer, path, depth + 1, calls);
    }
    if (declaration.kind !== k.BindingElement) return undefined;
    // A name a pattern destructures: the path from the declaration's value down to it.
    const steps: (string | number)[] = [];
    let element: Ast.Node = declaration;
    while (element.kind === k.BindingElement) {
      const binding = element as Ast.BindingElement;
      const pattern = binding.parent;
      if (binding.dotDotDotToken || !pattern) return undefined;
      if (pattern.kind === k.ArrayBindingPattern) steps.unshift((pattern as Ast.ArrayBindingPattern).elements.indexOf(binding));
      else {
        const name = this.nameOfProperty(binding.propertyName ?? binding.name);
        if (name === undefined) return undefined;
        steps.unshift(name);
      }
      element = pattern.parent!;
    }
    if (element.kind !== k.VariableDeclaration) return undefined;
    const variable = element as Ast.VariableDeclaration;
    if (!variable.initializer || !this.isConstName(variable.name)) return undefined;
    return this.actionsOf(variable.initializer, [...steps, ...path], depth + 1, calls);
  }

  /** Whether a function type is the type of `run` in what the runtime's `useAction` returns. */
  /**
   * What `useAction()` is given, with a binding that keeps the function as it is taken off:
   * `remove.bind(null)` is `remove`, and `actions.run.bind(actions)` is the method `run` of
   * `actions`, run with `this` being `actions`. Undefined when the binding changes what the
   * function is called with: arguments bound too (`run.bind(actions, 'urgent')` moves what a call
   * passes to later parameters) or a method bound to another object (`actions.run.bind(other)`).
   */
  private unbound(action: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    if (action.kind !== k.CallExpression) return action;
    const call = action as Ast.CallExpression;
    const bound = this.calleeMember(call.expression);
    if (bound?.name !== 'bind') return action;
    // Function.prototype.bind, not a `bind` of the project's.
    const declaration = this.signatureOf(call).declaration;
    if (!declaration || !isExternalPath(declaration.path)) return action;
    if (call.arguments.length > 1) return undefined;
    const fn = bound.receiver;
    const method = this.calleeMember(fn);
    if (method && method.receiver.kind !== k.Identifier && method.receiver.kind !== k.ThisKeyword) return undefined;
    const member = method && this.declarationOf(method.nameNode);
    if (method && member && this.isFnNode(member) && member.kind !== k.FunctionDeclaration && member.kind !== k.ArrowFunction && member.kind !== k.FunctionExpression) {
      const self = call.arguments[0] && this.skipOuter(call.arguments[0]);
      if (!self || this.text(self) !== this.text(method.receiver)) return undefined;
    }
    return fn;
  }

  private isActionRun(declaration: Ast.Node | undefined): boolean {
    const k = this.kind;
    let node = declaration?.parent;
    for (let depth = 0; node && depth < 8; depth++, node = node.parent) {
      if (node.kind === k.FunctionDeclaration || node.kind === k.MethodSignature || node.kind === k.MethodDeclaration ||
          node.kind === k.PropertySignature || node.kind === k.VariableDeclaration) {
        const name = (node as Ast.FunctionDeclaration).name;
        return !!name && this.nameOfProperty(name) === USE_ACTION;
      }
    }
    return false;
  }

  /**
   * A call of the runtime's `useAction`, imported from the generated module or from the
   * runtime itself. It is recognised by its symbol: what `run` resolves to is what the
   * function given returns, so reads of it select fields like reads of that value.
   */
  private isUseAction(call: Ast.CallExpression): boolean {
    if (this.generatedEntry(call) === USE_ACTION) return true;
    const callee = this.skipOuter(call.expression);
    if (callee.kind !== this.kind.Identifier) return false;
    let symbol = this.symbolAt(callee);
    if (!symbol) return false;
    if (symbol.flags & this.host.backend.sync.SymbolFlags.Alias) symbol = this.facts.aliased(symbol);
    return symbol.name === USE_ACTION && symbol.declarations.some((declaration) => tactiqlPackageOf(declaration.path) === '@tactiql/runtime');
  }

  /**
   * Follows a function value to its implementation, through wrappers like `memo(fn)`.
   * Only wrappers declared outside the project are seen through: they cannot know the
   * schema, so all they can do is pass props on. A wrapper written in the project may
   * rename or inject props, so the function it returns is what gets called.
   */
  protected functionFromExpression(expression: Ast.Node, depth = 0): FnNode | undefined {
    if (depth > 4) return undefined;
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (this.isFunctionLiteral(node)) return node;
    // The `run` of a `useAction(fn)`, kept or handed back by a hook: it runs `fn`.
    if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
      const action = this.actionOf(node);
      if (action) return action;
    }
    if (node.kind === k.CallExpression) {
      // A higher-order component of the project that renders what it wraps with its props.
      const wrapped = this.transparentlyWrapped(node as Ast.CallExpression);
      if (wrapped) return this.functionFromExpression(wrapped, depth + 1);
      if (!this.isExternalCall(node as Ast.CallExpression)) return undefined;
      // `lazy(() => import('./Details'))`: the component the loader loads.
      const lazy = this.lazyComponent(node as Ast.CallExpression);
      if (lazy) return lazy === 'unread' ? undefined : lazy.fn;
      for (const arg of (node as Ast.CallExpression).arguments) {
        // `useMemo(() => pick(kind))`: its value is what the function returns, not the function;
        // `lazy(() => import('./Item'))`: not the loader.
        if (this.makesFunction(arg) || (this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(arg))).length && !this.passesThrough(arg, node as Ast.CallExpression))) return undefined;
        const fn = this.functionFromExpression(arg, depth + 1);
        if (fn) return fn;
      }
      return undefined;
    }
    if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression) {
      const nameNode = node.kind === k.Identifier ? node : (node as Ast.PropertyAccessExpression).name;
      return this.functionFromDeclaration(this.declarationOf(nameNode), depth + 1);
    }
    return undefined;
  }

  /**
   * The component a higher-order component of the project wraps, when the call is one
   * that renders it with the same props: `withLogging(Item)` where `withLogging(Inner)`
   * returns a function `(props) => ... <Inner {...props} /> ...` that uses `props` for
   * nothing else. It then stands for the component itself, fragments included.
   */
  private transparentlyWrapped(call: Ast.CallExpression): Ast.Node | undefined {
    const k = this.kind;
    // A callee that may be several functions is no wrapper the checker's one names (`make()` of `const { make } = a ?? b`).
    const callee = this.skipOuter(call.expression);
    if (callee.kind === k.Identifier ? this.valueBodies(callee) !== undefined : this.typeOnlyCallee(call)) return undefined;
    const declaration = this.signatureOf(call).declaration;
    if (!declaration || isExternalPath(declaration.path)) return undefined;
    const outer = declaration.resolve() as FnNode | undefined;
    if (!outer || !this.isFnNode(outer)) return undefined;
    const returned = this.returnedExpressions(outer);
    if (!returned || returned.length !== 1) return undefined;
    const inner = this.skipOuter(returned[0]!);
    if (!this.isFunctionLiteral(inner)) return undefined;
    const props = (inner as FnNode).parameters[0]?.name;
    if (!props || props.kind !== k.Identifier || (inner as FnNode).parameters.length > 2) return undefined;
    const name = (props as Ast.Identifier).text;
    let uses = 0;
    let rendered: number | undefined;
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.Identifier && (node as Ast.Identifier).text === name && !same(node, props)) uses++;
      if (node.kind === k.JsxSelfClosingElement || node.kind === k.JsxOpeningElement) {
        const element = node as Ast.JsxSelfClosingElement;
        const [attribute, ...rest] = element.attributes.properties;
        const spread = attribute?.kind === k.JsxSpreadAttribute ? this.skipOuter((attribute as Ast.JsxSpreadAttribute).expression) : undefined;
        if (!rest.length && spread?.kind === k.Identifier && (spread as Ast.Identifier).text === name && element.tagName.kind === k.Identifier) {
          const tag = this.declarationOf(element.tagName);
          const index = outer.parameters.findIndex((parameter) => same(parameter, tag));
          if (index >= 0) rendered = index;
        }
      }
      node.forEachChild(visit);
    };
    if ((inner as FnNode).body) visit((inner as FnNode).body!);
    return uses === 1 && rendered !== undefined ? call.arguments[rendered] : undefined;
  }

  /**
   * `Titled` held in `const Titled = withTitle(Item)`, where `Item` gets fragments: a
   * higher-order component the compiler does not see through, for messages.
   */
  private wrapperOf(expression: Ast.Node): { call: string; wrapped: string } | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    const held = node.kind === k.Identifier ? this.declarationOf(node) : undefined;
    if (held?.kind !== k.VariableDeclaration) return undefined;
    const initializer = (held as Ast.VariableDeclaration).initializer && this.skipOuter((held as Ast.VariableDeclaration).initializer!);
    if (initializer?.kind !== k.CallExpression) return undefined;
    for (const arg of (initializer as Ast.CallExpression).arguments) {
      const fn = this.functionFromExpression(arg);
      if (fn && this.host.entryFor(fn)) return { call: this.text(initializer).split('\n')[0]!, wrapped: this.text(arg) };
    }
    return undefined;
  }

  /** A call of a function declared outside the project's own code (a library, a `.d.ts`). */
  protected isExternalCall(call: Ast.CallExpression): boolean {
    const declaration = this.signatureOf(call).declaration;
    return !declaration || isExternalPath(declaration.path);
  }

  protected calleeFunction(node: CallLike): FnNode | undefined {
    const k = this.kind;
    // `const Logged = withLogging(Item)`: rendering it renders `Item`.
    const named = this.skipOuter(this.isCallLike(node) ? node.expression : node.tagName);
    const held = named.kind === k.Identifier ? this.declarationOf(named) : undefined;
    if (held?.kind === k.VariableDeclaration && this.isConstName((held as Ast.VariableDeclaration).name)) {
      const initializer = (held as Ast.VariableDeclaration).initializer;
      const wrapped = initializer && this.skipOuter(initializer).kind === k.CallExpression
        ? this.transparentlyWrapped(this.skipOuter(initializer) as Ast.CallExpression)
        : undefined;
      if (wrapped) return this.functionFromExpression(wrapped);
    }
    const declaration = this.signatureOf(node).declaration;
    if (
      declaration &&
      !isPackagePath(declaration.path) &&
      (declaration.kind === k.FunctionDeclaration ||
        declaration.kind === k.FunctionExpression ||
        declaration.kind === k.ArrowFunction ||
        declaration.kind === k.MethodDeclaration)
    ) {
      const fn = declaration.resolve() as FnNode | undefined;
      // An overload signature runs its implementation.
      const body = fn && this.implementationOf(fn);
      if (body) return body;
    }
    // Wrapped components (`memo`, `forwardRef`, ...) resolve to the wrapper's signature.
    const callee = this.isCallLike(node) ? node.expression : node.tagName;
    return this.functionFromExpression(callee);
  }

  protected jsxAttributes(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement): Map<string, Ast.Node> {
    const k = this.kind;
    const out = new Map<string, Ast.Node>();
    for (const attribute of node.attributes.properties) {
      if (attribute.kind !== k.JsxAttribute) continue;
      const { name, initializer } = attribute as Ast.JsxAttribute;
      if (name.kind !== k.Identifier || !initializer || initializer.kind !== k.JsxExpression) continue;
      const expression = (initializer as Ast.JsxExpression).expression;
      if (expression) out.set((name as Ast.Identifier).text, expression);
    }
    return out;
  }

  /** Expressions written as children of a JSX element: together they are its `children` prop. */
  protected jsxChildren(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement): Ast.Node[] {
    const k = this.kind;
    if (node.kind !== k.JsxOpeningElement) return [];
    const out: Ast.Node[] = [];
    for (const child of (node.parent as Ast.JsxElement).children) {
      if (child.kind !== k.JsxExpression) continue;
      const expression = (child as Ast.JsxExpression).expression;
      if (expression) out.push(expression);
    }
    return out;
  }

  /**
   * What property `name` of an object may hold, as far as the object is written out in
   * this module: in a literal, the last thing that defines it (a property, a shorthand,
   * a method, what a getter returns, a key the checker types as that literal, a spread
   * of another such object), through `const` bindings, both branches of a conditional
   * and the objects a visible function of this module returns. `params`: the part of a parameter it is. `unknown`: something the
   * compiler cannot see into that may define it. `definite`: it surely defines it, so a
   * spread of it replaces what came before.
   */
  protected propertyValues(expression: Ast.Node, name: string, depth = 0, binding?: Ast.Node): PropertyValues {
    const k = this.kind;
    const node = this.skipOuter(expression);
    const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    const merge = (a: PropertyValues, b: PropertyValues, definite: boolean): PropertyValues =>
      ({ values: [...a.values, ...b.values], params: [...a.params, ...b.params], unknown: a.unknown ?? b.unknown, definite });
    if (depth > 8) return { ...none, unknown: node };
    if (name === ELEMENT) return this.elementValues(node, depth);
    if (node.kind === k.ObjectLiteralExpression) {
      let state = none;
      for (const property of (node as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.SpreadAssignment) {
          const inner = this.propertyValues((property as Ast.SpreadAssignment).expression, name, depth + 1);
          if (inner.definite) state = inner;
          else if (inner.values.length || inner.params.length || inner.unknown) state = merge(state, inner, state.definite);
          continue;
        }
        const key = (property as Ast.PropertyAssignment).name;
        let names = this.nameOfProperty(key) === undefined ? undefined : [this.nameOfProperty(key)!];
        if (!names && key?.kind === k.ComputedPropertyName) names = this.computedNames((key as Ast.ComputedPropertyName).expression);
        if (names && !names.includes(name)) continue;
        if (!names || names.length > 1) {
          // `{ [key]: f }`: may be this property, or another.
          state = merge(state, { ...none, unknown: key ?? property }, state.definite);
          continue;
        }
        if (property.kind === k.PropertyAssignment) state = { ...none, values: [(property as Ast.PropertyAssignment).initializer], definite: true };
        else if (property.kind === k.ShorthandPropertyAssignment) state = { ...none, values: [(property as Ast.ShorthandPropertyAssignment).name], definite: true };
        else if (property.kind === k.MethodDeclaration) state = { ...none, values: [property], definite: true };
        else if (property.kind === k.GetAccessor) {
          const returned = this.returnedExpressions(property as Ast.GetAccessorDeclaration);
          state = returned ? { ...none, values: returned, definite: true } : { ...none, unknown: property, definite: true };
        }
      }
      return state;
    }
    if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      const a = this.propertyValues(conditional.whenTrue, name, depth + 1);
      const b = this.propertyValues(conditional.whenFalse, name, depth + 1);
      return merge(a, b, a.definite && b.definite);
    }
    if (node.kind === k.NewExpression) {
      // `new Circle()`: the member of that name of the class, or of the nearest class of the project it extends,
      // and what the project writes there afterwards (`r.render = f`, `Circle.prototype.render = f`, a prototype set).
      const found = this.classMember(this.classesOf(this.skipOuter((node as Ast.NewExpression).expression)), name);
      if (found) {
        // `render = (todo) => ...`: a field each instance holds itself, which nothing written onto a prototype reaches.
        const own = found !== 'unknown' && !Array.isArray(found) && (found as Ast.Node).parent?.kind === k.PropertyDeclaration;
        const written = this.writtenMembers(node as Ast.NewExpression, name, depth, binding, own);
        if (found === 'unknown') return { ...none, unknown: node };
        return { ...none, values: [...(Array.isArray(found) ? found : [found as Ast.Node]), ...written.values], unknown: written.unknown, definite: !written.values.length && !written.unknown };
      }
    }
    if (node.kind === k.CallExpression) {
      // `Object.assign({ n: 1 }, { render })`: the last of the objects merged that has it.
      const assign = this.calleeMember((node as Ast.CallExpression).expression);
      if (assign?.name === 'assign' && this.isGlobalObject(assign.receiver, 'Object')) {
        let state: PropertyValues = none;
        for (const arg of [...(node as Ast.CallExpression).arguments].reverse()) {
          if (arg.kind === k.SpreadElement) return { ...none, unknown: node };
          const inner = this.propertyValues(arg, name, depth + 1);
          state = merge(state, inner, inner.definite);
          if (inner.definite) return state;
        }
        return state;
      }
      // `makeOptions()`, `columnsOf()` of another module: what the objects the function returns hold.
      const held = this.returnedHolds(node as Ast.CallExpression, name, depth);
      if (held) return held;
    }
    const param = this.paramPathOf(node);
    if (param) return { ...none, params: [{ ...param, path: [...param.path, name] }] };
    // `instances.shared` of `import * as instances`: the `const` of that module it names.
    if (node.kind === k.PropertyAccessExpression && this.isNamespaceImport(this.skipOuter((node as Ast.PropertyAccessExpression).expression))) {
      const foreign = this.foreignHeld(this.declarationOf((node as Ast.PropertyAccessExpression).name), node, name, depth);
      if (foreign) return foreign;
    }
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      if (declaration?.kind === k.VariableDeclaration && declaration.getSourceFile().fileName === this.file) {
        const held = this.heldValues(declaration as Ast.VariableDeclaration, name, depth);
        if (held) return held.unknown && same(held.unknown, (declaration as Ast.VariableDeclaration).name) ? { ...held, unknown: node } : held;
      }
      const foreign = this.foreignHeld(declaration, node, name, depth);
      if (foreign) return foreign;
      const registry = declaration && this.importedRegistry(declaration);
      if (registry) return this.propertyValues(registry, name, depth + 1);
      // The state of `useState`, a computed key in a pattern: what it may hold.
      const bound = declaration && declaration.getSourceFile().fileName === this.file ? this.boundValues(declaration, depth) : undefined;
      if (bound) {
        let state: PropertyValues = { ...none, params: bound.params.map((param) => ({ ...param, path: [...param.path, name] })), unknown: bound.unknown };
        for (const value of bound.values) state = merge(state, this.propertyValues(value, name, depth + 1), false);
        return state;
      }
      // `const [head] = columns`, `for (const column of columns)`: what is there in the list or object.
      const source = declaration && declaration.getSourceFile().fileName === this.file &&
        (declaration.kind === k.BindingElement || declaration.kind === k.VariableDeclaration) ? this.bindingSource(declaration) : undefined;
      if (source && !('param' in source)) {
        // (What it cannot see into is reported at the name, where it is used.)
        const found = this.valuesAlong(source.expression, [...source.path, name], depth + 1);
        return found.unknown ? { ...found, unknown: node } : found;
      }
    }
    // `columns[i].cell`, `cellByKey[key]`, `columns.find(...)!.cell`, `config.columns`: the property of each value it may pick.
    const picked = this.pickedValues(node, depth);
    if (picked) {
      let state: PropertyValues = { ...none, params: picked.params.map((param) => ({ ...param, path: [...param.path, name] })), unknown: picked.unknown };
      for (const value of picked.values) state = merge(state, this.propertyValues(value, name, depth + 1), false);
      return state;
    }
    // Anything else may define it when its type has it, or says nothing about it (`any`).
    const type = this.withoutNullish(this.typeAt(node));
    const loose = !!(type.flags & (this.host.backend.sync.TypeFlags.Any | this.host.backend.sync.TypeFlags.Unknown));
    return loose || this.facts.propertySymbol(type, name) ? { ...none, unknown: node } : none;
  }

  /**
   * What a `const` another module declares holds at a name (`export const shared = new Base()`, imported, re-exported
   * or read through a namespace), asked of that module (`heldValues`), for `propertyValues`. Writes onto it may be in any
   * module, also one this module does not reach through imports (`Object.setPrototypeOf(shared, Done.prototype)` there):
   * the result depends on all of them. Undefined for any other declaration.
   */
  private foreignHeld(declaration: Ast.Node | undefined, node: Ast.Node, name: string, depth: number): PropertyValues | undefined {
    if (declaration?.kind !== this.kind.VariableDeclaration) return undefined;
    const file = declaration.getSourceFile().fileName;
    if (file === this.file || isExternalPath(file)) return undefined;
    const held = this.host.heldValues(declaration as Ast.VariableDeclaration, name, depth);
    if (!held) return undefined;
    this.typeDispatched = true;
    return held.unknown && same(held.unknown, (declaration as Ast.VariableDeclaration).name) ? { ...held, unknown: node } : held;
  }

  /** Whether an expression is the name of a namespace import (`import * as instances from './instances'`). */
  private isNamespaceImport(node: Ast.Node): boolean {
    if (node.kind !== this.kind.Identifier) return false;
    const symbol = this.symbolAt(node);
    return !!symbol?.declarations.some((handle) => handle.resolve()?.kind === this.kind.NamespaceImport);
  }

  /**
   * What a `const` of this module holds at a name, for `propertyValues` here and in modules that import it: what
   * its initializer holds (a ref's: what it is made with and what is assigned to it). Unknown (its name) where this
   * module writes into it, or another module may (an exported registry another module fills). Undefined for any
   * other declaration.
   */
  heldValues(variable: Ast.VariableDeclaration, name: string, depth: number): PropertyValues | undefined {
    if (!variable.initializer || !this.isConstName(variable.name)) return undefined;
    // `ref.current` of `const ref = useRef(renderDone)`: what it is made with, and what is assigned to it.
    const ref = name === 'current' ? this.refValues(variable) : undefined;
    if (ref) return ref;
    // An object this module writes into (`cells.done = ...`), or another module may (`registry.cell = ...` there):
    // see `importedRegistry`. What it holds is not all written in its literal.
    // (Not a write onto an instance made here that `writtenMembers` follows: `const r = new Base(); r.render = f`, in any
    // module and through any name of its type, also a function it is handed to that sets its prototype.)
    const made = this.skipOuter(variable.initializer).kind === this.kind.NewExpression;
    if (this.assignedWrite(variable, made) ||
      (!made && variable.name.kind === this.kind.Identifier && this.exportedAs(variable) !== undefined && this.host.listWriter(variable))) {
      return { values: [], params: [], unknown: variable.name, definite: false };
    }
    return this.propertyValues(variable.initializer, name, depth + 1, variable);
  }

  /**
   * The elements a list may hold, for `propertyValues` with `ELEMENT`: those of an array
   * literal (and of arrays spread into it), of a `const` holding one, of either branch
   * of a conditional, and any element of a parameter path. Anything else is unknown.
   */
  /**
   * What the values a function of the project returns hold at `name` (`ELEMENT`: a list's
   * items), asked of the function's own module (see `returnedValues`). Undefined for a call
   * of a library function, of several functions, or of one whose every way out is no `return`.
   */
  private returnedHolds(call: Ast.CallExpression, name: string, depth: number): PropertyValues | undefined {
    if (this.isExternalCall(call)) return undefined;
    const [fn, ...others] = this.calleeBodies(call);
    if (!fn || others.length) return undefined;
    return fn.getSourceFile().fileName === this.file ? this.returnedValues(fn, name, depth) : this.host.returnedValues(fn, name, depth);
  }

  /**
   * What the values a function of this module returns hold at `name` (`ELEMENT`: a list's
   * items), as `propertyValues` finds it. Its own parameters mean nothing where it is called:
   * a value read through one is unknown.
   */
  returnedValues(fn: FnNode, name: string, depth: number): PropertyValues | undefined {
    // A generator's items are what it yields (`yield A`, and the items of `yield* list`), not what it returns.
    if ((fn as Ast.FunctionDeclaration).asteriskToken) return this.yieldedValues(fn, name, depth);
    const returned = this.returnedExpressions(fn);
    if (!returned) return undefined;
    let state: PropertyValues | undefined;
    for (const value of returned) {
      const inner = this.propertyValues(value, name, depth + 1);
      const found: PropertyValues = inner.params.length ? { values: [], params: [], unknown: value, definite: false } : inner;
      state = state ? { values: [...state.values, ...found.values], params: [], unknown: state.unknown ?? found.unknown, definite: state.definite && found.definite } : found;
    }
    return state ?? { values: [], params: [], unknown: undefined, definite: false };
  }

  /** For `returnedValues`: the items a generator yields (`ELEMENT`); anything else it hands out is unknown. */
  private yieldedValues(fn: FnNode, name: string, depth: number): PropertyValues {
    const k = this.kind;
    const state: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    if (name !== ELEMENT || !fn.body) return { ...state, unknown: fn };
    const visit = (node: Ast.Node) => {
      if (this.isFunctionBoundary(node)) return;
      if (node.kind === k.YieldExpression) {
        const yielded = node as Ast.YieldExpression;
        if (!yielded.expression) return;
        if (yielded.asteriskToken) {
          const inner = this.propertyValues(yielded.expression, ELEMENT, depth + 1);
          state.values.push(...inner.values);
          // Its own parameters mean nothing where it is called (see `returnedValues`).
          state.unknown ??= inner.params.length ? yielded.expression : inner.unknown;
        } else state.values.push(yielded.expression);
      }
      node.forEachChild(visit);
    };
    fn.body.forEachChild(visit);
    return state;
  }

  private elementValues(node: Ast.Node, depth: number): PropertyValues {
    const k = this.kind;
    const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    const merge = (a: PropertyValues, b: PropertyValues): PropertyValues =>
      ({ values: [...a.values, ...b.values], params: [...a.params, ...b.params], unknown: a.unknown ?? b.unknown, definite: false });
    if (node.kind === k.ArrayLiteralExpression) {
      let state = none;
      for (const element of (node as Ast.ArrayLiteralExpression).elements) {
        if (element.kind === k.SpreadElement) state = merge(state, this.propertyValues((element as Ast.SpreadElement).expression, ELEMENT, depth + 1));
        else if (element.kind !== k.OmittedExpression) state = merge(state, { ...none, values: [element] });
      }
      return state;
    }
    if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      return merge(this.propertyValues(conditional.whenTrue, ELEMENT, depth + 1), this.propertyValues(conditional.whenFalse, ELEMENT, depth + 1));
    }
    const param = this.paramPathOf(node);
    if (param) return { ...none, params: [{ ...param, path: [...param.path, ELEMENT] }] };
    // `[...handlers]`, `for (const [key, fn] of handlers)` of a `const` Map written out: its pairs as written.
    if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression) {
      const pairs = this.mapValues(node, undefined, 'pair');
      if (pairs) return pairs;
    }
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      if (declaration?.kind === k.VariableDeclaration && declaration.getSourceFile().fileName === this.file) {
        const variable = declaration as Ast.VariableDeclaration;
        if (variable.initializer && this.isConstName(variable.name) && !this.mutatedList(variable) &&
            !(variable.name.kind === this.kind.Identifier && this.exportedAs(variable) !== undefined && this.host.listWriter(variable))) {
          return this.propertyValues(variable.initializer, ELEMENT, depth + 1);
        }
      }
      const registry = declaration && this.importedRegistry(declaration);
      if (registry) return this.propertyValues(registry, ELEMENT, depth + 1);
    }
    if (depth < 8 && node.kind === k.CallExpression) {
      const derived = this.derivedElements(node as Ast.CallExpression, depth);
      if (derived) return derived;
      // `useColumns()`, `sortersOf()` of another module: the items of the lists the function returns.
      const held = this.returnedHolds(node as Ast.CallExpression, ELEMENT, depth);
      if (held) return held;
    }
    const picked = this.pickedValues(node, depth);
    if (picked) {
      let state: PropertyValues = { ...none, params: picked.params.map((param) => ({ ...param, path: [...param.path, ELEMENT] })), unknown: picked.unknown };
      for (const value of picked.values) state = merge(state, this.elementValues(this.skipOuter(value), depth + 1));
      return state;
    }
    // Any other list, Map, Set or iterator: what it hands out is out of sight. (Not "nothing": a call of what it holds
    // would select nothing then, see `spreadCallees`.)
    return this.isListValue(node) || this.isIterable(node) ? { ...none, unknown: node } : none;
  }

  /** Whether a value may hand out items when iterated, other than a string: a Map, a Set, an iterator, a generator, anything with `[Symbol.iterator]`. */
  private isIterable(node: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.checker.getNonNullableType(this.typeAt(node));
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    return members.some((member) => {
      if (member.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;
      if (member.flags & TypeFlags.StringLike || !(member.flags & TypeFlags.Object)) return false;
      return this.checker.getPropertiesOfType(member).some((property) => /^__@(?:iterator|asyncIterator)\b/.test(property.name) || property.name === 'next');
    });
  }

  /**
   * The elements of a list another one is made from, for `elementValues`: the same
   * elements (`filter`, `slice`, `toSorted`, `concat`, `Array.from(list)`, ...), what the
   * callback of `map` returns (`columns.map((column) => column.cell)`, whose parameter
   * is followed to the list's elements by `bindersOf`), the values of an object
   * (`Object.values(cellByKey)`). Undefined for any other call.
   */
  private derivedElements(call: Ast.CallExpression, depth: number): PropertyValues | undefined {
    const k = this.kind;
    const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    const merge = (a: PropertyValues, b: PropertyValues): PropertyValues =>
      ({ values: [...a.values, ...b.values], params: [...a.params, ...b.params], unknown: a.unknown ?? b.unknown, definite: false });
    const mapped = (list: Ast.Node, callback: Ast.Node | undefined): PropertyValues => {
      const fn = callback && this.skipOuter(callback);
      if (!fn) return this.propertyValues(list, ELEMENT, depth + 1);
      const returned = this.isFunctionLiteral(fn) ? this.returnedExpressions(fn) : undefined;
      return returned ? { ...none, values: returned } : { ...none, unknown: fn };
    };
    const member = this.calleeMember(call.expression);
    if (!member?.name) return undefined;
    if (this.isGlobalObject(member.receiver, 'Object')) {
      const [object] = call.arguments;
      if (!object || call.arguments.length !== 1) return undefined;
      if (member.name === 'values') return this.objectValues(object, depth);
      // `Object.keys`: strings.
      if (member.name === 'keys') return none;
      return undefined;
    }
    if (this.isGlobalObject(member.receiver, 'Array') && member.name === 'from' && call.arguments[0]) {
      return mapped(call.arguments[0], call.arguments[1]);
    }
    // `handlers.values()`, `handlers.entries()`, `handlers.keys()` of a `const` Map written out.
    if ((member.name === 'values' || member.name === 'entries' || member.name === 'keys') && !call.arguments.length) {
      const held = this.mapValues(member.receiver, undefined, member.name === 'values' ? 1 : member.name === 'keys' ? 0 : 'pair');
      if (held) return held;
    }
    if (!this.isListValue(member.receiver)) return undefined;
    // `list.values()`: its elements; `list.keys()`: numbers. (`list.entries()`: pairs, see `valuesAlong`.)
    if (member.name === 'values' && !call.arguments.length) return this.propertyValues(member.receiver, ELEMENT, depth + 1);
    if (member.name === 'keys' && !call.arguments.length) return none;
    if (SAME_ELEMENTS.has(member.name)) {
      let state = this.propertyValues(member.receiver, ELEMENT, depth + 1);
      if (member.name === 'concat') {
        for (const arg of call.arguments) {
          state = merge(state, this.isListValue(arg) ? this.propertyValues(arg, ELEMENT, depth + 1) : { ...none, values: [arg] });
        }
      }
      return state;
    }
    if (member.name === 'map') return mapped(member.receiver, call.arguments[0]);
    return undefined;
  }

  /**
   * `Object`, `Array`, `Promise`, `undefined`: the global of that name, not a binding of the project's (a parameter named
   * `undefined`, a local `JSON`) or an import of a package's (`import { Promise } from 'bluebird'`). The name's value is
   * declared by no file (`undefined`), or by a library's at the global scope: a default lib, the DOM's, `@types/node`'s.
   * By the value's declaration (`declare var Promise`), so a project's `declare global { interface Promise<T> }` does not
   * make it the project's. Not resolved to a node: what the checker says of the name, in this file (QA13 #3, #17).
   */
  protected isGlobalObject(node: Ast.Node, name: string): boolean {
    const inner = this.skipOuter(node);
    if (inner.kind !== this.kind.Identifier || (inner as Ast.Identifier).text !== name) return false;
    const symbol = this.symbolAt(inner);
    if (!symbol) return true;
    // Imported: a module's export, which an identifier reaches only by an import.
    if (symbol.flags & this.host.backend.sync.SymbolFlags.Alias) return false;
    const handle = symbol.valueDeclaration ?? symbol.declarations[0];
    return !handle || isExternalPath(handle.path);
  }

  /** What any property of an object may hold: each property its type has, as `propertyValues` finds it. */
  private objectValues(object: Ast.Node, depth: number): PropertyValues {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.withoutNullish(this.typeAt(object));
    let state: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    // Properties the type does not list (an index signature, `any`) may hold anything.
    if (this.isLoose(type) || type.flags & (TypeFlags.Any | TypeFlags.Unknown) ||
        this.checker.getIndexInfosOfType(type).length) state.unknown = object;
    for (const property of this.checker.getPropertiesOfType(type)) {
      const found = this.propertyValues(object, property.name, depth + 1);
      state = { values: [...state.values, ...found.values], params: [...state.params, ...found.params], unknown: state.unknown ?? found.unknown, definite: false };
    }
    return state;
  }

  /**
   * What a `const` Map of this module written out with its entries holds under the keys an
   * expression may be (`byName.get(kind)` of `new Map([['text', renderText], ['done',
   * renderDone]])`): the values of the entries with one of those keys, of every entry when
   * the compiler cannot tell the key. Unknown for a Map that is changed or handed on (`set`,
   * `delete`, passed to a function, exported) or written another way; undefined for a
   * receiver that is no such `const`.
   */
  /** `unknown` for `mapValues`, `refValues`, `boundValues`, remembering why for the error (see `reportUnresolved`). */
  private lostKept(node: Ast.Node, why: string): PropertyValues {
    this.keptLost.set(keyOf(node), why);
    return { values: [], params: [], unknown: node, definite: false };
  }

  /** Where a name is used, for `lostKept`: `"ref" is handed on at a.ts:3:5 (\`keep(ref)\`)`. */
  protected usedAt(name: string, how: string, node: Ast.Node): string {
    return `"${name}" is ${how} at ${this.host.position(node)} (\`${this.foreignText(node)}\`)`;
  }

  private mapValues(receiver: Ast.Node, key: Ast.Node | undefined, part: 0 | 1 | 'pair' = 1): PropertyValues | undefined {
    const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    const entries = this.constMapEntries(receiver);
    if (!entries || !('pairs' in entries)) return entries;
    const keys = key && this.keysOf(key, key, false);
    const out: PropertyValues = { ...none, values: [] };
    for (const { pair, key: literal, parts } of entries.pairs) {
      if (keys && literal !== undefined && !keys.includes(literal)) continue;
      out.values.push(part === 'pair' ? pair : parts[part]!);
    }
    return out;
  }

  /**
   * The entries of a `const` Map of the project written out (`new Map([['text', renderText], ...])`) that only reads
   * use (`get`, `has`, `size`, what lists its entries, iterating it: `for…of`, a spread, `Array.from`), here or, exported,
   * in every module that can name it: each pair as written, with its key when that is a literal. `unknown` (with why)
   * for one changed, handed on or not written out; undefined for anything that is no such `const`.
   */
  private constMapEntries(receiver: Ast.Node): { pairs: { pair: Ast.Node; key: string | undefined; parts: readonly Ast.Node[] }[] } | PropertyValues | undefined {
    const k = this.kind;
    const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    const node = this.skipOuter(receiver);
    // Its name, or `defs.handlers` of `import * as defs`.
    const named = node.kind === k.Identifier ? node
      : node.kind === k.PropertyAccessExpression && this.isNamespaceImport(this.skipOuter((node as Ast.PropertyAccessExpression).expression))
        ? (node as Ast.PropertyAccessExpression).name : undefined;
    const variable = named && this.declarationOf(named);
    if (variable?.kind !== k.VariableDeclaration) return undefined;
    const home = variable.getSourceFile().fileName;
    const foreign = home !== this.file;
    if (foreign && isExternalPath(home)) return undefined;
    const { initializer, name } = variable as Ast.VariableDeclaration;
    const made = initializer && this.skipOuter(initializer);
    if (made?.kind !== k.NewExpression || name.kind !== k.Identifier || !this.isConstName(name) ||
        !this.isGlobalObject((made as Ast.NewExpression).expression, 'Map')) return undefined;
    const [list, ...more] = (made as Ast.NewExpression).arguments ?? [];
    const entries = list && this.skipOuter(list);
    const label = (name as Ast.Identifier).text;
    if (more.length || entries?.kind !== k.ArrayLiteralExpression) return this.lostKept(made, `${this.usedAt(label, 'made', made)} of entries the compiler does not see written out`);
    // Only read: `get`, `has`, `size`, and what lists its entries; here, or (exported) in every module that can name it.
    const exported = foreign || this.exportedAs(variable as Ast.VariableDeclaration) !== undefined;
    // (What another module does with it is part of what it holds, also one this module does not import.)
    if (exported) this.typeDispatched = true;
    const use = exported ? this.host.mapUse(variable as Ast.VariableDeclaration) : this.mapUseIn(variable as Ast.VariableDeclaration);
    if (use === 'unseen') return { ...none, unknown: node };
    if (use) return this.lostKept(use.node, `${this.usedAt(label, use.changed ? 'changed' : 'handed on', use.node)}, so the functions it holds are not all the ones written where it is declared`);
    const pairs: { pair: Ast.Node; key: string | undefined; parts: readonly Ast.Node[] }[] = [];
    for (const element of (entries as Ast.ArrayLiteralExpression).elements) {
      const pair = this.skipOuter(element);
      const parts = pair.kind === k.ArrayLiteralExpression ? (pair as Ast.ArrayLiteralExpression).elements : undefined;
      if (!parts || parts.length !== 2 || parts.some((part) => part.kind === k.SpreadElement)) return this.lostKept(element, `${this.usedAt(label, 'given an entry', element)} the compiler does not see written out`);
      const written = this.skipOuter(parts[0]!);
      const key = written.kind === k.StringLiteral || written.kind === k.NoSubstitutionTemplateLiteral || written.kind === k.NumericLiteral
        ? (written as Ast.StringLiteral).text : undefined;
      pairs.push({ pair, key, parts });
    }
    return { pairs };
  }

  /** Whether an expression is iterated where it is written, and only read: `for (… of it)`, `[...it]`, `Array.from(it)` (whose mapping function is followed like any callback). */
  private iteratedAt(reference: Ast.Node): boolean {
    const k = this.kind;
    let node = reference;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const parent = node.parent;
    if (!parent) return false;
    if (parent.kind === k.ForOfStatement) return same((parent as Ast.ForOfStatement).expression, node);
    if (parent.kind === k.SpreadElement) return parent.parent?.kind === k.ArrayLiteralExpression;
    if (parent.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], node)) {
      const member = this.calleeMember((parent as Ast.CallExpression).expression);
      return member?.name === 'from' && this.isGlobalObject(member.receiver, 'Array');
    }
    return false;
  }

  /**
   * The first use of a `const` Map in this module that is not a read (`get`, `has`, `size`, what lists its entries, an
   * `export { handlers }`): a call that changes it (`set`, `delete`, `clear`), or where it is handed on. `unseen` when
   * the compiler cannot list its names here. For `mapValues`, here and (`Host.mapUse`) in the modules that can name it.
   */
  mapUseIn(variable: Ast.VariableDeclaration): { node: Ast.Node; changed: boolean } | 'unseen' | undefined {
    const k = this.kind;
    const references = this.namesOf(variable);
    if (!references) return 'unseen';
    for (const reference of references) {
      const parent = reference.parent;
      if (parent?.kind === k.ExportSpecifier) continue;
      const method = parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, reference) ? (parent as Ast.PropertyAccessExpression).name.text : undefined;
      if (method !== undefined && MAP_READS.has(method)) continue;
      // Iterated: `for (const [key, fn] of handlers)`, `[...handlers]`, `Array.from(handlers)`.
      if (this.iteratedAt(reference)) continue;
      const use = method !== undefined && parent.parent?.kind === k.CallExpression ? parent.parent : this.callAround(reference) ?? reference;
      return { node: use, changed: method === 'set' || method === 'delete' || method === 'clear' };
    }
    return undefined;
  }

  /**
   * What `ref.current` may hold, of a `const ref = useRef(value)` of this module: the value,
   * and each one assigned to `ref.current` here. Unknown when the ref is handed on (`<input
   * ref={ref} />`, a function given it), which may set it; undefined for a variable that
   * `useRef` does not make.
   */
  private refValues(variable: Ast.VariableDeclaration): PropertyValues | undefined {
    const k = this.kind;
    const made = variable.initializer && this.skipOuter(variable.initializer);
    if (made?.kind !== k.CallExpression || variable.name.kind !== k.Identifier || this.hookName((made as Ast.CallExpression).expression) !== 'useRef' ||
        !this.isExternalCall(made as Ast.CallExpression)) return undefined;
    const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    const [initial] = (made as Ast.CallExpression).arguments;
    const out: PropertyValues = { ...none, values: initial ? [initial] : [] };
    const references = this.namesOf(variable);
    if (!references) return { ...none, unknown: variable.name };
    const label = (variable.name as Ast.Identifier).text;
    for (const reference of references) {
      const access = reference.parent;
      if (access?.kind !== k.PropertyAccessExpression || !same((access as Ast.PropertyAccessExpression).expression, reference) ||
          (access as Ast.PropertyAccessExpression).name.text !== 'current') {
        const use = this.callAround(reference) ?? reference;
        return this.lostKept(use, `${this.usedAt(label, 'handed on', use)}, where what is assigned to "${label}.current" is out of sight`);
      }
      let outer: Ast.Node = access;
      while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
      const parent = outer.parent;
      if (parent && this.isAssignment(parent) && same(parent.left, outer)) {
        if (parent.operatorToken.kind !== k.EqualsToken) return this.lostKept(parent, `${this.usedAt(`${label}.current`, 'changed', parent)} with what the compiler does not follow`);
        out.values.push(parent.right);
      } else if (parent && (parent.kind === k.DeleteExpression || parent.kind === k.PrefixUnaryExpression || parent.kind === k.PostfixUnaryExpression)) {
        return this.lostKept(parent, `${this.usedAt(`${label}.current`, 'changed', parent)} with what the compiler does not follow`);
      }
    }
    return out;
  }

  /**
   * What a name a pattern binds holds, where the pattern is one the compiler follows
   * itself: the state of `useState` (`const [render, setRender] = useState(() =>
   * renderText)`: what its initializer returns, as React calls a function it is given,
   * or the value; and what each call of the setter here sets, a function being an update
   * React calls); a computed key (`const { [kind]: Widget } = widgets`: what `widgets[kind]`
   * picks). Undefined for any other declaration.
   */
  protected boundValues(declaration: Ast.Node | undefined, depth: number): PropertyValues | undefined {
    const k = this.kind;
    if (declaration?.kind !== k.BindingElement) return undefined;
    const element = declaration as Ast.BindingElement;
    const pattern = element.parent;
    const variable = pattern.parent;
    const initializer = variable?.kind === k.VariableDeclaration ? (variable as Ast.VariableDeclaration).initializer : undefined;
    if (!initializer || element.dotDotDotToken) return undefined;
    const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    if (pattern.kind === k.ObjectBindingPattern) {
      if (element.propertyName?.kind !== k.ComputedPropertyName || !element.name || !this.isConstName(element.name)) return undefined;
      const keys = this.keysOf((element.propertyName as Ast.ComputedPropertyName).expression, element, false);
      if (!keys) return this.objectValues(initializer, depth + 1);
      let state = none;
      for (const key of keys) {
        const found = this.propertyValues(initializer, key, depth + 1);
        state = { values: [...state.values, ...found.values], params: [...state.params, ...found.params], unknown: state.unknown ?? found.unknown, definite: false };
      }
      return state;
    }
    const made = this.skipOuter(initializer);
    if (!same((pattern as Ast.ArrayBindingPattern).elements[0], element) || made.kind !== k.CallExpression ||
        this.hookName((made as Ast.CallExpression).expression) !== 'useState' || !this.isExternalCall(made as Ast.CallExpression)) return undefined;
    const out: PropertyValues = { ...none, values: [] };
    const setterElement = (pattern as Ast.ArrayBindingPattern).elements[1];
    const setterName = setterElement?.kind === k.BindingElement && (setterElement as Ast.BindingElement).name?.kind === k.Identifier
      ? ((setterElement as Ast.BindingElement).name as Ast.Identifier).text : 'the setter';
    const add = (value: Ast.Node | undefined, at: Ast.Node, update: boolean): void => {
      if (!value) return;
      const inner = this.skipOuter(value);
      if (this.isFunctionLiteral(inner)) {
        const returned = this.returnedExpressions(inner as FnNode);
        if (!returned) {
          if (!out.unknown) out.unknown = this.lostKept(at, `${this.usedAt(update ? setterName : 'useState', 'given a function', at)} whose returns the compiler does not see`).unknown;
          return;
        }
        const previous = update ? (inner as FnNode).parameters[0] : undefined;
        for (const leaf of this.returnedLeaves(returned)) {
          // `setRender((previous) => previous)`: the state as it was.
          const name = this.skipOuter(leaf);
          if (previous && name.kind === k.Identifier && same(this.declarationOf(name), previous)) continue;
          out.values.push(leaf);
        }
        return;
      }
      // A function written elsewhere, which React calls: the compiler does not follow what it returns.
      if (this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(inner))).length) {
        if (!out.unknown) out.unknown = this.lostKept(at, `${this.usedAt(update ? setterName : 'useState', 'given a function', at)}, which React calls for the state, and the compiler does not follow what it returns`).unknown;
      } else out.values.push(value);
    };
    add((made as Ast.CallExpression).arguments[0], made, false);
    const setter = (pattern as Ast.ArrayBindingPattern).elements[1];
    if (setter?.kind !== k.BindingElement) return out;
    const name = (setter as Ast.BindingElement).name;
    const symbol = name?.kind === k.Identifier ? this.symbolAt(name) : undefined;
    if (!symbol) return { ...none, unknown: setter };
    for (const handle of this.referencesTo(symbol)) {
      const reference = handle.resolve();
      if (!reference || same(reference, name)) continue;
      const call = reference.parent;
      // A dependency of a hook (`useEffect(..., [setRender])`) is compared, never called.
      if (this.isDependencyList(call)) continue;
      // Handed on (`keepSetter(setRender)`, a prop): what is set there is out of sight here.
      if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).expression, reference)) {
        const use = this.callAround(reference) ?? reference;
        if (!out.unknown) out.unknown = this.lostKept(use, `${this.usedAt(setterName, 'handed on', use)}, where what it sets is out of sight`).unknown;
      } else add((call as Ast.CallExpression).arguments[0], call, true);
    }
    return out;
  }

  /**
   * The values an expression may pick out of a list or an object written out in the
   * project: `columns[i]` (any element), `cellByKey[key]` (each property its key may
   * name), `columns.find(...)`, `columns.at(-1)`, `config.columns`. Undefined when it
   * picks nothing such.
   */
  private pickedValues(node: Ast.Node, depth: number): PropertyValues | undefined {
    const k = this.kind;
    if (depth > 8) return undefined;
    if (node.kind === k.ElementAccessExpression) {
      const access = node as Ast.ElementAccessExpression;
      const receiver = this.skipOuter(access.expression);
      if (this.isListValue(receiver)) return this.propertyValues(receiver, ELEMENT, depth + 1);
      const keys = this.keysOf(access.argumentExpression, node, false);
      if (!keys) return this.objectValues(receiver, depth + 1);
      let state: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
      for (const key of keys) {
        const found = this.propertyValues(receiver, key, depth + 1);
        state = { values: [...state.values, ...found.values], params: [...state.params, ...found.params], unknown: state.unknown ?? found.unknown, definite: false };
      }
      return state;
    }
    if (node.kind === k.PropertyAccessExpression) {
      const access = node as Ast.PropertyAccessExpression;
      return this.propertyValues(access.expression, access.name.text, depth + 1);
    }
    if (node.kind === k.CallExpression) {
      const member = this.calleeMember((node as Ast.CallExpression).expression);
      if (member?.name && PICKED_ELEMENT.has(member.name) && this.isListValue(member.receiver)) return this.propertyValues(member.receiver, ELEMENT, depth + 1);
      // `byName.get(kind)` of a Map written out here.
      const [key, ...more] = (node as Ast.CallExpression).arguments;
      if (member?.name === 'get' && key && !more.length) return this.mapValues(member.receiver, key);
    }
    return undefined;
  }

  /**
   * The literal a `const` of another module of the project holds, when it is a list or an
   * object written out there (`export const columns: Column<Todo>[] = [{ cell: ... }]`)
   * that neither that module nor this one adds to: a registry of functions, followed
   * like one written in this module.
   */
  private importedRegistry(declaration: Ast.Node): Ast.Node | undefined {
    const literal = this.importedLiteral(declaration);
    return literal && !this.host.listWriter(declaration as Ast.VariableDeclaration) ? literal : undefined;
  }

  /** The list or object literal a `const` of another module of the project holds, whether or not code changes or hands it on. */
  private importedLiteral(declaration: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    if (declaration.kind !== k.VariableDeclaration) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    const file = variable.getSourceFile().fileName;
    if (file === this.file || isExternalPath(file) || !variable.initializer || !this.isConstName(variable.name)) return undefined;
    const literal = this.skipOuter(variable.initializer);
    return literal.kind === k.ArrayLiteralExpression || literal.kind === k.ObjectLiteralExpression ? literal : undefined;
  }

  /**
   * The expressions of this module that name a module-level variable of the project: its
   * own name where it is declared; elsewhere the names it is imported under (`import {
   * columns as cols }`, through re-exports too) and `ns.columns` of a namespace import.
   * Undefined when the compiler cannot tell.
   */
  private namesOf(variable: Ast.VariableDeclaration): Ast.Node[] | undefined {
    if (!this.variableNames.has(variable)) this.variableNames.set(variable, this.findVariableNames(variable));
    return this.variableNames.get(variable);
  }

  private findVariableNames(variable: Ast.VariableDeclaration): Ast.Node[] | undefined {
    const k = this.kind;
    const referencesTo = (name: Ast.Node): Ast.Node[] | undefined => {
      const symbol = this.symbolAt(name);
      if (!symbol) return undefined;
      return this.referencesTo(symbol).flatMap((handle) => {
        const reference = handle.resolve();
        return reference && !same(reference, name) ? [reference] : [];
      });
    };
    if (variable.getSourceFile().fileName === this.file) return referencesTo(variable.name);
    const named: Ast.Node[] = [];
    const namespaces: Ast.Node[] = [];
    for (const statement of this.sourceFile.statements) {
      if (statement.kind === k.ImportEqualsDeclaration) namespaces.push((statement as Ast.ImportEqualsDeclaration).name);
      if (statement.kind !== k.ImportDeclaration) continue;
      const clause = (statement as Ast.ImportDeclaration).importClause;
      if (!clause) continue;
      if (clause.name) named.push(clause.name);
      const bindings = clause.namedBindings;
      if (bindings?.kind === k.NamespaceImport) namespaces.push((bindings as Ast.NamespaceImport).name);
      else if (bindings?.kind === k.NamedImports) for (const element of (bindings as Ast.NamedImports).elements) named.push(element.name);
    }
    this.prefetchSymbols([...named, ...namespaces]);
    const out: Ast.Node[] = [];
    for (const name of named) {
      if (!same(this.declarationOf(name), variable)) continue;
      const found = referencesTo(name);
      if (!found) return undefined;
      out.push(...found);
    }
    for (const name of namespaces) {
      for (const reference of referencesTo(name) ?? []) {
        const parent = reference.parent;
        if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, reference) &&
            same(this.declarationOf((parent as Ast.PropertyAccessExpression).name), variable)) out.push(parent);
      }
    }
    return out;
  }

  /** Why a list or object of functions is not followed: where it is changed, or handed on where the compiler does not follow it (see `unreadUse`). */
  private changedAt(name: string, writer: Ast.Node, items: boolean): string {
    const at = `${this.host.position(writer)} (\`${this.foreignText(writer)}\`)`;
    const held = items ? 'the functions its items hold' : 'the functions it holds';
    return this.changes(writer)
      ? `"${name}" is changed at ${at}, so ${held} are not all written where it is declared`
      : `"${name}" is handed on at ${at}, where the compiler does not follow what is done with it (it follows members read or called, ` +
        `array methods that do not change it, for…of, a const for it or its items, and functions of the project that only read it), so ${held} ` +
        'may not all be the ones written where it is declared';
  }

  /** Whether a node `unreadUse` names writes what it is given: an assignment, update or `delete`, a method or built-in that changes its argument, a load of the module. */
  private changes(node: Ast.Node): boolean {
    const k = this.kind;
    if (this.isAssignment(node) || node.kind === k.DeleteExpression || node.kind === k.PrefixUnaryExpression || node.kind === k.PostfixUnaryExpression) return true;
    // `list.push` taken to be called later (`list.push.apply(list, [x])`).
    if (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
      const name = this.calleeMember(node)?.name;
      return name !== undefined && ARRAY_MUTATORS.has(name);
    }
    if (node.kind !== k.CallExpression) return false;
    const callee = this.skipOuter((node as Ast.CallExpression).expression);
    if (callee.kind === k.ImportKeyword || (callee.kind === k.Identifier && (callee as Ast.Identifier).text === 'require')) return true;
    const member = this.calleeMember(callee);
    // `Array.prototype.push.call(list, x)`.
    if ((member?.name === 'call' || member?.name === 'apply') && member.receiver && this.changes(member.receiver)) return true;
    const owner = member?.receiver && this.skipOuter(member.receiver);
    const builtin = owner?.kind === k.Identifier ? (owner as Ast.Identifier).text : undefined;
    return !!member?.name && (ARRAY_MUTATORS.has(member.name) || (builtin === 'Object' && OBJECT_MUTATORS.has(member.name)) ||
      (builtin === 'Reflect' && REFLECT_MUTATORS.has(member.name)));
  }

  /** Where this module may change a `const` list or object of the project (see `listWrite`). */
  writesList(variable: Ast.VariableDeclaration): Ast.Node | undefined {
    return this.listWrite(variable);
  }

  /** The first `import()` or `require()` call of this module that loads `file`, for `Host.listWriter`. */
  dynamicLoadOf(file: string): Ast.Node | undefined {
    const k = this.kind;
    let found: Ast.Node | undefined;
    const visit = (node: Ast.Node): void => {
      if (found) return;
      if (node.kind === k.CallExpression) {
        const call = node as Ast.CallExpression;
        const callee = this.skipOuter(call.expression);
        const loads = callee.kind === k.ImportKeyword || (callee.kind === k.Identifier && (callee as Ast.Identifier).text === 'require');
        const specifier = loads ? call.arguments[0] : undefined;
        if (specifier) {
          const target = this.symbolAt(specifier)?.declarations.some((handle) => handle.resolve()?.getSourceFile().fileName === file);
          // A specifier the checker does not resolve (computed, `require` of a variable): it may be this module.
          if (target || (specifier.kind !== k.StringLiteral && specifier.kind !== k.NoSubstitutionTemplateLiteral)) found = call;
        }
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    return found;
  }

  /** Whether a `const` list may get other elements in this module (see `listWrite`). */
  protected mutatedList(variable: Ast.VariableDeclaration): boolean {
    return !!this.listWrite(variable);
  }

  /**
   * Where code of this module may change what a `const` list or object holds, or what
   * its items hold: a method that adds to it (`columns.push(...)`), an assignment,
   * update or `delete` on a path from it (`columns[0] = ...`, `columns[0].cell = ...`),
   * a built-in that changes its argument (`Object.assign(columns[0], ...)`), or a second
   * name for it or an item (`more = columns`, `let more = columns`), through which any of
   * those may happen out of sight. A `const` of this module that names it or its items
   * (`const more = columns`, `const [head] = columns`) is followed: what changes through
   * it is counted. Handing it to a function is not counted (a parameter typed `readonly`
   * cannot add to it).
   */
  private listWrite(variable: Ast.VariableDeclaration): Ast.Node | undefined {
    // A callback in an object can return that object or one of its members. Finding
    // where it is passed asks about the same declaration again. Until we have checked
    // every use, treat it as a value that may change.
    const key = keyOf(variable);
    if (this.checkingListWrites.has(key)) return variable;
    this.checkingListWrites.add(key);
    try {
      const references = this.namesOf(variable);
      return references ? this.writeThrough(references, 0) : variable;
    } finally {
      this.checkingListWrites.delete(key);
    }
  }

  /**
   * Where code of this module writes into a `const` list or object, or into its items: an
   * assignment, update or `delete` on a path from it (`cells.done = ...`), a method that adds
   * to it, a built-in that changes its argument, or a second name for it that is assigned
   * (followed through `const` names). Unlike `listWrite`, a use the compiler does not
   * recognise as a read (handing it on in an object, returning it) is no write: for what a
   * property of it holds (`propertyValues`), where what is handed on is checked where it lands.
   * With `own`, not a member written right on one of its names or a built-in's write onto it
   * (`r.render = f`, `Object.setPrototypeOf(r, P)`): what `writtenMembers` follows for the binding.
   */
  private assignedWrite(variable: Ast.VariableDeclaration, own = false): Ast.Node | undefined {
    const references = this.namesOf(variable);
    return references ? this.assignedThrough(references, 0, own) : variable;
  }

  /**
   * Whether a call of the project may write into what it is passed at `index`: a function it runs writes through that
   * parameter (`held.read = ...`), or it runs a value the compiler cannot follow to each function. Not a library's.
   */
  private writesThrough(call: Ast.CallExpression | Ast.NewExpression, index: number): boolean {
    if ((call.arguments ?? []).slice(0, index).some((arg) => arg.kind === this.kind.SpreadElement) || this.isExternalCallLike(call)) return false;
    const bodies = this.calleeBodies(call);
    return !bodies.length || bodies.some((fn) => this.host.fieldWritesFor(fn).writes.some((write) =>
      write.target && 'param' in write.target && (write.target.param === index || (!!write.target.rest && write.target.param <= index))));
  }

  /** `assignedWrite` through the given names of a list or object. */
  private assignedThrough(references: readonly Ast.Node[], depth: number, own = false): Ast.Node | undefined {
    const k = this.kind;
    for (const reference of references) {
      // Up through the access chain that starts at the reference (`columns[0].cell`).
      let node: Ast.Node = reference;
      for (;;) {
        while (node.parent && this.isWrapper(node.parent)) node = node.parent;
        const parent = node.parent;
        if (!parent) break;
        if ((parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression) && same((parent as Ast.PropertyAccessExpression).expression, node)) {
          // `columns.push(...)`
          if (parent.kind === k.PropertyAccessExpression && ARRAY_MUTATORS.has((parent as Ast.PropertyAccessExpression).name.text) &&
              parent.parent?.kind === k.CallExpression && same((parent.parent as Ast.CallExpression).expression, parent)) return parent.parent;
          node = parent;
          continue;
        }
        break;
      }
      const parent = node.parent;
      if (!parent) continue;
      if (this.isAssignment(parent) && same(parent.left, node) && !same(node, reference)) {
        if (own && (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) &&
            same(this.skipOuter((node as Ast.PropertyAccessExpression).expression), reference)) continue;
        return parent;
      }
      if ((parent.kind === k.PrefixUnaryExpression || parent.kind === k.PostfixUnaryExpression || parent.kind === k.DeleteExpression) && !same(node, reference)) {
        const operator = (parent as Ast.PrefixUnaryExpression).operator;
        if (parent.kind === k.DeleteExpression || operator === k.PlusPlusToken || operator === k.MinusMinusToken) return parent;
      }
      // `Object.assign(columns[0], ...)`, `Reflect.set(columns, ...)`
      if (parent.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], node)) {
        if (own && same(node, reference) && this.builtinMemberWrites(parent as Ast.CallExpression).length) continue;
        const member = this.calleeMember((parent as Ast.CallExpression).expression);
        const owner = member?.receiver && this.skipOuter(member.receiver);
        const builtin = owner?.kind === k.Identifier ? (owner as Ast.Identifier).text : undefined;
        if (member?.name && ((builtin === 'Object' && OBJECT_MUTATORS.has(member.name)) || (builtin === 'Reflect' && REFLECT_MUTATORS.has(member.name)))) return parent;
      }
      // `setDone(box)` of a function of the project that writes through that parameter (`held.read = ...`), or of a
      // value the compiler cannot follow to each function it may be.
      if ((parent.kind === k.CallExpression || parent.kind === k.NewExpression) && !same((parent as Ast.CallExpression).expression, node)) {
        const call = parent as Ast.CallExpression;
        const index = (call.arguments ?? []).findIndex((arg) => same(arg, node));
        if (index >= 0 && this.writesThrough(call, index)) return parent;
      }
      // A second name for it, or for one of its items.
      const whole = same(node, reference) || node.kind === k.ElementAccessExpression;
      if (whole && parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, node)) {
        const names = depth < 4 && this.isConstName((parent as Ast.VariableDeclaration).name) ? this.namesBound((parent as Ast.VariableDeclaration).name) : undefined;
        const aliases = names?.flatMap((name) => {
          const symbol = this.symbolAt(name);
          return symbol ? this.referencesTo(symbol).flatMap((handle) => {
            const found = handle.resolve();
            return found && !same(found, name) ? [found] : [];
          }) : [];
        });
        const write = aliases ? this.assignedThrough(aliases, depth + 1) : parent;
        if (write) return write;
        continue;
      }
      if (whole && this.isAssignment(parent) && same(parent.right, node)) return parent;
    }
    return undefined;
  }

  /** The expressions a function with a body returns, when every way out of it is a `return` of one. */

  /** `listWrite` through the given names of a list or object. */
  private writeThrough(references: readonly Ast.Node[], depth: number): Ast.Node | undefined {
    const seen = new Set<string>();
    for (const reference of references) {
      const use = this.unreadUse(reference, depth, seen);
      if (use) return use;
    }
    return undefined;
  }

  /**
   * Where a value that is a list or object of functions, one of its items, or holds them
   * (`expression`: a name for it, `columns[0]`, a copy, a callback's parameter) is used
   * other than as a read the compiler recognises: undefined when every use is one. Reads
   * are: reading a member, calling one, an array method that does not change it (its
   * callbacks get the items and what it returns may hold them: both are followed),
   * `for…of` over it, a `const` for it or its items, a conditional, `??` or literal that
   * holds it, a comparison, `typeof`, an export, a library function (what it returns and
   * the parameters of functions given with it are followed), and a parameter of a
   * function of the project or a prop of a component that is itself only read. Anything
   * else may change it out of sight: an assignment, update or `delete` through it, a
   * method that changes it, `Function.prototype.call`, a `let` for it, a `return` of it.
   */
  private unreadUse(expression: Ast.Node, depth: number, seen: Set<string>): Ast.Node | undefined {
    const k = this.kind;
    if (depth > 16) return expression;
    const key = keyOf(expression);
    if (seen.has(key)) return undefined;
    seen.add(key);
    const next = (node: Ast.Node): Ast.Node | undefined => this.unreadUse(node, depth + 1, seen);
    // The names a `const`, a parameter or a loop binds: every reference to each.
    const through = (name: Ast.Node): Ast.Node | undefined => {
      for (const bound of this.namesBound(name)) {
        const symbol = this.symbolAt(bound);
        if (!symbol) return bound;
        for (const handle of this.referencesTo(symbol, bound.getSourceFile().fileName)) {
          const reference = handle.resolve();
          if (!reference || same(reference, bound)) continue;
          const use = next(reference);
          if (use) return use;
        }
      }
      return undefined;
    };
    // What a function is given at `index` (`items`: its array method callback gets items there).
    const parameterUse = (fn: FnNode, index: number, at: Ast.Node): Ast.Node | undefined => {
      const parameter = fn.parameters[index];
      if (!parameter) return fn.parameters.length && fn.parameters[fn.parameters.length - 1]!.dotDotDotToken ? at : undefined;
      if (parameter.dotDotDotToken) return at;
      return through(parameter.name);
    };
    // Functions handed to a call that also gets the value: each may be given it, or its items.
    const callbackUses = (call: Ast.CallExpression, indexes: readonly number[], given?: Ast.Node): Ast.Node | undefined => {
      for (const arg of call.arguments) {
        if (arg.kind === k.SpreadElement || (given && same(arg, given))) continue;
        const callable = this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(arg))).length > 0;
        if (!callable) continue;
        const fns = this.functionsOf(arg);
        if (!fns.length) return arg;
        for (const fn of fns) {
          for (const index of indexes) {
            const use = parameterUse(fn, index, arg);
            if (use) return use;
          }
        }
      }
      return undefined;
    };
    // A value that cannot hold the list or its items: a primitive, or only a function.
    const plain = (node: Ast.Node): boolean => {
      if (this.isPrimitiveValue(node)) return true;
      const type = this.withoutNullish(this.typeAt(node));
      return this.facts.callSignaturesOf(type).length > 0 && !this.checker.getPropertiesOfType(type).length;
    };
    let node = expression;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const written = this.writtenAt(node);
    // (Another value given to a name that held it, `column = other`, changes nothing it holds.)
    if (written) return node.kind === k.Identifier ? undefined : written;
    const parent = node.parent;
    if (!parent) return undefined;
    // Calling a function, testing a condition or using a name in a type
    // cannot write to an item. Only ask about the type if the use can pass it on.
    switch (parent.kind) {
      case k.ExpressionStatement:
      case k.ExportSpecifier:
      case k.ExportAssignment:
      case k.TypeQuery:
      case k.TypeOfExpression:
      case k.PrefixUnaryExpression:
      case k.IfStatement:
      case k.WhileStatement:
      case k.DoStatement:
      case k.SwitchStatement:
      case k.CaseClause:
      case k.TemplateSpan:
      case k.ForInStatement:
        return undefined;
      case k.CallExpression:
      case k.NewExpression:
        if (same((parent as Ast.CallExpression).expression, node)) return undefined;
        break;
    }
    // A function or a primitive holds no items to change (`const render = (todo) => ...` handed on).
    if (plain(node)) return undefined;
    switch (parent.kind) {
      case k.PropertyAccessExpression:
      case k.ElementAccessExpression: {
        // (Its key: `cells[key]` reads key.)
        if (!same((parent as Ast.PropertyAccessExpression).expression, node)) return undefined;
        const name = this.calleeMember(parent)?.name;
        let outer: Ast.Node = parent;
        while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
        const call = outer.parent?.kind === k.CallExpression && same((outer.parent as Ast.CallExpression).expression, outer) ? outer.parent as Ast.CallExpression : undefined;
        if (name !== undefined && ARRAY_MUTATORS.has(name)) return call ?? parent;
        if (!call) {
          // `columns.at(0)!.cell = other` is written at its member; a member that cannot hold items is a read.
          if (this.writtenAt(outer)) return this.writtenAt(outer);
          return plain(parent) ? undefined : next(parent);
        }
        // `fns[0](todo)`, `fns[index]?.(todo)`: an item called, as `for (const fn of fns) fn(todo)` calls each. (Its key is a number.)
        if (parent.kind === k.ElementAccessExpression && this.facts.isList(this.withoutNullish(this.typeAt(node))) &&
            this.typeAt((parent as Ast.ElementAccessExpression).argumentExpression).flags & this.host.backend.sync.TypeFlags.NumberLike) return undefined;
        // `list.push.call(...)`, `list[key](x)`: what the method does with the list is out of sight.
        if (name === undefined && this.facts.isList(this.withoutNullish(this.typeAt(node)))) return call;
        if (name !== undefined && this.facts.isList(this.withoutNullish(this.typeAt(node)))) {
          if (!ARRAY_READS.has(name)) return call;
          const use = callbackUses(call, name === 'reduce' || name === 'reduceRight' ? [0, 1] : [0]);
          if (use) return use;
          if (ITEM_RESULTS.has(name) || ((name === 'reduce' || name === 'reduceRight') && !plain(call))) return next(call);
          if ((name === 'map' || name === 'flatMap') && call.arguments.some((arg) => this.returnsItem(arg))) return next(call);
          return undefined;
        }
        // Calling a function an item holds (`column.cell(todo)`): what it returns is its own.
        return undefined;
      }
      case k.ConditionalExpression:
        return same((parent as Ast.ConditionalExpression).condition, node) ? undefined : next(parent);
      case k.BinaryExpression: {
        const operator = (parent as Ast.BinaryExpression).operatorToken.kind;
        if (operator === k.QuestionQuestionToken || operator === k.BarBarToken || operator === k.AmpersandAmpersandToken) return next(parent);
        if (operator === k.CommaToken) return same((parent as Ast.BinaryExpression).right, node) ? next(parent) : undefined;
        if (this.isAssignment(parent)) return parent;
        return undefined;
      }
      case k.SpreadElement: {
        if (parent.parent?.kind === k.ArrayLiteralExpression) return next(parent.parent);
        // `sortBy(...args)`: a library function reads its arguments, as when written one by one (see the call's case).
        const call = parent.parent;
        if (call?.kind === k.CallExpression && !same((call as Ast.CallExpression).expression, parent) && this.isExternalCall(call as Ast.CallExpression)) {
          const use = callbackUses(call as Ast.CallExpression, [0, 1, 2], node);
          if (use) return use;
          return plain(call) ? undefined : next(call);
        }
        return parent;
      }
      case k.ArrayLiteralExpression:
      case k.ObjectLiteralExpression:
        return next(parent);
      case k.PropertyAssignment:
      case k.ShorthandPropertyAssignment:
        return parent.parent ? next(parent.parent) : parent;
      case k.SpreadAssignment: {
        // `{ ...column, id }` copies its members: a copy of functions changes nothing it holds.
        const type = this.withoutNullish(this.typeAt(node));
        const members = this.checker.getPropertiesOfType(type);
        const copiesPlain = members.every((member) => {
          const value = this.withoutNullish(this.checker.getTypeOfSymbolAtLocation(member, node));
          const { TypeFlags } = this.host.backend.sync;
          if (value.flags & (TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike | TypeFlags.ESSymbolLike | TypeFlags.EnumLike)) return true;
          return this.facts.callSignaturesOf(value).length > 0 && !this.checker.getPropertiesOfType(value).length;
        });
        return copiesPlain ? undefined : parent.parent ? next(parent.parent) : parent;
      }
      case k.VariableDeclaration: {
        const variable = parent as Ast.VariableDeclaration;
        if (!same(variable.initializer, node)) return undefined;
        return this.isConstName(variable.name) ? through(variable.name) : parent;
      }
      case k.ForOfStatement: {
        const loop = parent as Ast.ForOfStatement;
        if (!same(loop.expression, node)) return undefined;
        const list = loop.initializer;
        if (list.kind !== k.VariableDeclarationList) return parent;
        const declaration = (list as Ast.VariableDeclarationList).declarations[0];
        return declaration ? through(declaration.name) : undefined;
      }
      case k.CallExpression:
      case k.NewExpression: {
        const call = parent as Ast.CallExpression;
        const member = this.calleeMember(call.expression);
        const owner = member?.receiver && this.skipOuter(member.receiver);
        const builtin = owner?.kind === k.Identifier ? (owner as Ast.Identifier).text : undefined;
        const index = (call.arguments ?? []).indexOf(node as Ast.Expression);
        if (index < 0) return call;
        if (index === 0 && member?.name && ((builtin === 'Object' && OBJECT_MUTATORS.has(member.name)) || (builtin === 'Reflect' && REFLECT_MUTATORS.has(member.name)))) return call;
        // `Array.prototype.push.call(list, x)`, `fn.apply(null, [list])`.
        if (member?.name === 'call' || member?.name === 'apply' || member?.name === 'bind') return call;
        if (parent.kind === k.CallExpression && this.isExternalCall(call)) {
          // A library function: what it hands back (`Object.values(cells)`, `Array.from(list)`), and what functions given with it get.
          const use = callbackUses(call, [0, 1, 2], node);
          if (use) return use;
          return plain(call) ? undefined : next(call);
        }
        let fns = this.calleeBodies(call);
        // `visit(column)` with `visit` a parameter: the functions callers pass for it.
        const callee = this.skipOuter(call.expression);
        const declared = !fns.length && callee.kind === k.Identifier ? this.declarationOf(callee) : undefined;
        if (declared?.kind === k.Parameter && declared.parent && this.isFnNode(declared.parent)) {
          const owner = declared.parent as FnNode;
          const binders = this.host.bindersOf(owner, owner.parameters.indexOf(declared as Ast.ParameterDeclaration), []);
          if (!binders.unknown && !binders.overflow) fns = [...binders.fns];
          if (!fns.length) return call;
        }
        if (!fns.length) return call;
        for (const fn of fns) {
          const use = parameterUse(fn, index, call);
          if (use) return use;
        }
        return undefined;
      }
      case k.JsxSpreadAttribute: {
        // `<DataGrid {...props} />`: the element's props are a copy of its members. A package's component reads them, as
        // a library function reads its arguments; a project component's use of each is not followed from here.
        const element = parent.parent?.parent;
        if (!element || !(element as Ast.JsxSelfClosingElement).tagName) return parent;
        return this.tagComponent(element as Ast.JsxSelfClosingElement).packaged ? undefined : parent;
      }
      case k.JsxExpression: {
        const attribute = parent.parent;
        if (attribute?.kind !== k.JsxAttribute) return parent;
        const element = attribute.parent?.parent;
        const prop = (attribute as Ast.JsxAttribute).name;
        if (!element || prop.kind !== k.Identifier) return attribute;
        const tag = (element as Ast.JsxSelfClosingElement).tagName;
        if (tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text)) return undefined;
        // A component of a package, a class (`<AgGridReact columnDefs={columns}>`) or a function declared without code: it
        // reads its props, as a library function reads its arguments; functions given beside it may be given the items,
        // and are followed.
        const { fn, packaged } = this.tagComponent(element as Ast.JsxSelfClosingElement);
        const props = fn?.parameters[0];
        if (!fn || packaged) {
          if (!packaged) return attribute;
          for (const other of (attribute.parent as Ast.JsxAttributes).properties) {
            const given = other.kind === k.JsxAttribute ? (other as Ast.JsxAttribute).initializer : undefined;
            const value = given?.kind === k.JsxExpression ? (given as Ast.JsxExpression).expression : undefined;
            if (!value || same(other, attribute) || !this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(value))).length) continue;
            const fns = this.functionsOf(value);
            if (!fns.length) return value;
            for (const each of fns) {
              for (const index of [0, 1, 2]) {
                const use = parameterUse(each, index, value);
                if (use) return use;
              }
            }
          }
          return undefined;
        }
        if (!props) return undefined;
        return this.propUse(props, (prop as Ast.Identifier).text, through, next) ;
      }
      case k.ReturnStatement:
      case k.ArrowFunction: {
        // What a callback returns: into what the array method or library function it is given hands back.
        let fn: Ast.Node | undefined = parent.kind === k.ArrowFunction ? parent : parent.parent;
        while (fn && !this.isFunctionBoundary(fn)) fn = fn.parent;
        if (fn && this.isFnNode(fn) && !this.callbackOf(fn)) {
          // `return columns` of a function of the project: into the result at each call of it (see `Compiler.returnedUse`).
          return this.host.returnedUse(fn) ?? undefined;
        }
        if (!fn || !this.isFunctionLiteral(fn)) return parent;
        let outer: Ast.Node = fn;
        while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
        const call = outer.parent;
        if (call?.kind !== k.CallExpression || same((call as Ast.CallExpression).expression, outer)) return parent;
        const member = this.calleeMember((call as Ast.CallExpression).expression);
        if (member?.name && ARRAY_READS.has(member.name) && this.facts.isList(this.withoutNullish(this.typeAt(member.receiver)))) {
          return ['map', 'flatMap', 'reduce', 'reduceRight'].includes(member.name) ? next(call) : undefined;
        }
        if (this.isExternalCall(call as Ast.CallExpression)) return plain(call) ? undefined : next(call);
        return parent;
      }
      default:
        return parent;
    }
  }

  /** Where the result of a call of a function of the project is used other than as a read (see `unreadUse`), for `Compiler.returnedUse`. */
  resultUse(call: Ast.CallExpression): Ast.Node | undefined {
    return this.unreadUse(call, 0, new Set());
  }

  /** Where a component's prop `name` is used other than as a read (see `unreadUse`): through `props.name`, or what a pattern binds for it. */
  private propUse(props: Ast.ParameterDeclaration, name: string, through: (name: Ast.Node) => Ast.Node | undefined,
    next: (node: Ast.Node) => Ast.Node | undefined): Ast.Node | undefined {
    const k = this.kind;
    if (props.name.kind === k.ObjectBindingPattern) {
      for (const element of (props.name as Ast.ObjectBindingPattern).elements) {
        if (element.dotDotDotToken) return element;
        const key = element.propertyName ?? element.name ? this.nameOfProperty((element.propertyName ?? element.name)!) : undefined;
        if (key === undefined) return element;
        if (key === name) return element.name ? through(element.name) : element;
      }
      return undefined;
    }
    if (props.name.kind !== k.Identifier) return props;
    const symbol = this.symbolAt(props.name);
    if (!symbol) return props;
    for (const handle of this.referencesTo(symbol, props.getSourceFile().fileName)) {
      const reference = handle.resolve();
      if (!reference || same(reference, props.name)) continue;
      let node = reference;
      while (node.parent && this.isWrapper(node.parent)) node = node.parent;
      const access = node.parent;
      if (access && (access.kind === k.PropertyAccessExpression || access.kind === k.ElementAccessExpression) && same((access as Ast.PropertyAccessExpression).expression, node)) {
        const key = this.calleeMember(access)?.name;
        if (key === undefined) return access;
        if (key !== name) continue;
        const use = next(access);
        if (use) return use;
        continue;
      }
      // `{...props}`, `props` handed on: what it is given there is out of sight.
      return reference;
    }
    return undefined;
  }

  /** An assignment, update or `delete` that writes `node`: its left side, also inside a destructuring target (`[list[0]] = [x]`). */
  private writtenAt(node: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    let target = node;
    for (let depth = 0; depth < 8; depth++) {
      while (target.parent && this.isWrapper(target.parent)) target = target.parent;
      const parent = target.parent;
      if (!parent) return undefined;
      if (this.isAssignment(parent)) return same(parent.left, target) ? parent : undefined;
      if (parent.kind === k.DeleteExpression) return parent;
      if (parent.kind === k.PrefixUnaryExpression || parent.kind === k.PostfixUnaryExpression) {
        const operator = (parent as Ast.PrefixUnaryExpression).operator;
        return operator === k.PlusPlusToken || operator === k.MinusMinusToken ? parent : undefined;
      }
      if ((parent.kind === k.ForOfStatement || parent.kind === k.ForInStatement) && same((parent as Ast.ForOfStatement).initializer, target)) return parent;
      // Inside a pattern written as a literal: `[a, list[0]] = ...`, `({ cell: item.cell } = ...)`.
      if (parent.kind === k.ArrayLiteralExpression || parent.kind === k.SpreadElement || parent.kind === k.ShorthandPropertyAssignment || parent.kind === k.SpreadAssignment ||
          (parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, target)) || parent.kind === k.ObjectLiteralExpression) {
        target = parent;
        continue;
      }
      return undefined;
    }
    return undefined;
  }

  /** Whether a callback of `map`/`flatMap` may return an item it is given, or a literal holding one. */
  private returnsItem(callback: Ast.Node): boolean {
    const k = this.kind;
    const fn = this.skipOuter(callback);
    if (!this.isFunctionLiteral(fn)) return this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(callback))).length > 0;
    const params = new Set(fn.parameters.flatMap((parameter) => this.namesBound(parameter.name)).map((name) => keyOf(name)));
    const holds = (expression: Ast.Node, depth: number): boolean => {
      const node = this.skipOuter(expression);
      if (depth > 6) return true;
      if (node.kind === k.Identifier) {
        const declaration = this.declarationOf(node);
        const name = declaration && (declaration.kind === k.Parameter || declaration.kind === k.BindingElement) ? (declaration as Ast.ParameterDeclaration).name : undefined;
        return !!name && params.has(keyOf(name));
      }
      if (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
        return holds((node as Ast.PropertyAccessExpression).expression, depth + 1) && !this.isPrimitiveValue(node);
      }
      if (node.kind === k.ConditionalExpression) return holds((node as Ast.ConditionalExpression).whenTrue, depth + 1) || holds((node as Ast.ConditionalExpression).whenFalse, depth + 1);
      if (node.kind === k.BinaryExpression) return holds((node as Ast.BinaryExpression).left, depth + 1) || holds((node as Ast.BinaryExpression).right, depth + 1);
      if (node.kind === k.ArrayLiteralExpression) return (node as Ast.ArrayLiteralExpression).elements.some((element) => holds(element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element, depth + 1));
      if (node.kind === k.ObjectLiteralExpression) {
        return (node as Ast.ObjectLiteralExpression).properties.some((property) =>
          property.kind === k.PropertyAssignment ? holds((property as Ast.PropertyAssignment).initializer, depth + 1)
            : property.kind === k.ShorthandPropertyAssignment ? holds((property as Ast.ShorthandPropertyAssignment).name, depth + 1)
              : property.kind === k.SpreadAssignment ? holds((property as Ast.SpreadAssignment).expression, depth + 1) : true);
      }
      if (node.kind === k.CallExpression) {
        const member = this.calleeMember((node as Ast.CallExpression).expression);
        return !!member?.name && ITEM_RESULTS.has(member.name) && holds(member.receiver, depth + 1);
      }
      return false;
    };
    const returned = this.returnedExpressions(fn);
    return !returned || returned.some((value) => holds(value, 0));
  }

  /** The expressions a function with a body returns, when every way out of it is a `return` of one. */
  protected returnedExpressions(fn: FnNode | Ast.GetAccessorDeclaration): Ast.Node[] | undefined {
    const k = this.kind;
    const body = fn.body;
    if (!body) return undefined;
    if (body.kind !== k.Block) return [body];
    const out: Ast.Node[] = [];
    let open = false;
    const visit = (node: Ast.Node): void => {
      if (this.isFunctionBoundary(node)) return;
      if (node.kind === k.ReturnStatement) {
        const value = (node as Ast.ReturnStatement).expression;
        if (value) out.push(value);
        else open = true;
        return;
      }
      node.forEachChild(visit);
    };
    body.forEachChild(visit);
    const statements = (body as Ast.Block).statements;
    // Falling off the end returns undefined, which is no function either.
    return open || !statements.length ? (out.length ? out : undefined) : out;
  }

  protected objectProperties(node: Ast.Node): Map<string, Ast.Node> | undefined {
    const k = this.kind;
    const literal = this.skipOuter(node);
    if (literal.kind !== k.ObjectLiteralExpression) return undefined;
    const out = new Map<string, Ast.Node>();
    for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
      const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
      if (name === undefined) continue;
      if (property.kind === k.PropertyAssignment) out.set(name, (property as Ast.PropertyAssignment).initializer);
      else if (property.kind === k.ShorthandPropertyAssignment) out.set(name, (property as Ast.ShorthandPropertyAssignment).name);
    }
    return out;
  }

  /**
   * What a spread hands on where the compiler can read it, by property, the later one winning: an object written in place
   * (`{...{ rows: todos }}`, spreads of such objects inside), or a `const` of this module holding one that no code writes
   * (`const props = { rows: todos }`). Undefined for anything else (a parameter, a call's result).
   */
  protected spreadObject(expression: Ast.Node, depth = 0): Map<string, Ast.Node> | undefined {
    const k = this.kind;
    if (depth > 4) return undefined;
    const node = this.skipOuter(expression);
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file ||
        !this.isConstName((declaration as Ast.VariableDeclaration).name) || !(declaration as Ast.VariableDeclaration).initializer ||
        this.host.listWriter(declaration as Ast.VariableDeclaration)) return undefined;
      return this.spreadObject((declaration as Ast.VariableDeclaration).initializer!, depth + 1);
    }
    if (node.kind !== k.ObjectLiteralExpression) return undefined;
    const out = new Map<string, Ast.Node>();
    for (const property of (node as Ast.ObjectLiteralExpression).properties) {
      if (property.kind === k.SpreadAssignment) {
        const inner = this.spreadObject((property as Ast.SpreadAssignment).expression, depth + 1);
        if (!inner) return undefined;
        for (const [name, value] of inner) out.set(name, value);
        continue;
      }
      const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
      if (name === undefined) return undefined;
      if (property.kind === k.PropertyAssignment) out.set(name, (property as Ast.PropertyAssignment).initializer);
      else if (property.kind === k.ShorthandPropertyAssignment) out.set(name, (property as Ast.ShorthandPropertyAssignment).name);
      else out.set(name, property);
    }
    return out;
  }

  /**
   * The component a tag names, and whether it is a package's: a function without a body, or (with no function the checker
   * names) a class or bodiless function declared in a package, as AG Grid's `AgGridReact` is.
   */
  private tagComponent(element: Ast.JsxOpeningLikeElement): { fn: FnNode | undefined; packaged: boolean } {
    const k = this.kind;
    const tag = element.tagName;
    const fn = this.calleeFunction(element);
    // A component TactiQL's own package publishes, compiled from source, is a package's as its declaration is (`isExternalPath`).
    if (fn) return { fn, packaged: (!fn.body || isOwnPackagePath(fn.getSourceFile().fileName)) && isExternalPath(fn.getSourceFile().fileName) };
    const declared = tag.kind === k.Identifier || tag.kind === k.PropertyAccessExpression ? this.declarationOf(tag) : undefined;
    // A const declared without a value and typed by its call signatures (`declare const DataGrid: DataGridComponent`, as MUI X
    // declares its grids) is the one component its type names, as a declared function is.
    const declaredConst = declared?.kind === k.VariableDeclaration && !(declared as Ast.VariableDeclaration).initializer &&
      this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(tag))).length > 0;
    return {
      fn,
      packaged: !!declared && (declared.kind === k.ClassDeclaration || (this.isFnNode(declared) && !(declared as FnNode).body) || declaredConst) &&
        isExternalPath(declared.getSourceFile().fileName),
    };
  }

  /**
   * Whether what a call or element runs is a package's code: a function declared in a package (not the language's, as
   * `Object.keys` or `list.push`, nor the generated module's or the runtime's, as a `useAction()` run), or a package's
   * component (`tagComponent`).
   */
  protected packageCode(node: CallLike): boolean {
    if (!this.isCallLike(node)) return this.tagComponent(node).packaged;
    const declaration = this.signatureOf(node).declaration;
    return !!declaration && isExternalPath(declaration.path) && declaration.path !== this.host.generatedPath &&
      !(/[\\/]lib\.[\w.]+\.d\.ts$/.test(declaration.path) || !!tactiqlPackageOf(declaration.path)) &&
      !this.isActionRun(declaration.resolve());
  }

  /**
   * A library's function given a list spread as its arguments that the compiler cannot read (`sortBy(...args)`, `args` a
   * parameter) and that holds schema data: which argument the data is, and so what the library reads of it, is not known.
   * (A function the language declares, `list.push(...todos)`, is followed where the list is.)
   */
  private unreadArguments(call: Ast.CallExpression): void {
    if (!this.packageCode(call)) return;
    for (const argument of call.arguments ?? []) {
      if (argument.kind !== this.kind.SpreadElement) continue;
      const expression = (argument as Ast.SpreadElement).expression;
      if (this.spreadItems(expression)) continue;
      const carried = this.heldTypenames(this.typeAt(expression));
      if (!carried.length || this.reportedKeys.has(keyOf(expression))) continue;
      this.reportedKeys.add(keyOf(expression));
      const text = this.shortText(expression);
      this.report('error', codes.slotNotTraceable, expression,
        `Cannot see which arguments "${text}" hands to "${this.shortText(call.expression)}": it holds ${carried.join(' | ')} data, and the ` +
          'compiler reads a spread of arguments only where the list is written in this module, so what the library reads of the data ' +
          `would not be fetched. Pass the arguments one by one (${this.shortText(call.expression)}(${text}[0], ${text}[1])).`,
        { recipe: 'arguments-one-by-one' });
    }
  }

  /**
   * The items a spread argument hands on, in order, where the compiler can read them: a list written in place
   * (`f(...[todos, 'text'])`, spreads of such lists inside), or a `const` of this module holding one that no code writes
   * (`const args = [todos, 'text'] as const`). Undefined for anything else.
   */
  private spreadItems(expression: Ast.Node, depth = 0): Ast.Node[] | undefined {
    const k = this.kind;
    if (depth > 4) return undefined;
    const node = this.skipOuter(expression);
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file ||
        !this.isConstName((declaration as Ast.VariableDeclaration).name) || !(declaration as Ast.VariableDeclaration).initializer ||
        this.host.listWriter(declaration as Ast.VariableDeclaration)) return undefined;
      return this.spreadItems((declaration as Ast.VariableDeclaration).initializer!, depth + 1);
    }
    if (node.kind !== k.ArrayLiteralExpression) return undefined;
    const out: Ast.Node[] = [];
    for (const element of (node as Ast.ArrayLiteralExpression).elements) {
      if (element.kind === k.OmittedExpression) return undefined;
      if (element.kind !== k.SpreadElement) {
        out.push(element);
        continue;
      }
      const inner = this.spreadItems((element as Ast.SpreadElement).expression, depth + 1);
      if (!inner) return undefined;
      out.push(...inner);
    }
    return out;
  }

  /**
   * Spreads a fragment where data is passed in. `call` is the call or JSX element doing
   * so, whose other arguments bind the fragment's arguments; without it (a function
   * handed over by reference) nothing is known about them.
   */
  protected addSpread(targets: readonly Target[], slot: Slot, entry: Entry, site: Ast.Node, call: CallLike | undefined, merge = false, component?: string): void {
    const possible = this.schema.possibleTypes(slot.on);
    // (A component loaded lazily: the call it is loaded through, for `tactiql why`.)
    const through = call && !this.isCallLike(call) ? this.lazyThrough(call.tagName, entry) : undefined;
    for (const target of this.compatible(targets, possible)) {
      // A callback runs whenever it is called, not where it is passed: fetched regardless.
      const cond = target.late || merge ? null : this.conditionOf(site, target.root);
      const passed = call ? this.passedValues(call, entry, target.root) : UNKNOWN_PASSED;
      // Spreads passing different values stay apart; linking decides whether they differ
      // in a way the fragment cares about.
      const passedId = passedKey(passed);
      // Keyed by the module too: two modules can produce fragments of the same name,
      // which linking reports instead of one silently replacing the other.
      const id = `${entry.file}#${slot.fragment}`;
      // A JSX element can be handed a hidden prop after its attributes (see `KeyPlan` in link.ts).
      const element = call && !merge && !this.isCallLike(call) ? call.attributes.end : undefined;
      // Inside `<Later>`: a part of the response, a spread of its own for each site.
      // (Also a tag bound by a value, `<Read todo={todo} />`: a part for each component it may be, named after it.)
      const later = (element !== undefined || component !== undefined) && this.schema.canDefer ? this.laterAround(call!) : undefined;
      // (A parameter, `.map((Read) => <Read todo={todo} />)`, of the one component it is.)
      component ??= later && this.parameterTag(call as Ast.JsxOpeningElement | Ast.JsxSelfClosingElement) ? entry.name : undefined;
      const refused = later && this.laterRefused(target.root, call!);
      if (refused) this.laterWays.push({ start: site.getStart(this.sourceFile), end: site.end, later: later.getStart(this.sourceFile) });
      const defer = later && !refused ? this.laterSite(later, call as Ast.JsxOpeningElement | Ast.JsxSelfClosingElement, site, slot.fragment, entry.file, component) : undefined;
      const key = (passedId ? `${id}(${passedId})` : id) + (defer ? ` @defer ${defer}` : '');
      const existing = target.set.spreads.get(key);
      const { providers, writes } = this.renderedAround(site, target.root);
      if (existing) {
        if (element !== undefined && !existing.elements?.includes(element)) existing.elements = [...(existing.elements ?? []), element];
        // Another place (`{a && <Details todo={todo} />}{b && <Details todo={todo} />}`): kept for what is said of its guards.
        const at = site.getStart(this.sourceFile);
        if (at !== existing.start && !existing.sites?.some((other) => other.start === at)) existing.sites = [...(existing.sites ?? []), { start: at, end: site.end }];
        existing.through ??= through;
        existing.cond = mergeCondition(existing.cond, cond);
        const more = providers.filter((provider) => !existing.providers?.some((other) => other.start === provider.start));
        if (more.length) existing.providers = [...(existing.providers ?? []), ...more];
        const added = writes.filter((write) => !existing.writes?.some((other) => other.start === write.start && other.file === write.file));
        if (added.length) existing.writes = [...(existing.writes ?? []), ...added];
      } else {
        const start = site.getStart(this.sourceFile);
        target.set.spreads.set(key, {
          name: slot.fragment, file: entry.file, cond, passed, start, end: site.end,
          ...(element !== undefined ? { elements: [element] } : {}),
          ...(merge ? { merge: true as const } : {}), ...(providers.length ? { providers } : {}), ...(writes.length ? { writes } : {}),
          ...(through ? { through } : {}), ...(defer ? { defer } : {}),
        });
      }
    }
  }

  /** Whether a JSX tag is a parameter (`(Read) => <Read />`, `({ Read }) => <Read />`), named after the component it is rather than itself. */
  private parameterTag(element: Ast.JsxOpeningElement | Ast.JsxSelfClosingElement): boolean {
    const k = this.kind;
    const tag = this.skipOuter(element.tagName);
    if (tag.kind !== k.Identifier) return false;
    let declaration: Ast.Node | undefined = this.declarationOf(tag);
    while (declaration && (declaration.kind === k.BindingElement || declaration.kind === k.ObjectBindingPattern || declaration.kind === k.ArrayBindingPattern)) declaration = declaration.parent;
    return declaration?.kind === k.Parameter;
  }

  /** Whether a JSX opening tag names the generated module's `Later` (also through an alias or a re-export). */
  private isLaterTag(element: Ast.JsxOpeningElement | Ast.JsxSelfClosingElement): boolean {
    const name = this.nameNodeOf(element.tagName);
    if (!name) return false;
    let symbol = this.symbolAt(name);
    if (!symbol) return false;
    if (symbol.flags & this.host.backend.sync.SymbolFlags.Alias) symbol = this.facts.aliased(symbol);
    return symbol.name === LATER && symbol.declarations.some((declaration) => declaration.path === this.host.generatedPath);
  }

  /**
   * The `<Later>` element a JSX element is rendered inside of while the same function renders
   * (through callbacks of array methods, which run right away): what it spreads is a part.
   */
  private laterAround(node: Ast.Node): Ast.JsxElement | undefined {
    const k = this.kind;
    for (let child: Ast.Node = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
      if (this.isFunctionBoundary(parent)) {
        if (!this.isArrayCallback(parent)) return undefined;
        continue;
      }
      // Its own tag and attributes are not inside it: `<Later>` is not inside itself, and what
      // `pending` or `fallback` renders shows while the part is on its way, so it comes with the first.
      if (parent.kind === k.JsxElement && !same((parent as Ast.JsxElement).openingElement, child) && this.isLaterTag((parent as Ast.JsxElement).openingElement)) {
        this.laterElements.set((parent as Ast.JsxElement).openingElement.getStart(this.sourceFile), parent as Ast.JsxElement);
        return parent as Ast.JsxElement;
      }
    }
    return undefined;
  }

  /**
   * TACTIQL1346: a part in a mutation's or a subscription's result, said at the element. Its result
   * comes whole (a mutation's is awaited once, each event of a subscription is one), so nothing could
   * show a part of it earlier. The spread is fetched with the rest.
   */
  private laterRefused(root: RootIR, element: Ast.Node): boolean {
    if (root.kind !== 'operation' || root.operation === 'query') return false;
    const name = this.text((element as Ast.JsxOpeningElement).tagName);
    this.report('error', codes.laterNotBuilt, element, laterRefusal(root.operation, name), { recipe: 'outside-later' });
    return true;
  }

  /**
   * The checks of `<Later>` once every spread is known: the schema has `@defer` (TACTIQL1347); no read
   * of schema data runs inside it in the parent's render (TACTIQL1344); it defers something (TACTIQL1345);
   * what each site is given can be handed to it (TACTIQL1346).
   */
  private checkLater(calls: readonly CallLike[]): void {
    const k = this.kind;
    const elements = calls.filter((call): call is Ast.JsxOpeningElement => call.kind === k.JsxOpeningElement && this.isLaterTag(call));
    const selfClosing = calls.filter((call): call is Ast.JsxSelfClosingElement => call.kind === k.JsxSelfClosingElement && this.isLaterTag(call));
    for (const element of selfClosing) {
      this.report('warning', codes.laterDefersNothing, element,
        `<${LATER} /> has no children: it defers nothing. Put the component that reads the slow fields inside it: <${LATER} pending={...}><Comments todo={todo} /></${LATER}>.`, { recipe: 'component-inside' });
    }
    if (!elements.length) return;
    if (!this.schema.canDefer) {
      for (const element of elements) {
        this.report('error', codes.laterNoDefer, element.tagName,
          `The schema does not declare @defer, so a response cannot come in parts and <${LATER}> cannot defer what is inside it. ` +
          "If the server answers @defer although its SDL leaves the directive out, say so in the config: later: 'defer'. " +
          `If it does not, use ${'QueryBoundary'} and give the slow part a query of its own.`, { recipe: 'config-later' });
      }
      return;
    }
    for (const element of elements) {
      const later = element.parent as Ast.JsxElement;
      const start = later.getStart(this.sourceFile);
      const sites = this.laterSites.filter((site) => site.later.start === start);
      for (const site of sites) {
        if (!('reason' in site.of)) continue;
        this.diagnostics.push(this.diagnostic('error', codes.laterNotBuilt, site.element.start, site.element.end,
          `What <${this.sourceFile.text.slice(site.element.start + 1).match(/^[\w$.]+/)?.[0] ?? 'it'}> is given inside <${LATER}> cannot be handed to <${LATER}> yet: ${site.of.reason}. ` +
          `Compute it before <${LATER}> (const first = ...; then <${LATER}>...<Comments todo={first} /></${LATER}>), or put <${LATER}> inside the component that computes it.`,
          { recipe: 'outside-later' }));
      }
      const reads = this.laterReads(later, sites);
      for (const read of reads) {
        const text = this.text(read);
        this.report('error', codes.laterRead, read,
          `"${text}" is read inside <${LATER}> while ${this.laterOwner(later)} renders, before the part arrives: it is fetched with the first part, ` +
          `and <${LATER}> does not wait for it. Read it in a component rendered inside <${LATER}> and give that component the object ` +
          `(<CommentCount todo={todo} /> reading ${text.replace(/^[\w$]+/, 'todo')}), or read it outside <${LATER}>.`, { recipe: 'component-inside' });
      }
      if (!sites.length && !reads.length && !this.laterWays.some((way) => way.later === start)) {
        // A tag given data whose component the compiler could not tell (TACTIQL1007, TACTIQL1055 at it): said so, not "no component".
        const unknown = [...this.unknownTags].find(([at]) => at >= element.end && at < later.closingElement.pos)?.[1];
        if (unknown) {
          this.report('warning', codes.laterDefersNothing, element.tagName,
            `<${LATER}> defers nothing: the compiler could not tell which component <${unknown}> inside it is (the error at <${unknown}> says why), ` +
            `so nothing inside it is a part, and it renders with the rest of the response. Render each component by its name inside <${LATER}> ` +
            `(<${LATER} pending={...}><Comments todo={todo} /></${LATER}>), or pick it from a list or object of the project written out (const readers = [Comments, Done]).`,
            { recipe: 'component-inside' });
          continue;
        }
        this.report('warning', codes.laterDefersNothing, element.tagName,
          `<${LATER}> defers nothing: no component inside it is given data of a query, so it renders what is inside it with the rest of the response, a QueryBoundary. ` +
          `Put the component that reads the slow fields inside it (<${LATER} pending={...}><Comments todo={todo} /></${LATER}>), or use QueryBoundary.`, { recipe: 'component-inside' });
      }
    }
  }

  /** The function a `<Later>` element is in, for messages. */
  private laterOwner(later: Ast.Node): string {
    const fn = this.laterFunction(later);
    return (fn && this.functionName(fn)) ?? 'the component';
  }

  /**
   * Reads of schema data inside a `<Later>` element that run while its function renders (in it, or
   * in callbacks of array methods), that are not on the way to what a site is given (`todo={todo.author}`,
   * the list a `.map` inside it renders rows of), nor of key fields (`key={todo.id}`), which come first.
   */
  private laterReads(later: Ast.JsxElement, sites: readonly LaterSite[]): Ast.Node[] {
    const k = this.kind;
    const out: Ast.Node[] = [];
    // The way to what each site is given: the value itself, and the list an array method inside
    // `<Later>` renders the site for (`todos.filter((todo) => todo.done)` in `.map((todo) => <Row todo={todo} />)`).
    const ways: { start: number; end: number }[] = [...sites.map((site) => site.value), ...this.laterWays];
    for (const site of sites) {
      let node: Ast.Node | undefined = this.nodeAt(site.element.start, site.element.end);
      for (; node && node.pos >= later.pos && node.end <= later.end; node = node.parent) {
        if (!this.isFunctionBoundary(node) || !this.isArrayCallback(node)) continue;
        const receiver = this.calleeMember((node.parent as Ast.CallExpression).expression)?.receiver;
        if (receiver) ways.push({ start: receiver.getStart(this.sourceFile), end: receiver.end });
      }
    }
    const onTheWay = (node: Ast.Node) => {
      const start = node.getStart(this.sourceFile);
      return ways.some((way) => way.start <= start && node.end <= way.end);
    };
    const visit = (node: Ast.Node): void => {
      if (this.isFunctionBoundary(node) && !this.isArrayCallback(node)) return;
      const entry = this.provenance.get(keyOf(node));
      if (entry?.field && entry.lands.some((land) => !land.structural)) {
        const keys = entry.lands.flatMap((land) => this.host.identityOf(land.set.type));
        if (entry.field !== '__typename' && !keys.includes(entry.field) && !onTheWay(node)) {
          out.push(node);
          return;
        }
      }
      node.forEachChild(visit);
    };
    // (Not its attributes: `pending` and `fallback` render instead of the children, with the first part.)
    for (const child of later.children) visit(child);
    return out;
  }

  /** The function a `<Later>` element is written in, for its label: not a callback of an array method. */
  private laterFunction(later: Ast.Node): FnNode | undefined {
    for (let parent = later.parent; parent; parent = parent.parent) {
      if (this.isFunctionBoundary(parent) && !this.isArrayCallback(parent)) return this.isFnNode(parent) ? parent : undefined;
    }
    return undefined;
  }

  /**
   * Records a fragment spread inside `<Later>` and returns its label: `<Function>_<Component>`, then
   * `_2`, `_3` for further sites of the same pair in one function, in source order. A second fragment
   * the same element spreads (a component with two data props) takes the next number.
   */
  private laterSite(later: Ast.JsxElement, element: Ast.JsxOpeningElement | Ast.JsxSelfClosingElement, site: Ast.Node, fragment: string, file: string, resolved?: string): string {
    const k = this.kind;
    const start = element.getStart(this.sourceFile);
    const id = `${start}#${file}#${fragment}`;
    const known = this.laterLabels.get(id);
    if (known) return known;
    const fn = this.laterFunction(later);
    // The function, after its module as a fragment's name has it (`Row` in Row.tsx, `list_Row` in
    // list.tsx): a document's parts are told apart by their labels, and module names are as unique as
    // fragment names are (TACTIQL2001). The compiled `$parts` of this module holds the label, so it cannot
    // depend on which other modules an operation spreads beside it.
    const owner = this.qualifiedName((fn && this.functionName(fn)) ?? undefined);
    const component = (tag: Ast.Node) => graphqlName(this.text(tag).split('.').at(-1)!);
    // (A tag bound by a value, `<Read>`: the component it is this time, so each one it may be has a label of its own.)
    const name = resolved !== undefined ? graphqlName(resolved) : component(element.tagName);
    // Every element of that component inside a `<Later>` of the function, in source order.
    const elements: number[] = [];
    const visit = (node: Ast.Node, inside: boolean): void => {
      if (this.isFunctionBoundary(node) && !same(node, fn) && !this.isArrayCallback(node)) return;
      if (node.kind === k.JsxElement && this.isLaterTag((node as Ast.JsxElement).openingElement)) inside = true;
      if ((node.kind === k.JsxSelfClosingElement || node.kind === k.JsxOpeningElement) && inside &&
          component((node as Ast.JsxOpeningElement).tagName) === name && !this.isLaterTag(node as Ast.JsxOpeningElement)) {
        elements.push(node.getStart(this.sourceFile));
      }
      node.forEachChild((child) => visit(child, inside));
    };
    visit(fn ?? this.sourceFile, false);
    const base = `${owner}_${name}`;
    const index = elements.indexOf(start);
    let label = index > 0 ? `${base}_${index + 1}` : base;
    const taken = new Set(this.laterSites.map((other) => other.label));
    for (let n = Math.max(index, 0) + elements.length + 1; taken.has(label); n++) label = `${base}_${n}`;
    this.laterLabels.set(id, label);
    const opening = later.openingElement;
    this.laterSites.push({
      later: { start: later.getStart(this.sourceFile), end: later.end, attributes: opening.attributes.end },
      label, fragment, file,
      element: { start, end: element.end },
      value: { start: site.getStart(this.sourceFile), end: site.end },
      of: this.laterOf(site, later),
    });
    return label;
  }

  /**
   * What the compiled `<Later>` is handed for a site (see `LaterSite.of`): the value passed when
   * everything it names is in scope at `<Later>`; for an item of a list mapped inside it
   * (`{todos.map((todo) => <Row todo={todo} />)}`), the list and `*`.
   */
  private laterOf(site: Ast.Node, later: Ast.JsxElement): LaterSite['of'] {
    const k = this.kind;
    const node = this.skipOuter(site);
    const inScope = (expression: Ast.Node): boolean => {
      let ok = true;
      const visit = (child: Ast.Node): void => {
        if (!ok) return;
        if (child.kind === k.Identifier) {
          const parent = child.parent;
          // (A property's name is no binding.)
          if (parent && parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, child)) return;
          if (parent && parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).name, child)) return;
          const declaration = this.declarationOf(child);
          // (Declared in the expression itself, a callback's parameter: evaluated again with it.)
          const own = declaration && declaration.pos >= expression.pos && declaration.end <= expression.end;
          if (declaration && !own && declaration.getSourceFile().fileName === this.file && declaration.pos >= later.pos && declaration.end <= later.end) ok = false;
          return;
        }
        child.forEachChild(visit);
      };
      visit(expression);
      return ok;
    };
    if (inScope(node)) return { start: node.getStart(this.sourceFile), end: node.end, path: [] };
    // An item of a list an array method inside `<Later>` is given: the list, every item.
    const path: string[] = [];
    let at: Ast.Node = node;
    while (at.kind === k.PropertyAccessExpression) {
      path.unshift(this.nameOfProperty((at as Ast.PropertyAccessExpression).name) ?? '?');
      at = this.skipOuter((at as Ast.PropertyAccessExpression).expression);
    }
    const declaration = at.kind === k.Identifier ? this.declarationOf(at) : undefined;
    const fn = declaration?.kind === k.Parameter ? declaration.parent : undefined;
    if (fn && this.isArrayCallback(fn) && same((fn as Ast.ArrowFunction).parameters[0], declaration)) {
      const member = this.calleeMember((fn.parent as Ast.CallExpression).expression);
      const receiver = member?.receiver;
      if (receiver) {
        const outer = this.laterOf(receiver, later);
        if (!('reason' in outer)) return { ...outer, path: [...outer.path, '*', ...path] };
      }
    }
    return { reason: `"${this.text(site)}" is computed inside <${LATER}>` };
  }

  /**
   * What a call hands over, by parameter: JSX attributes and children are properties
   * of the props parameter, and object literal arguments are taken apart. The receiver
   * is the object a method is called on.
   */
  protected callInputs(node: CallLike): { inputs: Input[]; receiver: Ast.Node | undefined } {
    const k = this.kind;
    const jsx = !this.isCallLike(node);
    const args: readonly Ast.Node[] = jsx ? [] : (node.arguments ?? []);

    const inputs: Input[] = [];
    if (jsx) {
      for (const attribute of node.attributes.properties) {
        if (attribute.kind === k.JsxSpreadAttribute) {
          inputs.push({ index: 0, name: undefined, expression: (attribute as Ast.JsxSpreadAttribute).expression, spread: true });
          continue;
        }
        const { name, initializer } = attribute as Ast.JsxAttribute;
        if (name.kind !== k.Identifier || (name as Ast.Identifier).text === 'key') continue;
        const expression = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
        if (expression) inputs.push({ index: 0, name: (name as Ast.Identifier).text, expression, spread: false });
      }
      for (const child of this.jsxChildren(node)) inputs.push({ index: 0, name: 'children', expression: child, spread: false });
    } else {
      // A list spread where it can be read hands its items at their places (`sortBy(...[todos, 'text'])`); after one that
      // cannot be read, the places of the arguments are not known, and they keep their own. Only for a package's function:
      // a project's is followed into its rest parameter, and the language's (`list.push(...todos)`) where the list is.
      // (And for a generic function of the project with no rest parameter, whose type parameters take what lands where: see
      // `followGeneric`.)
      const readsSpreads = args.some((arg) => arg.kind === k.SpreadElement) && (this.packageCode(node) || this.genericWithoutRest(node as Ast.CallExpression) ||
        this.spreadsIntoGenericRest(node as Ast.CallExpression));
      let shift = 0;
      const items: { arg: Ast.Node; index: number }[] = [];
      args.forEach((arg, at) => {
        if (arg.kind !== k.SpreadElement) {
          items.push({ arg, index: at + shift });
          return;
        }
        const spread = readsSpreads ? this.spreadItems((arg as Ast.SpreadElement).expression) : undefined;
        if (!spread) {
          // (A generic function of the project given a spread it cannot read: the spread itself, said in `followGeneric`.)
          if (readsSpreads && !this.packageCode(node)) items.push({ arg: (arg as Ast.SpreadElement).expression, index: at + shift });
          shift = 0;
          return;
        }
        spread.forEach((item, offset) => items.push({ arg: item, index: at + shift + offset }));
        shift += spread.length - 1;
      });
      items.forEach(({ arg, index }) => {
        if (this.isFunctionLiteral(arg)) return;
        const literal = this.skipOuter(arg);
        if (literal.kind !== k.ObjectLiteralExpression) {
          inputs.push({ index, name: undefined, expression: arg, spread: false });
          return;
        }
        for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
          if (property.kind === k.SpreadAssignment) {
            inputs.push({ index, name: undefined, expression: (property as Ast.SpreadAssignment).expression, spread: true });
            continue;
          }
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          let value: Ast.Node | undefined;
          if (property.kind === k.PropertyAssignment) value = (property as Ast.PropertyAssignment).initializer;
          else if (property.kind === k.ShorthandPropertyAssignment) value = (property as Ast.ShorthandPropertyAssignment).name;
          if (name !== undefined && value) inputs.push({ index, name, expression: value, spread: false });
        }
      });
    }

    let receiver: Ast.Node | undefined;
    if (!jsx) {
      receiver = this.calleeMember(node.expression)?.receiver;
    }
    return { inputs, receiver };
  }

  /** Ask for the locations the module will check before following any one read.
   * A callback inside an argument, for example, is visited by spreadsByReference
   * before sinkFlows gets to the same value. */
  private prefetchLocations({ calls, tags, casts, accesses }: NonNullable<ModuleAnalysis['collected']>, flows: readonly Ast.Node[]): void {
    try {
      const k = this.kind;
      const locations = new Set(flows);
      // mayHoldSchema looks through wrappers. A cast or non-null assertion
      // and its operand can have different types. Ask for each at its own site.
      for (const flow of flows) if (this.isWrapper(flow)) locations.add(this.skipOuter(flow));
      for (const cast of casts) {
        locations.add(cast);
        locations.add((cast as Ast.AsExpression).expression);
      }
      for (const access of accesses) {
        if (access.kind !== k.ElementAccessExpression) continue;
        const key = (access as Ast.ElementAccessExpression).argumentExpression;
        if (this.literalKey(key) === undefined) locations.add(key);
      }
      const inputs: Ast.Node[] = [];
      for (const node of calls) {
        const { inputs: parts, receiver } = this.callInputs(node);
        for (const input of parts) inputs.push(input.expression);
        if (receiver) inputs.push(receiver);
        // callInputs takes object literals apart. bindCallbacks also checks the whole argument.
        if (this.isCallLike(node)) {
          for (const arg of node.arguments ?? []) if (this.skipOuter(arg).kind === k.ObjectLiteralExpression) inputs.push(arg);
          if (node.kind === k.CallExpression) {
            if (node.arguments?.length) locations.add(this.skipOuter(node.expression));
            // ensureConsumers checks the result of every non-operation call.
            if (!this.operationsByCall.get(keyOf(node))) locations.add(node);
          }
        }
      }
      for (const tag of tags) inputs.push(...this.tagInputs(tag));
      for (const input of inputs) locations.add(input);
      this.prefetchTypes([...locations]);
      this.facts.prefetchInputs(inputs.map((node) => this.typeAt(node)));
    } catch {
      // Each analysis still asks for any missing type at the point of use.
    }
  }

  private tagInputs(node: Ast.TaggedTemplateExpression): Ast.Expression[] {
    return node.template.kind === this.kind.TemplateExpression ? (node.template as Ast.TemplateExpression).templateSpans.map((span) => span.expression) : [];
  }

  private spreadsFor(node: CallLike): void {
    // The generated entry points take no schema data, except `refetch()`, which only
    // needs to know which query to run again.
    const generated = node.kind === this.kind.CallExpression ? this.generatedEntry(node as Ast.CallExpression) : undefined;
    if (generated === REFETCH || generated === ERRORS_OF || generated === IS_STALE || generated === IS_REFRESHING) return this.checkRefetch(node as Ast.CallExpression, generated);
    if (generated === START_QUERY || generated === START_PAGES) return;
    // A provider of a context that carries schema data: its readers' fragments are spread
    // on its value (see `spreadContextReaders`).
    const provided = this.providerNamed(node);
    if (provided && this.dataContext(provided)) return;
    // A consumer of one: the functions it is given read what the context holds.
    if (!this.isCallLike(node) && this.isConsumerElement(node)) {
      const consumed = this.contextReadAt(node)?.context;
      if (consumed) return this.spreadConsumerChild(node, consumed);
    }
    if (node.kind === this.kind.CallExpression && this.bindsData(node as Ast.CallExpression)) return;
    const invoked = node.kind === this.kind.CallExpression ? this.spreadInvoked(node as Ast.CallExpression) : undefined;
    const { inputs, receiver } = this.callInputs(node);
    this.prefetchTypes([...inputs.map((input) => input.expression), ...(receiver ? [receiver] : [])]);
    // A function held in the items of a list written out in the project (`columns.map((column) => column.cell(todo))`): what each reads.
    const registry = this.registryCall(node);
    if (registry) this.spreadRegistry(node as Ast.CallExpression, registry);
    // A callback parameter called with schema data: what the functions bound to it read.
    // (A list written out of objects that may hold some, handed to a package: react-select's groups, `options={[{ label, options: todos }]}`,
    // whose rows `libraryKeys` finds inside.)
    // (Asked only of objects with a member that names a value, `madeAround`: column definitions of literals and functions are not.)
    const listed = (expression: Ast.Node) => {
      const list = this.skipOuter(expression);
      if (list.kind !== this.kind.ArrayLiteralExpression || !(list as Ast.ArrayLiteralExpression).elements
        .some((element) => this.skipOuter(element).kind === this.kind.ObjectLiteralExpression && this.madeAround(element, 0))) return false;
      const type = this.withoutNullish(this.typeAt(expression));
      return this.facts.isList(type) && this.listItemTypes(type).some((item) => this.typeHolds(this.withoutNullish(item))) && this.packageCode(node);
    };
    const handsData = (input: Input) => input.spread || this.carriedAt(input.expression).length > 0 || this.mayHoldSchema(input.expression) ||
      this.looseData(input.expression).length > 0 || listed(input.expression);
    // (A method of a class is whatever the receiver's class or subclass declares, not what a caller passes for a parameter.)
    const byType = !registry && node.kind === this.kind.CallExpression && this.dispatchesByType((node as Ast.CallExpression).expression);
    const slot: { param?: ParamPath; fixed: readonly number[]; tagged?: true } | undefined = invoked ??
      (registry ? { fixed: registry.fixed } : byType ? (inputs.some(handsData) ? this.spreadCallees(node) : undefined)
        : this.callbackSlot(node) ?? (inputs.some(handsData) ? this.spreadCallees(node) : undefined));
    if (slot?.param) this.spreadBinders(node as Ast.CallExpression, slot.param, slot.fixed);
    // Only calls that are handed schema data, or objects that may hold some, can need a fragment.
    // (A JSX element's props, spreads included, are each component's it may render: see `spreadTagged`.)
    const relevant = inputs.filter((input) => !(slot && (!input.spread || slot.tagged) && slot.fixed.includes(input.index)) && handsData(input));
    this.spreadsByReference(node, inputs, receiver);
    if (this.isCallLike(node)) this.looseLiterals(node, inputs, receiver);
    this.passCallbacks(node, inputs, receiver);
    this.bindCallbacks(node, inputs);
    this.returnedToAnything(node, inputs);
    if (node.kind === this.kind.CallExpression) this.formReturned(node as Ast.CallExpression, inputs);
    if (node.kind === this.kind.CallExpression && receiver) this.genericItemCallbacks(node as Ast.CallExpression, receiver);
    if (node.kind === this.kind.CallExpression) this.unreadArguments(node as Ast.CallExpression);
    if (!relevant.length) return;

    if (relevant.length) {
      // (A call of each function a list or object holds is no call of the one the checker names.)
      const fn = slot && !slot.param ? undefined : this.calleeFunction(node);
      const entry = fn && this.host.entryFor(fn);
      const slotAt = (index: number, path: readonly string[]) =>
        entry?.slots.find((slot) => slot.index === index && slot.path.length === path.length && slot.path.every((segment, at) => segment === path[at]));
      const context: SinkContext = { node, fn, entry };
      // A copy of schema data passed where the callee takes the whole parameter (`done({ ...todo, text: 'x' })`
      // for `done(t: Todo)`, see `dataCopyFor`): the other members of that argument are part of the copy.
      const copied = new Set<number>();
      for (const input of relevant) {
        if (!input.spread || copied.has(input.index)) continue;
        const copy = this.dataCopyFor(node, input, slotAt(input.index, []), fn);
        if (!copy) continue;
        copied.add(input.index);
        if (copy !== REPORTED) this.addSpread(copy.targets, copy.slot, entry!, copy.literal, node);
      }
      for (const input of relevant) {
        if (copied.has(input.index)) continue;
        if (input.spread) {
          // Properties written after a spread override what it passes.
          const later = new Set(inputs.slice(inputs.indexOf(input) + 1).filter((other) => other.index === input.index).map((other) => other.name));
          this.spreadPassThrough(input, later, context);
          continue;
        }
        const slot = slotAt(input.index, input.name === undefined ? [] : [input.name]);
        if (slot) {
          this.spreadOn(input.expression, slot, entry!, node);
          continue;
        }
        // An object written there for a parameter that holds the data in a property
        // (`holderText({ value: todo })` with `holder: Holder<Todo>`): the holder's fragment reads what it holds.
        const box = input.name !== undefined && fn ? slotAt(input.index, []) : undefined;
        const parameter = box && fn!.parameters[input.index];
        if (box && parameter && !parameter.dotDotDotToken && !this.facts.direct(this.withoutNullish(this.typeAt(parameter))).length &&
            this.carriedAt(input.expression).length) {
          this.spreadOn(input.expression, box, entry!, node);
          continue;
        }
        // A whole object passed where the callee takes it apart: `f(view)`, `f(props)`.
        if (input.name === undefined && entry?.slots.some((other) => other.index === input.index && other.path.length === 1)) {
          this.spreadPassThrough(input, new Set(), context);
          continue;
        }
        // Passed as a prop typed with some of a schema type's fields, whose object members the callee reads (`<Row todo={todo} />`
        // of `{ todo: Pick<Todo, 'text' | 'author'> }`): the same, one member down (see `projectedSlots`).
        if (input.name !== undefined && entry?.slots.some((other) => other.index === input.index && other.path.length === 2 && other.path[0] === input.name)) {
          this.spreadPassThrough(input, new Set(), context, input.name);
          continue;
        }
        // A fixture of mock() (`mockLive(current, mock<Todo>({ ... }))`) selects nothing wherever it goes.
        if (this.isMockValue(input.expression)) continue;
        // A function that takes no parameter there is not what runs (`useMemo(() => run)` is not
        // `() => run`): what the callee's type says it is called with decides.
        const reaches = !fn || input.index < fn.parameters.length || fn.parameters.some((parameter) => !!parameter.dotDotDotToken);
        this.sinkInput(input, reaches ? context : { node, fn: undefined, entry: undefined });
      }
    }
  }

  /**
   * A tagged template (`tag\`${todo}\``) is a call of its tag with the strings, then each substitution: what each
   * function the tag may be reads of the parameter a substitution lands on is spread on it, as for a call (see
   * `spreadCallees`, `spreadEach`). A tag the compiler cannot follow, handed schema data, is TACTIQL1055; one of a
   * library or a value of a function type, what its type says the parameter is (see `sinkInput`).
   */
  private spreadsForTag(node: Ast.TaggedTemplateExpression): void {
    const k = this.kind;
    const values = this.tagInputs(node);
    // Substitution `n` is argument `n + 1`: the strings come first.
    const handed = values.flatMap((expression, at) =>
      this.carriedAt(expression).length > 0 || this.mayHoldSchema(expression) ? [{ index: at + 1, expression }] : []);
    if (!handed.length) return;
    const call = node as unknown as CallLike;
    const found = this.functionsCalled(node.tag);
    const fns = [...found.fns];
    let unknown = found.unknown;
    for (const param of found.params) {
      const binders = this.host.bindersOf(param.fn, param.index, param.path);
      fns.push(...binders.fns);
      unknown ??= binders.unknown ?? (binders.overflow ? node.tag : undefined);
    }
    // A binding declared without a value (`declare const tag: Tag`): what its type says, as for a call (see `spreadCallees`).
    const bare = this.skipOuter(node.tag);
    const declaration = bare.kind === k.Identifier ? this.declarationOf(bare) : undefined;
    if (unknown && same(this.skipOuter(unknown), bare) && !fns.length && !found.params.length &&
        declaration?.kind === k.VariableDeclaration && !(declaration as Ast.VariableDeclaration).initializer) unknown = undefined;
    if (unknown && !this.mayBeProjectFunction(node.tag)) unknown = undefined;
    if (unknown) {
      this.reportUnresolved(node, unknown);
      return;
    }
    if (!fns.length) {
      // A library's tag, or a value of a function type: what its type says each parameter takes.
      for (const { index, expression } of handed) {
        const carried = this.carriedAt(expression);
        if (carried.length && this.reportBlind(node.tag, expression, carried)) continue;
        const signature = this.signatureOf(call);
        if (this.checker.isUnknownSignature(signature)) continue;
        this.sink(expression, this.facts.parameterType(signature, index), `the compiler cannot see the code of "${this.shortText(node.tag)}"`);
      }
      return;
    }
    const seen = new Set<string>();
    for (const fn of fns) {
      if (seen.has(keyOf(fn))) continue;
      seen.add(keyOf(fn));
      const entry = this.host.entryFor(fn);
      for (const slot of entry?.slots ?? []) {
        const input = handed.find((one) => one.index === slot.index);
        if (!input) continue;
        let value = this.resolve(input.expression);
        for (const segment of slot.path) {
          if (value.why && !value.targets.length) break;
          value = this.memberOf(value, segment, input.expression, undefined);
        }
        if (value.targets.length) this.addSpread(value.targets, slot, entry!, node, undefined, true);
      }
      // A parameter typed by what it reads selects that; one typed any is TACTIQL1160 (see `spreadEach`).
      for (const { index, expression } of handed) {
        const parameter = fn.parameters[index];
        // (A rest parameter: TACTIQL1001 where the function reads its items, see `sinkInput`.)
        if (!parameter || parameter.dotDotDotToken || entry?.slots.some((slot) => slot.index === index)) continue;
        const declared = this.constraintOf(this.typeAt(parameter));
        if (declared.flags & this.host.backend.sync.TypeFlags.Any && fn.body) {
          if (this.carriedAt(expression).length) this.anyParameter({ node: call, fn, entry }, index, expression);
          continue;
        }
        if (this.facts.direct(this.withoutNullish(declared)).length || this.isLoose(declared)) continue;
        if (this.carriedAt(expression).length) this.sink(expression, declared, undefined);
      }
    }
  }

  /**
   * TACTIQL1055 for `fn.bind(thisArg, todo)`: schema data bound to a function's parameters,
   * which a call of what `bind` returns passes on where the compiler does not follow it.
   * Written in a function that calls `fn`, the call is followed.
   */
  private bindsData(call: Ast.CallExpression): boolean {
    const member = this.calleeMember(call.expression);
    if (member?.name !== 'bind' || call.arguments.length < 2) return false;
    const declaration = this.symbolAt(member.nameNode)?.declarations[0];
    if (!declaration || !isExternalPath(declaration.path)) return false;
    const bound = call.arguments.slice(1);
    const data = bound.find((argument) => argument.kind !== this.kind.SpreadElement && this.carriedAt(argument).length > 0);
    if (!data) return false;
    // Called where it is made, or held in a \`const\` only called: each call is followed (\`spreadInvoked\`).
    if (this.followedFunctions(member.receiver) && this.boundOnlyCalled(call)) return false;
    const fn = this.text(member.receiver);
    const held = this.skipOuterUp(call.parent);
    const name = held.kind === this.kind.VariableDeclaration && (held as Ast.VariableDeclaration).name.kind === this.kind.Identifier
      ? this.text((held as Ast.VariableDeclaration).name) : 'run';
    const args = bound.map((argument) => this.text(argument)).join(', ');
    this.report('error', codes.callbackUnbound, call,
      `"${this.text(data)}" is schema data bound to "${fn}" with .bind(), which the compiler does not follow into the function a call of what it returns runs, ` +
      `so what "${fn}" reads of it cannot be added to the query. Call "${fn}" with it in a function written here: const ${name} = () => ${fn}(${args}).`,
      { recipe: 'bind-in-function' });
    return true;
  }

  /**
   * Whether what a `.bind()` returns is only called: where it is made (`f.bind(self, a)()`), or held in a `const` whose
   * every use in its module is a call (`const g = f.bind(self, a); g()`), so `spreadInvoked` follows each call.
   */
  private boundOnlyCalled(bind: Ast.CallExpression): boolean {
    const k = this.kind;
    const called = (node: Ast.Node) => {
      let outer = node;
      while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
      return outer.parent?.kind === k.CallExpression && same(this.skipOuter((outer.parent as Ast.CallExpression).expression), node);
    };
    if (called(bind)) return true;
    const held = this.skipOuterUp(bind.parent);
    if (held.kind !== k.VariableDeclaration) return false;
    const name = (held as Ast.VariableDeclaration).name;
    if (name.kind !== k.Identifier || !this.isConstName(name) || !same(this.skipOuter((held as Ast.VariableDeclaration).initializer!), bind)) return false;
    const uses = this.usesOf(name as Ast.Identifier);
    return uses.every((use) => use.getSourceFile().fileName === this.file && called(use));
  }

  /**
   * `refetch(target)` runs the query `target` was returned by again: it has to be what
   * `startQuery()` or `startPages()` returned, which the runtime knows. Data read from
   * it, or handed to a component, is not, and selects nothing here either way.
   */
  private checkRefetch(call: Ast.CallExpression, entry: string): void {
    const target = call.arguments[0];
    if (!target || target.kind === this.kind.SpreadElement) return;
    const value = this.resolve(target);
    const root = (t: Target) =>
      (t.root.kind === 'operation' && t.root.operation === 'query') || (t.root.kind === 'fragment' && this.consumers.has(t.root));
    // What `startQuery(todo)` returned: the object, in its own operation's data (the runtime knows that operation by it).
    const keyed = (t: Target) => t.root.kind === 'operation' && !!this.operationMeta.get(t.root)?.keyed && this.keyedPath(t.root)?.entity === t.set;
    if (value.feed || (value.targets.length && value.targets.every((t) => (root(t) && t.set === t.root.set && t.set.type === this.schema.queryType) || keyed(t)))) {
      if (entry === ERRORS_OF) this.checkPartial(target, value.feed ? [value.feed] : value.targets.map((t) => t.root));
      return;
    }
    // What `startQuery(definition, arg)` returned: the runtime knows the request it came from. (Whether it
    // was started with `partial: true` is in its options, which `errorsOf` does not check here.)
    if (value.definition || (value.targets.length && value.targets.every((t) => this.wholeResults.has(t.root as FragmentIR) && t.set === t.root.set))) {
      this.definitionHelper(target, entry);
      return;
    }
    // A hook's feed, returned to its caller.
    if (!value.targets.length && value.lazy?.has('pages') && this.facts.carried(this.typeAt(target)).length) return;
    const does = entry === REFETCH ? 'which query to run again' : entry === ERRORS_OF ? 'which result\'s errors to return' : 'which query\'s data it asks about';
    this.report('error', codes.refetchTarget, target,
      `${entry}() takes what ${START_QUERY}() or ${START_PAGES}() returned (or a hook returned of it), so that it knows ${does}, ` +
      `and "${this.text(target)}" is something else: data read from a query, or data a component received. ` +
      (entry === REFETCH
        ? 'Pass the query itself; a child component that needs to refresh its parent\'s query takes an onRefresh prop: ' +
          '<TodoList todos={todos} onRefresh={() => refetch(query)} />.'
        : `Pass the query itself, where it starts; a child component that needs to know takes it as a prop computed there.`));
  }

  /**
   * `errorsOf(name)`, `isStale(name)` or `refetch(name)` on what `startQuery(definition, arg)`
   * returned. The runtime knows an object it handed out by its identity, which a string, a
   * number or `null` does not have. So a helper given the name a `const` declares with the
   * call is compiled against the call itself: the declaration declares a handle first
   * (`const $tactiqlQuery_name = {}, name = startQuery(definition, arg, options, $tactiqlQuery_name)`),
   * fresh each render like the data, which the runtime keeps the request and its state on,
   * and the helper takes the handle. A value that travelled (a prop, a hook's return value)
   * keeps its identity, which only works for an object: a result that may be anything else
   * is an error there, rather than a helper that silently finds nothing.
   */
  private definitionHelper(target: Ast.Node, entry: string): void {
    const handle = this.definitionHandle(target);
    if (handle) {
      if (!this.handledHelpers.has(keyOf(target))) this.edits.push({ start: target.getStart(this.sourceFile), end: target.end, text: handle });
      this.handledHelpers.add(keyOf(target));
      return;
    }
    if (!this.mayBePrimitive(this.typeAt(target))) return;
    this.report('error', codes.helperOnScalar, target,
      `${entry}() finds what it asks about by the object ${START_QUERY}() returned, and "${this.text(target)}" may be a string, ` +
      `a number or null, which the runtime cannot tell apart from any other. Call ${entry}() on a const declared with the call, ` +
      `where ${START_QUERY}(definition, arg) runs (const name = ${START_QUERY}(definition, arg); ${entry}(name)), or ` +
      'make the definition return an object: (query) => ({ name: query.viewer.name }).', { recipe: 'call-on-const' });
  }

  /**
   * The handle of a `const` declared with `startQuery(definition, ...)` in this module that
   * `target` names, declared along with it on first use (see `definitionHelper`).
   */
  private definitionHandle(target: Ast.Node): string | undefined {
    const k = this.kind;
    const node = this.skipOuter(target);
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (!declaration || declaration.kind !== k.VariableDeclaration || declaration.getSourceFile() !== this.sourceFile) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    const list = variable.parent;
    if (!variable.initializer || variable.name.kind !== k.Identifier || !list || list.kind !== k.VariableDeclarationList) return undefined;
    if (!(list.flags & this.host.backend.ast.NodeFlags.Const)) return undefined;
    const start = this.skipOuter(variable.initializer);
    if (start.kind !== k.CallExpression || this.definitionUse(start as Ast.CallExpression)?.kind !== 'start') return undefined;
    const startCall = start as Ast.CallExpression;
    if (startCall.arguments.some((argument) => argument.kind === k.SpreadElement) || startCall.arguments.length > 3) return undefined;
    const id = keyOf(variable);
    let handle = this.definitionHandles.get(id);
    if (handle) return handle;
    handle = this.binding(`$tactiqlQuery_${(variable.name as Ast.Identifier).text}`);
    this.definitionHandles.set(id, handle);
    const at = variable.getStart(this.sourceFile);
    this.edits.push({ start: at, end: at, text: `${handle} = {}, ` });
    // The handle goes fourth, after the argument and the options, whichever of them the call leaves out.
    const args = startCall.arguments;
    const last = args[args.length - 1]!;
    const padding = ', undefined'.repeat(3 - args.length);
    this.edits.push({ start: last.end, end: startCall.end, text: `${padding}, ${handle})` });
    return handle;
  }

  /** Whether a value of this type may be something other than an object: a primitive, `null` or `undefined`. */
  private mayBePrimitive(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const objectLike = TypeFlags.Object | TypeFlags.NonPrimitive | TypeFlags.Intersection;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.mayBePrimitive(member));
    return !(type.flags & objectLike);
  }

  /**
   * `errorsOf(query)` returns the errors of data shown despite them, which only a query
   * started with `{ partial: true }` hands out: any other query throws its errors to the
   * error boundary, so asking would always return nothing.
   */
  private checkPartial(target: Ast.Node, roots: readonly RootIR[]): void {
    for (const root of roots) {
      if (root.kind !== 'operation') continue; // a hook's query: its options are in its own module
      const meta = this.operationMeta.get(root);
      if (!meta) continue;
      const options = meta.pages ? meta.call.arguments[2] : meta.options;
      if (options && this.partialOption(options)) continue;
      const call = meta.pages ? `${START_PAGES}(page, next, { partial: true })` : `${START_QUERY}({ partial: true })`;
      this.report('error', codes.errorsWithoutPartial, target,
        `errorsOf() returns the errors of data shown in spite of them, and ${root.name} is not started with { partial: true }: ` +
        'a result with errors throws to the error boundary, so there is never data with errors to ask about. ' +
        `Start it with ${call} to show partial data, or drop errorsOf() and handle the error in the boundary.`,
        { recipe: 'start-partial', related: [this.host.locate(this.file, meta.call.getStart(this.sourceFile), meta.call.end, `${root.name} starts here`)], ...this.partialFix(meta.call, options, meta.pages ? 2 : 0) });
    }
  }

  /**
   * `{ partial: true }` written into the call that starts the query: as its options when it
   * has none, as a property of an options object literal, or in place of `partial: false`.
   * Options from elsewhere (a variable) get no fix: the object may be shared.
   */
  private partialFix(call: Ast.CallExpression, options: Ast.Node | undefined, position: number): Pick<Diagnostic, 'fix'> {
    const k = this.kind;
    const edit = (start: number, end: number, text: string): Pick<Diagnostic, 'fix'> =>
      ({ fix: { description: 'Start the query with { partial: true }', edits: [{ file: this.file, start, end, text }] } });
    if (!options) {
      if (call.arguments.length !== position) return {};
      if (position === 0) {
        const open = this.sourceFile.text.indexOf('(', call.expression.end);
        return open < 0 || open >= call.end ? {} : edit(open + 1, open + 1, '{ partial: true }');
      }
      const last = call.arguments[position - 1]!;
      return edit(last.end, last.end, ', { partial: true }');
    }
    const node = this.skipOuter(options);
    if (node.kind !== k.ObjectLiteralExpression) return {};
    const properties = (node as Ast.ObjectLiteralExpression).properties;
    const written = properties.find((property) => property.kind === k.PropertyAssignment && this.nameOfProperty((property as Ast.PropertyAssignment).name) === 'partial');
    if (written) {
      const value = (written as Ast.PropertyAssignment).initializer;
      return this.skipOuter(value).kind === k.FalseKeyword ? edit(value.getStart(this.sourceFile), value.end, 'true') : {};
    }
    if (properties.some((property) => property.kind === k.SpreadAssignment || property.kind === k.ShorthandPropertyAssignment && this.nameOfProperty((property as Ast.ShorthandPropertyAssignment).name) === 'partial')) return {};
    const start = node.getStart(this.sourceFile) + 1;
    return edit(start, start, properties.length ? ' partial: true,' : ' partial: true ');
  }

  /** Whether query options written in the source set `partial` to `true`. */
  private partialOption(options: Ast.Node): boolean {
    const k = this.kind;
    const node = this.skipOuter(options);
    if (node.kind !== k.ObjectLiteralExpression) {
      // Options from elsewhere: their type says whether `partial` is always true.
      const type = this.facts.propertyType(this.typeAt(node), 'partial');
      return !!type && this.checker.typeToString(type) === 'true';
    }
    for (const property of (node as Ast.ObjectLiteralExpression).properties) {
      if (property.kind === k.ShorthandPropertyAssignment && this.nameOfProperty((property as Ast.ShorthandPropertyAssignment).name) === 'partial') return true;
      if (property.kind !== k.PropertyAssignment || this.nameOfProperty((property as Ast.PropertyAssignment).name) !== 'partial') continue;
      return this.skipOuter((property as Ast.PropertyAssignment).initializer).kind === k.TrueKeyword;
    }
    return false;
  }

  /**
   * Function references inside lists and objects written in the arguments, below what
   * `callInputs` lists (`schedule([{ run: show }])`, `{ tasks: [show] }`).
   */
  private nestedInputs(inputs: readonly Input[]): Input[] {
    const k = this.kind;
    const out: Input[] = [];
    const visit = (input: Input, node: Ast.Node, path: readonly string[]) => {
      const value = this.skipOuter(node);
      if (path.length && (value.kind === k.Identifier || value.kind === k.PropertyAccessExpression)) {
        out.push({ index: input.index, name: input.name, expression: node, spread: false, nested: path });
        return;
      }
      if (path.length > 4) return;
      if (value.kind === k.ArrayLiteralExpression) {
        for (const element of (value as Ast.ArrayLiteralExpression).elements) {
          if (element.kind !== k.SpreadElement && element.kind !== k.OmittedExpression) visit(input, element, [...path, '*']);
        }
      } else if (value.kind === k.ObjectLiteralExpression) {
        for (const property of (value as Ast.ObjectLiteralExpression).properties) {
          const name = property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment
            ? this.nameOfProperty((property as Ast.PropertyAssignment).name) : undefined;
          if (name === undefined) continue;
          visit(input, property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : (property as Ast.ShorthandPropertyAssignment).name, [...path, name]);
        }
      }
    };
    for (const input of inputs) if (!input.spread) visit(input, input.expression, []);
    return out;
  }

  /**
   * The type the callee declares for a value inside a list or object written in its
   * arguments (see `nestedInputs`), before it is instantiated: `(item: T) => void` of
   * `tasks: { run: (item: T) => void }[]`, so a callee generic in the data is told apart.
   */
  private nestedExpected(node: CallLike, input: Input, path: readonly string[]): Sync.Type | undefined {
    const signature = this.signatureOf(node);
    if (this.checker.isUnknownSignature(signature)) return undefined;
    const declaration = signature.declaration?.resolve();
    let type: Sync.Type | undefined = declaration
      ? this.facts.parameterType(this.facts.declaredSignature(declaration), input.index)
      : undefined;
    if (type && input.name !== undefined) type = this.facts.propertyType(this.withoutNullish(type), input.name);
    for (const step of path) {
      if (!type) return undefined;
      const base = this.withoutNullish(type);
      type = step === '*'
        ? (this.facts.isList(base) ? this.listItemTypes(base)[0] : undefined)
        : this.facts.propertyType(base, step);
    }
    return type;
  }

  /**
   * A function with fragments passed by reference (`todos.map(renderTodo)`,
   * `renderItem={TodoRow}`) is called with data the callee chooses, so its fragments
   * are spread on the data passed alongside it. That is only sound when the callee
   * cannot make up the data (see `callbackOf`): it is declared outside the project, or
   * generic in it. Otherwise, or when nothing alongside carries the data (a
   * higher-order component, `withBorder(TodoItem)`), it is an error.
   */
  private spreadsByReference(node: CallLike, inputs: readonly Input[], receiver: Ast.Node | undefined): void {
    const k = this.kind;
    // Reducers of subscriptions are spread on events (see `spreadReducer`).
    if (node.kind === k.CallExpression && this.operationsByCall.get(keyOf(node))) return;
    let external: boolean | undefined;
    for (const input of [...inputs, ...this.nestedInputs(inputs)]) {
      const expression = this.skipOuter(input.expression);
      if (input.spread) continue;
      if (expression.kind !== k.Identifier && expression.kind !== k.PropertyAccessExpression) {
        // `todos.map(cells[key])`, `list.sort(flag ? byText : byId)`, `list.sort(byKey('text'))`: each function it may be.
        if (!input.nested && input.name === undefined && this.isCallLike(node) && !this.isFunctionLiteral(expression) &&
            (external ??= this.isExternalCallLike(node))) this.spreadPicked(node, input, expression, inputs, receiver);
        continue;
      }
      if (this.carriedAt(expression).length) continue;
      if (!input.nested && this.registryHandedOut(node, input, expression)) continue;
      const fn = this.functionFromExpression(expression);
      const entry = fn && this.host.entryFor(fn);
      if (!entry) {
        // `todos.map(helpers.byText)`: a function of the project the compiler does not follow to by name is each one it may be.
        if (!input.nested && input.name === undefined && this.isCallLike(node) && this.mayBeProjectFunction(expression) &&
            (external ??= this.isExternalCallLike(node)) && this.rowsHandedAt(node, input).length) {
          this.spreadPicked(node, input, expression, inputs, receiver, true);
        } else if (fn && !(external ??= this.isExternalCallLike(node))) {
          const others = inputs.filter((other) => other !== input && !other.spread && !this.isFunctionLiteral(other.expression)).map((other) => other.expression);
          this.followThroughGeneric(node, input, fn, undefined, expression, [receiver, ...others]);
        }
        continue;
      }
      // Wrapped by a higher-order component that renders it where its result is rendered.
      if (node.kind === k.CallExpression && same(this.transparentlyWrapped(node as Ast.CallExpression), input.expression)) continue;
      const others = inputs.filter((other) => other !== input && !other.spread && !this.isFunctionLiteral(other.expression)).map((other) => other.expression);
      external ??= this.isExternalCallLike(node);
      if (external) {
        // Library callees: what they call it with is what they were given. A prop or a member by name too (see `spreadHandedByName`).
        if (!this.isCallLike(node) || input.name !== undefined || input.nested) {
          this.spreadHandedByName(node, input, fn, entry, expression, [receiver, ...others], inputs.filter((other) => other !== input));
          continue;
        }
        const targets = this.rowTargets(this.union([receiver, ...others.filter((other) => !this.isFunctionLiteral(other))]));
        for (const slot of entry.slots) if (!slot.path.length) this.addSpread(targets, slot, entry, node, undefined);
        this.followHanded(node, input, fn!, entry, targets, expression);
        continue;
      }
      const context: SinkContext = { node, fn: undefined, entry: undefined };
      const declared = input.nested ? this.nestedExpected(node, input, input.nested) : this.expectedAt(context, input.index, input.name, input.expression);
      const callable = declared && this.constraintOf(this.withoutNullish(declared));
      // Typed loosely (`<F>(fn: F) => F`, `unknown`): the callee cannot call it with typed data.
      if (!callable || this.isLoose(callable)) continue;
      const signatures = this.facts.callSignaturesOf(callable);
      const callee = this.calleeText(node);
      const label = this.text(expression);
      // A project function calls it with data of fixed types: that function's side spreads
      // what it reads where it calls it (see `bindCallbacks`).
      const target = this.calleeFunction(node);
      for (const slot of entry.slots) {
        const fixed = signatures.some((signature) => {
          let expected: Sync.Type | undefined = this.facts.parameterType(signature, slot.index);
          if (this.isGenericData(expected)) return false;
          if (slot.path.length) expected = this.facts.propertyType(this.withoutNullish(expected), slot.path[0]!);
          return !expected || !this.isGenericData(expected);
        });
        if (fixed && target) continue;
        const made = fixed && node.kind === k.NewExpression ? this.symbolAt((node as Ast.NewExpression).expression)?.declarations ?? [] : [];
        if (made.length && !this.outOfSight(made)) {
          // A class of the project keeps what it is given, and its methods call it later.
          this.report('error', codes.callbackData, expression,
            `"new ${callee}()" keeps "${label}", and the compiler does not follow what the instance calls it with later, so it cannot tell ` +
            `which query to add the fields "${label}" reads to. Call "${label}" where the data is, or hand the data to the same call.`, { recipe: 'call-where-data' });
          return;
        }
        if (fixed) {
          this.report('error', codes.callbackData, expression,
            `"${callee}" may call "${label}" with ${slot.on} data from anywhere, and its code is out of sight, so the compiler cannot tell ` +
            `which query to add the fields "${label}" reads to. Call a function of this project whose code the compiler can see, make ` +
            `"${callee}" generic in that data (<T>(items: T[], render: (item: T) => ...)) so it can only pass on data given to it here, ` +
            `or render "${label}" where the data is.`, { recipe: 'make-callee-generic' });
          return;
        }
        const sources = [receiver, ...others].filter((other): other is Ast.Node => !!other && this.carriedAt(other).length > 0);
        if (!sources.length) {
          this.report('error', codes.callbackData, expression,
            `Nothing passed to "${callee}" alongside "${label}" carries the ${slot.on} data it reads, so the compiler cannot tell ` +
            `which query to add its fields to. Render "${label}" where the data is passed to it (<${label} ${slot.path[0] ?? 'data'}={...} />) ` +
            'instead of wrapping it, or pass the data to the same call.', { recipe: 'render-wrapped' });
          return;
        }
        this.addSpread(this.compatible(this.union(sources).targets, this.schema.possibleTypes(slot.on)), slot, entry, node, undefined);
      }
      this.followThroughGeneric(node, input, fn!, entry, expression, [receiver, ...others]);
    }
  }

  /**
   * A function of the project with fragments given by name to code out of sight as a prop or a member of an object
   * (react-select's `getOptionLabel={labelOf}`, `Option={TodoOption}` reading `props.data`): the package calls it with what
   * it was given beside it, as at a call's place (`todos.map(byName)`), where the package's type for it hands the data to
   * that parameter (or to its member, for a slot one member down). Was: passed over, and what it reads not fetched. When
   * nothing beside it carries the data, TACTIQL1018 at the name.
   */
  private spreadHandedByName(node: CallLike, input: Input, fn: FnNode | undefined, entry: Entry, expression: Ast.Node, others: readonly (Ast.Node | undefined)[],
    named: readonly Input[]): void {
    // Followed already by `libraryKeys`' walk: a `const` of a function literal, through its value, and a function inside an
    // object below a prop or member (`components={{ Option: TodoOption }}`, said there of another module's).
    if (!fn || this.isFunctionLiteral(fn) || input.nested || input.name === undefined) return;
    const byName = this.handedByName(node, input.index, input.name);
    if (!byName) return;
    const slots = entry.slots.flatMap((slot) => {
      const through = slot.path.length <= 1 ? byName.handed(slot.index, slot.path) : undefined;
      return through ? [{ slot, through }] : [];
    });
    if (!slots.length) return;
    const sources = others.filter((other): other is Ast.Node => !!other && (this.carriedAt(other).length > 0 || this.heldTypenames(this.typeAt(other)).length > 0));
    const targets = sources.length ? this.rowTargets(this.union(sources)) : [];
    for (const { slot, through } of slots) {
      // A member the package's type does not name, that reaches the function through its own type parameter (react-window
      // 2's `rowComponent: (props: { index, style } & RowProps) => ...`): the data the code gives at that member of the prop
      // typed by the parameter (`rowProps={{ todos }}`, typed by a mapped type over it), not anything beside it.
      const rows = this.compatible(through === true ? targets : this.handedThrough(node, through, slot.path[0]!, named, byName.declared),
        this.schema.possibleTypes(slot.on));
      if (!rows.length) {
        const callee = this.calleeText(node);
        const label = this.text(expression);
        this.report('error', codes.callbackData, expression,
          `"${callee}" may call "${label}" with ${slot.on} data from anywhere: nothing passed to it alongside carries that data, and its code ` +
          `is out of sight. Pass the data to the same ${this.isCallLike(node) ? 'call' : 'element'}, or call "${label}" here with it.`,
          { recipe: 'call-where-data' });
        return;
      }
      this.addSpread(rows, slot, entry, node, undefined);
    }
  }

  /**
   * For `spreadHandedByName` and `libraryKeys`: how code out of sight hands the data to a function given by name at a
   * prop or member (`name`, of the argument at `index`). `handed(index, path)` says it for the function's parameter at
   * `index` (or its member `path[0]`): `true` where the package's declared type for it names one of the package's own type
   * parameters, which it fills with what it is given beside it (`getOptionLabel: (option: Option) => string` of
   * `Select<Option>`); the type parameter itself where the member is not named but the parameter takes the type parameter
   * whole beside what it names (`(props: { index, style } & RowProps) => ...`); undefined where neither: a type the code
   * named (a context's `value: (todo: Todo) => unknown`), or a value the package only copies.
   */
  private handedByName(node: CallLike, index: number, name: string): {
    declared: Sync.Signature; handed: (index: number, path: readonly string[]) => true | Sync.Type | undefined;
  } | undefined {
    const signature = this.signatureOf(node);
    const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration?.resolve();
    if (!declaration) return undefined;
    const declared = this.facts.declaredSignature(declaration);
    const own = declared.typeParameters ?? [];
    if (!own.length) return undefined;
    const { TypeFlags } = this.host.backend.sync;
    const callables = this.unionMembers(this.genericMember([this.facts.parameterType(declared, index)], name)
      .map((type) => this.withoutNullish(type))).flatMap((type) => this.facts.callSignaturesOf(type));
    const handed = (at: number, path: readonly string[]): true | Sync.Type | undefined => {
      for (const callable of callables) {
        if (at >= callable.parameters.length) continue;
        const parameter = this.withoutNullish(this.facts.parameterType(callable, at));
        const type = path.length ? this.facts.propertyType(parameter, path[0]!) : parameter;
        if (type && own.some((each) => this.typeMentions(type, each, 0))) return true;
        if (type || !path.length) continue;
        const parts = parameter.flags & TypeFlags.Intersection ? (parameter as Sync.UnionOrIntersectionType).getTypes() : [parameter];
        const through = parts.find((part) => own.includes(part.id));
        if (through) return through;
      }
      return undefined;
    };
    return { declared, handed };
  }

  /**
   * For `libraryKeys`: whether a function declaration of the project with a body, given by name at a prop or a member of an
   * object argument (`rowComponent={TextRow}`), is followed where it is given (`spreadHandedByName`): the package's type
   * hands each of its reads of the data (its fragment's slots) the data given beside it, or, with no read of the data, its
   * first parameter takes what the package is given. Then what it reads is selected there, and nothing else is needed.
   */
  private followedByName(node: CallLike, value: Ast.Node, fn: FnNode): boolean {
    const k = this.kind;
    if (!fn.body || isExternalPath(fn.getSourceFile().fileName)) return false;
    const holder = value.parent?.kind === k.JsxExpression ? value.parent.parent : value.parent;
    let place: { index: number; name: string } | undefined;
    if (holder?.kind === k.JsxAttribute && !this.isCallLike(node)) {
      const name = this.nameOfProperty((holder as Ast.JsxAttribute).name);
      if (name !== undefined) place = { index: 0, name };
    } else if ((holder?.kind === k.PropertyAssignment || holder?.kind === k.ShorthandPropertyAssignment) && holder.parent?.kind === k.ObjectLiteralExpression &&
      this.isCallLike(node)) {
      const name = this.nameOfProperty((holder as Ast.PropertyAssignment).name);
      const index = (node.arguments ?? []).findIndex((argument) => same(this.skipOuter(argument), holder.parent!));
      if (name !== undefined && index >= 0) place = { index, name };
    }
    if (!place) return false;
    const byName = this.handedByName(node, place.index, place.name);
    if (!byName) return false;
    const slots = this.host.entryFor(fn)?.slots ?? [];
    if (!slots.length) return byName.handed(0, []) !== undefined;
    return slots.every((slot) => slot.path.length <= 1 && byName.handed(slot.index, slot.path) !== undefined);
  }

  /**
   * For `spreadHandedByName`: the data given at member `member` of the prop or member beside it that the package types by
   * its type parameter `through` (`rowProps={{ todos }}` of `rowProps: ExcludeForbiddenKeys<RowProps>`, a mapped type over
   * it): where the value is an object the compiler reads, that member's; else what the whole value holds.
   */
  private handedThrough(node: CallLike, through: Sync.Type, member: string, named: readonly Input[], declared: Sync.Signature): readonly Target[] {
    const out: Target[] = [];
    for (const other of named) {
      if (other.name === undefined || other.spread || other.nested || this.isFunctionLiteral(this.skipOuter(other.expression))) continue;
      const typed = this.genericMember([this.facts.parameterType(declared, other.index)], other.name).map((type) => this.withoutNullish(type));
      if (!typed.some((type) => type.id === through.id || (type.isMappedType() && this.typeMentions(type, through.id, 0)))) continue;
      const value = this.resolve(other.expression);
      const written = value.members?.get(member);
      out.push(...this.rowTargets(written ? this.union(written) : value));
    }
    return out;
  }

  /**
   * A function of the project handed to a callee of the project generic in the data (`apply<T>(items: T[], fn: (item: T)
   * => string)`), which calls it with what is handed alongside: its parameters typed by what they read select that there,
   * as for a library call (see `followHanded`).
   */
  private followThroughGeneric(node: CallLike, input: Input, fn: FnNode, entry: Entry | undefined, expression: Ast.Node, others: readonly (Ast.Node | undefined)[]): void {
    if (input.nested || input.name !== undefined || !this.isCallLike(node)) return;
    const sources = others.filter((other): other is Ast.Node => !!other && (this.carriedAt(other).length > 0 || this.heldTypenames(this.typeAt(other)).length > 0));
    const resolved = this.signatureOf(node);
    const own = this.checker.isUnknownSignature(resolved) ? undefined : resolved.declaration?.resolve();
    const declaredAt = own && this.facts.parameterType(this.facts.declaredSignature(own), input.index);
    if (!sources.length || !declaredAt) return;
    const generic = (index: number) => this.unionMembers([this.withoutNullish(declaredAt)]).some((member) =>
      this.facts.callSignaturesOf(member).some((signature) => index < signature.parameters.length && this.isGenericData(this.facts.parameterType(signature, index))));
    this.followHanded(node, input, fn, entry, this.rowTargets(this.union(sources)), expression, generic);
  }

  /**
   * For `spreadPicked`: a function whose own parameters are typed loose (`(value: any) => boolean` of lodash's
   * `matches({ done: true })`, `iteratee('text')`), at a position the call declares a function taking schema data
   * (`filter`'s `ListIterateeCustom<Todo, boolean>`): it is called with that data, as the declaration says.
   */
  private looseCalledWithData(node: CallLike, input: Input, type: Sync.Type): boolean {
    const own = this.facts.callSignaturesOf(type);
    // (`(...args: any[]) => any`: a rest list of loose values is loose too.)
    const loose = (type: Sync.Type) => this.isLoose(type) || (this.facts.isList(type) && this.listItemTypes(type).every((item) => this.isLoose(item)));
    if (!own.length || !own.every((signature) => signature.parameters.every((_, index) => loose(this.facts.parameterType(signature, index))))) return false;
    const signature = this.signatureOf(node);
    if (this.checker.isUnknownSignature(signature) || input.name !== undefined) return false;
    const declared = this.facts.parameterType(signature, input.index);
    if (this.unionMembers([this.withoutNullish(declared)]).some((member) => this.facts.callSignaturesOf(member).some((callable) =>
      callable.parameters.some((_, index) => this.heldTypenames(this.facts.parameterType(callable, index)).length > 0)))) return true;
    // Resolved to an overload that takes any object there (lodash's `map(collection, iteratee?: object)`, which a function is):
    // another overload of the same function takes a function there that it calls with what the data is handed as.
    if (!this.isCallLike(node)) return false;
    const args = (node as Ast.CallExpression).arguments ?? [];
    const data = args.findIndex((argument, index) => index !== input.index && argument.kind !== this.kind.SpreadElement && this.carriedAt(argument).length > 0);
    if (data < 0) return false;
    return this.facts.callSignaturesOf(this.withoutNullish(this.typeAt((node as Ast.CallExpression).expression))).some((sibling) => {
      if (input.index >= sibling.parameters.length || data >= sibling.parameters.length) return false;
      const handed = (sibling.typeParameters ?? []).filter((parameter) => this.typeMentions(this.facts.parameterType(sibling, data), parameter, 0));
      return handed.length > 0 && this.unionMembers([this.withoutNullish(this.facts.parameterType(sibling, input.index))]).some((member) =>
        this.facts.callSignaturesOf(member).some((callable) => callable.parameters.some((_, index) =>
          handed.some((parameter) => this.typeMentions(this.facts.parameterType(callable, index), parameter, 0)))));
    });
  }

  /**
   * For `spreadsByReference`: a function handed to a library call that is no name, picked or made
   * where it is passed (`todos.map(cells[key])`, `list.sort(flag ? byText : byId)`, `list.sort(byKey('text'))`):
   * the fragments of each function it may be are spread on the data handed alongside, which is what the
   * library calls it with. One the compiler cannot follow is TACTIQL1055, with a function written there.
   */
  private spreadPicked(node: CallLike, input: Input, expression: Ast.Node, inputs: readonly Input[], receiver: Ast.Node | undefined, byName = false): void {
    if (this.carriedAt(expression).length) return;
    const type = this.withoutNullish(this.typeAt(expression));
    if (!this.fixedDataParameters(type).length && !this.looseCalledWithData(node, input, type) && !this.rowsHandedAt(node, input).length) return;
    const others = inputs.filter((other) => other !== input && !other.spread && !this.isFunctionLiteral(this.skipOuter(other.expression))).map((other) => other.expression);
    // (Rows that hold the data in members too, `todos.map((todo) => ({ todo }))`: see `selectHanded`.)
    const targets = this.rowTargets(this.union([receiver, ...others].filter((other): other is Ast.Node => !!other &&
      (this.carriedAt(other).length > 0 || this.heldTypenames(this.typeAt(other)).length > 0))));
    if (!targets.length) return;
    const found = this.callbacksIn(expression);
    const fns = [...found.fns];
    let unknown = found.unknown;
    for (const param of found.params) {
      const binders = this.host.bindersOf(param.fn, param.index, param.path);
      // (Handed on by name, `todos.map(props.renderItem)`: a function written in place where the prop is given,
      // `renderItem={(todo) => ...}`, is followed there with what the component hands it, as for `todos.map((todo) =>
      // props.renderItem(todo))`; one given by its name, `renderItem={label}`, is followed here.)
      fns.push(...(byName ? binders.fns.filter((fn) => !this.writtenInPlace(fn)) : binders.fns));
      unknown ??= binders.unknown ?? (binders.overflow ? expression : undefined);
    }
    // A function another call made, whose type names what it reads (`prop('text')`): those fields, and nothing to say.
    // One that names a field the data lacks is not followed so: TACTIQL1055 below.
    if (unknown && !fns.length && same(this.skipOuter(unknown), this.skipOuter(expression))) {
      const reads = this.madeReads(expression);
      const typenames = [...new Set(targets.flatMap((target) => this.schema.possibleTypes(target.set.type)))];
      if (reads && reads.every((name) => typenames.some((typename) => !!this.schema.field(typename, name)))) {
        for (const name of reads) this.selectPath(targets, typenames, [name], expression, this.calleeText(node));
        return;
      }
    }
    if (unknown) {
      const label = this.text(expression);
      const local = unknown.getSourceFile().fileName === this.file;
      const what = `"${local ? this.codeLine(unknown) : this.foreignText(unknown)}"${local ? '' : ` (${this.host.position(unknown)})`}`;
      const made = this.skipOuter(unknown).kind === this.kind.CallExpression;
      const count = Math.max(1, this.facts.callSignaturesOf(type)[0]?.parameters.length ?? 1);
      const names = count === 1 ? ['item'] : Array.from({ length: count }, (_, index) => String.fromCharCode(97 + index));
      const call = `(${names.join(', ')}) => cells[key](${names.join(', ')})`;
      this.report('error', codes.callbackUnbound, expression,
        `Cannot see which functions "${label}" may be: "${this.calleeText(node)}" calls it with schema data, and what those functions read has to be ` +
        `added to the query, but ${what} ${made ? 'is a function that call returns, which the compiler does not follow to every function it may return' : 'may be any function'}. ` +
        `Pass a function written here that calls each function by its name, or picks it from an object or list of the project written out: \`${call}\`.`,
        { recipe: 'call-function-list' });
      return;
    }
    for (const fn of fns) {
      const entry = this.host.entryFor(fn);
      for (const slot of entry?.slots ?? []) {
        if (!slot.path.length) this.addSpread(this.compatible(targets, this.schema.possibleTypes(slot.on)), slot, entry!, node, undefined);
      }
      this.followHanded(node, input, fn, entry, targets, expression);
    }
  }

  /** For `spreadPicked`: a function expression written where it is given (an argument, a prop, a property), not one held by a name. */
  private writtenInPlace(fn: FnNode): boolean {
    const k = this.kind;
    if (fn.kind !== k.ArrowFunction && fn.kind !== k.FunctionExpression) return false;
    let at: Ast.Node = fn;
    while (at.parent && (at.parent.kind === k.ParenthesizedExpression || at.parent.kind === k.AsExpression || at.parent.kind === k.SatisfiesExpression)) at = at.parent;
    return at.parent?.kind !== k.VariableDeclaration;
  }

  /**
   * For `spreadPicked`: the fields a function another call made says by its type that it reads of what it is called
   * with. Generic in its own parameter, constrained to an object of them (ramda's `prop('text')`, typed
   * `<U extends { text?: unknown }>(obj: U) => U['text']`); or its parameter is a type parameter of the call that made it,
   * and that call names a key of it (remeda's `prop<T, Key extends KeysOfUnion<T>>(key: Key): (data: T) => ...`).
   * Undefined when its type says nothing of what it reads.
   */
  private madeReads(expression: Ast.Node): readonly string[] | undefined {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const made = this.skipOuter(expression);
    if (made.kind !== k.CallExpression || !this.isExternalCall(made as Ast.CallExpression)) return undefined;
    const call = made as Ast.CallExpression;
    const signatures = this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(call)));
    if (signatures.length !== 1 || !signatures[0]!.parameters.length) return undefined;
    const parameter = this.facts.parameterType(signatures[0]!, 0);
    if (parameter.isTypeParameter()) {
      const constraint = parameter.getConstraint();
      if (!constraint || !(constraint.flags & TypeFlags.Object) || this.checker.getIndexInfosOfType(constraint).length) return undefined;
      const names = this.checker.getPropertiesOfType(constraint).map((property) => property.name);
      return names.length ? names : undefined;
    }
    const maker = this.signatureOf(call);
    if (this.checker.isUnknownSignature(maker) || !maker.declaration || !isExternalPath(maker.declaration.path)) return undefined;
    const resolved = maker.declaration.resolve();
    if (!resolved) return undefined;
    const declared = this.facts.declaredSignature(resolved);
    const result = this.facts.callSignaturesOf(this.withoutNullish(this.checker.getReturnTypeOfSignature(declared)));
    const tied = new Set((declared.typeParameters ?? []).filter((own) =>
      result.some((each) => each.parameters.length > 0 && this.typeMentions(this.facts.parameterType(each, 0), own, 0))));
    if (!tied.size) return undefined;
    const names: string[] = [];
    call.arguments.forEach((argument, index) => {
      const key = index < declared.parameters.length ? this.literalKey(this.skipOuter(argument)) : undefined;
      if (key !== undefined && this.keyPosition(this.facts.parameterType(declared, index), tied, 0)) names.push(key);
    });
    return names.length ? names : undefined;
  }

  /**
   * The parameters at which a library call calls the function handed as `input` with schema data, as its declaration
   * says once resolved here: `todos.map(f)` calls `f(todo, index, todos)`, so 0 and 2; `todos.reduce(f, '')` 1 and 3.
   */
  private rowsHandedAt(node: CallLike, input: Input): readonly number[] {
    if (input.name !== undefined || input.nested || !this.isCallLike(node)) return [];
    const signature = this.signatureOf(node);
    if (this.checker.isUnknownSignature(signature)) return [];
    const declared = this.withoutNullish(this.facts.parameterType(signature, input.index));
    const out = new Set<number>();
    for (const member of this.unionMembers([declared])) {
      for (const callable of this.facts.callSignaturesOf(member)) {
        callable.parameters.forEach((_, index) => {
          if (this.heldTypenames(this.facts.parameterType(callable, index)).length) out.add(index);
        });
      }
    }
    return [...out].sort((a, b) => a - b);
  }

  /**
   * A function of the project handed where a library call calls it with schema data (`todos.map(byText)`,
   * `todos.toSorted(compare)`, `Array.from(todos, label)`) is followed as if called there with that data,
   * `todos.map((todo) => byText(todo))`: a parameter of a schema type gets a fragment (its slot, spread by the caller),
   * one typed by what it reads (`{ text: string }`, `Pick<Todo, 'text'>`, `<T extends { text: string }>`) selects
   * that, one typed unknown what it is cast to inside (else it is data handed whole: TACTIQL1096 when nothing reads it),
   * and one typed any, or with any below it (`readonly any[]` handed a list), is TACTIQL1160. `only` keeps the parameters a callee of the project calls with the data alongside.
   */
  private followHanded(node: CallLike, input: Input, fn: FnNode, entry: Entry | undefined, targets: readonly Target[], expression: Ast.Node,
    only?: (index: number) => boolean): void {
    if (!targets.length || !fn.parameters) return;
    const { TypeFlags } = this.host.backend.sync;
    const signature = this.signatureOf(node);
    if (this.checker.isUnknownSignature(signature)) return;
    const declared = this.withoutNullish(this.facts.parameterType(signature, input.index));
    for (const index of this.rowsHandedAt(node, input)) {
      const parameter = fn.parameters[index];
      if (!parameter || parameter.dotDotDotToken || (only && !only(index))) continue;
      const handed = this.unionMembers([declared]).flatMap((member) => this.facts.callSignaturesOf(member))
        .map((callable) => this.facts.parameterType(callable, index));
      // Rows that hold the data in members (`todos.map((todo) => ({ todo })).map(fn)`, a tuple): see `selectHanded`.
      const holder = handed.length === 1 && this.holdsInMembers(handed[0]!);
      if (entry?.slots.some((slot) => slot.index === index && (!holder || !slot.path.length))) continue;
      const typenames = [...new Set(handed.flatMap((type) => this.heldTypenames(type)))];
      const rows = this.compatible(targets, typenames);
      if (!rows.length) continue;
      const own = this.constraintOf(this.typeAt(parameter));
      // Typed any, or with any below it where the data goes (`readonly any[]` given a list, `{ items: any[] }` given an
      // object holding it): as a call written out is (`anyStands`, the same test for both, given what the call hands it,
      // so a member typed any that holds no data, `{ todo: Todo; extra?: any }`, says nothing).
      if (this.anyStands(own, handed[0])) {
        if (fn.body) this.anyHanded(node, parameter, expression, handed[0]!, own);
        continue;
      }
      // (And a list whose items the parameter types unknown, cast inside: `(items[0] as { text: string })`.)
      if (holder || (handed.length === 1 && this.looseAt(handed[0]!, own, 0))) {
        this.selectHanded(node, rows, handed[0]!, own, fn, entry, index, [], expression, 0);
        continue;
      }
      if (this.facts.direct(this.withoutNullish(own)).length) continue;
      // Typed loosely (`unknown`, `object`, `{}`), each row followed into the body as `followLoose` does for a call. (Not
      // a type parameter constrained so, `T extends object`: the walk of generic helpers follows that one.)
      if (!holder && handed.length === 1 && this.looselyTyped(own) && !this.withoutNullish(this.typeAt(parameter)).isTypeParameter() && fn.body && !this.narrows(fn) && !isExternalPath(fn.getSourceFile().fileName)) {
        const items = this.facts.isList(this.withoutNullish(handed[0]!));
        const effects = parameter.name.kind === this.kind.Identifier ? this.looseEffectsOf(fn, index, [], items, 0) : undefined;
        const caller = this.shortText(this.isCallLike(node) ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
        const named = parameter.name.kind === this.kind.Identifier ? this.shortText(parameter.name) : `#${index + 1}`;
        const literal = this.isFunctionLiteral(this.skipOuter(input.expression));
        const name = literal ? 'the function' : `"${this.shortText(input.expression)}"`;
        if (effects && this.sayLoose(effects, { expression, typenames, targets: rows, name, typeText: this.checker.typeToString(own), list: items, fn,
          lead: `"${caller}" calls ${literal ? 'the function it is given' : name} with ${typenames.join(' | ')} data at its parameter "${named}", typed ${this.checker.typeToString(own)}` })) continue;
      }
      if (this.isLoose(own)) {
        const casts = this.castTypesOfParameter(fn, index);
        for (const cast of casts) this.selectExpected(rows, cast, expression, undefined, 0);
        if (casts.length) continue;
        if (own.flags & TypeFlags.Unknown) this.serialized.push({ expression, targets: rows });
        continue;
      }
      this.selectExpected(rows, own, expression, undefined, 0);
    }
  }

  /**
   * For `followHanded`: the objects handed as rows, the data's own or, for rows that hold it in members
   * (`todos.map((todo) => ({ todo }))`), the objects those members hold.
   */
  private rowTargets(value: Value): readonly Target[] {
    return value.targets.length ? value.targets : this.boxedTargets(value, 0);
  }

  /** The item type of a list that is not a tuple (`Todo[]`, `readonly unknown[]`), else undefined. */
  private listItem(type: Sync.Type): Sync.Type | undefined {
    const list = this.withoutNullish(type);
    if (!this.facts.isList(list) || this.checker.isTupleType(list)) return undefined;
    // An intersection with a function (`$Field<readonly Comment[], ...>`) is no type reference: its list member's item.
    const items = this.listItemTypes(list);
    return items.length === 1 ? items[0] : undefined;
  }

  /**
   * Whether a parameter typed `own`, handed `given`, types loose (`unknown`, `object`) a place where the data sits below
   * the top: a member, a tuple's element, a list's item (`{ todo: unknown }`, `readonly [unknown, number]`, `unknown[]`).
   */
  private looseAt(given: Sync.Type, own: Sync.Type, depth: number): boolean {
    const row = this.withoutNullish(given);
    const mine = this.withoutNullish(own);
    if (depth > 4 || !this.heldTypenames(row).length && !this.facts.direct(row).length) return false;
    if (this.facts.direct(row).length) return depth > 0 && this.isLoose(mine) && !(mine.flags & this.host.backend.sync.TypeFlags.Any);
    const item = this.listItem(row);
    if (item) {
      const own_item = this.listItem(mine);
      return !!own_item && this.looseAt(item, own_item, depth + 1);
    }
    if (!this.holdsInMembers(row)) return false;
    return this.checker.getPropertiesOfType(row).some((property) => {
      const at = this.facts.propertyType(row, property.name);
      const typed = this.facts.propertyType(mine, property.name);
      return !!at && !!typed && this.looseAt(at, typed, depth + 1);
    });
  }

  /** For `followHanded`: a row that is no schema object or list but holds one in its members (an object, a tuple). */
  protected holdsInMembers(type: Sync.Type): boolean {
    const row = this.withoutNullish(type);
    if (this.facts.direct(row).length || !(row.flags & this.host.backend.sync.TypeFlags.Object)) return false;
    if (this.facts.isList(row) && !this.checker.isTupleType(row)) return false;
    return this.heldTypenames(row).length > 0;
  }

  /**
   * For `followHanded`: what a parameter typed `own` reads of rows that hold the data in members, walked down the row's
   * type and the parameter's together to where the data sits (`[{ todo }].map(fn)` with `fn(box: { todo: { text: string }
   * })` reads text; `{ todo: Todo }` is its fragment there; `{ todo: unknown }` cast inside reads what the cast names).
   */
  private selectHanded(node: CallLike, rows: readonly Target[], handed: Sync.Type, own: Sync.Type, fn: FnNode, entry: Entry | undefined,
    index: number, path: readonly string[], expression: Ast.Node, depth: number): void {
    const { TypeFlags } = this.host.backend.sync;
    const row = this.withoutNullish(handed);
    const mine = this.withoutNullish(own);
    const item = this.listItem(row);
    const own_item = item && this.listItem(mine);
    if (depth < 4 && item && own_item && this.looseAt(item, own_item, depth + 1)) {
      this.selectHanded(node, rows, item, own_item, fn, entry, index, [...path, '[]'], expression, depth + 1);
      return;
    }
    if (depth < 4 && this.holdsInMembers(row)) {
      for (const property of this.checker.getPropertiesOfType(row)) {
        const at = this.facts.propertyType(row, property.name);
        const typed = this.facts.propertyType(mine, property.name);
        if (!at || !typed || !this.heldTypenames(at).length) continue;
        this.selectHanded(node, rows, at, typed, fn, entry, index, [...path, property.name], expression, depth + 1);
      }
      return;
    }
    const here = this.compatible(rows, this.heldTypenames(row));
    if (!here.length) return;
    if (this.facts.direct(mine).length) {
      // Typed by the schema type where the data sits: the parameter's fragment there.
      for (const slot of entry?.slots ?? []) {
        const named = path.filter((name) => name !== '[]');
        if (slot.index === index && slot.path.length === named.length && slot.path.every((name, at) => name === named[at])) {
          this.addSpread(this.compatible(here, this.schema.possibleTypes(slot.on)), slot, entry!, node, undefined);
        }
      }
      return;
    }
    if (this.isLoose(mine)) {
      const casts = this.castTypesOfParameter(fn, index, path);
      for (const cast of casts) this.selectExpected(here, cast, expression, undefined, 0);
      if (!casts.length && mine.flags & TypeFlags.Unknown) this.serialized.push({ expression, targets: here });
      return;
    }
    this.selectExpected(here, own, expression, undefined, 0);
  }

  /** ` (import type { Issue } from '../graphql')`: how the module of `file` names the generated types of `type`; empty when it names none. */
  protected importNote(type: string, file: string): string {
    const line = typeImport(type, file, this.host.generatedFile, (name) => !!this.schema.schema.getType(name) && !name.startsWith('__') && !['String', 'Int', 'Float', 'Boolean', 'ID'].includes(name));
    return line ? ` (${line})` : '';
  }

  /** For `followHanded`: TACTIQL1160 for a parameter typed any, or with any below it, of a function a call calls with schema data. */
  private anyHanded(node: CallLike, parameter: Ast.ParameterDeclaration, expression: Ast.Node, handed: Sync.Type, own: Sync.Type): void {
    const type = this.checker.typeToString(handed);
    const name = this.foreignText(parameter.name);
    const callee = this.calleeText(node);
    const typed = own.flags & this.host.backend.sync.TypeFlags.Any ? 'which is typed any' :
      `which is typed ${this.checker.typeToString(own)}, where any stands for it or for data inside it`;
    const message = `"${this.shortText(expression)}" is called by "${callee}" with schema data (${type}) as "${name}", ${typed}, so the ` +
      `fields it reads from it cannot be followed back to the query and are not fetched. Type "${name}" as ${type}${this.importNote(type, parameter.getSourceFile().fileName)}.`;
    const annotation = parameter.type;
    if (!annotation) {
      this.report('error', codes.typedAny, expression, message, { recipe: 'type-parameter' });
      return;
    }
    if (annotation.getSourceFile().fileName === this.file) {
      this.report('error', codes.typedAny, annotation, message, { recipe: 'type-parameter' });
      return;
    }
    const source = annotation.getSourceFile();
    this.report('error', codes.typedAny, expression, message, {
      recipe: 'type-parameter',
      related: [this.host.locate(source.fileName, annotation.getStart(source), annotation.end, `"${name}" typed any, which to type as ${type}`)],
    });
  }

  /**
   * A list or object of functions of another module (see `importedRegistry`) whose functions take schema data, handed
   * to code out of sight (`renderTable(todos, columns)`): what they read where that code calls them is not followed from
   * here, generic in the data or not. Reported as `sink` reports it, once; true when it is.
   */
  private registryHandedOut(node: CallLike, input: Input, expression: Ast.Node): boolean {
    if (expression.kind !== this.kind.Identifier || !this.isCallLike(node) || (!this.isExternalCallLike(node) && this.calleeFunction(node))) return false;
    // (Handed to code out of sight, another module's list counts as changed (see \`listWriter\`): its literal is what matters here.)
    const declaration = this.declarationOf(expression);
    if (!declaration || !this.importedLiteral(declaration)) return false;
    // Only where the callee is declared to take functions (`columns: { cell: (row: T) => unknown }[]`): `Object.values(cells)` calls none.
    const signature = this.signatureOf(node);
    const calleeDeclaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration?.resolve();
    const declared = calleeDeclaration && this.facts.parameterType(this.facts.declaredSignature(calleeDeclaration), input.index);
    if (!declared || !this.holdsFunctions(input.name !== undefined ? this.facts.propertyType(this.withoutNullish(declared), input.name) : declared, 0)) return false;
    const type = this.withoutNullish(this.typeAt(expression));
    const items = this.facts.isList(type) ? this.listItemTypes(type).slice(0, 1) : [type];
    const takesData = items.some((item) => {
      const members = [...this.checker.getTypeOfSymbol(this.checker.getPropertiesOfType(item)), ...this.checker.getIndexInfosOfType(item).map((info) => info.valueType)];
      return members.some((member) => this.fixedDataParameters(member).length > 0);
    });
    if (!takesData) return false;
    const start = expression.getStart(this.sourceFile);
    if (!this.diagnostics.some((diagnostic) => diagnostic.code === codes.callbackUnbound && diagnostic.start === start)) {
      const callee = this.calleeTextOf(expression);
      this.report('error', codes.callbackUnbound, expression,
        `"${this.text(expression)}" is a list of another module handed to "${callee}": what the functions in its items read where ` +
        `"${callee}" calls them with schema data is not followed from here. Call the functions of its items here, where the data is ` +
        `(${this.text(expression)}.map((item) => ...)), or write the list in this module.`, { recipe: 'call-items-here' });
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // Callbacks: functions handed to project code that calls them with schema data
  // ---------------------------------------------------------------------------

  /**
   * The parameter of the function around an expression that it is, as a path: a
   * parameter, `props.onSelect`, `onSelect` destructured from props, or a `const` holding
   * one (`const { onSelect } = props`, `useCallback(onSelect, [onSelect])`). Syntax only,
   * so it works in functions without fragments too.
   */
  protected paramPathOf(expression: Ast.Node, depth = 0): ParamPath | undefined {
    const k = this.kind;
    if (depth > 8) return undefined;
    const node = this.skipOuter(expression);
    if (node.kind === k.PropertyAccessExpression) {
      const access = node as Ast.PropertyAccessExpression;
      const base = this.paramPathOf(access.expression, depth + 1);
      return base && { ...base, path: [...base.path, access.name.text] };
    }
    if (node.kind === k.ElementAccessExpression) {
      // `options['onDone']`: a literal key is a name like any other; `columns[i]`, any element.
      const access = node as Ast.ElementAccessExpression;
      const key = this.literalKey(access.argumentExpression);
      const segment = key ?? (this.isListValue(access.expression) ? ELEMENT : undefined);
      const base = segment === undefined ? undefined : this.paramPathOf(access.expression, depth + 1);
      return base && { ...base, path: [...base.path, segment!] };
    }
    if (node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      const passed = call.arguments[0];
      return passed && this.hookName(this.skipOuter(call.expression)) === 'useCallback' ? this.paramPathOf(passed, depth + 1) : undefined;
    }
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (!declaration || declaration.getSourceFile().fileName !== this.file) return undefined;
    return this.paramPathAt(declaration, depth + 1);
  }

  /**
   * The parameter of `fn` (and the names below it) an expression reads: as `paramPathOf`,
   * and also for a constructor, whose parameters `paramPathOf` does not know
   * (`constructor(callback) { callback(); }`).
   */
  protected ownParamPath(expression: Ast.Node, fn: FnNode): { index: number; path: readonly string[] } | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    const param = node.kind === k.ElementAccessExpression ? this.elementParamPath(node as Ast.ElementAccessExpression) : this.paramPathOf(node);
    if (param) return same(param.fn, fn) ? { index: param.index, path: param.path } : undefined;
    if ((fn as Ast.Node).kind !== k.Constructor) return undefined;
    const path: string[] = [];
    let base = node;
    while (base.kind === k.PropertyAccessExpression || base.kind === k.ElementAccessExpression) {
      const name = base.kind === k.PropertyAccessExpression ? (base as Ast.PropertyAccessExpression).name.text : this.literalKey((base as Ast.ElementAccessExpression).argumentExpression);
      if (name === undefined) return undefined;
      path.unshift(name);
      base = this.skipOuter((base as Ast.PropertyAccessExpression).expression);
    }
    if (base.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(base);
    if (declaration?.kind !== k.Parameter || !same(declaration.parent, fn) || (declaration as Ast.ParameterDeclaration).dotDotDotToken) return undefined;
    if ((declaration as Ast.ParameterDeclaration).name.kind !== k.Identifier) return undefined;
    return { index: fn.parameters.indexOf(declaration as Ast.ParameterDeclaration), path };
  }

  /** `options['onDone']`: a literal key on a parameter path. */
  private elementParamPath(access: Ast.ElementAccessExpression): ParamPath | undefined {
    const key = this.literalKey(access.argumentExpression);
    const base = key === undefined ? undefined : this.paramPathOf(access.expression);
    return base && { ...base, path: [...base.path, key!] };
  }

  private paramPathAt(declaration: Ast.Node, depth: number): ParamPath | undefined {
    const k = this.kind;
    if (depth > 8) return undefined;
    if (declaration.kind === k.Parameter) {
      const fn = declaration.parent;
      if (!this.isFnNode(fn) || (declaration as Ast.ParameterDeclaration).dotDotDotToken) return undefined;
      const index = fn.parameters.findIndex((parameter) => same(parameter, declaration));
      if (index < 0) return undefined;
      // `columns.map((column) => ...)`: an element of the list, when the list is a parameter path.
      return this.elementOfParam(fn, index, depth) ?? { fn, index, path: [] };
    }
    if (declaration.kind === k.VariableDeclaration && declaration.parent?.kind === k.VariableDeclarationList &&
        declaration.parent.parent?.kind === k.ForOfStatement && this.isConstName((declaration as Ast.VariableDeclaration).name)) {
      // `for (const column of columns)`
      const loop = declaration.parent.parent as Ast.ForOfStatement;
      if (!this.isListValue(loop.expression)) return undefined;
      const base = this.paramPathOf(loop.expression, depth + 1);
      return base && { ...base, path: [...base.path, ELEMENT] };
    }
    if (declaration.kind === k.VariableDeclaration) {
      const variable = declaration as Ast.VariableDeclaration;
      if (!variable.initializer || !this.isConstName(variable.name)) return undefined;
      return this.paramPathOf(variable.initializer, depth + 1);
    }
    if (declaration.kind !== k.BindingElement || declaration.parent.kind !== k.ObjectBindingPattern) return undefined;
    const element = declaration as Ast.BindingElement;
    // `...rest` is the same object, less some properties.
    const segment = element.dotDotDotToken ? undefined : this.nameOfProperty(element.propertyName ?? element.name);
    if (!element.dotDotDotToken && segment === undefined) return undefined;
    const base = this.paramPathAt(element.parent.parent, depth + 1);
    return base && (segment === undefined ? base : { ...base, path: [...base.path, segment] });
  }

  /** For a callback of an array method on a parameter path (`props.columns.map((column) => ...)`), the element its parameter gets. */
  private elementOfParam(fn: FnNode, index: number, depth: number): ParamPath | undefined {
    if (!this.isFunctionLiteral(fn)) return undefined;
    let holder: Ast.Node = fn;
    while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
    const call = holder.parent;
    if (call?.kind !== this.kind.CallExpression || !same((call as Ast.CallExpression).arguments[0], holder)) return undefined;
    const member = this.calleeMember((call as Ast.CallExpression).expression);
    if (!member?.name || !Object.hasOwn(ELEMENT_PARAMETERS, member.name) || !ELEMENT_PARAMETERS[member.name]!.includes(index) ||
        !this.isListValue(member.receiver)) return undefined;
    const base = this.paramPathOf(member.receiver, depth + 1);
    return base && { ...base, path: [...base.path, ELEMENT] };
  }

  /**
   * The parameters of a function type that take schema data of fixed types
   * (`(todo: Todo) => void`, `(info: { item: Todo }) => ...`): what a function passed for
   * it reads of them can only be known from its own code. Parameters typed generically
   * (`(item: T) => ...`) or only structurally (`Pick<Todo, 'id'>`) are not among them.
   */
  private fixedDataParameters(type: Sync.Type): readonly number[] {
    const { TypeFlags } = this.host.backend.sync;
    const callable = this.withoutNullish(this.constraintOf(type));
    if (!(callable.flags & (TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection)) || this.isLoose(callable)) return [];
    const out = new Set<number>();
    for (const signature of this.facts.callSignaturesOf(callable)) {
      signature.parameters.forEach((_, index) => {
        const expected = this.facts.parameterType(signature, index);
        if (this.isGenericData(expected) || this.isLoose(expected)) return;
        if (this.facts.carried(expected).length || this.recordSlots(expected).length) out.add(index);
      });
    }
    return [...out].sort((a, b) => a - b);
  }

  /**
   * A call of a function held in an item of a list that is no parameter, with schema data
   * of fixed types: `columns.map((column) => column.cell(todo))`, `for (const column of
   * columns) column.cell(todo)`, where `columns` is a `const` of this module or another
   * that holds a list written out. `list` is that list, `path` the way to the function
   * from it.
   */
  private registryCall(node: CallLike): { list: Ast.Node; path: readonly string[]; fixed: readonly number[] } | undefined {
    const k = this.kind;
    if (node.kind !== k.CallExpression) return undefined;
    const callee = (node as Ast.CallExpression).expression;
    const names: string[] = [];
    let base = this.skipOuter(callee);
    while (base.kind === k.PropertyAccessExpression || base.kind === k.ElementAccessExpression) {
      const name = base.kind === k.PropertyAccessExpression
        ? (base as Ast.PropertyAccessExpression).name.text
        : this.literalKey((base as Ast.ElementAccessExpression).argumentExpression);
      if (name === undefined) return undefined;
      names.unshift(name);
      base = this.skipOuter((base as Ast.PropertyAccessExpression).expression);
    }
    if (!names.length || base.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(base);
    let list: Ast.Node | undefined;
    if (declaration?.kind === k.Parameter) {
      const fn = declaration.parent;
      if (!this.isFunctionLiteral(fn)) return undefined;
      const index = (fn as FnNode).parameters.findIndex((parameter) => same(parameter, declaration));
      let holder: Ast.Node = fn;
      while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
      const call = holder.parent;
      if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).arguments[0], holder)) return undefined;
      const member = this.calleeMember((call as Ast.CallExpression).expression);
      if (!member?.name || !Object.hasOwn(ELEMENT_PARAMETERS, member.name) || !ELEMENT_PARAMETERS[member.name]!.includes(index)) return undefined;
      list = member.receiver;
    } else if (declaration?.kind === k.VariableDeclaration && declaration.parent?.parent?.kind === k.ForOfStatement) {
      list = (declaration.parent.parent as Ast.ForOfStatement).expression;
    }
    if (!list || !this.isListValue(list) || this.paramPathOf(list)) return undefined;
    // Only a list the compiler can see the items of: a `const` of the project holding one written out.
    const held = this.skipOuter(list);
    const variable = held.kind === k.Identifier ? this.declarationOf(held) : undefined;
    if (variable?.kind !== k.VariableDeclaration) return undefined;
    const fixed = this.fixedDataParameters(this.typeAt(callee));
    return fixed.length ? { list, path: [ELEMENT, ...names], fixed } : undefined;
  }

  /** `registryCall`: the fragments of each function the list holds there are spread on what is passed, as `spreadBinders` does. */
  private spreadRegistry(call: Ast.CallExpression, registry: { list: Ast.Node; path: readonly string[]; fixed: readonly number[] }): void {
    const found = this.functionsAlong(registry.list, registry.path);
    const fns = [...found.fns];
    let unknown = found.unknown;
    // `columns.map((c) => ({ ...c, id: c.title }))`: the functions of the list the callback is given.
    for (const param of found.params) {
      const binders = this.host.bindersOf(param.fn, param.index, param.path);
      fns.push(...binders.fns);
      unknown ??= binders.unknown;
    }
    if (unknown && !this.mayBeProjectFunction(call.expression)) unknown = undefined;
    if (unknown) {
      const list = this.text(registry.list);
      const held = this.skipOuter(registry.list);
      const declaration = held.kind === this.kind.Identifier ? this.declarationOf(held) : undefined;
      const writer = same(unknown, registry.list) && declaration?.kind === this.kind.VariableDeclaration
        ? this.host.listWriter(declaration as Ast.VariableDeclaration) : undefined;
      const why = writer
        ? this.changedAt(list, writer, true)
        : same(unknown, registry.list) ? `"${list}" is not a list written out that nothing adds to` : `"${this.text(unknown)}" in "${list}" may be any function`;
      this.report('error', codes.callbackUnbound, call.expression,
        `Cannot see which functions "${this.text(call.expression)}" may be: it is called with schema data, and what those functions read has to ` +
        `be added to the query, but ${why}. ` +
        (writer
          ? `Write every item where "${list}" is declared and have no module add to it or change its items (\`[...${list}, more]\` makes another list instead).`
          : `Make "${list}" a const of this project that holds a list written out (nothing adds to it), with functions written in it or declared in this project.`),
        { recipe: writer ? 'write-holder-out' : 'const-written-list' });
      return;
    }
    this.spreadFunctions(call, fns, registry.fixed);
  }

  /**
   * A call with schema data of fixed types of each function in `fns`, the functions its
   * callee may be: the fragments of each are spread on what is passed, as `spreadBinders`
   * does, and what the declared parameter types name structurally is selected.
   */
  private spreadFunctions(call: Ast.CallExpression, fns: readonly FnNode[], fixed: readonly number[]): void {
    this.spreadEach(call, fns, fixed);
    const signature = this.checker.getResolvedSignature(call);
    for (const index of fixed) {
      for (const arg of this.argumentsAt(call, index)) this.sink(arg, this.facts.parameterType(signature, index), undefined);
    }
  }

  /**
   * The functions an expression holds at a path below it (`[ELEMENT, 'cell']` of a list
   * of columns): those `callbacksIn` finds in each value `propertyValues` follows there,
   * an element for an index of a list (`const [first] = columns`), and the values of the
   * pairs `Object.entries(object)` makes (`[key, value]`).
   */
  protected functionsAlong(start: Ast.Node, path: readonly string[]): Passed {
    const out: Passed = { fns: [], params: [] };
    const found = this.valuesAlong(start, path);
    for (const value of found.values) {
      const inner = this.callbacksIn(value);
      out.fns.push(...inner.fns);
      out.params.push(...inner.params);
      out.unknown ??= inner.unknown;
    }
    out.params.push(...found.params);
    out.unknown ??= found.unknown;
    return out;
  }

  /** The values `functionsAlong` finds the functions of. */
  private valuesAlong(start: Ast.Node, path: readonly string[], from = 0): PropertyValues {
    const k = this.kind;
    const out: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    const walk = (expression: Ast.Node, rest: readonly string[], depth: number): void => {
      if (!rest.length) {
        out.values.push(expression);
        return;
      }
      const node = this.skipOuter(expression);
      if (depth > 8) {
        out.unknown ??= node;
        return;
      }
      const [segment, ...after] = rest as [string, ...string[]];
      if (segment === ELEMENT && node.kind === k.CallExpression) {
        const call = node as Ast.CallExpression;
        const member = this.calleeMember(call.expression);
        if (member?.name === 'entries' && call.arguments.length === 1 && this.isGlobalObject(member.receiver, 'Object')) {
          // A pair: its key is a string; its value, or any of the two, a value of the object.
          const [index, ...below] = after;
          if (index === undefined || index === '0') return;
          const values = this.objectValues(call.arguments[0]!, depth + 1);
          for (const value of values.values) walk(value, below, depth + 1);
          for (const param of values.params) out.params.push({ ...param, path: [...param.path, ...below] });
          out.unknown ??= values.unknown;
          return;
        }
        if (member?.name === 'entries' && !call.arguments.length && this.isListValue(member.receiver)) {
          // `list.entries()`: `[index, item]`.
          const [index, ...below] = after;
          if (index === undefined || index === '0') return;
          const values = this.propertyValues(member.receiver, ELEMENT, depth + 1);
          for (const value of values.values) walk(value, below, depth + 1);
          for (const param of values.params) out.params.push({ ...param, path: [...param.path, ...below] });
          out.unknown ??= values.unknown;
          return;
        }
      }
      const name = segment !== ELEMENT && /^\d+$/.test(segment) && this.isListValue(node) ? ELEMENT : segment;
      const found = this.propertyValues(node, name, depth);
      // (The classes of `new C0()`, `new C1()`, ... in a list, in one round trip: see `classesOf`.)
      if (after.length && found.values.length > 1) {
        this.prefetchSymbols(found.values.map((value) => this.skipOuter(value)).filter((value) => value.kind === k.NewExpression)
          .map((value) => this.skipOuter((value as Ast.NewExpression).expression)));
      }
      for (const value of found.values) walk(value, after, depth + 1);
      for (const param of found.params) out.params.push({ ...param, path: [...param.path, ...after] });
      out.unknown ??= found.unknown;
    };
    walk(start, path, from);
    return out;
  }

  /**
   * Where a name bound by a pattern or a loop takes its value from: `cell` in
   * `({ cell }) => ...` (a parameter path, which `paramPathOf` gives for an object
   * pattern and this also for an array pattern, `([key, cell]) => ...`), in `for (const
   * { cell } of columns)` or `const [first] = columns` (an expression and the path below
   * it). Undefined for any other declaration.
   */
  private bindingSource(declaration: Ast.Node | undefined): { param: ParamPath } | { expression: Ast.Node; path: readonly string[] } | undefined {
    const k = this.kind;
    const path: string[] = [];
    let at = declaration;
    while (at?.kind === k.BindingElement) {
      const element = at as Ast.BindingElement;
      const pattern = element.parent;
      if (pattern.kind === k.ObjectBindingPattern) {
        if (element.dotDotDotToken) return undefined;
        const name = this.nameOfProperty(element.propertyName ?? element.name);
        if (name === undefined) return undefined;
        path.unshift(name);
      } else {
        if (element.dotDotDotToken) return undefined;
        path.unshift(String((pattern as Ast.ArrayBindingPattern).elements.findIndex((other) => same(other, element))));
      }
      at = pattern.parent;
    }
    if (!at || !path.length && at.kind !== k.VariableDeclaration) return undefined;
    if (at.kind === k.Parameter) {
      const fn = at.parent;
      if (!this.isFnNode(fn) || (at as Ast.ParameterDeclaration).dotDotDotToken) return undefined;
      const index = fn.parameters.findIndex((parameter) => same(parameter, at));
      const base = this.elementOfParam(fn, index, 0) ?? { fn, index, path: [] };
      return { param: { ...base, path: [...base.path, ...path] } };
    }
    if (at.kind !== k.VariableDeclaration) return undefined;
    const variable = at as Ast.VariableDeclaration;
    if (variable.parent?.parent?.kind === k.ForOfStatement) return { expression: (variable.parent.parent as Ast.ForOfStatement).expression, path: [ELEMENT, ...path] };
    if (!path.length || !variable.initializer || !this.isConstName(variable.name)) return undefined;
    return { expression: variable.initializer, path };
  }

  /** The functions a callee may be: as `callbacksIn` finds them, and through `bindingSource` for a name bound by a pattern or a loop. */
  protected functionsCalled(callee: Ast.Node): Passed {
    const node = this.skipOuter(callee);
    // The `run` of one of several actions (`const run = useEither(flag)`, a hook returning `flag ? remove : archive`).
    const actions = node.kind === this.kind.Identifier || node.kind === this.kind.PropertyAccessExpression ? this.actionsOf(node) : undefined;
    if (actions && actions.length > 1) return { fns: actions, params: [] };
    // A function read from a context (`const remove = useContext(Remove)`, `const { remove } = useContext(Actions)`, `actions.remove`): what its providers put there.
    const provided = this.providedFunctions(node);
    if (provided) return provided;
    if (node.kind === this.kind.Identifier && !this.paramPathOf(node) && !this.boundValues(this.declarationOf(node), 0)) {
      const source = this.bindingSource(this.declarationOf(node));
      if (source && 'param' in source) return { fns: [], params: [source.param] };
      if (source) return this.functionsAlong(source.expression, source.path);
    }
    return this.callbacksIn(node);
  }

  /**
   * The functions a callee read from a context may be: what every provider of the context
   * puts in its value there (see `contextFunctions`). Undefined when the callee is not read
   * from a context the compiler finds by its name.
   */
  private providedFunctions(callee: Ast.Node): Passed | undefined {
    const k = this.kind;
    let source: { expression: Ast.Node; path: readonly string[] } | undefined;
    if (callee.kind === k.Identifier) {
      const declaration = this.declarationOf(callee);
      if (declaration?.kind === k.VariableDeclaration && (declaration as Ast.VariableDeclaration).name.kind === k.Identifier &&
          (declaration as Ast.VariableDeclaration).initializer && this.isConstName((declaration as Ast.VariableDeclaration).name)) {
        source = { expression: (declaration as Ast.VariableDeclaration).initializer!, path: [] };
      } else {
        const bound = this.bindingSource(declaration);
        if (bound && 'expression' in bound) source = bound;
      }
    } else if (callee.kind === k.PropertyAccessExpression) {
      const receiver = this.skipOuter((callee as Ast.PropertyAccessExpression).expression);
      const name = (callee as Ast.PropertyAccessExpression).name.text;
      // `useContext(Actions).remove(todo)`
      if (receiver.kind === k.CallExpression) source = { expression: receiver, path: [name] };
      const declaration = receiver.kind === k.Identifier ? this.declarationOf(receiver) : undefined;
      if (declaration?.kind === k.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer && this.isConstName((declaration as Ast.VariableDeclaration).name)) {
        source = { expression: (declaration as Ast.VariableDeclaration).initializer!, path: [name] };
      }
    }
    const read = source && this.skipOuter(source.expression);
    if (!read || read.kind !== k.CallExpression || source!.path.some((segment) => segment === ELEMENT)) return undefined;
    const context = this.contextReadAt(read);
    const declaration = context && this.declarationOf(context.named);
    if (!declaration || declaration.kind !== k.VariableDeclaration || !this.contextBinding(context.named)) return undefined;
    const found = this.host.contextFunctionsOf(declaration as Ast.VariableDeclaration, source!.path);
    return found.fns.length || found.params.length ? found : undefined;
  }

  /** Whether a function value may be one of the project's: its type has a signature declared in the project, or says nothing. */
  protected mayBeProjectFunction(expression: Ast.Node): boolean {
    const type = this.withoutNullish(this.typeAt(expression));
    if (this.isLoose(type)) return true;
    return this.facts.callSignaturesOf(type).some((signature) => !signature.declaration || !isExternalPath(signature.declaration.path));
  }

  /**
   * For `bindersOf`: what is passed for a parameter of a function literal that nothing
   * names, so that only the call it is handed to calls it. A list's iteration callback
   * gets the list's elements (`columns.map((column) => column.cell(todo))`,
   * `Object.values(cells).forEach((cell) => ...)`, `Array.from(list, fn)`), and the list
   * itself as its third parameter. A literal held in a `const` that nothing calls gets
   * nothing. Any other call (a library function: `new Promise((resolve) => ...)`; a
   * function or component of the project, which calls it with what the compiler does not
   * follow back here) gives it something unknown: whether that is an error is for the
   * call of what it gives (`spreadBinders`), by the type of its callee.
   */
  literalBinders(fn: FnNode, index: number, path: readonly string[]): Passed {
    const k = this.kind;
    let holder: Ast.Node = fn;
    while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
    const call = holder.parent;
    if (call?.kind === k.CallExpression) {
      const at = (call as Ast.CallExpression).arguments.findIndex((arg) => same(arg, holder));
      const member = this.calleeMember((call as Ast.CallExpression).expression);
      // `fns.forEach((fn, key, map) => ...)` of a `const` Map written out: its values, its keys, itself.
      if (at === 0 && member?.name === 'forEach' && this.constMapEntries(member.receiver)) {
        if (index > 2) return { fns: [], params: [] };
        return this.functionsAlong(member.receiver, index === 2 ? path : [ELEMENT, index === 0 ? '1' : '0', ...path]);
      }
      if (at === 0 && member?.name && Object.hasOwn(ELEMENT_PARAMETERS, member.name) && this.isListValue(member.receiver)) {
        const element = ELEMENT_PARAMETERS[member.name]!;
        if (element.includes(index)) return this.functionsAlong(member.receiver, [ELEMENT, ...path]);
        // `(item, i, list) => ...`
        if (index === element[element.length - 1]! + 2) return this.functionsAlong(member.receiver, path);
        if (index === element[element.length - 1]! + 1) return { fns: [], params: [] };
      }
      if (at === 1 && index === 0 && member?.name === 'from' && this.isGlobalObject(member.receiver, 'Array')) {
        return this.functionsAlong((call as Ast.CallExpression).arguments[0]!, [ELEMENT, ...path]);
      }
    }
    let named: Ast.Node | undefined = call;
    while (named && (this.isWrapper(named) || named.kind === k.CallExpression)) named = named.parent;
    if (named?.kind === k.VariableDeclaration) return { fns: [], params: [] };
    return { fns: [], params: [], unknown: fn };
  }

  /**
   * For what a call returns (`resolveCall`): every function a callee that does not name its function may be (see
   * `typeOnlyCallee`), with `unknown` where the compiler cannot follow it to each one. Undefined for a callee that
   * names its function.
   */
  protected valueCallees(call: Ast.CallExpression): { fns: readonly FnNode[]; unknown?: Ast.Node } | undefined {
    const flagged = this.typeOnlyCallee(call);
    if (flagged) {
      // (Where following finds no function at all, `R['useBracket']` of a namespace, an `any`: as the checker names it, below,
      // where a call handed schema data is refused (`spreadCallees`) and data of a hook's own query is followed by its callers.)
      const found = this.functionsCalled(flagged);
      if (!found.fns.length) return undefined;
      return { fns: found.fns, unknown: found.unknown ?? (found.params.length ? flagged : undefined) };
    }
    // A callee that names its function, by a name that may hold others too: an alias (`const read = shows.show`, of a
    // method a prototype write replaces), a member of an object literal (`(flag ? a : b).read`). What following the
    // value finds, where it finds more than that function; otherwise the call is of that function.
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    const declared = this.calleeFunction(call);
    // A value whose type is declared apart from its functions (`const pick = flag ? a : b` of `a: Pick`): the checker names
    // a function type, no function. Where following the value finds several, each.
    // (Not a method of the generated schema module, `q.todos()`: what the runtime has.)
    const typed = this.signatureOf(call).declaration;
    if (!declared && typed && !isExternalPath(typed.path) && typed.path !== this.host.generatedPath) {
      const found = this.functionsCalled(callee);
      return !found.unknown && !found.params.length && found.fns.length > 1 ? { fns: found.fns } : undefined;
    }
    if (!declared || isExternalPath(declared.getSourceFile().fileName)) return undefined;
    if (callee.kind === k.Identifier) {
      const declaration = this.declarationOf(callee);
      if (!declaration || this.isFnNode(declaration) || declaration.kind === k.ImportSpecifier || declaration.kind === k.ImportClause) return undefined;
    } else if (callee.kind === k.PropertyAccessExpression || callee.kind === k.ElementAccessExpression) {
      let holder: Ast.Node = declared;
      while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
      const inObject = holder.parent?.kind === k.ObjectLiteralExpression || holder.parent?.parent?.kind === k.ObjectLiteralExpression;
      if (!inObject) return undefined;
    } else return undefined;
    const found = this.functionsCalled(callee);
    if (found.unknown || found.params.length || !found.fns.length || (found.fns.length === 1 && same(found.fns[0], declared))) return undefined;
    return { fns: found.fns };
  }

  /**
   * The callee of a call the checker resolves to a function of the project the callee does not name: a value
   * (`fns.values().next().value`, `list[i]`, `make()()`, `(a ? f : g)`, a loop's binding) whose type was made from
   * that function, among others perhaps. Undefined where the callee names the function (`render(todo)`, an alias
   * `const`, an import, an overload) or is a member call (`base.render(todo)`, see `memberImplementations`).
   */
  private typeOnlyCallee(call: Ast.CallExpression): Ast.Node | undefined {
    const k = this.kind;
    const declared = this.calleeFunction(call);
    if (!declared || isExternalPath(declared.getSourceFile().fileName)) return undefined;
    const callee = this.skipOuter(call.expression);
    if (callee.kind === k.SuperKeyword || callee.kind === k.ThisKeyword) return undefined;
    const named = this.functionFromExpression(callee);
    if (named && same(named, declared)) return undefined;
    // A member call of a method or a property declared in a class or an object (see `memberImplementations`); not a function
    // declared on its own that the member's type was made from (`iterator.next().value`).
    const member = callee.kind === k.PropertyAccessExpression ||
      // (`row[renderRow](todo)` of a method named by a symbol too.)
      (callee.kind === k.ElementAccessExpression && !this.isListValue((callee as Ast.ElementAccessExpression).expression));
    if (member) {
      let holder: Ast.Node | undefined = declared;
      while (holder?.parent && this.isWrapper(holder.parent)) holder = holder.parent;
      const parent = holder?.parent;
      const name = declared.kind === k.MethodDeclaration ? this.nameOfProperty((declared as Ast.MethodDeclaration).name)
        : parent?.kind === k.PropertyAssignment || parent?.kind === k.PropertyDeclaration ? this.nameOfProperty((parent as Ast.PropertyAssignment).name)
        : parent && this.isAssignment(parent) ? this.calleeMember(parent.left)?.name : undefined;
      // The member the call reads is the one declared (`shows.show` of `show() {}`), not another whose type was made from it
      // (`[...[shows.show]][Symbol.iterator]().next().value`); a key the compiler cannot name (a symbol) is taken as it.
      const key = callee.kind === k.ElementAccessExpression ? this.skipOuter((callee as Ast.ElementAccessExpression).argumentExpression) : undefined;
      const read = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text : this.nameOfProperty(key);
      // A key that may name several members (`box[flag ? 'a' : 'b']`): no member of one name.
      const { TypeFlags } = this.host.backend.sync;
      if (key && read === undefined && !(this.typeAt(key).flags & (TypeFlags.ESSymbolLike))) return callee;
      if ((declared.kind === k.MethodDeclaration || !parent ||
          parent.kind === k.PropertyAssignment || parent.kind === k.PropertyDeclaration || parent.kind === k.ClassDeclaration ||
          parent.kind === k.ClassExpression || parent.kind === k.ObjectLiteralExpression || this.isAssignment(parent)) &&
          (read === undefined || name === undefined || read === name)) return undefined;
    }
    // A function declared with that name in scope (`declare function`, a global a script implements, an overload).
    if (callee.kind === k.Identifier) {
      const declaration = this.declarationOf(callee);
      if (declaration && (this.isFnNode(declaration) || declaration.kind === k.ImportSpecifier || declaration.kind === k.ImportClause)) return undefined;
    }
    return callee;
  }

  /**
   * A function of the project run through `.call()`, `.apply()` or `Reflect.apply()` with a list written out, or `.bind()`
   * (`f.bind(self, a)()`, `const g = f.bind(self); g(todo)`): what each function `f` may be reads of what it is passed
   * is spread on it, as for a direct call, a parameter getting the argument the built-in hands it. Schema data handed as
   * `this` is TACTIQL1055: what a function reads of `this` is not followed. Undefined for any other call, or where `f` is not
   * followed (`spreadCallees` and `bindsData` say so); otherwise the call's arguments it took.
   */
  private spreadInvoked(call: Ast.CallExpression): { fixed: readonly number[] } | undefined {
    const k = this.kind;
    const bound = this.boundOf(call.expression);
    const invoked = bound ? undefined : this.invokedBy(call);
    if (!bound && !invoked) return undefined;
    const fnNode = bound?.fn ?? invoked!.fn;
    const self = bound ? bound.self : invoked!.self;
    let expanded: (Ast.Node | { spread: Ast.Node })[] | undefined;
    if (bound) expanded = [...this.expandArguments(bound.args), ...this.expandArguments(call.arguments)];
    else if (invoked!.args) expanded = this.expandArguments(invoked!.args);
    else {
      // `.apply(self, [a, b])`: a list written out (or a `const` of one); another list's items cannot be told.
      const member = this.calleeMember(call.expression);
      const list = member?.name === 'apply' && this.isGlobalObject(member.receiver, 'Reflect') ? call.arguments[2] : call.arguments[1];
      if (!list) expanded = [];
      else {
        const items = this.listItems(list);
        expanded = items && !items.some((item) => 'spread' in item) ? items : undefined;
      }
    }
    if (!expanded) return undefined;
    const fns = this.followedFunctions(fnNode);
    if (!fns) return undefined;
    const fixed = call.arguments.map((_, index) => index);
    if (self && (this.carriedAt(self).length || this.mayHoldSchema(self))) {
      const fn = this.text(fnNode);
      this.report('error', codes.callbackUnbound, self,
        `"${this.text(self)}" is schema data handed to "${fn}" as \`this\`, and the compiler does not follow what a function reads of \`this\`, ` +
        `so it cannot be added to the query. Pass it as an argument: give "${fn}" a parameter for it and call \`${fn}(${this.text(self)})\`.`,
        { recipe: 'call-directly' });
      return { fixed };
    }
    // (A function's own `this: T` comes first in its parameters, and gets no argument.)
    const argsFor = (fn: FnNode, index: number) => this.pickArgument(expanded!, this.hasOwnThis(fn) ? index - 1 : index);
    const most = Math.max(expanded.length, ...fns.map((fn) => fn.parameters.length)) + 1;
    this.spreadEach(call, fns, [...Array(most).keys()], argsFor);
    return { fixed };
  }

  /**
   * Whether a `const` holds an array literal that is all it holds: in this module, one no code writes into
   * (`assignedWrite`: a push is a write, handing it on is not); of another module, one no module changes, asked of the
   * host (`importedRegistry`).
   */
  private unchangedList(variable: Ast.VariableDeclaration): boolean {
    if (!variable.initializer || !this.isConstName(variable.name) || this.skipOuter(variable.initializer).kind !== this.kind.ArrayLiteralExpression) return false;
    return variable.getSourceFile().fileName === this.file ? !this.assignedWrite(variable) : !!this.importedRegistry(variable);
  }

  /** `.apply()`'s list as `expandArguments` reads arguments: the items of one written out (or a `const` of one), else undefined. */
  private listItems(list: Ast.Node): (Ast.Node | { spread: Ast.Node })[] | undefined {
    const k = this.kind;
    let node = this.skipOuter(list);
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      const variable = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration) : undefined;
      if (variable && this.unchangedList(variable)) node = this.skipOuter(variable.initializer!);
    }
    if (node.kind !== k.ArrayLiteralExpression) return undefined;
    const elements = (node as Ast.ArrayLiteralExpression).elements;
    return elements.some((element) => element.kind === k.OmittedExpression) ? undefined : this.expandArguments(elements);
  }

  /** Whether a function declares its own `this: T`, which comes first in its parameters and gets no argument. */
  protected hasOwnThis(fn: FnNode): boolean {
    const first = fn.parameters[0];
    return first?.name.kind === this.kind.Identifier && (first.name as Ast.Identifier).text === 'this';
  }

  /** The functions of the project a value is, each with its code, when the compiler follows it to all of them. */
  protected followedFunctions(value: Ast.Node): FnNode[] | undefined {
    const found = this.functionsCalled(value);
    if (found.unknown || found.params.length || !found.fns.length) return undefined;
    const fns: FnNode[] = [];
    for (const fn of found.fns) {
      const body = this.implementationOf(fn) ?? fn;
      if (!body.body) return undefined;
      if (!fns.some((other) => same(other, body))) fns.push(body);
    }
    return fns;
  }

  /**
   * A call with schema data of fixed types whose callee is no parameter, nor a function
   * the call names alone: `cellByKey[key](todo)`, `columns[i]!.cell(todo)`, `(compact ?
   * short : long)(todo)`, `cell(todo)` with `cell` bound by a pattern or a loop over a
   * list or object written out. What each function it may be reads is added
   * (`spreadFunctions`); one the compiler cannot find is an error, rather than the one
   * the checker names (the first of a list of function literals). Undefined for a call
   * the caller handles as a call of one function.
   */
  private spreadCallees(node: CallLike): { fixed: readonly number[]; tagged?: true } | undefined {
    if (node.kind === this.kind.JsxSelfClosingElement || node.kind === this.kind.JsxOpeningElement) {
      return this.spreadTagged(node as Ast.JsxSelfClosingElement | Ast.JsxOpeningElement);
    }
    if (node.kind !== this.kind.CallExpression) return undefined;
    const call = node as Ast.CallExpression;
    // `cell.call(undefined, todo)`, `cell.apply(undefined, [todo])`: a call the compiler does not follow as one of `cell`.
    const member = this.calleeMember(call.expression);
    if ((member?.name === 'call' || member?.name === 'apply') && this.fixedDataParameters(this.typeAt(member.receiver)).length) {
      const declaration = this.symbolAt(member.nameNode)?.declarations[0];
      if (declaration && isExternalPath(declaration.path)) {
        const fn = this.text(member.receiver);
        // (`spreadInvoked` follows a function of the project run so, with a list written out.)
        const unseen = member.name === 'apply' && !!this.followedFunctions(member.receiver) ? ' with a list whose items it cannot see' : '';
        this.report('error', codes.callbackUnbound, call.expression,
          `"${fn}" is called with schema data through .${member.name}()${unseen}, which the compiler does not follow as a call of "${fn}", so what it reads ` +
          `cannot be added to the query. Call it directly: \`${fn}(${member.name === 'call' ? '...' : '...args'})\`.`, { recipe: 'call-directly' });
        return { fixed: call.arguments.map((_, index) => index) };
      }
    }
    const fixed = this.fixedDataParameters(this.typeAt(call.expression));
    if (!fixed.length) return undefined;
    // The `run` of a `useAction()` kept where the action code does not follow it back (`useMemo(() => run)`): its own error (see `unseen`).
    const run = this.signatureOf(call).declaration;
    if (run?.kind === this.kind.FunctionType && this.isActionRun(run.resolve()) && !this.actionsOf(this.skipOuter(call.expression))?.length) return undefined;
    // `base.render(todo)` of a parameter: the method of every class of the project its receiver may be.
    // Otherwise what the receiver is followed to holds, and where that cannot be told
    // (`const r: Renderer = make()`), what every implementation of its type does.
    let found = this.dispatchesByType(call.expression) ? this.memberImplementations(call.expression)! : this.functionsCalled(call.expression);
    // (Not past a write the receiver was followed to: what it puts there need not be an implementation of the type, `{ get: () => f }`.)
    const patched = !!found.unknown && !!this.memberWrite(this.skipOuter(found.unknown));
    if (!patched && (found.unknown || (!found.fns.length && !found.params.length))) {
      // (Where both stop, the place following the receiver stopped at names what to change.)
      // (A value written onto the member, `r.render = external`, is no implementation of the type: it stays unknown.)
      const typed = this.memberImplementations(call.expression);
      if (typed) found = found.unknown && (typed.unknown || this.writtenOnto(found.unknown)) ? { ...typed, unknown: found.unknown } : typed;
    }
    const fns = [...found.fns];
    let unknown = found.unknown;
    for (const param of found.params) {
      const binders = this.host.bindersOf(param.fn, param.index, param.path);
      fns.push(...binders.fns);
      unknown ??= binders.unknown;
    }
    if (unknown && !this.mayBeProjectFunction(call.expression)) unknown = undefined;
    // The function the checker resolves the call to is the one that runs only where the callee names it (`renderDone(todo)`,
    // an overload, a global a script implements, a method): of any other value (`fns.values().next().value`, an item, what
    // a call returns) it is only the first of the functions the value's type was made from. Following the value found
    // none there, nor anything it cannot see: the value is what the compiler cannot see.
    const typeOnly = !fns.length && !found.params.length ? this.typeOnlyCallee(call) : undefined;
    if (!unknown && typeOnly) unknown = typeOnly;
    if (!unknown) {
      if (!fns.length && !found.params.length) return undefined;
      if (fns.length === 1 && !found.params.length) {
        const declared = this.calleeFunction(node);
        if (declared && same(declared, fns[0]!)) return undefined;
      }
      this.spreadFunctions(call, fns, fixed);
      return { fixed };
    }
    // A function value the checker names none for: see `sink`.
    const declared = !fns.length && !found.params.length ? this.calleeFunction(node) : undefined;
    if (!fns.length && !found.params.length && !typeOnly &&
        !(declared && (this.isFunctionLiteral(declared) || declared.parent?.kind === this.kind.ObjectLiteralExpression)) && !this.changedHolder(unknown) &&
        !this.keptLost.has(keyOf(unknown))) return undefined;
    this.reportUnresolved(call, unknown);
    return { fixed };
  }

  /**
   * The `const` object or list of the project a callee is read from (`cells` of `cells[key]`)
   * when some module changes what it holds (`cells.done = ...`, `Object.assign`, `import()`),
   * with where it does.
   */
  private changedHolder(unknown: Ast.Node): { writer: Ast.Node; holder: Ast.Node } | undefined {
    const k = this.kind;
    let holder: Ast.Node | undefined = this.skipOuter(unknown);
    for (let depth = 0; holder && depth < 8; depth++) {
      const name = holder.kind === k.Identifier ? holder : holder.kind === k.PropertyAccessExpression ? (holder as Ast.PropertyAccessExpression).name : undefined;
      const declared = name && this.declarationOf(name);
      const writer = declared?.kind === k.VariableDeclaration && (declared as Ast.VariableDeclaration).name.kind === k.Identifier &&
        this.isConstName((declared as Ast.VariableDeclaration).name) ? this.host.listWriter(declared as Ast.VariableDeclaration) : undefined;
      if (writer) return { writer, holder };
      holder = holder.kind === k.PropertyAccessExpression || holder.kind === k.ElementAccessExpression || holder.kind === k.NonNullExpression
        ? this.skipOuter((holder as Ast.PropertyAccessExpression).expression) : undefined;
    }
    return undefined;
  }

  /**
   * A JSX element is a call of what its tag may be (`functionsRun`): `<Widget todo={todo} />`
   * with `const Widget = widgets[kind]`, a conditional, a `let`, a pick: what each component it
   * may render reads is spread on what the element passes it, or the tag the compiler cannot
   * follow is TACTIQL1055. Undefined for a tag that names one component (or an element).
   */
  private spreadTagged(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement): { fixed: readonly number[]; tagged: true } | undefined {
    const k = this.kind;
    const tag = this.skipOuter(node.tagName);
    // `<div>`, `<Item>` of a function declaration, `<Ctx.Provider>`, `<Ctx value={...}>`: what the checker names is what renders.
    if (tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text)) return undefined;
    // (A context's provider, also through a namespace import: no function of the project to choose from.)
    if (tag.kind === k.PropertyAccessExpression && ['Provider', 'Consumer'].includes((tag as Ast.PropertyAccessExpression).name.text)) return undefined;
    if (tag.kind === k.Identifier) {
      const declaration = this.declarationOf(tag);
      // A parameter too (`list.map((Read) => <Read todo={todo} />)`): any component its callers pass, not the one its type names.
      if (!declaration || (declaration.kind !== k.VariableDeclaration && declaration.kind !== k.BindingElement && declaration.kind !== k.Parameter)) return undefined;
      // A `const` declared without a value (`declare const Bar: <T>(props: BarProps<T>) => JSX.Element`, as recharts 3 declares
      // its components): only a declaration can be one, so it is the one component its type names, as a declared function is.
      // (Typed any or unknown it may still be any component.)
      if (declaration.kind === k.VariableDeclaration && !(declaration as Ast.VariableDeclaration).initializer &&
        this.isConstName((declaration as Ast.VariableDeclaration).name) && this.facts.callSignaturesOf(this.typeAt(tag)).length > 0) return undefined;
    } else if (tag.kind !== k.PropertyAccessExpression) return undefined;
    else {
      // A member of a package's type typed as a component: the one component its type names, declared without code, as a
      // package's declared function is. (Typed any it may be any.) Of an object a package made of the data (`<table.FlexRender
      // cell={cell} />` of TanStack Table 9's `useTable`), it renders what that object was given: the cell, header or row it
      // hands back is the object's, whose columns are followed where it is made (`libraryKeys`), so nothing is said of it here.
      const member = this.symbolAt(tag);
      if (member && this.outOfSight(member.declarations) && !(this.typeAt(tag).flags & this.host.backend.sync.TypeFlags.Any) &&
        this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(tag))).length > 0) {
        // (The object's type is given the data's type: `ReactTable<TFeatures, Todo>`.)
        const owner = this.withoutNullish(this.typeAt(this.skipOuter((tag as Ast.PropertyAccessExpression).expression)));
        const given = [...owner.getAliasTypeArguments(), ...this.facts.typeArguments(owner)];
        return given.some((each) => this.facts.carried(each).length > 0) ? { fixed: [0], tagged: true } : undefined;
      }
    }
    if (this.facts.propertySymbol(this.withoutNullish(this.typeAt(tag)), 'Provider')) return undefined;
    if (!this.carriedAt(node).length && !node.attributes.properties.some((attribute) => {
      const expression = attribute.kind === k.JsxSpreadAttribute ? (attribute as Ast.JsxSpreadAttribute).expression
        : (attribute as Ast.JsxAttribute).initializer?.kind === k.JsxExpression ? ((attribute as Ast.JsxAttribute).initializer as Ast.JsxExpression).expression : undefined;
      return !!expression && (this.carriedAt(expression).length > 0 || this.mayHoldSchema(expression));
    })) return undefined;
    const found = this.functionsRun(tag);
    const fns = [...found.fns];
    let unknown = found.unknown;
    for (const param of found.params) {
      const binders = this.host.bindersOf(param.fn, param.index, param.path);
      fns.push(...binders.fns);
      // A value typed any passed for it (`<Show Read={passAny(A)} />`): any component, not the one the parameter's type names.
      unknown ??= binders.unknown ?? binders.untyped;
    }
    // A component written for `memo()` or a wrapper the compiler sees through, or one of the project's: as before.
    if (!unknown && fns.length <= 1) {
      const declared = this.calleeFunction(node);
      if (!fns.length || (declared && same(declared, fns[0]!))) return undefined;
    }
    // A higher-order component of the project that does not render what it wraps with the same props: its own error (see `unseen`).
    // (Unless the wrapper's code is in sight and the checker names a component of the project it does not make, which would be
    // taken for the one that renders: `passOnLast<typeof TextWidget>(TextWidget, DoneWidget)` of a function that may return another
    // argument. `memo(Card)`, `forwardRef(...)`, a wrapper declared without code: what renders is what it is given, as before.)
    if (unknown && this.wrapperOf(node.tagName)) {
      const wrapper = this.skipOuter((this.declarationOf(tag) as Ast.VariableDeclaration).initializer!) as Ast.CallExpression;
      const bodies = this.isExternalCall(wrapper) ? [] : this.calleeBodies(wrapper);
      const declared = bodies.length ? this.calleeFunction(node) : undefined;
      const made = declared && bodies.some((fn) =>
        fn.getSourceFile().fileName === declared.getSourceFile().fileName && fn.pos <= declared.pos && declared.end <= fn.end);
      if (!declared || made || this.transparentlyWrapped(wrapper)) return undefined;
    }
    if (unknown) {
      const text = this.text(node.tagName);
      this.unknownTags.set(node.getStart(this.sourceFile), text);
      const local = unknown.getSourceFile().fileName === this.file;
      const made = this.skipOuter(unknown);
      if (made.kind === k.CallExpression && this.unreadLoader(made as Ast.CallExpression)) {
        // `lazy(() => import(path))`: a loader the compiler cannot read (one it reads is followed, see `lazyComponent`).
        this.report('error', codes.callbackUnbound, node.tagName,
          `Cannot see which component "<${text}>" renders: it is given schema data, and what the component reads has to be added to the ` +
          `query, but "${local ? this.codeLine(unknown) : this.foreignText(unknown)}" loads it with a loader the compiler cannot read: ` +
          `${this.unreadLoaderWhy(made as Ast.CallExpression)}. The compiler reads a loader written in the call or in a \`const\`, ` +
          "`() => import('./Details')` (its default export), `.then((module) => module.Details)` or `({ default: module.Details })`, " +
          'and selects what the component reads in this query, as for a static import; the code still loads later. Write the loader ' +
          'that way with the path written out and nothing spread after its `default` or `loader`, or pass the component an id and start its own query there (`startQuery().todo({ id })`).',
          { recipe: 'write-loader-in-place' });
        return { fixed: [0], tagged: true };
      }
      const maker = made.kind === k.CallExpression ? this.skipOuter((made as Ast.CallExpression).expression) : undefined;
      if (maker && this.typeAt(maker).flags & this.host.backend.sync.TypeFlags.Any) {
        // What a function typed any returns (`passAny(flag ? A : B)`): any component.
        this.report('error', codes.callbackUnbound, node.tagName,
          `Cannot see which component "<${text}>" renders: it is given schema data, and what the component reads has to be added to the ` +
          `query, but it is what "${this.shortText(maker)}" returns in "${local ? this.codeLine(unknown) : this.foreignText(unknown)}", and "${this.shortText(maker)}" ` +
          `is typed any here (${this.whyAny(maker)}): it may return any component. Give "${this.shortText(maker)}" a type, or render each component by its name ` +
          "where it is picked (`flag ? <TextWidget todo={todo} /> : <DoneWidget todo={todo} />`).", { recipe: 'render-typed-component' });
        return { fixed: [0], tagged: true };
      }
      if (made.kind === k.CallExpression && this.isExternalCall(made as Ast.CallExpression)) {
        // A library function made it from a function that does not take the props.
        this.report('error', codes.callbackUnbound, node.tagName,
          `Cannot see which component "<${text}>" renders: it is given schema data, and what the component reads has to be added to the ` +
          `query, but "${local ? this.codeLine(unknown) : this.foreignText(unknown)}" is made by a library function from a function that does not take ` +
          'the props (a loader, say), which the compiler does not follow to the component. Import the component and render it by its name, ' +
          'or pass it the data from a component it renders by name.', { recipe: 'render-each-by-name' });
        return { fixed: [0], tagged: true };
      }
      const what = `"${local ? this.codeLine(unknown) : this.foreignText(unknown)}"`;
      this.report('error', codes.callbackUnbound, node.tagName,
        `Cannot see which components "<${text}>" may render: it is given schema data, and what each component reads has to be added to the ` +
        `query, but ${made.kind === k.CallExpression ? `${what} is a component that call returns, which the compiler does not follow to every component it may return` : `${what} may be any component`}. Render each one by its name where it is ` +
        `picked (\`kind === 'done' ? <DoneWidget todo={todo} /> : <TextWidget todo={todo} />\`), or pick it from an object or list of the project written out ` +
        `(\`const Widget = widgets[kind]\`).`, { recipe: 'render-each-by-name' });
      return { fixed: [0], tagged: true };
    }
    this.spreadEach(node, fns, [0]);
    return { fixed: [0], tagged: true };
  }

  /** The expression a JSX element passes a prop in: its last attribute of that name, else the last spread (`{...props}`). */
  private jsxAttributeAt(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement, name: string | undefined): Ast.Node | undefined {
    const k = this.kind;
    if (name === undefined) return undefined;
    let at: Ast.Node | undefined;
    let spread: Ast.Node | undefined;
    for (const attribute of node.attributes.properties) {
      if (attribute.kind === k.JsxSpreadAttribute) {
        spread = (attribute as Ast.JsxSpreadAttribute).expression;
        continue;
      }
      const { name: attributeName, initializer } = attribute as Ast.JsxAttribute;
      if (attributeName.kind !== k.Identifier || (attributeName as Ast.Identifier).text !== name) continue;
      if (initializer?.kind === k.JsxExpression && (initializer as Ast.JsxExpression).expression) at = (initializer as Ast.JsxExpression).expression;
    }
    return at ?? spread;
  }

  /** What a JSX element passes for a path of its props (`['todo']`, `['todo', 'author']`): the last attribute of that name, or what a spread before it holds there. */
  private jsxPassedAt(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement, path: readonly string[]): Value {
    const k = this.kind;
    const [name, ...rest] = path;
    if (name === undefined) return EMPTY;
    let value: Value | undefined;
    let at: Ast.Node | undefined;
    for (const attribute of node.attributes.properties) {
      if (attribute.kind === k.JsxSpreadAttribute) {
        const spread = (attribute as Ast.JsxSpreadAttribute).expression;
        const held = this.memberOf(this.resolve(spread), name, spread, undefined);
        if (held.targets.length) {
          value = value ? this.mergeLost([value, held]) : held;
          at = spread;
        } else if (held.param && !value?.targets.length) {
          // The caller's own props spread on (`<Read {...props} />`): a path of its parameter, whose slots are its fragments.
          value = held;
          at = spread;
        }
        continue;
      }
      const { name: attributeName, initializer } = attribute as Ast.JsxAttribute;
      if (attributeName.kind !== k.Identifier || (attributeName as Ast.Identifier).text !== name) continue;
      const expression = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
      if (!expression) continue;
      value = this.resolve(expression);
      at = expression;
    }
    if (!value || !at) return EMPTY;
    for (const segment of rest) {
      if (value.why && !value.targets.length) break;
      value = this.memberOf(value, segment, at, undefined);
    }
    return value;
  }

  /**
   * What each function a call may run reads of what it is passed at `fixed`: its fragments,
   * spread on what the call passes there, and for a parameter of a structural type or a
   * type parameter (`(row: { done: boolean }) => row.done`, `cell(row: Row)` with `Row
   * extends { done: boolean }`), the fields its own type names, as a direct call of it
   * selects them. A JSX element passes its props as argument 0.
   */
  private spreadEach(site: CallLike, fns: readonly FnNode[], fixed: readonly number[], argsFor?: (fn: FnNode, index: number) => Ast.Node[]): void {
    const k = this.kind;
    const call = this.isCallLike(site) ? site as Ast.CallExpression : undefined;
    // What the call passes a function's parameter `index`: its argument there, or as a `.call()`, `.apply()` or `.bind()` passes it.
    const argumentsFor = (fn: FnNode, index: number) => (argsFor ? argsFor(fn, index) : this.argumentsAt(call!, index));
    // (The parameters' types of every function, in one round trip.)
    if (call) this.prefetchTypes(fns.flatMap((fn) => fixed.map((index) => fn.parameters[Math.min(index, fn.parameters.length - 1)]).filter((parameter): parameter is Ast.ParameterDeclaration => !!parameter)));
    const seen = new Set<string>();
    for (const fn of fns) {
      const key = `${fn.getSourceFile().fileName}:${fn.pos}:${fn.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const entry = this.host.entryFor(fn);
      for (const slot of entry?.slots ?? []) {
        if (!fixed.includes(slot.index)) continue;
        const value = call ? this.passedIn(argumentsFor(fn, slot.index), slot.path) : this.jsxPassedAt(site as Ast.JsxSelfClosingElement, slot.path);
        // The caller's own parameter, passed on below a member its type holds the data in (`<Read todo={todo} />` of `{ todo }:
        // { todo: Pick<Todo, 'text' | 'author'> }`, see `projectedSlots`): its slot there is the caller's fragment.
        const targets = value.targets.length || !value.param ? value.targets : this.slotTarget(value.param);
        if (!targets.length) continue;
        // Inside `<Later>`: a part of its own for each component the tag may be (`<Read todo={todo} />` of `[Comments, Done].map((Read) => ...)`).
        const passed = !call && this.schema.canDefer && this.laterAround(site) ? this.jsxAttributeAt(site as Ast.JsxSelfClosingElement, slot.path[0]) : undefined;
        if (passed) this.addSpread(targets, slot, entry!, passed, site, true, this.functionName(fn) ?? entry!.name);
        else this.addSpread(targets, slot, entry!, site, site, true);
      }
      if (!call) {
        // A prop of a structural type (`{ todo: { done: boolean } }`) selects what its type names, for each component.
        for (const input of this.callInputs(site).inputs) {
          if (input.spread || !this.carriedAt(input.expression).length) continue;
          const declared = this.expectedAt({ node: site, fn, entry }, input.index, input.name, input.expression);
          if (declared) this.sink(input.expression, this.constraintOf(declared), undefined);
        }
        continue;
      }
      for (const index of fixed) {
        const parameter = fn.parameters[Math.min(index, fn.parameters.length - 1)];
        if (!parameter || (index >= fn.parameters.length && !parameter.dotDotDotToken)) continue;
        let declared = this.constraintOf(this.typeAt(parameter));
        if (parameter.dotDotDotToken) declared = this.facts.isList(declared) ? this.listItemTypes(declared)[0] ?? declared : declared;
        // A parameter typed `any` of one of them (`flag ? show : showAny`): TACTIQL1160, as where it is called by name (see `sinkInput`).
        if (declared.flags & this.host.backend.sync.TypeFlags.Any && fn.body) {
          for (const arg of argumentsFor(fn, index)) {
            if (arg.kind !== k.SpreadElement && this.carriedAt(arg).length) this.anyParameter({ node: call, fn, entry }, index, arg);
          }
          continue;
        }
        // A parameter of a schema type gets a fragment (above); one typed by what it reads selects that.
        if (this.facts.direct(this.withoutNullish(declared)).length || this.isLoose(declared)) continue;
        for (const arg of argumentsFor(fn, index)) {
          if (arg.kind === k.SpreadElement || !this.carriedAt(arg).length) continue;
          this.sink(arg, declared, undefined);
        }
      }
    }
  }

  /** TACTIQL1055 for a call with schema data of a callee that may be a function the compiler does not find. */
  private reportUnresolved(call: Ast.CallExpression | Ast.TaggedTemplateExpression, unknown: Ast.Node): void {
    const calleeNode = call.kind === this.kind.TaggedTemplateExpression ? (call as Ast.TaggedTemplateExpression).tag : (call as Ast.CallExpression).expression;
    const callee = this.text(calleeNode);
    const local = unknown.getSourceFile().fileName === this.file;
    const what = `"${local ? this.codeLine(unknown) : this.foreignText(unknown)}"${local ? '' : ` (${this.host.position(unknown)})`}`;
    const returned = this.skipOuter(unknown);
    // A member written onto a value, or a prototype set on one, with what the compiler does not follow (see `writtenMembers`).
    const written = this.memberWrite(returned);
    // `C.prototype.render = f` in a function given `C: any`: the class it writes onto cannot be told.
    const onto = written && returned.kind !== this.kind.CallExpression ? this.calleeMember(returned)?.receiver
      : written ? (returned as Ast.CallExpression).arguments[0] : undefined;
    const prototypeOf = onto && this.calleeMember(this.skipOuter(onto))?.name === 'prototype' ? this.calleeMember(this.skipOuter(onto))!.receiver : undefined;
    if (written && prototypeOf && this.isLoose(this.withoutNullish(this.typeAt(prototypeOf)))) {
      const name = prototypeOf.getSourceFile().fileName === this.file ? this.text(prototypeOf) : this.foreignText(prototypeOf);
      this.report('error', codes.callbackUnbound, calleeNode,
        `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
        `query, but ${what} writes "${written}" onto the prototype of "${name}", whose type says nothing (\`any\`), so it may be this class's. ` +
        `Give "${name}" the type of the classes it is given (\`${name}: typeof View\`), or declare the method in a class and make an instance of it ` +
        '(`class Done extends View { override render(todo: Todo) { ... } }`).', { recipe: 'declare-method-in-class' });
      return;
    }
    if (written) {
      this.report('error', codes.callbackUnbound, calleeNode,
        `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
        `query, but ${what} ${written === PROTOTYPE ? 'sets the prototype of a value it may be called on to one' : `writes "${written}" onto a value it may be called on with a value`} ` +
        'the compiler does not follow. Declare the method in a class and make an instance of it (`class Done extends Base { override render(todo: Todo) { ... } }`, ' +
        '`new Done().render(todo)`), or call the function by its name (`renderDone(todo)`).', { recipe: 'declare-method-in-class' });
      return;
    }
    // `r.render = external`: a value written onto the member called, which the compiler cannot tell the function of.
    const assignment = this.writtenOnto(unknown);
    if (assignment) {
      const at = local ? `\`${this.codeLine(assignment)}\` at line ${this.lineOf(assignment)}` : `\`${this.foreignText(assignment)}\` (${this.host.position(assignment)})`;
      const value = returned.kind === this.kind.CallExpression || returned.kind === this.kind.NewExpression
        ? `what ${what} returns, which the compiler does not follow to every function it may return`
        : `${what}, which may be any function`;
      this.report('error', codes.callbackUnbound, calleeNode,
        `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
        `query, but ${at} puts there ${value}, and this call may run it. Declare the method in a class and make an instance of it ` +
        '(`class Done extends Base { override render(todo: Todo) { ... } }`, `new Done().render(todo)`), or write a function there the compiler ' +
        'sees, one written out or named (`r.render = renderDone`).', { recipe: 'declare-method-in-class' });
      return;
    }
    // What a Map, a ref or state keeps, lost where it is changed or handed on (see `lostKept`).
    const kept = this.keptLost.get(keyOf(unknown));
    if (kept) {
      this.report('error', codes.callbackUnbound, calleeNode,
        `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
        `query, but ${kept}. Keep a key there instead, and pick the function from an object written out: ` +
        '`const renders = { text: renderText, done: renderDone }`, `renders[kind](todo)`.', { recipe: 'keep-a-key' });
      return;
    }
    const { writer, holder } = this.changedHolder(unknown) ?? {};
    if (writer && holder) {
      // (A list another module returns: `return shared` there.)
      const name = holder.getSourceFile().fileName === this.file ? this.text(holder) : this.foreignText(holder);
      this.report('error', codes.callbackUnbound, calleeNode,
        `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
        `query, but ${this.changedAt(name, writer, false)}. Write every function where "${name}" is declared and have no module change it ` +
        `(\`{ ...${name}, key: other }\` makes another object instead).`, { recipe: 'write-holder-out' });
      return;
    }
    // A factory that calls itself (`deep(n - 1)` in `deep`): followed so many calls deep, then this.
    const own = returned.kind === this.kind.CallExpression && !this.isExternalCall(returned as Ast.CallExpression)
      ? this.calleeBodies(returned as Ast.CallExpression).find((fn) => fn.getSourceFile() === returned.getSourceFile() && fn.pos <= returned.pos && returned.end <= fn.end)
      : undefined;
    const iterated = !this.isFunctionLiteral(unknown) && !this.isListValue(returned) && this.isIterable(returned) &&
      !this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(returned))).length;
    const why = this.isFunctionLiteral(unknown)
      ? `the function ${what} gets it from the call it is handed to, which the compiler does not follow back to what is passed`
      : iterated
        ? `what ${what} hands out when iterated is out of sight (the compiler follows the items of a list or a \`const\` Map written out that only reads use)`
      : own
        ? `${what} is a call of "${this.functionName(own) ?? 'the function'}" in itself, and the compiler follows what a call returns only ${CALLS_DEEP} calls deep`
      : returned.kind === this.kind.CallExpression || returned.kind === this.kind.NewExpression
        ? `${what} is a function that call returns, which the compiler does not follow to every function it may return`
        : `${what} may be any function`;
    this.report('error', codes.callbackUnbound, calleeNode,
      `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
      `query, but ${why}. Call each function by its name, or where the list or object of the project that holds them is iterated: ` +
      '`columns.map((column) => column.cell(todo))`, `Object.values(cells).map((cell) => cell(todo))`, `cells[key](todo)`.', { recipe: 'call-function-list' });
  }

  /**
   * The functions a call of a member of a class, interface or object type of the project
   * may run (`base.render(todo)`, `this.draw(todo)`): the one the checker resolves, and
   * the member of that name of every class, object literal or assignment of the project
   * whose holder is of the receiver's type (an override in a subclass, a class or object
   * implementing an interface). Something it cannot tell (a getter, a parameter property,
   * a function out of sight), or an interface's or abstract member nothing implements, is
   * `unknown`. Undefined for any other callee.
   */
  protected memberImplementations(callee: Ast.Node): Passed | undefined {
    const k = this.kind;
    const member = this.calleeMember(callee);
    if (member?.name === undefined || member.receiver.kind === k.SuperKeyword) return undefined;
    const declarations: (Ast.Node | undefined)[] = (this.symbolAt(member.nameNode)?.declarations ?? []).map((handle) => !isExternalPath(handle.path) ? handle.resolve() : undefined);
    const typed = declarations.filter((declaration): declaration is Ast.Node => {
      const parent = declaration?.parent;
      return !!parent && (parent.kind === k.ClassDeclaration || parent.kind === k.ClassExpression || parent.kind === k.InterfaceDeclaration || parent.kind === k.TypeLiteral);
    });
    if (!typed.length) return undefined;
    const receiver = this.constraintOf(this.withoutNullish(this.typeAt(member.receiver)));
    if (this.isLoose(receiver)) return undefined;
    const key = `${keyOf(callee)}`;
    // A call that gets every implementation of the project depends on modules it does not reach through imports, which may add
    // or drop one (see `Compiler.dependencyOf`).
    const dispatched = (passed: Passed | undefined) => {
      if (passed) this.typeDispatched = true;
      return passed;
    };
    if (this.implementations.has(key)) return dispatched(this.implementations.get(key));
    // Once per member and receiver type in the project: every call of `render` on a `Cell` shares the answer.
    const inTest = this.host.testOnlyForDispatch(this.file);
    const byType = `${member.name}:${receiver.id}:${typed.map((declaration) => keyOf(declaration)).join(',')}:${inTest}`;
    const name = member.name;
    const known = this.host.implementationsByType.get(byType, name, () => {
      const out: Passed = { fns: [], params: [] };
      const add = (fn: FnNode) => {
        if (!out.fns.some((other) => same(other, fn))) out.fns.push(fn);
      };
      for (const declaration of typed) {
        const fn = this.isFnNode(declaration) ? this.implementationOf(declaration) : undefined;
        if (fn?.body) add(fn);
        else if (declaration.kind === k.PropertyDeclaration || declaration.kind === k.GetAccessor) {
          // `render = (todo: Todo) => ...`: what the field holds.
          const found = this.host.memberFunctions({ member: declaration, holder: declaration.parent!, value: (declaration as Ast.PropertyDeclaration).initializer });
          for (const other of found.fns) add(other);
          out.params.push(...found.params);
          out.unknown ??= found.unknown;
        }
      }
      // The holders' types and whether each is the receiver's, in two round trips for all of them.
      // A class or object only test files make never reaches code other modules run (outside tests: a test's own call sees them).
      // (Also what a built-in writes under a name the compiler cannot tell: `Object.defineProperty(r, key, ...)`; not
      // a write onto an object that never leaves its binding, which only a call on that binding sees: see `writtenMembers`.)
      const candidates = [...this.host.membersNamed(name), ...this.host.membersNamed(ANY_MEMBER)].filter((candidate) => !typed.some((declaration) => same(declaration, candidate.member)) &&
        (inTest || !this.host.testOnlyForDispatch(candidate.holder.getSourceFile().fileName)) && !candidate.local?.());
      this.prefetchTypes(candidates.filter((candidate) => !candidate.isStatic && candidate.holder.kind !== k.ClassExpression).map((candidate) => candidate.holder));
      const holders = candidates.map((candidate) => this.holderType(candidate));
      const checked = holders.map((holder, index) => ({ holder, index })).filter((entry): entry is { holder: Sync.Type; index: number } => !!entry.holder);
      const assignable = this.host.batch(checked.map(({ holder }) => this.checker.isTypeAssignableTo.gen(holder, receiver)));
      const admitted = new Set(checked.filter((_, at) => assignable[at]).map(({ index }) => index));
      for (const [index, candidate] of candidates.entries()) {
        if (!admitted.has(index)) continue;
        const found = this.host.memberFunctions(candidate);
        for (const fn of found.fns) add(fn);
        out.params.push(...found.params);
        out.unknown ??= found.unknown;
      }
      // A prototype set on a value of the receiver's type, in any module (`Object.setPrototypeOf(shared, Done.prototype)` of an
      // instance another module exports, `r.__proto__ = proto` in a function given one): what it holds under the name runs too.
      // (A value whose type says nothing, `any`, is any value: not taken for one of this type.)
      const prototypes = this.host.membersNamed(PROTOTYPE).filter((candidate) =>
        (candidate.member.kind !== k.CallExpression || candidate.builtin?.() !== false) &&
        (inTest || !this.host.testOnlyForDispatch(candidate.holder.getSourceFile().fileName)) && !candidate.local?.());
      if (prototypes.length) {
        const set = prototypes.map((candidate) => this.withoutNullish(this.typeAt(this.skipOuter(candidate.holder))));
        const onType = this.host.batch(set.map((holder) => this.checker.isTypeAssignableTo.gen(holder, receiver)));
        for (const [index, candidate] of prototypes.entries()) {
          if (!onType[index] || this.isLoose(set[index]!)) continue;
          const held = this.prototypeHolds(candidate, name, 0);
          for (const value of held.values) {
            const found = this.callbacksIn(value);
            for (const fn of found.fns) add(fn);
            out.params.push(...found.params);
            out.unknown ??= found.unknown;
          }
          out.unknown ??= held.unknown;
        }
      }
      // Nothing of the project implements it: what runs is out of sight. (An interface of props
      // nothing implements in an object or class is followed where elements pass them.)
      if (!out.fns.length && !out.params.length) {
        if (!typed.some((declaration) => declaration.parent?.kind === k.ClassDeclaration || declaration.parent?.kind === k.ClassExpression)) return undefined;
        out.unknown ??= typed[0];
      }
      return out;
    });
    this.implementations.set(key, known);
    return dispatched(known);
  }

  /**
   * Whether a call of a member is one of every implementation of the receiver's type
   * (`memberImplementations`) rather than of what callers pass for a parameter: a method or
   * field of a class, called on a parameter (`base.render(todo)`), which an exported
   * function may be given by a caller out of sight.
   */
  private dispatchesByType(callee: Ast.Node): boolean {
    const k = this.kind;
    return this.classMethodCall(callee) && !!this.paramPathOf(callee) && !!this.memberImplementations(callee);
  }

  /** Whether a callee is a member declared by a class of the project (`base.render`, `this.draw`). */
  protected classMethodCall(callee: Ast.Node): boolean {
    const k = this.kind;
    const member = this.calleeMember(callee);
    if (member?.name === undefined || member.receiver.kind === k.SuperKeyword) return false;
    return (this.symbolAt(member.nameNode)?.declarations ?? []).some((handle) => {
      if (isExternalPath(handle.path)) return false;
      const parent = handle.resolve()?.parent;
      return !!parent && (parent.kind === k.ClassDeclaration || parent.kind === k.ClassExpression);
    });
  }

  /** The type of what holds a member of the index: a class's instances (its constructor, for a static member), an object literal, the object an assignment writes to. */
  private holderType(candidate: Member): Sync.Type | undefined {
    const k = this.kind;
    const holder = candidate.holder;
    if (holder.kind === k.ClassDeclaration || holder.kind === k.ClassExpression) {
      const name = (holder as Ast.ClassDeclaration).name;
      // A static member: the class itself (`typeof Fmt`), the type of its name as a value.
      if (candidate.isStatic) {
        const symbol = name && this.symbolAt(name);
        return symbol ? this.checker.getTypeOfSymbol(symbol) : undefined;
      }
      // A class expression (`const Done = class extends Base {}`, a mixin's `return class extends base {}`)
      // types as its constructor: its instances are what that makes.
      if (holder.kind === k.ClassExpression) {
        const [made] = this.checker.getSignaturesOfType(this.typeAt(holder), this.host.backend.sync.SignatureKind.Construct);
        return made ? this.checker.getReturnTypeOfSignature(made) : undefined;
      }
      return this.typeAt(holder);
    }
    return this.withoutNullish(this.typeAt(holder));
  }

  /**
   * Every member this module writes under a name, for the project's index (`Host.membersNamed`):
   * methods, fields, accessors and parameter properties of classes; properties and methods of
   * object literals; assignments to a property (`registry.cell = fn`, `registry['cell'] = fn`).
   */
  membersNamed(name: string): readonly Member[] {
    if (!this.members) {
      const k = this.kind;
      const entries: [string | Ast.Node, Member][] = [];
      const computed: Ast.Node[] = [];
      const add = (key: string | Ast.Node | undefined, entry: Member) => {
        if (key === undefined) return;
        if (typeof key !== 'string' && key.kind === k.ComputedPropertyName) {
          const expression = this.skipOuter((key as Ast.ComputedPropertyName).expression);
          if (expression.kind === k.Identifier || expression.kind === k.PropertyAccessExpression) computed.push(expression);
        }
        entries.push([key, entry]);
      };
      const isStatic = (node: Ast.Node) => !!(node as { modifiers?: readonly Ast.Node[] }).modifiers?.some((modifier) => modifier.kind === k.StaticKeyword);
      const visit = (node: Ast.Node): void => {
        const parent = node.parent;
        if ((node.kind === k.MethodDeclaration || node.kind === k.PropertyDeclaration || node.kind === k.GetAccessor || node.kind === k.SetAccessor ||
            node.kind === k.PropertyAssignment || node.kind === k.ShorthandPropertyAssignment) && parent &&
            (parent.kind === k.ClassDeclaration || parent.kind === k.ClassExpression || parent.kind === k.ObjectLiteralExpression)) {
          const named = (node as Ast.MethodDeclaration).name;
          const value = node.kind === k.PropertyDeclaration ? (node as Ast.PropertyDeclaration).initializer
            : node.kind === k.PropertyAssignment ? (node as Ast.PropertyAssignment).initializer
            : node.kind === k.ShorthandPropertyAssignment ? (node as Ast.ShorthandPropertyAssignment).name : undefined;
          add(named, { member: node, holder: parent, value, isStatic: isStatic(node) });
        } else if (node.kind === k.Parameter && parent?.kind === k.Constructor && (node as { modifiers?: readonly Ast.Node[] }).modifiers?.length &&
            (node as Ast.ParameterDeclaration).name.kind === k.Identifier) {
          // `constructor(private cell: Cell)`: a field set to whatever is passed.
          add(((node as Ast.ParameterDeclaration).name as Ast.Identifier).text, { member: node, holder: parent.parent });
        } else if (this.isAssignment(node)) {
          const left = this.skipOuter(node.left);
          const access = this.calleeMember(left);
          if (access) add(access.name, { member: left, holder: access.receiver, value: node.right, local: this.stays(access.receiver) });
        } else if (node.kind === k.CallExpression) {
          for (const write of this.builtinMemberWrites(node as Ast.CallExpression, false)) {
            const global = this.globalWrite(node as Ast.CallExpression);
            const stays = this.stays(write.entry.holder);
            add(write.name, { ...write.entry, builtin: global, local: framed(() => !global() || stays()) });
          }
        }
        node.forEachChild(visit);
      };
      this.sourceFile.forEachChild(visit);
      // A lookup can reach a module before prepare runs. Ask about its computed
      // keys together, then index them in source order alongside the plain names.
      if (computed.length > 1) this.prefetchTypes(computed);
      const all = new Map<string, Member[]>();
      for (const [key, entry] of entries) {
        const named = typeof key === 'string' ? key : this.nameOfProperty(key);
        if (named === undefined) continue;
        const list = all.get(named) ?? [];
        list.push(entry);
        all.set(named, list);
      }
      this.members = all;
    }
    return this.members.get(name) ?? [];
  }

  /**
   * The members a call of a built-in writes onto its first argument, for `membersNamed`:
   * `Object.defineProperty(r, 'render', { value })` and `Reflect.defineProperty`,
   * `Object.defineProperties(r, { render: { value } })`, `Object.assign(r, { render })`, and
   * under `PROTOTYPE` the prototype `Object.setPrototypeOf(r, P)` and `Reflect.setPrototypeOf`
   * give it. A value the compiler cannot tell (a getter, a descriptor or source not written
   * out) is an entry without one; a name it cannot tell is under `ANY_MEMBER`.
   */
  private builtinMemberWrites(call: Ast.CallExpression, settled = true): { name: string; entry: Member }[] {
    const k = this.kind;
    // (By the callee as written first: this is asked of every call of every module the index reads.)
    const callee = this.skipOuter(call.expression);
    const written = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text
      : callee.kind === k.ElementAccessExpression ? this.literalKey((callee as Ast.ElementAccessExpression).argumentExpression) : undefined;
    if (written === undefined || !BUILTIN_WRITES.has(written)) return [];
    // (Unsettled, for the index: `Object` and `Reflect` as written, whether they are the globals asked of an entry when it is used, see `builtin`.)
    const receiver = this.skipOuter((callee as Ast.PropertyAccessExpression).expression);
    const spelled = receiver.kind === k.Identifier ? (receiver as Ast.Identifier).text : undefined;
    if (spelled !== 'Object' && spelled !== 'Reflect') return [];
    const member = { name: written };
    const object = spelled === 'Object';
    if (settled && !this.isGlobalObject(receiver, spelled)) return [];
    const [target, ...rest] = call.arguments;
    if (!target || target.kind === k.SpreadElement) return [];
    const out: { name: string; entry: Member }[] = [];
    const unknown = (name: string) => out.push({ name, entry: { member: call, holder: target } });
    // `{ value: f }`: f; `{ get() {...} }` or a descriptor not written out: unknown.
    const described = (name: string, descriptor: Ast.Node | undefined) => {
      const literal = descriptor && this.skipOuter(descriptor);
      if (literal?.kind !== k.ObjectLiteralExpression) return unknown(name);
      for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
        const key = property.kind === k.SpreadAssignment ? undefined : this.nameOfProperty((property as Ast.PropertyAssignment).name);
        if (key === 'get' || key === 'set' || key === undefined) return unknown(name);
        if (key !== 'value') continue;
        const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : property;
        out.push({ name, entry: { member: call, holder: target, value } });
      }
    };
    // `{ render, done: f, ...more }`: each property it gives, and any name for a spread or a source not written out.
    const given = (source: Ast.Node, each: (name: string, value: Ast.Node) => void) => {
      let literal = this.skipOuter(source);
      // `Object.assign(View.prototype, replacement)` of a `const` of this module written out that nothing writes into.
      if (literal.kind === k.Identifier) {
        const variable = this.declarationOf(literal);
        const initializer = variable?.kind === k.VariableDeclaration && variable.getSourceFile().fileName === this.file &&
          this.isConstName((variable as Ast.VariableDeclaration).name) ? (variable as Ast.VariableDeclaration).initializer : undefined;
        if (initializer && this.skipOuter(initializer).kind === k.ObjectLiteralExpression && !this.assignedWrite(variable as Ast.VariableDeclaration)) {
          literal = this.skipOuter(initializer);
        }
      }
      if (literal.kind !== k.ObjectLiteralExpression) return unknown(ANY_MEMBER);
      for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
        const name = property.kind === k.SpreadAssignment ? undefined : this.nameOfProperty((property as Ast.PropertyAssignment).name);
        if (name === undefined) {
          unknown(ANY_MEMBER);
          continue;
        }
        each(name, property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : property);
      }
    };
    if (member.name === 'defineProperty') {
      const name = rest[0] && this.literalKey(rest[0]);
      described(name ?? ANY_MEMBER, rest[1]);
    } else if (member.name === 'defineProperties' && object) {
      if (rest[0]) given(rest[0], (name, descriptor) => described(name, descriptor));
    } else if (member.name === 'assign' && object) {
      for (const source of rest) {
        if (source.kind === k.SpreadElement) unknown(ANY_MEMBER);
        else given(source, (name, value) => out.push({ name, entry: { member: call, holder: target, value } }));
      }
    } else if (member.name === 'setPrototypeOf' && rest[0]) {
      out.push({ name: PROTOTYPE, entry: { member: call, holder: target, value: rest[0] } });
    }
    return out;
  }

  /**
   * Whether a holder is a binding of an object made there (`const r = new Base()`, a literal)
   * that never leaves it: each use reads or writes a member of it (`r.render(todo)`,
   * `r.render = f`) or is what a built-in writes onto (`Object.defineProperty(r, ...)`).
   */
  /** Whether a call the index took for a built-in's write is one (`Object` is the global), answered once. */
  private globalWrite(call: Ast.CallExpression): Lazy<boolean> {
    let answer: boolean | undefined;
    return framed(() => (answer ??= this.builtinMemberWrites(call).length > 0));
  }

  private stays(holder: Ast.Node): Lazy<boolean> {
    let answer: boolean | undefined;
    return framed(() => (answer ??= this.staysLocal(holder)));
  }

  private staysLocal(holder: Ast.Node): boolean {
    const k = this.kind;
    const node = this.skipOuter(holder);
    if (node.kind !== k.Identifier) return false;
    const declaration = this.declarationOf(node);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return false;
    const variable = declaration as Ast.VariableDeclaration;
    const made = variable.initializer && this.skipOuter(variable.initializer);
    if (!made || (made.kind !== k.NewExpression && made.kind !== k.ObjectLiteralExpression) || variable.name.kind !== k.Identifier) return false;
    if (this.exportedAs(variable) !== undefined) return false;
    const name = (variable.name as Ast.Identifier).text;
    let stays = true;
    const visit = (at: Ast.Node): void => {
      if (!stays) return;
      if (at.kind === k.Identifier && (at as Ast.Identifier).text === name && !same(at, variable.name) && same(this.declarationOf(at), variable)) {
        let use: Ast.Node = at;
        while (use.parent && this.isWrapper(use.parent)) use = use.parent;
        const parent = use.parent;
        const member = parent && (parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression) && same((parent as Ast.PropertyAccessExpression).expression, use);
        const written = parent?.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], use) &&
          this.builtinMemberWrites(parent as Ast.CallExpression).length > 0;
        if (!member && !written) stays = false;
        return;
      }
      at.forEachChild(visit);
    };
    (variable.parent?.parent?.parent ?? this.sourceFile).forEachChild(visit);
    return stays;
  }

  /**
   * The member name a node writes onto a value, as `membersNamed` indexes it: the target of an
   * assignment (`r.render = f`), or a built-in's write (`Object.defineProperty(r, 'render', ...)`,
   * `PROTOTYPE` for `Object.setPrototypeOf`, `ANY_MEMBER` for a name it cannot tell, see `builtinMemberWrites`).
   */
  private memberWrite(node: Ast.Node): string | undefined {
    const k = this.kind;
    if (node.kind === k.CallExpression) {
      const writes = this.builtinMemberWrites(node as Ast.CallExpression);
      return writes.some((write) => write.name === ANY_MEMBER) ? 'a member' : writes[0]?.name;
    }
    const parent = node.parent;
    if (!parent || !this.isAssignment(parent) || !same(this.skipOuter(parent.left), node)) return undefined;
    return this.calleeMember(node)?.name ?? 'a member';
  }

  /** The member write `value` is the value of (`r.render = value`), for errors about what it puts there. */
  private writtenOnto(value: Ast.Node): Ast.BinaryExpression | undefined {
    let node: Ast.Node = value;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const parent = node.parent;
    if (!parent || !this.isAssignment(parent) || !same(parent.right, node)) return undefined;
    const left = this.skipOuter(parent.left);
    return left.kind === this.kind.PropertyAccessExpression || left.kind === this.kind.ElementAccessExpression ? parent as Ast.BinaryExpression : undefined;
  }

  /**
   * What the project writes onto an instance of a class it makes (`new Base()`) under a member
   * name, after it is made: onto the prototype of its class or one it extends
   * (`Card.prototype.render = f`, in any module), onto the binding that holds it, when that is
   * `binding` (`r.render = f`, `Object.defineProperty(r, 'render', { value: f })`,
   * `Object.assign(r, { render })`, see `builtinMemberWrites`), and onto a value the compiler does not
   * follow to where it is made (a parameter, `this.r`) whose type it may be, matched as
   * `memberImplementations` matches implementations. A prototype set on it gives what that
   * holds (`Object.setPrototypeOf(r, Derived.prototype)`, `r.__proto__ = proto`). `unknown`: a
   * write whose value the compiler cannot tell.
   */
  private writtenMembers(instance: Ast.NewExpression, name: string, depth: number, binding?: Ast.Node, own = false): PropertyValues {
    const k = this.kind;
    const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    // Any module may write one, also one this module does not reach through imports (see `Compiler.dependencyOf`).
    this.typeDispatched = true;
    // (The checker is asked nothing where the project writes no such member: most calls on an instance.)
    const isWrite = (entry: Member) => entry.member.kind === k.PropertyAccessExpression || entry.member.kind === k.ElementAccessExpression ||
      (entry.member.kind === k.CallExpression && entry.builtin?.() !== false);
    const entries = [...this.host.membersNamed(name), ...this.host.membersNamed(PROTOTYPE), ...this.host.membersNamed(ANY_MEMBER)].filter(isWrite);
    if (!entries.length) return none;
    const type = this.withoutNullish(this.typeAt(instance));
    if (this.isLoose(type)) return none;
    const chain = this.classesOf(this.skipOuter(instance.expression));
    // Where each applies: the prototype of a class, a binding, or any value of a type.
    const scoped = entries.map((entry): { entry: Member; classes?: readonly Ast.ClassLikeDeclaration[]; declared?: Ast.Node; onPrototype?: boolean } => {
      const holder = this.skipOuter(entry.holder);
      const access = this.calleeMember(holder);
      // `View.prototype`: that class's. (`C.prototype` of a parameter or a loop's binding, `for (const C of [View, Other])`:
      // the prototype of any class of its type, below.)
      if (access?.name === 'prototype') {
        const classes = this.classesOf(this.skipOuter(access.receiver));
        if (classes.length) return { entry, classes, onPrototype: true };
        return { entry, onPrototype: true };
      }
      // A binding that holds an object made there (`const r = new Base()`): its writes are its own. An alias (`const s = r`)
      // or anything else may be any value of its type.
      const declared = holder.kind === k.Identifier ? this.declarationOf(holder) : undefined;
      const made = declared?.kind === k.VariableDeclaration && (declared as Ast.VariableDeclaration).initializer &&
        this.skipOuter((declared as Ast.VariableDeclaration).initializer!);
      if (made && (made.kind === k.NewExpression || made.kind === k.ObjectLiteralExpression)) return { entry, declared };
      return { entry };
    });
    const typed = scoped.filter((scope) => !scope.classes && !scope.declared);
    const key = `${name}:${type.id}`;
    const byType = this.host.writesByType.get(key, () => {
      const holders = typed.map(({ entry }) => this.withoutNullish(this.typeAt(this.skipOuter(entry.holder))));
      const assignable = this.host.batch(holders.map((holder) => this.checker.isTypeAssignableTo.gen(holder, type)));
      // (A value whose type says nothing, `any`, is any value: not taken for one of this type; but a prototype of one,
      // `(C as any).prototype.render = f`, may be this class's: what it writes is unknown, see below.)
      return {
        values: typed.filter((_, index) => assignable[index] && !this.isLoose(holders[index]!)).map(({ entry }) => entry.member),
        loose: typed.filter((scope, index) => scope.onPrototype && this.isLoose(holders[index]!)).map(({ entry }) => entry.member),
      };
    });
    const out: PropertyValues = { ...none };
    for (const { entry, classes, declared, onPrototype } of scoped) {
      const loose = byType.loose?.some((member) => same(member, entry.member));
      const applies = classes ? classes.length > 0 && chain.some((cls) => same(cls, classes[0]!))
        : declared ? !!binding && same(declared, binding)
        : loose || byType.values.some((member) => same(member, entry.member));
      if (!applies) continue;
      const named = entry.member.kind === k.CallExpression ? undefined : this.calleeMember(entry.member)?.name;
      const prototype = named === PROTOTYPE || (entry.member.kind === k.CallExpression && this.calleeMember((entry.member as Ast.CallExpression).expression)?.name === 'setPrototypeOf');
      // An instance's own field is what it holds, whatever is written onto a prototype, its own or one it is given.
      if (own && (onPrototype || prototype)) continue;
      if (loose) {
        out.unknown ??= entry.member;
        continue;
      }
      if (!prototype) {
        if (entry.value) out.values.push(entry.value);
        else out.unknown ??= entry.member;
        continue;
      }
      const held = this.prototypeHolds(entry, name, depth);
      out.values.push(...held.values);
      if (held.unknown) out.unknown ??= held.unknown;
    }
    return out;
  }

  /**
   * What a prototype set on a value (`Object.setPrototypeOf(r, P)`, `Reflect.setPrototypeOf`, `r.__proto__ = P`)
   * holds under a member name: of `Derived.prototype`, what an instance of Derived holds there; of an object written
   * out, what it holds; of `null`, nothing. `unknown` (the write) for anything else.
   */
  private prototypeHolds(entry: Member, name: string, depth: number): { values: Ast.Node[]; unknown?: Ast.Node } {
    const k = this.kind;
    const proto = entry.value && this.skipOuter(entry.value);
    if (!proto || proto.kind === k.NullKeyword) return { values: [] };
    const access = this.calleeMember(proto);
    const held = access?.name === 'prototype' ? this.classMember(this.classesOf(this.skipOuter(access.receiver)), name) : undefined;
    if (held === 'unknown') return { values: [], unknown: entry.member };
    if (held) return { values: Array.isArray(held) ? [...held] : [held as Ast.Node] };
    const found = this.propertyValues(proto, name, depth + 1);
    return { values: [...found.values], unknown: found.unknown || found.params.length || !found.values.length ? entry.member : undefined };
  }

  /** The functions a member of the index holds: a method; what a field, property or assignment holds (`callbacksIn`); an accessor or parameter property is something unknown. */
  memberFunctions(entry: Member): Passed {
    const k = this.kind;
    const node = entry.member;
    // A built-in's write whose value is not written out (`{ get() {...} }`): unknown.
    if (node.kind === k.CallExpression && !entry.value) return { fns: [], params: [], unknown: node };
    if (node.kind === k.MethodDeclaration) {
      const fn = this.implementationOf(node as FnNode);
      // An abstract method, or an overload signature without an implementation, runs nothing of its own.
      return { fns: fn?.body ? [fn] : [], params: [] };
    }
    // A getter: what it returns. (One returning what a setter keeps, `this.#render`, returns a field: unknown.)
    if (node.kind === k.GetAccessor) {
      const returned = this.returnedExpressions(node as Ast.GetAccessorDeclaration);
      if (!returned) return { fns: [], params: [], unknown: node };
      const found: Passed & { unknown?: Ast.Node } = { fns: [], params: [] };
      for (const value of returned) this.callbacksIn(value, found);
      return { fns: [...found.fns], params: [...found.params], unknown: found.unknown };
    }
    if (node.kind === k.Parameter) return { fns: [], params: [], unknown: node };
    if (node.kind === k.SetAccessor || !entry.value) return { fns: [], params: [] };
    // A value that is no function (`count = 0`, a string): nothing to run.
    if (!this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(entry.value))).length) return { fns: [], params: [] };
    const found = this.callbacksIn(entry.value);
    return { fns: [...found.fns], params: [...found.params], unknown: found.unknown };
  }

  /** Records a module this one passes functions to that it calls with schema data (see `callbackFeeds`). */
  private feedCallbacks(target: FnNode): void {
    const file = target.getSourceFile().fileName;
    this.feeds.add(file);
    this.callbackFeeds.add(file);
  }

  /**
   * For `functionMemberNames`: whether an `Object.assign` whose sources are not written out may copy a function onto its
   * target, by the sources' types (a property or an index typed as a function, or a type that does not say). Schema data
   * gives none of the project's: a field with arguments is read by a call of the runtime's. Any other write under a name
   * the compiler cannot tell may.
   */
  private assignGivesFunction(entry: Member): boolean {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const call = entry.member;
    if (entry.value || call.kind !== k.CallExpression) return true;
    const callee = this.skipOuter((call as Ast.CallExpression).expression);
    if (callee.kind !== k.PropertyAccessExpression || (callee as Ast.PropertyAccessExpression).name.text !== 'assign') return true;
    const mayBeFunction = (type: Sync.Type, depth: number): boolean => {
      const member = this.withoutNullish(type);
      if (depth > 4 || this.isLoose(member)) return true;
      if (member.flags & TypeFlags.Union) return (member as Sync.UnionOrIntersectionType).getTypes().some((each) => mayBeFunction(each, depth + 1));
      return this.facts.callSignaturesOf(member).length > 0 || member.getSymbol()?.name === 'Function';
    };
    const gives = (type: Sync.Type, depth: number): boolean => {
      const source = this.withoutNullish(type);
      if (depth > 4 || this.isLoose(source)) return true;
      if (source.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
        return (source as Sync.UnionOrIntersectionType).getTypes().some((each) => gives(each, depth + 1));
      }
      if (!(source.flags & TypeFlags.Object)) return false;
      const declarations = source.getSymbol()?.declarations ?? [];
      if (declarations.length && declarations.every((handle) => handle.path === this.host.generatedPath)) return false;
      if (this.checker.getIndexInfosOfType(source).some((info) => mayBeFunction(info.valueType, 0))) return true;
      return this.facts.typesOfSymbols(this.checker.getPropertiesOfType(source)).some((property) => mayBeFunction(property, 0));
    };
    return (call as Ast.CallExpression).arguments.slice(1).some((source) => source.kind === k.SpreadElement || gives(this.typeAt(source), 0));
  }

  /**
   * The names of the members this module writes (see `membersNamed`) that may hold a
   * function: a call of a member of that name elsewhere may run it (`memberImplementations`),
   * in a module that need not import this one. For questions about one part of the project
   * (see scope.ts).
   */
  functionMemberNames(): string[] {
    this.membersNamed('');
    const entries = [...this.members!.values()].flat();
    this.prefetchTypes(entries.flatMap((entry) => (entry.value ? [entry.value] : [])));
    const names = new Set<string>();
    const holds = (entry: Member) => {
      const found = this.memberFunctions(entry);
      return found.fns.length > 0 || found.params.length > 0 || !!found.unknown;
    };
    for (const [name, list] of this.members!) {
      if (name !== ANY_MEMBER && name !== PROTOTYPE) {
        if (list.some(holds)) names.add(name);
        continue;
      }
      // A member written under a name the compiler cannot tell, or a prototype set: a call runs it when its
      // receiver's type admits the object's (`memberImplementations`), so the call names a member of that type
      // (or of the prototype's). An object of a type that names none, or `any`: the name itself, which no text holds.
      for (const entry of list) {
        // An object that never leaves its binding: no call elsewhere receives it. `Object.assign(target, todo)`: what
        // it copies are the sources' own properties, none of which is a function when their types say so.
        if (entry.local?.() || (name === ANY_MEMBER && (!holds(entry) || !this.assignGivesFunction(entry)))) continue;
        // The object's type, the prototype's, and the object as the built-in returns it (`Object.assign({}, props)`:
        // `{} & typeof props`; `Object.setPrototypeOf` returns `any`, which says nothing).
        const types = [this.holderType(entry), ...(name === PROTOTYPE && entry.value ? [this.withoutNullish(this.typeAt(entry.value))] : [])];
        const returned = name === ANY_MEMBER && entry.member.kind === this.kind.CallExpression ? this.withoutNullish(this.typeAt(entry.member)) : undefined;
        const propertyNames = (type: Sync.Type | undefined) => (type && !this.isLoose(type) ? this.checker.getPropertiesOfType(type).map((property) => property.name) : []);
        const named = [...types, returned].flatMap(propertyNames);
        if (!named.length || types.some((type) => type && this.isLoose(type))) names.add(name);
        for (const each of named) names.add(each);
      }
    }
    return [...names];
  }

  /**
   * The contexts this module provides (`<Ctx value={...}>`, `<Ctx.Provider value={...}>`) whose
   * value may hold a function that takes schema data: a reader that calls it runs what this
   * module puts there (`contextFunctionsOf`), wherever the reader is. For questions about one
   * part of the project (see scope.ts).
   */
  providedFunctionContexts(): Ast.VariableDeclaration[] {
    const k = this.kind;
    const { ObjectFlags, TypeFlags } = this.host.backend.sync;
    const out: Ast.VariableDeclaration[] = [];
    // Whether a value of a type may be or hold a function called with schema data, a few levels down.
    const holds = (type: Sync.Type, depth: number): boolean => {
      const value = this.withoutNullish(type);
      if (this.isLoose(value)) return true;
      if (value.flags & TypeFlags.Union) return (value as Sync.UnionOrIntersectionType).getTypes().some((member) => holds(member, depth));
      if (this.facts.callSignaturesOf(value).length) return this.fixedDataParameters(value).length > 0;
      if (!(value.flags & TypeFlags.Object) || this.facts.carried(value).length) return false;
      if (depth > 3) return true;
      return this.checker.getPropertiesOfType(value).some((property) => {
        const held = this.facts.propertyType(value, property.name);
        return !!held && holds(held, depth + 1);
      });
    };
    for (const node of this.prepare().calls) {
      const named = this.providerNamed(node);
      const declaration = named && this.declarationOf(named);
      if (declaration?.kind !== k.VariableDeclaration || out.some((other) => same(other, declaration))) continue;
      const variable = declaration as Ast.VariableDeclaration;
      if (!this.isContextCreation(variable.initializer)) continue;
      const type = this.typeAt(variable.name);
      const reference = type.flags & TypeFlags.Object && (type as Sync.ObjectType).objectFlags & ObjectFlags.Reference;
      const [value] = reference ? this.facts.typeArguments(type) : [];
      if (!value || holds(value, 0)) out.push(variable);
    }
    return out;
  }

  /** A call of a callback parameter with schema data of fixed types: `onSelect(todo)`, `props.renderItem(item)`. */
  protected callbackSlot(node: CallLike): { param: ParamPath; fixed: readonly number[] } | undefined {
    const k = this.kind;
    if (node.kind !== k.CallExpression) return undefined;
    const callee = (node as Ast.CallExpression).expression;
    const inner = this.skipOuter(callee);
    if (inner.kind === k.PropertyAccessExpression) {
      // A method of schema data or of a list (`todo.comments(...)`, `props.todos.map(...)`) is no callback.
      const receiver = this.typeAt((inner as Ast.PropertyAccessExpression).expression);
      if (this.facts.direct(receiver).length || this.isListValue((inner as Ast.PropertyAccessExpression).expression)) return undefined;
    }
    const param = this.paramPathOf(callee);
    if (!param?.fn.body) return undefined;
    const fixed = this.fixedDataParameters(this.typeAt(callee));
    return fixed.length ? { param, fixed } : undefined;
  }

  /** What a call passes for a parameter of the function it calls: argument `index`, then `path` into it. */
  private passedAt(call: Ast.CallExpression, index: number, path: readonly string[]): Value {
    return this.passedIn(this.argumentsAt(call, index), path);
  }

  /** What the arguments `args` pass at `path` into them. */
  private passedIn(args: readonly Ast.Node[], path: readonly string[]): Value {
    const values = args.map((arg) => {
      let value = this.resolve(arg);
      for (const segment of path) {
        if (value.why && !value.targets.length) break;
        value = this.memberOf(value, segment, arg, undefined);
      }
      return value;
    });
    return values.length ? this.mergeLost(values) : EMPTY;
  }

  /**
   * What a call may pass as its parameter `index`: the argument there, the element of a
   * spread array written out (`cb(...[a, b])`, `const args = [a] as const; cb(...args)`),
   * and from a spread of anything else on, any element of it or any argument after it.
   */
  private argumentsAt(call: Ast.CallExpression | Ast.NewExpression, index: number): Ast.Node[] {
    return this.pickArgument(this.expandArguments(call.arguments ?? []), index);
  }

  /** Arguments as `argumentsAt` reads them: each one, the elements of a spread list written out, `{ spread }` for any other. */
  private expandArguments(args: readonly Ast.Node[]): (Ast.Node | { spread: Ast.Node })[] {
    const k = this.kind;
    const expanded: (Ast.Node | { spread: Ast.Node })[] = [];
    for (const arg of args) {
      if (arg.kind !== k.SpreadElement) {
        expanded.push(arg);
        continue;
      }
      let list = this.skipOuter((arg as Ast.SpreadElement).expression);
      if (list.kind === k.Identifier) {
        const declaration = this.declarationOf(list);
        const variable = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration) : undefined;
        if (variable && this.unchangedList(variable)) list = this.skipOuter(variable.initializer!);
      }
      const elements = list.kind === k.ArrayLiteralExpression ? (list as Ast.ArrayLiteralExpression).elements : undefined;
      if (elements && !elements.some((element) => element.kind === k.SpreadElement || element.kind === k.OmittedExpression)) expanded.push(...elements);
      else expanded.push({ spread: (arg as Ast.SpreadElement).expression });
    }
    return expanded;
  }

  /** What `expanded` arguments may pass as parameter `index` (see `argumentsAt`). */
  private pickArgument(expanded: readonly (Ast.Node | { spread: Ast.Node })[], index: number): Ast.Node[] {
    if (index < 0) return [];
    const unknown = expanded.findIndex((arg) => 'spread' in arg);
    if (unknown < 0 || index < unknown) {
      const arg = expanded[index];
      return arg && !('spread' in arg) ? [arg] : [];
    }
    return expanded.slice(unknown).map((arg) => ('spread' in arg ? arg.spread : arg));
  }

  /**
   * `onSelect(todo)`, where `onSelect` is a parameter: the fragments of every function
   * the project binds to it (`<Row onSelect={(t) => ...} />`, found through `bindersOf`)
   * are spread on what is passed, merged into it when the document is linked. What the
   * declared parameter types name structurally is selected here too.
   */
  private spreadBinders(call: Ast.CallExpression, param: ParamPath, fixed: readonly number[]): void {
    const binders = this.host.bindersOf(param.fn, param.index, param.path);
    if (binders.overflow) {
      this.report('error', codes.callbackUnbound, call.expression,
        `"${this.text(call.expression)}" is passed on through more than ${MAX_CALLBACK_HOPS} components or functions before it gets here, which the ` +
        'compiler does not follow, so what the functions passed for it read cannot be added to the query. Pass the callback on fewer times.', { recipe: 'pass-fewer-times' });
    } else if (binders.unknown && this.mayBeProjectFunction(call.expression)) {
      this.reportUnresolved(call, binders.unknown);
      return;
    }
    this.spreadEach(call, binders.fns, fixed);
    const signature = this.checker.getResolvedSignature(call);
    for (const index of fixed) {
      for (const arg of this.argumentsAt(call, index)) this.sink(arg, this.facts.parameterType(signature, index), undefined);
    }
  }

  /**
   * What calling a callback parameter returns (`const picked = props.pick(todos)`): what
   * each function bound to it returns of its parameters, replayed on what this call
   * passes. Data a bound function gets from elsewhere cannot be added to, so it is an
   * error. With no function bound in the project, the result can only be checked by the
   * development guard: it reads from what this call passes, as a library function's would.
   */
  protected callbackResult(call: Ast.CallExpression, param: ParamPath): Value {
    const typenames = this.carriedAt(call);
    if (!typenames.length && !this.typeHolds(this.typeAt(call))) return EMPTY;
    const values: Value[] = [];
    for (const fn of this.host.bindersOf(param.fn, param.index, param.path).fns) {
      for (const returned of this.host.summaryFor(fn)) {
        if (returned.kind === 'opaque' || returned.kind === 'query') {
          if (returned.kind === 'opaque' && returned.why === REPORTED) return { targets: EMPTY.targets, why: REPORTED };
          const at = this.host.position(fn);
          // (A reason that says the same again is left out.)
          const why = returned.kind === 'opaque' && !returned.why.includes('does not get through its parameters') ? ` (${returned.why})` : '';
          this.report('error', codes.callbackReturn, call,
            `"${this.text(call.expression)}" returns what the function passed for it returns, and the one at ${at} returns data it does not ` +
            `get through its parameters${why}, so the fields read from the result here cannot ` +
            `be added to its query. Return data from what "${this.text(call.expression)}" is called with, or read the fields in that function.`,
            { recipe: 'return-from-parameters' });
          return { targets: EMPTY.targets, why: REPORTED };
        }
        values.push(this.fromReturned(returned, call, fn, []));
      }
    }
    if (values.length) return this.mergeLost(values);
    const passed = this.returnSources(call.arguments);
    if (typeof passed === 'string') return { targets: EMPTY.targets, why: passed };
    const targets = this.compatible(this.union(passed).targets, typenames);
    return targets.length ? { targets } : EMPTY;
  }

  /**
   * A callback parameter handed on (`todos.forEach(visit)`, `items.map(renderItem)`,
   * `<List items={todos} renderItem={renderItem} />` with a generic `List`): the callee
   * can only call it with what it is given here, so the fragments of the functions bound
   * to it are spread on that. A project function that calls it with data of fixed types
   * finds the functions bound to it itself, through this call (see `callbacksPassed`).
   */
  private passCallbacks(node: CallLike, inputs: readonly Input[], receiver: Ast.Node | undefined): void {
    const k = this.kind;
    let target: FnNode | undefined | null = null;
    for (const input of inputs) {
      if (input.spread) continue;
      const expression = this.skipOuter(input.expression);
      if (expression.kind !== k.Identifier && expression.kind !== k.PropertyAccessExpression && expression.kind !== k.CallExpression) continue;
      const param = this.paramPathOf(expression);
      if (!param?.fn.body) continue;
      const fixed = this.fixedDataParameters(this.typeAt(input.expression));
      if (!fixed.length) continue;
      if (target === null) target = this.calleeFunction(node);
      const declared = this.expectedAt({ node, fn: target, entry: undefined }, input.index, input.name, input.expression);
      if (target && declared && this.fixedDataParameters(declared).length) {
        this.feedCallbacks(target);
        continue;
      }
      // `useCallback(onSelect, [onSelect])` is the callback itself (see `paramPathOf`).
      if (this.isCallLike(node) && this.hookName(this.skipOuter(node.expression)) === 'useCallback') continue;
      if (!declared || this.isLoose(this.withoutNullish(this.constraintOf(declared)))) continue;
      const binders = this.host.bindersOf(param.fn, param.index, param.path).fns;
      if (!binders.length) continue;
      const callee = this.calleeText(node);
      const label = this.text(input.expression);
      const others = inputs.filter((other) => other !== input && !other.spread && !this.isFunctionLiteral(this.skipOuter(other.expression)));
      const sources = [receiver, ...others.map((other) => other.expression)].filter((other): other is Ast.Node => !!other && this.carriedAt(other).length > 0);
      if (!sources.length) {
        this.report('error', codes.callbackData, input.expression,
          `"${callee}" may call "${label}" with data from anywhere: nothing passed to it alongside carries the data, and its code is out of sight ` +
          `or does not say which data it passes. Call "${label}" here with the data, or pass it to a function of this project that does.`, { recipe: 'call-where-data' });
        continue;
      }
      const value = this.union(sources);
      if (!value.targets.length) {
        this.untraceable(input.expression, value.why);
        continue;
      }
      for (const fn of binders) {
        const entry = this.host.entryFor(fn);
        for (const slot of entry?.slots ?? []) this.addSpread(value.targets, slot, entry!, input.expression, undefined, true);
      }
    }
  }

  /**
   * Functions handed to a project function that calls them with schema data of fixed
   * types (`onSelect={(todo) => ...}`): that function's side spreads what they read
   * where it calls them (see `spreadBinders`), finding them through `callbacksPassed`.
   * What it cannot find there is an error here, or its reads would not be fetched.
   */
  private bindCallbacks(node: CallLike, inputs: readonly Input[]): void {
    const { TypeFlags } = this.host.backend.sync;
    const k = this.kind;
    let target: FnNode | undefined | null = null;
    // Function literals handed to calls are not among the inputs (see `spreadsFor`).
    const literals: Input[] = this.isCallLike(node)
      ? (node.arguments ?? []).flatMap((arg, index) => (this.isFunctionLiteral(this.skipOuter(arg)) ? [{ index, name: undefined, expression: arg, spread: false }] : []))
      : [];
    const callable = (expression: Ast.Node) => {
      const type = this.typeAt(expression);
      return !!(type.flags & (TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection)) && !this.carriedAt(expression).length &&
        this.facts.callSignaturesOf(type).length > 0;
    };
    // Objects that may hold functions: their properties are checked whole. An argument, or
    // a JSX attribute (`<Row formatter={formatter} />`).
    const holding = (expression: Ast.Node) => {
      if (this.isFunctionLiteral(this.skipOuter(expression))) return false;
      const type = this.withoutNullish(this.typeAt(expression));
      // An `any` may hold any function where the callee expects one.
      if (type.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;
      // (`Object.assign({ n: 1 }, { render })` is an intersection of the objects it merges.)
      return !!(type.flags & (TypeFlags.Object | TypeFlags.Intersection)) && !this.carriedAt(expression).length && !this.facts.callSignaturesOf(type).length;
    };
    const holders: { expression: Ast.Node; index: number; name: string | undefined }[] = this.isCallLike(node)
      ? (node.arguments ?? []).flatMap((arg, index) => (arg.kind !== k.SpreadElement && holding(arg) ? [{ expression: arg, index, name: undefined }] : []))
      : inputs.flatMap((input) => (!input.spread && input.name !== undefined && holding(input.expression) ? [{ expression: input.expression, index: input.index, name: input.name }] : []));
    if (holders.length) {
      target = this.calleeFunction(node);
      if (target) this.bindHeldCallbacks(node, target, holders);
    }
    // Lists handed to a function of this project: callbacks in their items.
    const lists = inputs.filter((input) => !input.spread && !this.primitiveOnly(input.expression) && !this.isFunctionLiteral(this.skipOuter(input.expression)));
    if (lists.length) {
      if (target === null) target = this.calleeFunction(node);
      if (target) for (const input of lists) if (this.facts.isList(this.withoutNullish(this.typeAt(input.expression)))) this.bindListedCallbacks(node, target, input);
    }
    for (const input of [...inputs, ...literals]) {
      const expression = this.skipOuter(input.expression);
      // A spread in an argument is part of the object `bindHeldCallbacks` checks.
      if (input.spread && this.isCallLike(node)) continue;
      // A property a later one overrides is never called.
      if (input.name !== undefined && this.isCallLike(node) && this.overridden(input.expression)) continue;
      if (input.spread) {
        if (expression.kind === k.ObjectLiteralExpression) continue; // its properties are followed one by one
        const param = this.paramPathOf(expression);
        if (target === null) target = this.calleeFunction(node);
        if (!target) return;
        if (param) {
          this.feedCallbacks(target);
          continue;
        }
        // A spread the compiler cannot follow must not hand over a callback of fixed data.
        const given = this.withoutNullish(this.typeAt(input.expression));
        if (!(given.flags & TypeFlags.Object)) continue;
        // Properties written after the spread override what it passes.
        const later = new Set(inputs.slice(inputs.indexOf(input) + 1).filter((other) => other.index === input.index).map((other) => other.name));
        for (const property of this.checker.getPropertiesOfType(given)) {
          if (later.has(property.name)) continue;
          const declared = this.expectedAt({ node, fn: target, entry: undefined }, input.index, property.name, input.expression);
          if (!declared || !this.fixedDataParameters(declared).length) continue;
          this.report('error', codes.callbackUnbound, input.expression,
            `Cannot see which function "${this.text(input.expression)}" passes as "${property.name}": "${this.calleeText(node)}" calls it with ` +
            `schema data, and what that function reads has to be added to the query. Pass "${property.name}" explicitly after the spread.`, { recipe: 'pass-callback-explicitly' });
        }
        continue;
      }
      if (this.isFunctionLiteral(expression) ? false : !callable(input.expression)) continue;
      if (target === null) target = this.calleeFunction(node);
      if (!target) return;
      const declared = this.expectedAt({ node, fn: target, entry: undefined }, input.index, input.name, input.expression);
      if (!declared || !this.fixedDataParameters(declared).length) continue;
      const passed = this.callbacksIn(input.expression);
      if (passed.fns.length || passed.params.length) this.feedCallbacks(target);
      const callee = this.calleeText(node);
      const label = input.name === undefined ? `argument ${input.index + 1}` : `"${input.name}"`;
      // Each part it cannot see into, at that part (`flag ? made() : madeOther()`: both): an error on one branch says
      // nothing of the other.
      for (const unknown of passed.unknowns ?? (passed.unknown ? [passed.unknown] : [])) {
        const local = unknown.getSourceFile().fileName === this.file;
        const what = local ? `"${this.codeLine(unknown)}"` : `"${this.foreignText(unknown)}" (${this.host.position(unknown)})`;
        this.report('error', codes.callbackUnbound, local ? unknown : input.expression,
          `Cannot see which function ${what} is: "${callee}" calls what is passed as ${label} with schema data, and what ` +
          'that function reads has to be added to the query. Pass a function written here or declared in this project, or a prop of this component.', { recipe: 'pass-function-written' });
      }
      if (!passed.fns.length) continue;
      const found = this.host.bindersOf(target, input.index, input.name === undefined ? [] : [input.name]);
      for (const fn of passed.fns) {
        if (found.fns.some((other) => same(other, fn) && other.getSourceFile().fileName === fn.getSourceFile().fileName)) continue;
        this.report('error', codes.callbackUnbound, input.expression,
          found.overflow
            ? `"${callee}" passes what it gets as ${label} on through more than ${MAX_CALLBACK_HOPS} components or functions, which the compiler ` +
              'does not follow, so what this function reads cannot be added to the query. Pass the callback on fewer times.'
            : `"${callee}" calls what is passed as ${label} with schema data, but the compiler cannot connect this call of "${callee}" to its code ` +
              `(it is called through a variable or a wrapper written in this project), so what this function reads would not be fetched. ` +
              `Call or render "${callee}" by its name.`, { recipe: found.overflow ? 'pass-fewer-times' : 'render-component-name' });
        break;
      }
    }
  }

  /**
   * Objects handed to a project function that calls functions held in them with schema
   * data (`pick({ onSelect })`, `pick(handlers)`): each such property is found as
   * `callbacksPassed` finds it (see `propertyValues`), and what the compiler cannot see
   * into is an error, or what the function there reads would not be fetched.
   */
  private bindHeldCallbacks(call: CallLike, target: FnNode, holders: readonly { expression: Ast.Node; index: number; name: string | undefined }[]): void {
    const { TypeFlags } = this.host.backend.sync;
    const callee = this.calleeText(call);
    const check = (arg: Ast.Node, type: Sync.Type | undefined, depth: number): void => {
      // (A list's items are `bindListedCallbacks`'s; its methods are no callbacks it holds: `todos={[]}`.)
      if (!type || !(type.flags & TypeFlags.Object) || this.facts.callSignaturesOf(type).length || this.carriedAt(arg).length || this.facts.isList(type)) return;
      const properties = this.checker.getPropertiesOfType(type);
      this.facts.prefetchCallbacks(type, properties);
      for (const property of properties) {
        const declared = this.facts.propertyType(type, property.name);
        const held = declared && this.withoutNullish(declared);
        if (!held) continue;
        if (!this.fixedDataParameters(held).length) {
          // An object of functions held in it (`menu({ todo, actions: removal })`, `deep({ more: { actions } })`): checked the same way.
          if (depth < 4 && held.flags & TypeFlags.Object && !this.facts.callSignaturesOf(held).length && !this.facts.isList(held) && !this.facts.carried(held).length) {
            for (const value of this.propertyValues(arg, property.name).values) check(value, held, depth + 1);
          }
          continue;
        }
        const found = this.propertyValues(arg, property.name);
        if (found.values.length || found.params.length) this.feedCallbacks(target);
        const unknown = found.unknown ?? found.values.map((value) => this.callbacksIn(value).unknown).find((node) => !!node);
        if (!unknown) continue;
        // (What this very call writes into it, `setDone(box)`: followed, or refused, where the object is read.)
        if (this.isCallLike(call) && this.writesThrough(call, (call.arguments ?? []).findIndex((other) => same(other, arg)))) continue;
        this.report('error', codes.callbackUnbound, unknown,
          `Cannot see which function "${this.text(unknown)}" puts in "${property.name}": "${callee}" calls it with schema data, and what ` +
          `that function reads has to be added to the query. Pass "${property.name}" in an object literal written here, as a function ` +
          'written here or declared in this project, or a prop of this component.', { recipe: 'pass-function-written' });
      }
    };
    for (const { expression: arg, index, name } of holders) {
      const declared = this.expectedAt({ node: call, fn: target, entry: undefined }, index, name, arg);
      check(arg, declared && this.withoutNullish(this.constraintOf(declared)), 0);
    }
  }

  /**
   * A list handed to a project function that calls functions held in its items with
   * schema data (`columns={[{ cell: (row) => row.total }]}`): each is found as
   * `callbacksPassed` finds it (see `elementValues`), and a list or item the compiler
   * cannot see into is an error, or what the functions there read would not be fetched.
   */
  private bindListedCallbacks(node: CallLike, target: FnNode, input: Input): void {
    const declared = this.expectedAt({ node, fn: target, entry: undefined }, input.index, input.name, input.expression);
    if (!declared) return;
    let paths = this.heldCallbackPaths(declared, 0);
    if (!paths.length) {
      // A generic function (`table<Row>(rows: Row[], columns: Column<Row>[])`): the type at this call, `Column<Todo>[]`.
      const signature = this.signatureOf(node);
      if (this.checker.isUnknownSignature(signature) || !signature.typeParameters?.length && !this.facts.declaredSignature(target).typeParameters?.length) return;
      const parameter = this.facts.parameterType(signature, input.index);
      const instantiated = input.name === undefined ? parameter : this.facts.propertyType(this.withoutNullish(parameter), input.name);
      if (!instantiated) return;
      paths = this.heldCallbackPaths(instantiated, 0);
      if (!paths.length) return;
    }
    this.feedCallbacks(target);
    for (const path of paths) {
      let values: Ast.Node[] = [input.expression];
      let unknown: Ast.Node | undefined;
      for (const segment of path) {
        const next: Ast.Node[] = [];
        for (const value of values) {
          const found = this.propertyValues(value, segment);
          next.push(...found.values);
          unknown ??= found.unknown;
        }
        values = next;
      }
      unknown ??= values.map((value) => this.callbacksIn(value).unknown).find((found) => !!found);
      if (!unknown) {
        this.spreadForeignCallbacks(node, input, values.flatMap((value) => this.callbacksIn(value).fns));
        continue;
      }
      const name = path.filter((segment) => segment !== ELEMENT).join('.');
      const list = this.text(unknown);
      // Its type is all that is known: the function may call what the items hold, or only add to the list.
      const may = `Cannot see which functions "${list}" holds: "${this.calleeText(node)}" may call the "${name}" of its items with schema data, ` +
        'and what those functions read has to be added to the query';
      // A const list that some module adds to (it may be the function it is handed to): where.
      const held = this.skipOuter(unknown);
      const declaration = held.kind === this.kind.Identifier ? this.declarationOf(held) : undefined;
      const writer = declaration?.kind === this.kind.VariableDeclaration ? this.host.listWriter(declaration as Ast.VariableDeclaration) : undefined;
      if (writer) {
        this.report('error', codes.callbackUnbound, unknown,
          `${may}, but ${this.changedAt(list, writer, true)}. Write every item where "${list}" is declared and have no module add to it or change ` +
          `its items (\`[...${list}, more]\` makes another list instead).`, { recipe: 'write-holder-out' });
        return;
      }
      this.report('error', codes.callbackUnbound, unknown,
        `${may}. Pass a list written here (or a const holding one that nothing adds to), with functions written in it or declared in this project.`,
        { recipe: 'const-written-list' });
      return;
    }
  }

  /**
   * Functions of another module held in a list handed to a project function
   * (`table(todos, todoColumns)` with `todoColumns` a registry of another module that no
   * module writes to): what each reads is spread on the data handed alongside, as for a
   * callback passed whole (see `passCallbacks`). A function written in this module reads
   * its parameter where it is written.
   */
  private spreadForeignCallbacks(node: CallLike, input: Input, fns: readonly FnNode[]): void {
    const foreign = fns.filter((fn) => fn.getSourceFile().fileName !== this.file);
    if (!foreign.length) return;
    const { inputs, receiver } = this.callInputs(node);
    const others = inputs.filter((other) => other !== input && !other.spread && !this.isFunctionLiteral(this.skipOuter(other.expression)));
    const sources = [receiver, ...others.map((other) => other.expression)].filter((other): other is Ast.Node => !!other && this.carriedAt(other).length > 0);
    if (!sources.length) {
      this.report('error', codes.callbackData, input.expression,
        `"${this.calleeText(node)}" may call the functions of "${this.text(input.expression)}" with data from anywhere: nothing passed to it ` +
        'alongside carries the data. Call those functions here with the data, or pass the data with them.', { recipe: 'call-where-data' });
      return;
    }
    const value = this.union(sources);
    if (!value.targets.length) {
      this.untraceable(input.expression, value.why);
      return;
    }
    for (const fn of foreign) {
      const entry = this.host.entryFor(fn);
      for (const slot of entry?.slots ?? []) this.addSpread(value.targets, slot, entry!, input.expression, undefined, true);
    }
  }

  /** The paths in a type, through lists and objects, to functions that take schema data of fixed types. */
  private heldCallbackPaths(type: Sync.Type, depth: number): string[][] {
    // The props type of every element of a component is asked about, often the same one.
    const key = `${type.id}:${depth}`;
    let paths = this.heldPaths.get(key);
    if (!paths) this.heldPaths.set(key, (paths = this.heldCallbackPathsUncached(type, depth)));
    return paths;
  }

  /** `heldCallbackPaths`, by type id and depth. */
  private heldPaths = new Map<string, string[][]>();

  private heldCallbackPathsUncached(type: Sync.Type, depth: number): string[][] {
    const { TypeFlags, IndexKind } = this.host.backend.sync;
    const base = this.withoutNullish(this.constraintOf(type));
    if (depth > 3 || !(base.flags & TypeFlags.Object)) return [];
    if (this.facts.isList(base)) {
      const item = this.checker.getIndexTypeOfType(base, IndexKind.Number);
      return item ? this.heldCallbackPaths(item, depth + 1).map((path) => [ELEMENT, ...path]) : [];
    }
    if (depth === 0) return [];
    if (this.facts.callSignaturesOf(base).length) return this.fixedDataParameters(base).length ? [[]] : [];
    const properties = this.checker.getPropertiesOfType(base);
    if (properties.length > 64) return [];
    return properties.flatMap((property) => {
      const held = this.facts.propertyType(base, property.name);
      return held ? this.heldCallbackPaths(held, depth + 1).map((path) => [property.name, ...path]) : [];
    });
  }

  /** A property of an object literal that a later property or spread of the same literal replaces. */
  private overridden(value: Ast.Node): boolean {
    const k = this.kind;
    const property = value.parent;
    const literal = property?.parent;
    if (!property || !literal || literal.kind !== k.ObjectLiteralExpression) return false;
    if (property.kind !== k.PropertyAssignment && property.kind !== k.ShorthandPropertyAssignment) return false;
    const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
    if (name === undefined) return false;
    const found = this.propertyValues(literal, name);
    return !found.values.some((other) => same(other, value));
  }

  /**
   * Which functions a callee may run: the one decision every call, callback, JSX tag and
   * summary of what a function runs goes through. A function is "the one that runs" only
   * when the value it is taken from is followed to where it is made; otherwise the
   * candidates are every function of the project the value's type admits
   * (`memberImplementations`), or `unknown` names where following stopped.
   */
  protected functionsRun(callee: Ast.Node): Passed & { unknown?: Ast.Node } {
    return this.functionsCalled(callee);
  }

  /** For `callbacksIn`: a part the compiler cannot see into, the first as `unknown` and each one in `unknowns`. */
  private unseenPart(out: Passed & { unknown?: Ast.Node }, node: Ast.Node): void {
    out.unknown ??= node;
    if (!(out.unknowns ??= []).includes(node)) out.unknowns.push(node);
  }

  /**
   * The functions an expression handed over as a callback may be, the parameters of the
   * function around it that it passes on, the first part the compiler cannot tell (`unknown`), and each such part
   * (`unknowns`: `flag ? made() : madeOther()` has two).
   */
  protected callbacksIn(expression: Ast.Node, out: Passed & { unknown?: Ast.Node } = { fns: [], params: [] }, depth = 0): Passed & { unknown?: Ast.Node } {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (this.isFunctionLiteral(node) || (this.isFnNode(node) && node.body)) {
      out.fns.push(node);
      return out;
    }
    if (depth < 8 && node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      this.callbacksIn(conditional.whenTrue, out, depth + 1);
      return this.callbacksIn(conditional.whenFalse, out, depth + 1);
    }
    if (depth < 8 && node.kind === k.BinaryExpression) {
      const binary = node as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      if (operator === k.QuestionQuestionToken || operator === k.BarBarToken || operator === k.AmpersandAmpersandToken) {
        if (operator !== k.AmpersandAmpersandToken) this.callbacksIn(binary.left, out, depth + 1);
        return this.callbacksIn(binary.right, out, depth + 1);
      }
    }
    const param = this.paramPathOf(node);
    if (param) {
      out.params.push(param);
      return out;
    }
    // `handlers.onSelect`, `handlers['onSelect']`: what the object written out here holds there.
    // `cellByKey[key]`, `columns[i]`, `columns.find(...)`: each one it may pick.
    const member = depth < 8 ? this.calleeMember(node) : undefined;
    // `fns[0]`: an item of a list, any of them.
    const index = member?.name !== undefined && /^\d+$/.test(member.name) && member.receiver && this.facts.isList(this.withoutNullish(this.typeAt(member.receiver)));
    const found = member?.name !== undefined ? this.propertyValues(member.receiver, index ? ELEMENT : member.name, depth + 1) : depth < 8 ? this.pickedValues(node, depth + 1) : undefined;
    if (found) {
      // (What a Map or a ref keeps that is lost says why: see `lostKept`.)
      if (found.values.length || found.params.length || (found.unknown && this.keptLost.has(keyOf(found.unknown)))) {
        for (const value of found.values) this.callbacksIn(value, out, depth + 1);
        out.params.push(...found.params);
        if (found.unknown) this.unseenPart(out, found.unknown);
        return out;
      }
    }
    // A member of a class, interface or object type whose receiver is not followed to where it is
    // made (a factory's result, a field, a `let`, a hook's value): not the one declaration the checker
    // names, but every implementation of the project the receiver's type admits.
    if (member?.name !== undefined) {
      const implemented = this.memberImplementations(node);
      if (implemented) {
        out.fns.push(...implemented.fns);
        out.params.push(...implemented.params);
        if (implemented.unknown) this.unseenPart(out, implemented.unknown);
        return out;
      }
    }
    if (depth < 8 && node.kind === k.Identifier) {
      // `const [render] = useState(() => renderText)`, `const { [kind]: Widget } = widgets`: what it may hold.
      const declaration = this.declarationOf(node);
      const bound = declaration && declaration.getSourceFile().fileName === this.file ? this.boundValues(declaration, depth) : undefined;
      if (bound) {
        for (const value of bound.values) this.callbacksIn(value, out, depth + 1);
        out.params.push(...bound.params);
        if (bound.unknown) this.unseenPart(out, bound.unknown);
        return out;
      }
    }
    if (depth < 8 && node.kind === k.Identifier) {
      // `let W = TextWidget; if (done) W = DoneWidget`: what it is declared with, and every value assigned to it.
      const variable = this.declarationOf(node);
      if (variable?.kind === k.VariableDeclaration && !this.isConstName((variable as Ast.VariableDeclaration).name) &&
          (variable as Ast.VariableDeclaration).name.kind === k.Identifier && this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(node))).length) {
        const assigned = this.reassigned(variable);
        if (assigned === 'unknown' || assigned === undefined) {
          this.unseenPart(out, node);
          return out;
        }
        const initializer = (variable as Ast.VariableDeclaration).initializer;
        for (const value of initializer ? [initializer, ...assigned] : assigned) this.callbacksIn(value, out, depth + 1);
        return out;
      }
    }
    if (depth < 8 && node.kind === k.Identifier) {
      // `const onSelect = compact ? selectId : selectAll`: whichever it holds. (`const fa = A`: what `A` is, a `memo()` or
      // `forwardRef()` of a function as well as the function. `const none: typeof A | null = null`: no function.)
      const declaration = this.declarationOf(node);
      const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      if (initializer && this.isConstName((declaration as Ast.VariableDeclaration).name)) {
        const inner = this.skipOuter(initializer);
        if (inner.kind === k.ConditionalExpression || inner.kind === k.BinaryExpression || inner.kind === k.ElementAccessExpression ||
            inner.kind === k.PropertyAccessExpression || inner.kind === k.CallExpression || inner.kind === k.Identifier ||
            inner.kind === k.NullKeyword) {
          return this.callbacksIn(inner, out, depth + 1);
        }
      }
    }
    // What a call returns: 8 calls deep, and on through calls of functions not already being followed (`hop1()` returning
    // `hop2()` ... returning a function: as many as the source writes, each once), each with the steps of its own. A call
    // of one already followed (`deep(n - 1)` in `deep`) stops at 8.
    // `lazy(() => import('./Details'))`, `dynamic(...)`: the component its loader loads, as a static import gives it.
    const lazy = node.kind === k.CallExpression ? this.lazyComponent(node as Ast.CallExpression) : undefined;
    if (lazy && lazy !== 'unread') {
      out.fns.push(lazy.fn);
      return out;
    }
    const hop = node.kind !== k.CallExpression || this.transparentlyWrapped(node as Ast.CallExpression) ? undefined
      : depth < CALLS_DEEP ? depth : this.newOnChain(node as Ast.CallExpression) ? 0 : undefined;
    if (hop !== undefined) {
      const returned = this.returnedFunctions(node as Ast.CallExpression, hop);
      if (returned) {
        out.fns.push(...returned.fns);
        out.params.push(...returned.params);
        if (returned.unknown) this.unseenPart(out, returned.unknown);
        return out;
      }
    }
    const fn = this.functionFromExpression(node);
    if (fn) {
      out.fns.push(fn);
      return out;
    }
    // `null`, `undefined`, a flag: no function. (`const cell = pick(kind)`: the call it comes from.)
    if (this.facts.callSignaturesOf(this.typeAt(node)).length) this.unseenPart(out, this.madeBy(node) ?? node);
    return out;
  }

  /**
   * The component a library call made from a loader renders (`lazy(() => import('./Details'))`, `memo` of one,
   * `dynamic(...)` of `next/dynamic`): the export of the module the loader loads (`loadedBy`), the loader written in
   * the call or held in a `const` (of this module or one it imports). The code comes later; the data does not: what
   * the component reads is selected where it is rendered, as for a static import. `unread` for a loader the compiler
   * cannot read (a specifier not written out, a loader handed in, a module outside the project); undefined for a call
   * handed no loader.
   */
  lazyComponent(call: Ast.CallExpression): { fn: FnNode; loaded: Loaded } | 'unread' | undefined {
    // Asked of every call a value may come from, several times each: the syntax first, the checker only for a loader.
    if (this.lazyComponents.has(call)) return this.lazyComponents.get(call);
    const found = this.readLazyComponent(call);
    this.lazyComponents.set(call, found);
    return found;
  }

  private readonly lazyComponents = new Map<Ast.CallExpression, { fn: FnNode; loaded: Loaded } | 'unread' | undefined>();

  private readLazyComponent(call: Ast.CallExpression): { fn: FnNode; loaded: Loaded } | 'unread' | undefined {
    const k = this.kind;
    const first = loaderArgument(k, call);
    if (!first) return undefined;
    // A function written in the call that loads no module (`useMemo(() => ...)`, `map((todo) => ...)`): no loader.
    if (this.isFunctionLiteral(this.skipOuter(first)) && !loadsModule(k, this.skipOuter(first))) return undefined;
    const loader = this.constLoader(first);
    if (!loader) return undefined;
    const loaded = loadedBy(k, loader);
    // A loader handed in (a prop, a parameter) is told by its type where the error needs it: see `unreadLoader`.
    // (Options whose `loader` a spread after it may replace, `dynamic({ loader: a, ...options })`, read as none: see `loaderArgument`.)
    if (!loaded) return (this.isFunctionLiteral(loader) || loader.kind === k.ObjectLiteralExpression) && loadsModule(k, loader) && this.isExternalCall(call) ? 'unread' : undefined;
    if (!this.isExternalCall(call)) return undefined;
    const target = this.symbolAt(loaded.specifier)?.declarations[0]?.resolve()?.getSourceFile().fileName;
    if (!target || isExternalPath(target)) return 'unread';
    for (const declaration of this.host.exportsNamed(target, loaded.name)) {
      const fn = this.functionFromDeclaration(declaration);
      if (fn) return { fn, loaded };
    }
    return 'unread';
  }

  /** The loader a `lazy()` / `dynamic()` argument is: itself, or what the `const` it names holds (of this module or one it imports). */
  private constLoader(node: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    let loader = this.skipOuter(node);
    for (let depth = 0; depth < 8 && loader.kind === k.Identifier; depth++) {
      const declaration = this.declarationOf(loader);
      const initializer = declaration?.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
        ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      if (!initializer) break;
      loader = this.skipOuter(initializer);
    }
    return loader;
  }

  /** Whether a library call is made from a loader the compiler cannot read (`lazyComponent`'s `unread`, or a loader handed in by its type). */
  private unreadLoader(call: Ast.CallExpression): boolean {
    const lazy = this.lazyComponent(call);
    if (lazy) return lazy === 'unread';
    const first = loaderArgument(this.kind, call);
    const loader = first && this.constLoader(first);
    return !!loader && !this.isFunctionLiteral(loader) && this.isExternalCall(call) && this.isLoader(loader);
  }

  /**
   * The `lazy()` / `dynamic()` call a JSX tag renders the function of `entry` through (`const Details = lazy(() => import('./Details'))`,
   * `memo(lazy(...))`), as written, for `tactiql why`; undefined when it renders it some other way.
   */
  private lazyThrough(tag: Ast.Node, entry: Entry): string | undefined {
    const k = this.kind;
    const visit = (expression: Ast.Node, depth: number): Ast.CallExpression | undefined => {
      if (depth > 6) return undefined;
      const node = this.skipOuter(expression);
      if (node.kind === k.Identifier) {
        const declaration = this.declarationOf(node);
        const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
        return initializer ? visit(initializer, depth + 1) : undefined;
      }
      if (node.kind !== k.CallExpression || !this.isExternalCall(node as Ast.CallExpression)) return undefined;
      const lazy = this.lazyComponent(node as Ast.CallExpression);
      if (lazy && lazy !== 'unread') {
        const loaded = this.host.entryFor(lazy.fn);
        return loaded?.file === entry.file && loaded.name === entry.name ? node as Ast.CallExpression : undefined;
      }
      for (const argument of (node as Ast.CallExpression).arguments) {
        const found = visit(argument, depth + 1);
        if (found) return found;
      }
      return undefined;
    };
    const call = visit(tag, 0);
    return call && (call.getSourceFile().fileName === this.file ? this.text(call) : this.foreignText(call)).replace(/\s+/g, ' ');
  }

  /** Why the loader of a `lazy()` / `dynamic()` call is not read (see `lazyComponent`), for its error. */
  private unreadLoaderWhy(call: Ast.CallExpression): string {
    const k = this.kind;
    let loader = loaderArgument(k, call);
    for (let depth = 0; loader && depth < 8 && loader.kind === k.Identifier; depth++) {
      const declaration = this.declarationOf(loader);
      const initializer = declaration?.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
        ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      if (!initializer) return `"${this.text(loader)}" is handed in, not written where the component is made`;
      loader = this.skipOuter(initializer);
    }
    // `dynamic({ loader: a, ...options })`: what is spread after it may replace it.
    const options = loader && this.skipOuter(loader);
    const replacing = options?.kind === k.ObjectLiteralExpression ? replacedBy(k, options as Ast.ObjectLiteralExpression, 'loader') : undefined;
    if (replacing) return `"${this.text(replacing)}" is written after its \`loader\` and may replace it`;
    if (!loader || !this.isFunctionLiteral(loader)) return `"${loader ? this.text(loader) : 'its loader'}" is not a function written out`;
    // `.then((m) => ({ default: m.Details, ...m.override }))`: what is spread after `default` may replace it.
    let overridden: Ast.Node | undefined;
    const objects = (node: Ast.Node): void => {
      if (overridden) return;
      if (node.kind === k.ObjectLiteralExpression) overridden = replacedBy(k, node as Ast.ObjectLiteralExpression, 'default');
      node.forEachChild(objects);
    };
    objects(loader);
    if (overridden) return `"${this.text(overridden)}" is written after \`default\` and may replace the component`;
    let load: Ast.CallExpression | undefined;
    const visit = (node: Ast.Node): void => {
      if (load) return;
      if (node.kind === k.CallExpression && (node as Ast.CallExpression).expression.kind === k.ImportKeyword) load = node as Ast.CallExpression;
      else node.forEachChild(visit);
    };
    visit(loader);
    const specifier = load?.arguments[0] && this.skipOuter(load.arguments[0]);
    if (!specifier) return `"${this.text(loader)}" loads no module with \`import()\``;
    if (specifier.kind !== k.StringLiteral && specifier.kind !== k.NoSubstitutionTemplateLiteral) return `the path it loads, "${this.text(specifier)}", is not written out`;
    const target = this.symbolAt(specifier)?.declarations[0]?.resolve()?.getSourceFile().fileName;
    if (!target || isExternalPath(target)) return `it loads "${(specifier as Ast.StringLiteral).text}", which is not a module of the project`;
    return `"${this.text(loader)}" takes the component some other way`;
  }

  /** Whether a library call's argument is a loader: a function that loads a module (`import()`), or a value of a type taking nothing and returning a promise. */
  private isLoader(node: Ast.Node): boolean {
    const k = this.kind;
    const value = this.skipOuter(node);
    if (this.isFunctionLiteral(value) && loadsModule(k, value)) return true;
    return this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(value))).some((signature) => signature.parameters.length === 0 &&
      !!this.facts.propertySymbol(this.withoutNullish(this.checker.getReturnTypeOfSignature(signature)), 'then'));
  }

  /** The functions of the project being followed into for what they return (see `returnedFunctions`), outermost first. */
  private returnChain: FnNode[] = [];
  /** What each call returns (see `returnedFunctions`), or `FOLLOWING` while it is being found. */
  private returnedByCall = new Map<string, (Passed & { unknown?: Ast.Node }) | undefined | typeof FOLLOWING>();

  /**
   * Whether `callbacksIn` follows what a call returns past `CALLS_DEEP`: a call of functions of the project none of which
   * is already being followed (`returnChain`), so the chain is as long as the source writes it and has no cycle. (A
   * thousand functions deep is taken for generated code: not followed, and the call is named as one that is not.)
   */
  private newOnChain(call: Ast.CallExpression): boolean {
    if (this.returnChain.length >= 1024 || this.isExternalCall(call)) return false;
    const bodies = this.calleeBodies(call);
    return bodies.length > 0 && bodies.every((body) => !this.returnChain.some((other) => same(other, body)));
  }

  /** What one function a call runs returns, for `returnedFunctions`. */
  private returnedOf(call: Ast.CallExpression, body: FnNode, out: Passed & { unknown?: Ast.Node }, depth: number): void {
    const returned = this.returnedExpressions(body);
    if (!returned) {
      out.unknown ??= call;
      return;
    }
    for (const value of this.returnedLeaves(returned)) {
      const inner = this.skipOuter(value);
      if (this.isFunctionLiteral(inner)) {
        // `return (todo) => todo.text`: a function with fragments of its own, named after the function returning it (see `returnedName`).
        if (this.returnedName(inner as FnNode)) out.fns.push(inner as FnNode);
        else out.unknown ??= call;
        continue;
      }
      // `return x` of a parameter (`identity(DoneWidget)`, also of a function of another module): what this call passes for it.
      const passed = this.passedFor(call, body, inner);
      if (passed !== undefined) {
        if (passed === 'unknown') out.unknown ??= call;
        else for (const each of passed) this.callbacksIn(each, out, depth + 1);
        continue;
      }
      const before = out.fns.length + out.params.length;
      this.callbacksIn(value, out, depth + 1);
      // A value whose type says nothing of calls (a type parameter, `any`) the compiler follows to no function: not none.
      const { TypeFlags } = this.host.backend.sync;
      if (!out.unknown && out.fns.length + out.params.length === before &&
          this.typeAt(inner).flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) out.unknown = call;
    }
  }

  /**
   * The functions a call may return, for `callbacksIn`: of a function of the project, what
   * it returns where that is a function named in the project (`return done ? DoneWidget :
   * TextWidget`; a function written in the return has no name of its own, so it is
   * `unknown`); of a library function handed a function, that function when the call's
   * value may be it (`memo(Item)`, `useCallback(f)`), or what it returns when the library
   * calls it for the value (`useMemo(() => widgets[kind], [kind])`). Undefined for a call
   * of a library function that is handed none.
   */
  private returnedFunctions(call: Ast.CallExpression, depth: number): (Passed & { unknown?: Ast.Node }) | undefined {
    // Each call once (`returnedByCall`): a ring of functions that return each other's results (`p0()` returning `p1()`
    // or `p2()`, ...) was followed once per path through it, and grew with 2 to the number of them. A call reached
    // again while what it returns is being found returns what it returns itself: what it may be cannot be told, as a
    // recursion found when followed to `CALLS_DEEP` (the error says so at the call).
    const key = keyOf(call);
    if (this.returnedByCall.has(key)) {
      const known = this.returnedByCall.get(key);
      return known === FOLLOWING ? { fns: [], params: [], unknown: call } : known;
    }
    this.returnedByCall.set(key, FOLLOWING);
    let found: (Passed & { unknown?: Ast.Node }) | undefined;
    try {
      found = this.returnedFunctionsOnce(call, depth);
    } finally {
      this.returnedByCall.set(key, found);
    }
    return found;
  }
  private returnedFunctionsOnce(call: Ast.CallExpression, depth: number): (Passed & { unknown?: Ast.Node }) | undefined {
    const k = this.kind;
    const out: Passed & { unknown?: Ast.Node } = { fns: [], params: [] };
    if (!this.isExternalCall(call)) {
      const bodies = this.calleeBodies(call);
      if (!bodies.length) return undefined;
      for (const body of bodies) {
        this.returnChain.push(body);
        try {
          this.returnedOf(call, body, out, depth);
        } finally {
          this.returnChain.pop();
        }
      }
      return out;
    }
    for (const arg of call.arguments) {
      const value = this.skipOuter(arg);
      if (!this.isFunctionLiteral(value) && !this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(value))).length) continue;
      if (!this.makesFunction(value)) return this.passesThrough(value, call) ? this.callbacksIn(value, out, depth + 1) : { ...out, unknown: call };
      if (!this.isFunctionLiteral(value)) return { ...out, unknown: call };
      const returned = this.returnedExpressions(value as FnNode);
      if (!returned) return { ...out, unknown: call };
      for (const inner of returned) this.callbacksIn(inner, out, depth + 1);
      return out;
    }
    return undefined;
  }

  /** The values returned expressions may be: both branches of a conditional, both sides of `??` and `||`, the right of `&&`. */
  protected returnedLeaves(returned: readonly Ast.Node[]): Ast.Node[] {
    const k = this.kind;
    const out: Ast.Node[] = [];
    const walk = (value: Ast.Node, depth: number): void => {
      const node = this.skipOuter(value);
      if (depth < 8 && node.kind === k.ConditionalExpression) {
        walk((node as Ast.ConditionalExpression).whenTrue, depth + 1);
        walk((node as Ast.ConditionalExpression).whenFalse, depth + 1);
        return;
      }
      const operator = node.kind === k.BinaryExpression ? (node as Ast.BinaryExpression).operatorToken.kind : undefined;
      if (depth < 8 && (operator === k.QuestionQuestionToken || operator === k.BarBarToken || operator === k.AmpersandAmpersandToken)) {
        if (operator !== k.AmpersandAmpersandToken) walk((node as Ast.BinaryExpression).left, depth + 1);
        walk((node as Ast.BinaryExpression).right, depth + 1);
        return;
      }
      out.push(value);
    };
    for (const value of returned) walk(value, 0);
    return out;
  }

  /**
   * For `returnedFunctions`: what `call` passes for the parameter of `fn` that `returned` names
   * (`x` of `return x`), and the parameter's default when it may pass undefined there (none, or
   * `flag ? undefined : read`): empty for neither. `unknown` for a parameter it may not hold as
   * passed: a rest or a pattern, a spread argument, or one `fn` assigns. Undefined when
   * `returned` names no parameter of `fn`.
   */
  private passedFor(call: Ast.CallExpression, fn: FnNode, returned: Ast.Node): readonly Ast.Node[] | 'unknown' | undefined {
    const k = this.kind;
    if (returned.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(returned);
    if (declaration?.kind !== k.Parameter || !same(declaration.parent, fn)) return undefined;
    const parameter = declaration as Ast.ParameterDeclaration;
    const index = fn.parameters.findIndex((other) => same(other, parameter));
    if (parameter.dotDotDotToken || parameter.name.kind !== k.Identifier) return 'unknown';
    const name = (parameter.name as Ast.Identifier).text;
    let assigned = false;
    const visit = (node: Ast.Node): void => {
      if (assigned) return;
      const target = this.isAssignment(node) ? node.left
        : node.kind === k.PrefixUnaryExpression || node.kind === k.PostfixUnaryExpression ? (node as Ast.PrefixUnaryExpression).operand : undefined;
      if (target && this.skipOuter(target).kind === k.Identifier && (this.skipOuter(target) as Ast.Identifier).text === name) assigned = true;
      else node.forEachChild(visit);
    };
    if (fn.body) visit(fn.body);
    if (assigned) return 'unknown';
    const args = call.arguments.slice(0, index + 1);
    if (args.some((arg) => arg.kind === k.SpreadElement)) return 'unknown';
    const arg = call.arguments[index];
    const initializer = parameter.initializer;
    if (!arg) return initializer ? [initializer] : [];
    return initializer && this.mayBeUndefined(arg) ? [arg, initializer] : [arg];
  }

  /** Whether a value may be undefined (its type says so, or says nothing): an argument that leaves a parameter its default. */
  private mayBeUndefined(node: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(node);
    const flags = TypeFlags.Undefined | TypeFlags.Void | TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter;
    if (type.flags & flags) return true;
    return !!(type.flags & TypeFlags.Union) && (type as Sync.UnionOrIntersectionType).getTypes().some((member) => !!(member.flags & flags));
  }

  /**
   * Whether what a library call returns may be the function it is handed, called as that is
   * (`memo(Item)`, `forwardRef((props, ref) => ...)`, `useCallback(f)`): it takes what the
   * function takes first. Not `lazy(() => import('./Item'))`, whose loader takes no props.
   */
  private passesThrough(fn: Ast.Node, call: Ast.CallExpression): boolean {
    const made = this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(call)));
    const given = this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(fn)));
    if (!made.length || !given.length) return false;
    return made.some((result) => given.some((signature) => {
      const takes = result.parameters.length > 0;
      if (takes !== signature.parameters.length > 0) return false;
      if (!takes) return true;
      return this.checker.isTypeAssignableTo(this.facts.parameterType(result, 0), this.facts.parameterType(signature, 0));
    }));
  }

  /** Whether a function returns a function (`() => widgets[kind]` for `useMemo`): what a library makes of it is what it returns, not the function itself. */
  private makesFunction(fn: Ast.Node): boolean {
    return this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(fn))).some((signature) =>
      this.facts.callSignaturesOf(this.withoutNullish(this.checker.getReturnTypeOfSignature(signature))).length > 0);
  }

  /** The call or `new` a `const` is initialized with, for a message that names where its value comes from. */
  private madeBy(node: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (declaration?.kind !== k.VariableDeclaration || !this.isConstName((declaration as Ast.VariableDeclaration).name)) return undefined;
    const initializer = (declaration as Ast.VariableDeclaration).initializer;
    const inner = initializer && this.skipOuter(initializer);
    return inner && (inner.kind === k.CallExpression || inner.kind === k.NewExpression) ? inner : undefined;
  }

  /**
   * Where the feed an expression holds comes from: the `startPages()` calls it is what was
   * returned by (through variables and hooks, as its reads are followed), or the parameter
   * of the function it is in that it is handed in as (`{ feed }: { feed: Feed }`, `props.feed`),
   * which the compiler follows through the function's callers once the project is linked.
   */
  feedOriginOf(node: Ast.Node): FeedOrigin {
    const expression = this.skipOuter(node);
    const calls = this.feedCalls(expression, 0);
    if (calls?.length) return { pages: calls.map((call) => ({ file: call.getSourceFile().fileName, start: call.getStart(call.getSourceFile()) })), params: [] };
    const value = this.resolve(expression);
    if (value !== CYCLE && value.feed) return { pages: [{ file: value.feed.file, start: value.feed.start }], params: [] };
    const param = this.parameterPathOf(expression);
    if (param) return { pages: [], params: [param] };
    const contexts = this.contextPathsOf(expression, [], 0);
    return contexts ? { pages: [], params: [], contexts } : { pages: [], params: [], lost: this.text(this.heldIn(expression)) };
  }

  /**
   * The contexts a value is read from and the member path into each one's value:
   * `useContext(FeedContext)!` (`[]`), `useContext(ListContext).feed` or `const { feed } =
   * useContext(ListContext)` (`['feed']`), through `const`s and a hook of the project that
   * returns such a read (`useFeedContext()`). Undefined when any way the value may come
   * leads elsewhere.
   */
  private contextPathsOf(expression: Ast.Node, after: readonly string[], depth: number):
      { declaration: Ast.VariableDeclaration; path: readonly string[] }[] | undefined {
    const k = this.kind;
    if (depth > 8) return undefined;
    const names: string[] = [];
    let node = this.skipOuter(expression);
    while (node.kind === k.PropertyAccessExpression) {
      names.unshift((node as Ast.PropertyAccessExpression).name.text);
      node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    }
    const path = [...names, ...after];
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      if (declaration?.kind === k.VariableDeclaration) {
        const variable = declaration as Ast.VariableDeclaration;
        return variable.name.kind === k.Identifier && variable.initializer && this.isConstName(variable.name)
          ? this.contextPathsOf(variable.initializer, path, depth + 1) : undefined;
      }
      // `const { feed } = useContext(ListContext)!`
      if (declaration?.kind !== k.BindingElement) return undefined;
      const element = declaration as Ast.BindingElement;
      const pattern = element.parent;
      const name = this.nameOfProperty((element.propertyName ?? element.name) as Ast.PropertyName);
      if (pattern.kind !== k.ObjectBindingPattern || element.dotDotDotToken || name === undefined || pattern.parent.kind !== k.VariableDeclaration) return undefined;
      const variable = pattern.parent as Ast.VariableDeclaration;
      if (!variable.initializer || !(variable.parent.flags & this.host.backend.ast.NodeFlags.Const)) return undefined;
      return this.contextPathsOf(variable.initializer, [name, ...path], depth + 1);
    }
    if (node.kind !== k.CallExpression) return undefined;
    const call = node as Ast.CallExpression;
    const read = this.contextReadAt(call);
    if (read) {
      const declaration = this.declarationOf(read.named);
      return declaration?.kind === k.VariableDeclaration && this.contextBinding(read.named)
        ? [{ declaration: declaration as Ast.VariableDeclaration, path }] : undefined;
    }
    // A hook of the project returning what it reads of a context: each value it returns.
    const fn = this.calleeFunction(call);
    if (!fn?.body || isExternalPath(fn.getSourceFile().fileName)) return undefined;
    const returned = this.returnsOf(fn);
    if (!returned.length) return undefined;
    const out: { declaration: Ast.VariableDeclaration; path: readonly string[] }[] = [];
    for (const value of returned) {
      const found = this.contextPathsOf(value, path, depth + 1);
      if (!found) return undefined;
      out.push(...found);
    }
    return out;
  }

  /** What a `const` an expression names was given (`useContext(FeedContext)` for `feed`), through other consts. */
  private heldIn(expression: Ast.Node): Ast.Node {
    let node = this.skipOuter(expression);
    for (let depth = 0; depth < 8 && node.kind === this.kind.Identifier; depth++) {
      const declaration = this.declarationOf(node);
      const variable = declaration?.kind === this.kind.VariableDeclaration ? declaration as Ast.VariableDeclaration : undefined;
      if (!variable?.initializer || variable.name.kind !== this.kind.Identifier || !this.isConstName(variable.name)) break;
      node = this.skipOuter(variable.initializer);
    }
    return node;
  }

  /**
   * The `startPages()` calls an expression is what was returned by: the call, a `const`
   * holding it, a choice between them, or the call of a hook that returns one (in any module).
   */
  private feedCalls(expression: Ast.Node, depth: number): Ast.CallExpression[] | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (depth > 8) return undefined;
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      if (declaration?.kind !== k.VariableDeclaration) return undefined;
      const variable = declaration as Ast.VariableDeclaration;
      return variable.initializer && this.isConstName(variable.name) ? this.feedCalls(variable.initializer, depth + 1) : undefined;
    }
    if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      const [a, b] = [this.feedCalls(conditional.whenTrue, depth + 1), this.feedCalls(conditional.whenFalse, depth + 1)];
      return a && b ? [...a, ...b] : undefined;
    }
    if (node.kind !== k.CallExpression) return undefined;
    const call = node as Ast.CallExpression;
    if (this.schema.queryType && this.generatedEntry(call) === START_PAGES) {
      // `startPages(todoFeed, arg)`: the feed's pages are those of the definition's operation, at its `definePages()`.
      const use = this.definitionUse(call);
      const defined = use?.feed && use.fn?.parent;
      return [defined && defined.kind === k.CallExpression ? defined as Ast.CallExpression : call];
    }
    // `api.live(todoFeed, arg)`: a live feed, whose pages are those of the definition's operation too.
    const live = this.definitionUse(call);
    if (live?.kind === 'live' && live.feed) {
      const defined = live.fn?.parent;
      return defined && defined.kind === k.CallExpression ? [defined as Ast.CallExpression] : undefined;
    }
    const fn = this.calleeFunction(call);
    const returned = fn?.body ? this.returnsOf(fn) : [];
    if (!returned.length) return undefined;
    const out: Ast.CallExpression[] = [];
    for (const expression of returned) {
      const found = this.feedCalls(expression, depth + 1);
      if (!found) return undefined;
      out.push(...found);
    }
    return out;
  }

  /** `feed`, `props.feed` or `{ feed }` of a function's parameter: the function, the parameter and the property path into it. */
  private parameterPathOf(expression: Ast.Node): { fn: FnNode; index: number; path: readonly string[] } | undefined {
    const k = this.kind;
    const names: string[] = [];
    let node = this.skipOuter(expression);
    while (node.kind === k.PropertyAccessExpression) {
      names.unshift((node as Ast.PropertyAccessExpression).name.text);
      node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    }
    if (node.kind !== k.Identifier) return undefined;
    let declaration: Ast.Node | undefined = this.declarationOf(node);
    // A `const { feed } = props` in the function: what `props` is.
    while (declaration?.kind === k.BindingElement || declaration?.kind === k.VariableDeclaration) {
      if (declaration.kind === k.VariableDeclaration) {
        const variable = declaration as Ast.VariableDeclaration;
        if (variable.name.kind !== k.Identifier || !variable.initializer || !this.isConstName(variable.name)) return undefined;
        const inner = this.parameterPathOf(variable.initializer);
        return inner && { ...inner, path: [...inner.path, ...names] };
      }
      const element = declaration as Ast.BindingElement;
      if (element.parent.kind !== k.ObjectBindingPattern || element.dotDotDotToken) return undefined;
      const name = this.nameOfProperty((element.propertyName ?? element.name) as Ast.PropertyName);
      if (name === undefined) return undefined;
      names.unshift(name);
      const pattern = element.parent.parent;
      if (pattern.kind === k.VariableDeclaration) {
        const variable = pattern as Ast.VariableDeclaration;
        if (!variable.initializer || !(variable.parent.flags & this.host.backend.ast.NodeFlags.Const)) return undefined;
        const inner = this.parameterPathOf(variable.initializer);
        return inner && { ...inner, path: [...inner.path, ...names] };
      }
      declaration = pattern;
    }
    if (declaration?.kind !== k.Parameter) return undefined;
    const fn = declaration.parent;
    if (!this.isFnNode(fn)) return undefined;
    const index = fn.parameters.findIndex((parameter) => same(parameter, declaration));
    return index < 0 || (declaration as Ast.ParameterDeclaration).dotDotDotToken ? undefined : { fn, index, path: names };
  }

  /**
   * Where the feed a call or JSX element of this module passes for a parameter of the
   * function it calls comes from (argument `index`, then `path` into it): for
   * `Compiler.feedsOf`, which follows a feed handed down as a prop to its `startPages()`.
   */
  feedsPassed(node: CallLike, index: number, path: readonly string[]): FeedOrigin {
    const k = this.kind;
    const origins: FeedOrigin[] = [];
    const descend = (expression: Ast.Node, rest: readonly string[]): void => void origins.push(this.feedAlong(expression, rest, 0));
    if (this.isCallLike(node)) {
      const arg = node.arguments?.[index];
      if (arg && arg.kind !== k.SpreadElement) descend(arg, path);
      else origins.push({ pages: [], params: [], lost: arg ? this.text(arg) : this.text(node) });
    } else {
      const [name, ...rest] = path;
      if (index === 0 && name !== undefined) {
        // The last attribute that gives the prop wins, as in JSX.
        for (const attribute of [...node.attributes.properties].reverse()) {
          if (attribute.kind === k.JsxSpreadAttribute) {
            descend((attribute as Ast.JsxSpreadAttribute).expression, path);
            break;
          }
          const { name: attributeName, initializer } = attribute as Ast.JsxAttribute;
          if (attributeName.kind !== k.Identifier || (attributeName as Ast.Identifier).text !== name) continue;
          const expression = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
          if (expression) descend(expression, rest);
          break;
        }
      }
    }
    return mergeFeedOrigins(origins);
  }

  /**
   * Where the feed at `path` in a value comes from: the value's own origin (see
   * `feedOriginOf`), a member of an object literal written here or held in a `const`
   * (`{ feed, filter }`, the last that gives it winning, as in JS), or of a parameter or a
   * context the value is read from.
   */
  private feedAlong(expression: Ast.Node, path: readonly string[], depth: number): FeedOrigin {
    const k = this.kind;
    const inner = this.skipOuter(expression);
    if (!path.length) return this.feedOriginOf(inner);
    if (depth < 8 && inner.kind === k.Identifier) {
      const declaration = this.declarationOf(inner);
      const variable = declaration?.kind === k.VariableDeclaration ? declaration as Ast.VariableDeclaration : undefined;
      if (variable?.initializer && variable.name.kind === k.Identifier && this.isConstName(variable.name) &&
          this.skipOuter(variable.initializer).kind === k.ObjectLiteralExpression) return this.feedAlong(variable.initializer, path, depth + 1);
    }
    if (inner.kind === k.ObjectLiteralExpression) {
      for (const property of [...(inner as Ast.ObjectLiteralExpression).properties].reverse()) {
        if (property.kind === k.SpreadAssignment) return this.feedAlong((property as Ast.SpreadAssignment).expression, path, depth + 1);
        const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
        if (name !== path[0]) continue;
        if (property.kind === k.PropertyAssignment) return this.feedAlong((property as Ast.PropertyAssignment).initializer, path.slice(1), depth + 1);
        if (property.kind === k.ShorthandPropertyAssignment) return this.feedAlong((property as Ast.ShorthandPropertyAssignment).name, path.slice(1), depth + 1);
        break;
      }
      return { pages: [], params: [], lost: this.text(expression) };
    }
    const param = this.parameterPathOf(inner);
    if (param) return { pages: [], params: [{ ...param, path: [...param.path, ...path] }] };
    const contexts = this.contextPathsOf(inner, path, 0);
    return contexts ? { pages: [], params: [], contexts } : { pages: [], params: [], lost: this.text(this.heldIn(expression)) };
  }

  /**
   * Where the feed this module's providers of a context put in its value at `path` comes
   * from (`<FeedContext.Provider value={feed}>`, `value={{ feed, filter }}`, also made with
   * `useMemo(() => ({ feed }), deps)`): for `Compiler.feedsOf`, which follows a feed read
   * from a context to the `startPages()` of each provider.
   */
  contextFeeds(declaration: Ast.VariableDeclaration, path: readonly string[]): FeedOrigin {
    const k = this.kind;
    const origins: FeedOrigin[] = [];
    for (const node of this.prepare().calls) {
      const named = this.providerNamed(node);
      if (!named || !same(this.declarationOf(named), declaration)) continue;
      const value = this.jsxAttributes(node as Ast.JsxOpeningElement | Ast.JsxSelfClosingElement).get('value');
      if (!value) {
        origins.push({ pages: [], params: [], lost: this.text(node) });
        continue;
      }
      // `useMemo(() => ({ feed }), deps)`: what the function returns.
      const unwrap = (expression: Ast.Node, depth: number): Ast.Node[] => {
        const inner = this.skipOuter(expression);
        if (depth < 4 && inner.kind === k.Identifier) {
          const held = this.declarationOf(inner);
          const initializer = held?.kind === k.VariableDeclaration && this.isConstName((held as Ast.VariableDeclaration).name)
            ? (held as Ast.VariableDeclaration).initializer : undefined;
          if (initializer && this.skipOuter(initializer).kind === k.CallExpression && this.hookName((this.skipOuter(initializer) as Ast.CallExpression).expression) === 'useMemo') {
            return unwrap(initializer, depth + 1);
          }
        }
        if (inner.kind === k.CallExpression && this.hookName((inner as Ast.CallExpression).expression) === 'useMemo') {
          const made = (inner as Ast.CallExpression).arguments[0] && this.skipOuter((inner as Ast.CallExpression).arguments[0]!);
          if (made && this.isFunctionLiteral(made)) return this.returnsOf(made).flatMap((returned) => unwrap(returned, depth + 1));
        }
        return [expression];
      };
      for (const expression of unwrap(value, 0)) origins.push(this.feedAlong(expression, path, 0));
    }
    return mergeFeedOrigins(origins);
  }

  /**
   * What a call or JSX element of this module passes for a callback parameter of the
   * function it calls (argument `index`, then `path` into it): for `bindersOf`, which
   * collects the functions bound to a callback across the project.
   */
  callbacksPassed(node: CallLike, index: number, path: readonly string[]): Passed {
    const k = this.kind;
    const out: Passed = { fns: [], params: [] };
    const descend = (expression: Ast.Node, rest: readonly string[]): void => {
      const found = this.functionsAlong(expression, rest);
      out.fns.push(...found.fns);
      out.params.push(...found.params);
      // (Something passed that may be any function is reported where it is passed: see `bindCallbacks`. A value typed
      // any is kept apart, `untyped`: a component it may be is not reported there, see `spreadTagged`.)
      if (found.unknown && this.typedAnyValue(found.unknown)) out.untyped ??= found.unknown;
    };
    if (this.isCallLike(node)) {
      const arg = node.arguments?.[index];
      if (arg && arg.kind !== k.SpreadElement) descend(arg, path);
      return out;
    }
    const [name, ...rest] = path;
    if (index !== 0 || name === undefined) return out;
    for (const attribute of node.attributes.properties) {
      if (attribute.kind === k.JsxSpreadAttribute) {
        descend((attribute as Ast.JsxSpreadAttribute).expression, path);
        continue;
      }
      const { name: attributeName, initializer } = attribute as Ast.JsxAttribute;
      if (attributeName.kind !== k.Identifier || (attributeName as Ast.Identifier).text !== name) continue;
      const expression = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
      if (expression) descend(expression, rest);
    }
    if (name === 'children') for (const child of this.jsxChildren(node)) descend(child, rest);
    return out;
  }

  /** For `callbacksPassed`: a value typed any, or what a callee typed any returns. */
  private typedAnyValue(node: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const value = this.skipOuter(node);
    const callee = value.kind === this.kind.CallExpression ? this.skipOuter((value as Ast.CallExpression).expression) : undefined;
    return !!(this.typeAt(callee ?? value).flags & TypeFlags.Any);
  }

  /** Spreads a slot's fragment on the data an expression passes for it. */
  private spreadOn(expression: Ast.Node, slot: Slot, entry: Entry, call: CallLike | undefined): void {
    if (!this.carriedAt(expression).length) return; // null, undefined, ...
    let value = this.resolve(expression);
    if (value.targets.length && this.copyOf(this.typeAt(expression)).length && this.copyAlsoHolds(expression, value, entry, call)) return;
    // A feed (what `startPages()` returned, or a hook returned of it) handed to a prop typed as one: what the
    // component reads of its pages is read from each page (`insert: { into: feed }` reads nothing).
    if (!value.targets.length && value.lazy?.has('pages')) {
      const pages = value.lazy.get('pages')!();
      if (pages.targets.length) value = pages;
    }
    if (!value.targets.length) {
      // Made here, not fetched (a fixture, column definitions, a fixture in a signal): nothing to select.
      if ((!value.why || this.signalHeld(expression)) && this.madeHere(expression)) {
        const start = expression.getStart(this.sourceFile);
        if (!this.fixtures.some((site) => site.start === start && site.fragment === slot.fragment)) {
          this.fixtures.push({ start, end: expression.end, fragment: slot.fragment, file: entry.file, on: slot.on, callee: entry.name, mock: this.isMockValue(expression) });
        }
        return;
      }
      this.untraceable(expression, value.why);
      return;
    }
    this.addSpread(value.targets, slot, entry, expression, call);
  }

  /**
   * For `spreadOn`: a copy that also holds other schema data under a field of the data copied (`{ ...todo, author: other }`,
   * or two different data spread): what is read of that field is not read of the data copied, where the fragment is
   * spread. TACTIQL1007 at the copy, as `dataCopyFor` says of one written in a call; true when said.
   */
  private copyAlsoHolds(expression: Ast.Node, value: Value, entry: Entry, call: CallLike | undefined): boolean {
    const typenames = this.copyOf(this.typeAt(expression));
    for (const [name, nodes] of value.members ?? []) {
      if (!typenames.some((typename) => !!this.schema.field(typename, name))) continue;
      const other = nodes.find((node) => this.carriedAt(node).length > 0 || this.resolve(node).targets.length > 0);
      if (!other) continue;
      const callee = call ? (this.isCallLike(call) ? this.text(call.expression) : `<${this.text(call.tagName)}>`) : `"${entry.name}"`;
      this.report('error', codes.slotNotTraceable, expression,
        `"${this.shortText(expression)}" is a copy of ${typenames.join(' | ')} data that also holds "${name}: ${this.shortText(other)}", other schema data: ` +
          `what ${callee} reads of the copy is selected on the data copied, so a field it reads of "${name}" would be missing. ` +
          `Pass the data itself, and what you write over it as a ${call && !this.isCallLike(call) ? 'prop' : 'parameter'} of its own.`,
        { recipe: 'pass-data-itself' });
      return true;
    }
    return false;
  }

  /** Whether an expression that is not schema data may be an object holding some. */
  protected mayHoldSchema(expression: Ast.Node): boolean {
    const node = this.skipOuter(expression);
    if (node.kind === this.kind.ObjectLiteralExpression) return true;
    // Any other expression may evaluate to such an object: a variable, a property, what a
    // helper returns (`box(todo)`, `await box(todo)`), either branch of a conditional.
    if (this.isFunctionLiteral(node) || this.primitiveOnly(node)) return false;
    return this.typeHolds(this.typeAt(node));
  }

  /**
   * An object handed over as a whole whose properties the callee reads: spread
   * syntax (`<Item {...props} />`, `f({ ...view })`), or `f(view)` where `f` takes
   * the object apart. Each property the callee has a slot for gets its fragment
   * spread on what is passed for it; others go through `sink`. `under`: the prop the object is passed as, for slots one
   * member down (`<Row todo={todo} />` of `{ todo }: { todo: Pick<Todo, 'text' | 'author'> }`, see `projectedSlots`).
   */
  private spreadPassThrough(input: Input, overridden: ReadonlySet<string | undefined>, context: SinkContext, under?: string): void {
    const { node, entry } = context;
    // Resolved only for a property that is passed on: one written after the spread is not read from it.
    let resolved: Value | undefined;
    const valueOf = () => resolved ??= this.resolve(input.expression);
    let handedBack: boolean | undefined;
    const given = this.withoutNullish(this.typeAt(input.expression));
    const expected = this.expectedAt(context, input.index, under, input.expression);
    // Spread into an object written in a call to a library whose type lets it read anything (`isEqual({ ...todo }, {})`):
    // every field the data has is handed, as the data itself would be (`libraryReadsAnything`).
    if (!context.fn && expected && this.libraryReadsAnything(input, context, expected)) return;
    const wanted = expected && !this.isLoose(expected) ? this.withoutNullish(this.constraintOf(expected)) : undefined;
    // The object as written: in place, or a const of this module holding it (`const props = { rows: todos }`).
    let written: Ast.Node | undefined;
    const writtenAs = () => {
      if (written) return written;
      written = this.skipOuter(input.expression);
      const declaration = written.kind === this.kind.Identifier ? this.declarationOf(written) : undefined;
      if (declaration?.kind === this.kind.VariableDeclaration && declaration.getSourceFile().fileName === this.file && this.isConstName((declaration as Ast.VariableDeclaration).name) &&
          (declaration as Ast.VariableDeclaration).initializer) written = (declaration as Ast.VariableDeclaration).initializer!;
      return written;
    };
    // Only the properties its type has are passed; the type checker sees to the rest. For a library's, the lists of the data
    // first: one that cannot be seen is said once, by the name of its rows (`rowData`), not of its options (`gridOptions`).
    const properties = this.checker.getPropertiesOfType(given);
    const fromPackage = !context.fn && properties.length > 0 && this.packageCode(node);
    const rows = (property: Sync.Symbol) => {
      const type = this.facts.propertyType(given, property.name);
      const list = type && this.withoutNullish(type);
      return !!list && this.facts.isList(list) && this.listItemTypes(list).some((item) => this.facts.direct(this.withoutNullish(item)).length > 0);
    };
    const ordered = fromPackage ? [...properties.filter(rows), ...properties.filter((property) => !rows(property))] : properties;
    for (const property of ordered) {
      const name = property.name;
      if (overridden.has(name)) continue;
      // Spread into a place of a function of the project the checker types any (`<Row {...{ todo }} />` of `Row(props: any)`,
      // a member `todo: any`): TACTIQL1160, as for the prop written out (see `anyParameter`).
      const placed = expected && (expected.flags & this.host.backend.sync.TypeFlags.Any ? expected : wanted && this.facts.propertyType(wanted, name));
      if (placed && placed.flags & this.host.backend.sync.TypeFlags.Any) {
        const type = this.facts.propertyType(given, name);
        const held = this.objectProperties(writtenAs())?.get(name);
        if (type && this.facts.carried(type).length && this.anyParameter(context, input.index, held ?? input.expression, { prop: name, carried: true })) continue;
      }
      const slot = entry?.slots.find((candidate) => candidate.index === input.index &&
        (under === undefined ? candidate.path.length === 1 : candidate.path.length === 2 && candidate.path[0] === under) && candidate.path.at(-1) === name);
      const want = !slot && wanted ? this.facts.propertyType(wanted, name) : undefined;
      // Nothing asked of a property neither a slot nor the parameter takes, unless a package's code is handed it.
      if (!slot && !want && !fromPackage) continue;
      const type = this.facts.propertyType(given, name);
      const carried = type ? this.facts.carried(type) : [];
      // Schema data handed to code out of sight (a library's component or function), whatever type the checker gives the
      // spread's place (a class component's props have none here): see below.
      const library = fromPackage && !slot && carried.length > 0;
      if (!slot && !want && !library) continue;
      let member: Value;
      const value = valueOf();
      // A field with arguments the prop's type of some fields includes (`note` of `todo: Omit<Todo, 'id'>`): the type asks for
      // it, and a plain read cannot fetch it. Said once, naming the field and the type, with both ways out.
      if (under !== undefined && !slot && want && this.argumentsInProjection(value, name, input, wanted!, under, context)) continue;
      if (value.param && !value.members?.has(name)) {
        // The caller's own props, passed on: their slots are the caller's fragments.
        const path: ParamPath = { ...value.param, path: [...value.param.path, name] };
        member = carried.length ? { targets: this.slotTarget(path) } : { targets: EMPTY.targets, param: path };
      } else {
        member = this.memberOf(value, name, input.expression, undefined);
      }
      // Handed to code out of sight (a library's component or function, `<DataGrid {...props} />`): the rows a library reads
      // by what the same call names, as when written as a property of their own (see `libraryKeys`).
      if (library && member.targets.length && type) {
        // Named as written where the spread's object is (`todos` of `{ rows: todos }`), else by its way (`props.rows`).
        const at = this.objectProperties(writtenAs())?.get(name);
        const text = at ? this.shortText(at) : `${this.shortText(input.expression)}.${name}`;
        if (this.libraryKeys({ index: input.index, name, expression: input.expression, spread: false, held: { targets: member.targets, type, text } }, context)) continue;
      }
      if (carried.length && !member.targets.length) {
        if (member.why === REPORTED) continue;
        // A fixture made in the code (`<Card {...{ todo: mock<Todo>({ ... }) }} />`, `{...props}` of a `const` holding one): it selects nothing.
        const held = this.objectProperties(writtenAs())?.get(name);
        if (held && !member.why && this.madeHere(held)) continue;
        // Columns the code makes, handed to a library beside its rows (`columnDefs: defs`): they hold no data, and what
        // they name or read of the rows is the rows' (see `libraryKeys`).
        if (library && held && this.madeColumns(held, 0)) continue;
        // What a package handed the function back to an element of the same package (react-select's `components.Option`
        // given the `props` its `<Select>` passed an `Option` component): the package already holds the data.
        if (!slot && (handedBack ??= this.handedBackToPackage(input.expression, node))) continue;
        this.report('error', codes.slotNotTraceable, input.expression,
          `Cannot see what "${this.text(input.expression)}" passes as "${name}" here, so the fields read from it cannot be added to the query` +
          `${member.why ? ` (${member.why})` : ''}. Pass "${name}" explicitly${input.spread ? ' after the spread' : ''}.`, { recipe: 'pass-explicitly' });
        continue;
      }
      if (slot) {
        if (member.targets.length) this.addSpread(member.targets, slot, entry!, input.expression, node);
        continue;
      }
      if (!want) continue;
      // A prop the callee takes with some of a schema type's fields (`<Read {...props} />` of `{ todo }: { todo: Pick<Todo,
      // 'text' | 'author'> }`, see `projectedSlots`): what it reads of each member that is a whole schema object, spread on
      // what is passed there (of the caller's own props, the caller's fragment there). Its other fields are what the type
      // states, selected as for any prop typed so; nothing of it is out of sight.
      const deeper = under === undefined ? (entry?.slots ?? []).filter((other) => other.index === input.index && other.path.length === 2 && other.path[0] === name) : [];
      for (const slotBelow of deeper) {
        const inner = slotBelow.path[1]!;
        const held = member.param && !member.targets.length
          ? { targets: this.slotTarget({ ...member.param, path: [...member.param.path, inner] }) }
          : this.memberOf(member, inner, input.expression, undefined);
        if (held.targets.length) this.addSpread(held.targets, slotBelow, entry!, input.expression, node);
      }
      this.sinkValue(member, want, input.expression, deeper.length ? undefined : this.unseen(context));
    }
  }

  /**
   * `<ShowRest todo={rest} />` of `{ todo }: { todo: Omit<Todo, 'id'> }`, where the type includes `note`, a field with
   * arguments: the type states what is selected, and a plain read of `note` has no value to select. TACTIQL1016 naming the
   * field and the type, with a Pick of what is read or the field left out as the fix.
   */
  private argumentsInProjection(value: Value, name: string, input: Input, wanted: Sync.Type, under: string, context: SinkContext): boolean {
    const typenames = [...new Set(value.targets.flatMap((target) => this.schema.possibleTypes(target.set.type)))];
    const definition = typenames.map((typename) => this.schema.field(typename, name)).find(Boolean);
    if (!definition?.args.length || readableWithout(definition)) return false;
    const callee = context.fn && this.functionName(context.fn);
    this.report('error', codes.structuralArguments, input.expression,
      this.argumentsInTypeMessage(input.expression, wanted, name, typenames.length === 1 ? typenames[0]! : value.targets[0]!.set.type,
        { as: under, reader: callee ? `the fields "${callee}" reads` : undefined }), { recipe: 'pick-what-is-read' });
    return true;
  }

  /**
   * TACTIQL1016 where the type the data is passed as is some of a schema type's fields (`Omit<Todo, 'id'>`) and includes one
   * that takes arguments: names the field and the type, and both ways out, a Pick of what is read or the field left out.
   */
  private argumentsInTypeMessage(site: Ast.Node, type: Sync.Type, name: string, typename: string, place: { as?: string; reader?: string }): string {
    const written = this.checker.typeToString(type).replaceAll('"', "'");
    const omitted = /^Omit<(\w+), (.+)>$/.exec(written);
    const holder = place.as === undefined ? 'it' : `"${place.as}"`;
    return `"${this.text(site)}" is passed ${place.as === undefined ? `where ${written} is expected,` : `as "${place.as}", typed ${written},`} which ` +
      `includes "${name}": ${name} takes arguments, so the query cannot fetch it as a plain field. Type ${holder} by ` +
      `${place.reader ?? 'the fields read of it'}, Pick<${typename}, ...>, or leave ${name} out ` +
      `${omitted ? `as well: Omit<${omitted[1]}, ${omitted[2]} | '${name}'>` : `of ${written}`}.`;
  }


  /**
   * Whether a spread's object is the parameter of the function it is written in, typed by the package whose element or
   * function it is spread into: props that package hands the function (react-select's `OptionProps`, given to an `Option`
   * component in place or in another module), handed back to it (`<components.Option {...props}>`). Its type is the
   * only evidence of who calls the function where that is another module.
   */
  private handedBackToPackage(expression: Ast.Node, node: CallLike): boolean {
    const k = this.kind;
    const spread = this.skipOuter(expression);
    if (spread.kind !== k.Identifier) return false;
    const parameter = this.declarationOf(spread);
    if (parameter?.kind !== k.Parameter || !this.isFnNode(parameter.parent)) return false;
    // Called by the package, not by the project: a function literal written where the package is handed it (a prop of its
    // element, a member of an object there, an argument of its call), or a function of this module no code calls or renders
    // (`onlyHandedOn`), whose props are then not the project's (`<AgWhole rowData={todos} />` renders one typed by AG Grid's).
    const fn = parameter.parent as FnNode;
    let site: Ast.Node = fn;
    while (site.parent && (this.isWrapper(site.parent) || site.parent.kind === k.ConditionalExpression)) site = site.parent;
    if (this.isFunctionLiteral(fn) && site.parent?.kind !== k.VariableDeclaration) {
      let at: Ast.Node | undefined = site.parent;
      for (let depth = 0; at?.kind === k.PropertyAssignment && depth < 4; depth++) at = at.parent?.parent;
      const owner = at?.kind === k.JsxExpression && at.parent?.kind === k.JsxAttribute ? at.parent.parent.parent
        : at?.kind === k.CallExpression ? at : undefined;
      if (!owner || !this.packageCode(owner as CallLike)) return false;
    } else if (!this.onlyHandedOn(fn, site)) return false;
    const type = this.withoutNullish(this.typeAt(parameter));
    const symbol = type.getAliasSymbol() ?? type.getSymbol();
    const typed = symbol?.declarations[0]?.resolve();
    const element = this.isCallLike(node) ? this.signatureOf(node).declaration?.resolve()
      : this.tagComponent(node).fn ?? this.declarationOf((node as Ast.JsxOpeningLikeElement).tagName);
    const own = typed && this.packageOf(typed);
    return !!own && !!element && own === this.packageOf(element);
  }

  /**
   * For `handedBackToPackage`: whether a function of this module (a declaration, or a `const` of a literal, `site`) is not
   * exported and no code of the module calls or renders it by its name, so that only what it is handed to calls it. One
   * another module may import is not known here.
   */
  private onlyHandedOn(fn: FnNode, site: Ast.Node): boolean {
    const k = this.kind;
    if (fn.getSourceFile().fileName !== this.file) return false;
    const holder = fn.kind === k.FunctionDeclaration ? fn : site.parent?.kind === k.VariableDeclaration ? site.parent.parent?.parent : undefined;
    const named = fn.kind === k.FunctionDeclaration ? (fn as Ast.FunctionDeclaration).name : (site.parent as Ast.VariableDeclaration | undefined)?.name;
    if (!holder || named?.kind !== k.Identifier) return false;
    if ((holder as Ast.FunctionDeclaration).modifiers?.some((modifier) => modifier.kind === k.ExportKeyword)) return false;
    const name = (named as Ast.Identifier).text;
    let used = false;
    const visit = (node: Ast.Node): void => {
      if (used) return;
      if (node.kind === k.Identifier && (node as Ast.Identifier).text === name && !same(node, named)) {
        const parent = node.parent;
        // A call, a render, or a way out of the module (`export { name }`, `export default name`).
        if ((parent?.kind === k.CallExpression && same((parent as Ast.CallExpression).expression, node)) ||
          ((parent?.kind === k.JsxOpeningElement || parent?.kind === k.JsxSelfClosingElement) && same((parent as Ast.JsxOpeningElement).tagName, node)) ||
          parent?.kind === k.ExportSpecifier || parent?.kind === k.ExportAssignment) used = true;
      }
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
    return !used;
  }

  /** The package a declaration is in: its directory under node_modules (`@types/x` is `x`'s), or the module a `declare module 'x'` names. */
  private packageOf(declared: Ast.Node): string | undefined {
    const path = declared.getSourceFile().fileName.replace(/\\/g, '/');
    const own = ownPackageOf(path);
    if (own) return own;
    const found = /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(path)?.[1];
    if (found) return found.startsWith('@types/') ? found.slice(7).replace(/^(.+)__/, '@$1/') : found;
    return this.ambientModuleOf(declared);
  }

  /** Whether a declaration is of a test's assertion package (`ASSERTION_PACKAGES`), by its package or `declare module`. */
  private assertionPackage(declared: Ast.Node): boolean {
    return [this.packageOf(declared), this.ambientModuleOf(declared)].some((name) => !!name && ASSERTION_PACKAGES.has(name));
  }

  /** The `declare module 'name'` a declaration is in (`assert` of @types/node, a stub of a package). */
  private ambientModuleOf(declared: Ast.Node): string | undefined {
    for (let at: Ast.Node | undefined = declared.parent; at; at = at.parent) {
      if (at.kind === this.kind.ModuleDeclaration && (at as Ast.ModuleDeclaration).name.kind === this.kind.StringLiteral) {
        return ((at as Ast.ModuleDeclaration).name as Ast.StringLiteral).text;
      }
    }
    return undefined;
  }

  /**
   * An object literal written as an argument that copies schema data (`{ ...todo }`,
   * `{ ...todo, text: 'x' }`), where the callee takes the whole parameter: the data it
   * copies, which the callee's fragment is spread on, as when the data itself is passed.
   * Not when it spreads more than one object, or a property it writes holds schema data,
   * which the fragment spread on the copied data would not select.
   */
  private dataCopyFor(
    node: CallLike, input: Input, slot: Slot | undefined, fn: FnNode | undefined,
  ): { literal: Ast.Node; targets: readonly Target[]; slot: Slot } | typeof REPORTED | undefined {
    const k = this.kind;
    if (!slot || !this.carriedAt(input.expression).length) return undefined;
    // A call's object written in place (`done({ ...todo, text: 'x' })`), or an element's props (`<Show {...todo} extra={1} />`
    // for `Show(props: Todo & { extra?: number })`): the props are a copy of the data spread into them.
    const jsx = !this.isCallLike(node);
    const argument = jsx ? undefined : node.arguments?.[input.index];
    const literal = jsx ? node.attributes : argument && this.skipOuter(argument);
    if (!literal || (!jsx && literal.kind !== k.ObjectLiteralExpression)) return undefined;
    const properties: readonly Ast.Node[] = jsx ? [...node.attributes.properties, ...this.jsxChildren(node)] : (literal as Ast.ObjectLiteralExpression).properties;
    // Another member that holds, or may hold, schema data: a spread, or a property written over the copy.
    const other = properties.find((property) => {
      if (same(property, input.expression.parent)) return false;
      let value: Ast.Node | undefined;
      if (property.kind === k.SpreadAssignment || property.kind === k.JsxSpreadAttribute) value = (property as Ast.SpreadAssignment).expression;
      else if (property.kind === k.PropertyAssignment) value = (property as Ast.PropertyAssignment).initializer;
      else if (property.kind === k.ShorthandPropertyAssignment) value = (property as Ast.ShorthandPropertyAssignment).name;
      else if (property.kind === k.JsxAttribute) {
        const { name, initializer } = property as Ast.JsxAttribute;
        if (name.kind === k.Identifier && (name as Ast.Identifier).text === 'key') return false;
        if (!initializer || initializer.kind === k.StringLiteral) return false;
        value = initializer.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : initializer;
        if (!value) return false;
      } else if (jsx) {
        // A child: text says nothing; an expression or element may hold data.
        if (property.kind === k.JsxText) return false;
        value = property.kind === k.JsxExpression ? (property as Ast.JsxExpression).expression : property;
        if (!value) return false;
      }
      return !value || this.carriedAt(value).length > 0 || this.mayHoldSchema(value);
    });
    const targets = this.resolve(input.expression).targets;
    if (!other) return targets.length ? { literal, targets, slot } : undefined;
    const callee = jsx ? `<${this.text(node.tagName)}>` : this.text(node.expression);
    const parameter = fn?.parameters[input.index];
    const name = jsx ? 'its props' : parameter?.name.kind === k.Identifier ? `"${this.text(parameter.name)}"` : 'its parameter';
    const what = other.kind === k.SpreadAssignment || other.kind === k.JsxSpreadAttribute ? `also ${jsx ? 'spread' : 'spreads'} "${this.text((other as Ast.SpreadAssignment).expression)}"`
      : `also ${jsx ? 'hold' : 'holds'} "${this.text(other).split('\n')[0]}"`;
    const spread = this.skipOuter(input.expression);
    const prop = spread.kind === k.Identifier ? this.text(spread) : 'data';
    const fix = jsx ? `Pass the data as a prop of its own, ${callee.slice(0, -1)} ${prop}={${this.text(input.expression)}} />, typed with the data's type`
      : `Pass the data itself, ${callee}(${this.text(input.expression)}), and give "${callee}" what you would write over it as a parameter of its own`;
    this.report('error', codes.slotNotTraceable, jsx ? input.expression.parent : literal,
      `"${callee}" takes ${name} whole, so what it reads of ${jsx ? 'them' : 'a copy'} is selected on the data ${jsx ? 'spread into them' : 'copied'}, "${this.text(input.expression)}", ` +
      `and ${jsx ? 'they' : 'the copy'} ${what}, which may hold other schema data that would not be selected. ${fix}.`, { recipe: 'pass-data-itself' });
    return REPORTED;
  }

  /** The type a callee declares for what an input is passed as, before type arguments are inferred. */
  protected expectedAt(context: SinkContext, index: number, name: string | undefined, expression: Ast.Node): Sync.Type | undefined {
    const { node, fn } = context;
    const k = this.kind;
    let declaration: Ast.Node | undefined = fn;
    if (!declaration) {
      const tag = this.isCallLike(node) ? undefined : node.tagName;
      // Intrinsic elements (`<div>`) only have attributes the type checker knows.
      if (tag && tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text)) return this.checker.getContextualType(expression as Ast.Expression);
      const signature = this.signatureOf(node);
      if (this.checker.isUnknownSignature(signature)) return undefined;
      declaration = signature.declaration?.resolve();
      if (!declaration) return undefined;
      // A function type of the project inside a generic type (`cell: (row: Row) => ...` of
      // `Column<Row>`): its parameter is the type argument the value was declared with
      // (`Column<Todo>`), and whatever function is stored there reads it.
      const declared = this.facts.declaredSignature(declaration);
      const own = this.facts.parameterType(declared, index);
      if (!isExternalPath(declaration.getSourceFile().fileName) && !declared.typeParameters?.length &&
          own.flags & this.host.backend.sync.TypeFlags.TypeParameter && !this.isFnNode(declaration)) {
        const instantiated = this.facts.parameterType(signature, index);
        if (!(instantiated.flags & this.host.backend.sync.TypeFlags.TypeParameter)) {
          return name === undefined ? instantiated : this.facts.propertyType(this.withoutNullish(instantiated), name);
        }
      }
      // A function value whose type a library declares in a generic type it handed out
      // (`run` of `useAction<A, R>`: `(...args: A) => ...`, a `debounce` result): it is
      // called with the arguments its type was instantiated with, and the function behind
      // it reads them, not the library. Loose only when its own signature is generic.
      if (isExternalPath(declaration.getSourceFile().fileName) && declaration.kind === k.FunctionType && !declared.typeParameters?.length && this.isLoose(own)) {
        const instantiated = this.facts.parameterType(signature, index);
        if (!this.isLoose(instantiated)) {
          return name === undefined ? instantiated : this.facts.propertyType(this.withoutNullish(instantiated), name);
        }
      }
    }
    let type: Sync.Type | undefined = this.facts.parameterType(this.facts.declaredSignature(declaration), index);
    if (name !== undefined) {
      type = this.withoutNullish(this.constraintOf(type));
      // A property of an object handed to a place typed `any` (`Response.json({ todos })`) is as loose,
      // and so is one of an object handed to a type parameter (`structuredClone({ todo })`).
      const { TypeFlags } = this.host.backend.sync;
      if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) return type;
      type = this.facts.propertyType(type, name) ?? this.genericIndexType(type);
    }
    return type;
  }

  /**
   * The type parameter an index signature holds, before inference: what a property of
   * an object handed to `Object.entries<T>(o: { [key: string]: T })` lands in. The
   * checker's contextual type would be the inferred type argument (the schema type), as
   * if the callee read it.
   */
  private genericIndexType(type: Sync.Type): Sync.Type | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    for (const member of members) {
      if (!(member.flags & TypeFlags.Object)) continue;
      for (const info of this.checker.getIndexInfosOfType(member)) if (info.valueType.flags & TypeFlags.TypeParameter) return info.valueType;
    }
    return undefined;
  }

  /** `expectedAt` for a path into the argument: property names, and `ELEMENT` for the items of a list. */
  protected expectedAtPath(context: SinkContext, index: number, path: readonly string[], expression: Ast.Node): Sync.Type | undefined {
    const first = path[0] === ELEMENT ? undefined : path[0];
    let type = this.expectedAt(context, index, first, expression);
    for (const segment of path.slice(first === undefined ? 0 : 1)) {
      if (!type) return undefined;
      type = this.withoutNullish(this.constraintOf(type));
      if (segment !== ELEMENT) type = this.facts.propertyType(type, segment);
      else type = this.facts.isList(type) ? this.checker.getIndexTypeOfType(type, this.host.backend.sync.IndexKind.Number) : undefined;
    }
    return type;
  }

  /** `X | null | undefined` as `X` when one type remains; unlike `getNonNullableType`, never `T & {}`. */
  protected withoutNullish(type: Sync.Type): Sync.Type {
    const { TypeFlags } = this.host.backend.sync;
    if (!(type.flags & TypeFlags.Union)) return type;
    const rest = (type as Sync.UnionOrIntersectionType).getTypes().filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
    return rest.length === 1 ? rest[0]! : type;
  }

  protected constraintOf(type: Sync.Type): Sync.Type {
    if (!(type.flags & this.host.backend.sync.TypeFlags.TypeParameter)) return type;
    const constraint = this.checker.getBaseConstraintOfType(type);
    return constraint && constraint.id !== type.id ? constraint : type;
  }

  /** Why the reads at a call cannot be seen, for errors. */
  private unseen(context: SinkContext): string {
    const { node, fn } = context;
    const k = this.kind;
    const callee = this.text(this.isCallLike(node) ? node.expression : node.tagName);
    if (!this.isCallLike(node)) this.unknownTags.set(node.getStart(this.sourceFile), callee);
    const hoc = this.wrapperOf(this.isCallLike(node) ? node.expression : node.tagName);
    if (hoc) {
      return `"${callee}" is what the higher-order component ${hoc.call} returns, and the compiler cannot see through it to "${hoc.wrapped}" ` +
        `(it does not render "${hoc.wrapped}" with the same props, or its code is out of sight). Render "${hoc.wrapped}" where the data is ` +
        `passed to it, inside what the wrapper adds, or have the wrapper render it with the props it is given (<Inner {...props} />).`;
    }
    // `isSession(value) && value.viewer`: a type guard tells which type the value is, and nothing of what is read after it.
    if (fn?.type?.kind === k.TypePredicate) {
      return `"${callee}" is a type guard, and the compiler does not follow data into one: narrow the value with typeof instead ` +
        `(typeof value === 'object', typeof value !== 'string'), which the compiler follows to what is read after it.`;
    }
    if (fn && this.functionName(fn)) {
      return `"${callee}" does not get a fragment for it: it takes the data inside a type of the project's own, and only a parameter typed ` +
        'by a schema type or by some of its fields (Pick<>, Omit<>), or a prop typed so, gets one';
    }
    if (fn) return `"${callee}" does not get a fragment for it (only named functions do)`;
    const declaration = this.signatureOf(node).declaration;
    if (!declaration) return `the compiler cannot tell which function "${callee}" is`;
    if (declaration.kind === k.FunctionType && this.isActionRun(declaration.resolve())) {
      const given = this.isCallLike(node) ? this.actionGiven(node.expression) : undefined;
      if (given) return given;
      return `"${callee}" runs a useAction() function, and the compiler cannot follow "${callee}" back to the useAction() call ` +
        '(it follows run destructured where useAction() is called, the tuple indexed or destructured later, a hook returning them, also one of several, and the value of a provider of a context). ' +
        `Destructure run where useAction is called (const [run] = useAction(fn)) and call it, or hand it on, from there; or pass the id instead of the object.`;
    }
    if (isExternalPath(declaration.path) || declaration.kind === k.FunctionDeclaration || declaration.kind === k.MethodDeclaration) {
      return this.builtPackage(callee, declaration) ?? `"${callee}" is declared without a body the compiler can see`;
    }
    if (declaration.kind === k.FunctionType || declaration.kind === k.CallSignature || declaration.kind === k.MethodSignature) {
      // `ref.current(todo)` of `useRef(onSelect)`: a callback kept from an earlier render.
      const held = this.isCallLike(node) ? this.refHolding(node.expression) : undefined;
      if (held) {
        return `"${callee}" holds "${held}" as it was in an earlier render, so the compiler cannot see which function runs. ` +
          `Call "${held}" where it is passed in instead (${held}(...)), which the compiler follows to every function passed for it.`;
      }
      return `"${callee}" is a value of a function type, so the compiler cannot see which function runs`;
    }
    // `new TodoView(todo).title`: a class of the project that keeps what its constructor is given in a field.
    if (node.kind === k.NewExpression && (declaration.kind === k.Constructor || declaration.kind === k.ClassDeclaration || declaration.kind === k.ClassExpression)) {
      return `"${callee}" keeps what its constructor is given, and the compiler does not follow data into the fields of an instance ` +
        `to where they are read. Hand the data to the method that reads it (\`title(todo: Todo) { return todo.text; }\`, ` +
        `\`new ${callee}().title(todo)\`), or to a function`;
    }
    return `the compiler cannot see the code of "${callee}"`;
  }

  /**
   * A component or function of a package built to `dist/`: its declaration is in a `.d.ts` and its parameters
   * name a schema type, which a library's cannot (lodash's take a `T`), so it is the project's own package,
   * consumed built. Its code is not in the program; what to do instead, for TACTIQL1007.
   */
  private builtPackage(callee: string, declaration: NonNullable<Sync.Signature['declaration']>): string | undefined {
    if (!/\.d\.[cm]?ts$/.test(declaration.path)) return undefined;
    const node = declaration.resolve() as Ast.SignatureDeclaration | undefined;
    const source = node?.getSourceFile();
    const typed = source ? (node!.parameters ?? []).map((parameter) => (parameter.type ? source.text.slice(parameter.type.getStart(source), parameter.type.end) : '')).join(' ') : '';
    const named = [...typed.matchAll(/\b[A-Z][A-Za-z0-9_]*/g)].map(([name]) => name).find((name) => this.schema.isComposite(name));
    if (!named) return undefined;
    const from = this.importedFrom(callee.split('.')[0]!);
    // The checker's path is case-folded on a case-insensitive volume; the source file keeps the name.
    return `"${callee}" comes from ${from ? `the package ${from}` : 'a package'} as built code (${basename(source!.fileName)}): its code is not in ` +
      'the program, only its types, so the compiler cannot see what it reads. Consume the package as source: point its package.json ' +
      '"exports" (or a tsconfig "paths" entry) at its src/, which Vite and Next.js then compile with the app ("Monorepos" in the setup guide). ' +
      `Or have it declare what it reads: type the parameter with only those fields, like ${this.pickHint(named)}, and a Pick for each object ` +
      'it reads further (author: Pick<User, \'name\'>).';
  }

  /** The module an identifier of this module is imported from, as the import names it. */
  private importedFrom(name: string): string | undefined {
    const k = this.kind;
    for (const statement of this.sourceFile.statements) {
      if (statement.kind !== k.ImportDeclaration) continue;
      const declaration = statement as Ast.ImportDeclaration;
      const clause = declaration.importClause;
      const bindings = clause?.namedBindings;
      const names = [
        clause?.name?.text,
        ...(bindings?.kind === k.NamedImports ? (bindings as Ast.NamedImports).elements.map((element) => element.name.text) : []),
        ...(bindings?.kind === k.NamespaceImport ? [(bindings as Ast.NamespaceImport).name.text] : []),
      ];
      if (names.includes(name) && declaration.moduleSpecifier.kind === k.StringLiteral) return (declaration.moduleSpecifier as Ast.StringLiteral).text;
    }
    return undefined;
  }

  /**
   * Why the function `useAction()` is given cannot be followed, when `callee` is the `run` destructured
   * where it is called: a binding that changes the call (`actions.run.bind(actions, 'urgent')`,
   * `actions.run.bind(other)`), or a value the compiler cannot tell the function of; with a function
   * written out that makes the same call, its parameters those of `run`.
   */
  private actionGiven(callee: Ast.Node): string | undefined {
    const k = this.kind;
    const name = this.skipOuter(callee);
    const declaration = name.kind === k.Identifier ? this.declarationOf(name) : undefined;
    const pattern = declaration?.kind === k.BindingElement ? declaration.parent : undefined;
    if (pattern?.kind !== k.ArrayBindingPattern || (pattern as Ast.ArrayBindingPattern).elements[0] !== declaration) return undefined;
    const variable = pattern.parent;
    const call = variable?.kind === k.VariableDeclaration && (variable as Ast.VariableDeclaration).initializer ? this.skipOuter((variable as Ast.VariableDeclaration).initializer!) : undefined;
    if (call?.kind !== k.CallExpression || !this.isUseAction(call as Ast.CallExpression)) return undefined;
    const argument = (call as Ast.CallExpression).arguments[0];
    if (!argument) return undefined;
    const action = this.skipOuter(argument);
    const bound = action.kind === k.CallExpression ? this.calleeMember((action as Ast.CallExpression).expression) : undefined;
    // What `run` takes, written out: `(todo: Todo)`, of the function a binding is made of (less what it binds) or of the value's type.
    const boundFn = bound?.name === 'bind' ? this.functionFromExpression(bound.receiver) ?? this.functionFromDeclaration(this.declarationOf(this.calleeMember(bound.receiver)?.nameNode ?? bound.receiver)) : undefined;
    const kept = boundFn?.parameters.slice(Math.max(0, (action as Ast.CallExpression).arguments.length - 1));
    const [signature] = kept ? [] : this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(argument)));
    const names = kept
      ? (kept.every((parameter) => parameter.name.kind === k.Identifier && !parameter.dotDotDotToken) ? kept.map((parameter) => this.text(parameter.name)) : [''])
      : signature?.getParameters().map((parameter) => parameter.name) ?? [''];
    const takes = names.every((parameter) => /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(parameter))
      ? names.map((parameter, index) => `${parameter}: ${this.checker.typeToString(kept ? this.typeAt(kept[index]!) : this.facts.parameterType(signature!, index))}`).join(', ')
      : undefined;
    if (bound?.name === 'bind') {
      const [self, ...rest] = (action as Ast.CallExpression).arguments;
      const method = this.calleeMember(bound.receiver);
      // The call the binding makes: the method on the object it is bound to (when that object has the same
      // method), or the function, with the bound arguments first.
      const sameMethod = method && self && method.name !== undefined && this.text(this.skipOuter(self)) !== this.text(method.receiver) &&
        same(this.facts.propertySymbol(this.typeAt(self), method.name)?.valueDeclaration?.resolve(), this.declarationOf(method.nameNode));
      const target = !method ? this.text(bound.receiver)
        : !self || this.text(this.skipOuter(self)) === this.text(method.receiver) ? this.text(bound.receiver)
        : sameMethod ? `${this.text(self)}.${method.name}`
        : undefined;
      const changes = rest.length ? `binds arguments too (${rest.map((arg) => this.text(arg)).join(', ')}), so what a call of "${this.text(callee)}" passes lands on later parameters`
        : `runs "${this.text(bound.receiver)}" with \`this\` being "${this.text(self!)}", another object than the one it is taken from`;
      const rewrite = target && takes !== undefined
        ? `useAction((${takes}) => ${target}(${[...rest.map((arg) => this.text(arg)), ...names].join(', ')}))`
        : `useAction((${takes ?? '...'}) => ...), the call written out.`;
      return `"${this.text(callee)}" runs what useAction() is given, ${this.text(argument)}, and the compiler does not follow that binding: it ${changes}. ` +
        `It follows a function, a function written out, and a method bound to the object it is taken from (${method ? `${this.text(method.receiver)}.${method.name}.bind(${this.text(method.receiver)})` : `${this.text(bound.receiver)}.bind(null)`}). ` +
        `Give useAction() a function written out that makes the call: ${rewrite}${rewrite.endsWith('.') ? '' : '.'}`;
    }
    if (this.isFunctionLiteral(action) || this.actionsOf(call, [0])?.length) return undefined;
    return `"${this.text(callee)}" runs what useAction() is given, ${this.text(argument)}, and the compiler cannot tell which function that is ` +
      `(it follows a function, a function written out, and a method bound to the object it is taken from). ` +
      `Give useAction() a function written out that calls the one it runs: useAction((${takes ?? '...'}) => ...).`;
  }

  /** `onSelect` of `ref.current` where `const ref = useRef(onSelect)`. */
  private refHolding(callee: Ast.Node): string | undefined {
    const k = this.kind;
    const access = this.skipOuter(callee);
    if (access.kind !== k.PropertyAccessExpression || (access as Ast.PropertyAccessExpression).name.text !== 'current') return undefined;
    const receiver = this.skipOuter((access as Ast.PropertyAccessExpression).expression);
    const declaration = receiver.kind === k.Identifier ? this.declarationOf(receiver as Ast.Identifier) : undefined;
    const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
    const call = initializer && this.skipOuter(initializer);
    if (call?.kind !== k.CallExpression || !/(^|\.)useRef$/.test(this.text((call as Ast.CallExpression).expression))) return undefined;
    const [held] = (call as Ast.CallExpression).arguments;
    return held && this.skipOuter(held).kind === k.Identifier ? this.text(held) : undefined;
  }

  /** The recipe of TACTIQL1007 for a reason `unseen` gives. */
  private unseenRecipe(reason: string): RecipeId<'TACTIQL1007'> {
    if (/as it was in an earlier render/.test(reason)) return 'call-where-passed';
    if (/higher-order component/.test(reason)) return 'render-wrapped';
    if (/is a type guard/.test(reason)) return 'narrow-with-typeof';
    if (/runs what useAction\(\) is given/.test(reason)) return 'write-out-action';
    if (/runs a useAction\(\) function/.test(reason)) return 'destructure-run';
    if (/as built code/.test(reason)) return 'consume-as-source';
    return 'type-with-fields';
  }

  /**
   * The type of a callee that says nothing of the function that runs: `Function` (also `unknown` narrowed to it by
   * `typeof value === 'function'`), or every call signature `(...args: any[]) => any`. Undefined for any other: one
   * typed any is TACTIQL1160's (see `anyCallee`).
   */
  private blindCallee(callee: Ast.Node): string | undefined {
    const k = this.kind;
    const type = this.withoutNullish(this.typeAt(callee));
    if (type.flags & (this.host.backend.sync.TypeFlags.Any | this.host.backend.sync.TypeFlags.Unknown)) return undefined;
    const signatures = this.facts.callSignaturesOf(type);
    if (!signatures.length) return type.getSymbol()?.name === 'Function' ? 'Function' : undefined;
    const blind = signatures.every((signature) => {
      const declaration = signature.declaration?.resolve() as Ast.SignatureDeclaration | undefined;
      const [only, ...others] = declaration?.parameters ?? [];
      const anyList = only?.type && ((only.type.kind === k.ArrayType && (only.type as Ast.ArrayTypeNode).elementType.kind === k.AnyKeyword) ||
        (only.type.kind === k.TypeReference && this.text((only.type as Ast.TypeReferenceNode).typeName) === 'Array' &&
          (only.type as Ast.TypeReferenceNode).typeArguments?.length === 1 && (only.type as Ast.TypeReferenceNode).typeArguments![0]!.kind === k.AnyKeyword));
      return !!declaration && !others.length && !!only?.dotDotDotToken && !!anyList && declaration.type?.kind === k.AnyKeyword;
    });
    return blind ? '(...args: any[]) => any' : undefined;
  }

  /**
   * TACTIQL1007 for schema data handed to a callee whose type says nothing of the function that runs (see `blindCallee`):
   * what it reads cannot be added to the query, whatever else the program reads of the data. Whether it was reported.
   */
  private reportBlind(callee: Ast.Node, expression: Ast.Node, carried: readonly string[]): boolean {
    const type = this.blindCallee(callee);
    if (!type) return false;
    const name = this.shortText(callee);
    this.report('error', codes.slotNotTraceable, expression,
      `Cannot see what reads the ${carried.join(' | ')} data passed as "${this.text(expression)}": "${name}" is typed ${type}, which says nothing of ` +
      'the function that runs or what it reads, so the fields it reads cannot be added to the query (what the program reads elsewhere of the data ' +
      `is all that is fetched). Give "${name}" the type of the function it holds, with the fields it reads: \`(todo: Pick<Todo, 'id' | 'text'>) => string\`.`,
      { recipe: 'type-the-callee' });
    return true;
  }

  /** Follow parentheses and non-null assertions, stopping at casts (`todo as any` is TACTIQL1160's). */
  private copySource(node: Ast.Node): Ast.Node {
    const k = this.kind;
    while (node.kind === k.ParenthesizedExpression || node.kind === k.NonNullExpression) node = (node as Ast.ParenthesizedExpression).expression;
    return node;
  }

  /**
   * The schema data an expression hands on without being it: a copy (`{ ...todo }`, `[...todos]`, what a rest pattern of
   * it holds, `const { id, ...rest } = todo`) or an object or list literal holding it (`{ item: todo }`, `[todo]`). For
   * a callee the compiler cannot see into, as the data itself is (see `reportBlind`, `checkIndirectCalls`).
   */
  private copiedData(expression: Ast.Node, depth = 0): string[] {
    const k = this.kind;
    const node = this.copySource(expression);
    const carried = depth ? this.carriedAt(node) : [];
    if (carried.length || depth > 4) return [...carried];
    const each = (nodes: readonly Ast.Node[]) => {
      // The next level asks for every child's type, even at the depth limit.
      if (nodes.length > 1) this.prefetchTypes(nodes.map((child) => this.copySource(child)));
      return [...new Set(nodes.flatMap((child) => this.copiedData(child, depth + 1)))];
    };
    switch (node.kind) {
      case k.ObjectLiteralExpression:
        return each((node as Ast.ObjectLiteralExpression).properties.flatMap((property) =>
          property.kind === k.SpreadAssignment ? [(property as Ast.SpreadAssignment).expression]
            : property.kind === k.PropertyAssignment ? [(property as Ast.PropertyAssignment).initializer]
              : property.kind === k.ShorthandPropertyAssignment ? [(property as Ast.ShorthandPropertyAssignment).name as Ast.Node] : []));
      case k.ArrayLiteralExpression:
        return each((node as Ast.ArrayLiteralExpression).elements.map((element) =>
          element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element));
      case k.Identifier: {
        // `rest` of `const { id, ...rest } = todo`: the rest of the object.
        const declaration = this.declarationOf(node);
        if (declaration?.kind !== k.BindingElement || !(declaration as Ast.BindingElement).dotDotDotToken) return [];
        const pattern = declaration.parent;
        if (pattern?.kind !== k.ObjectBindingPattern) return [];
        const owner = pattern.parent;
        const source = owner?.kind === k.VariableDeclaration ? (owner as Ast.VariableDeclaration).initializer : owner?.kind === k.Parameter ? (owner as Ast.ParameterDeclaration).name : undefined;
        if (!source) return [];
        return source.kind === k.ObjectBindingPattern ? [...this.facts.carried(this.typeAt(source))] : this.copiedData(source, depth + 1);
      }
    }
    return [];
  }

  /**
   * For `checkWholeReads`: a library's result typed as some fields of a schema type (`pick(todo, ['done'])`, typed
   * `Pick<Todo, 'done'>`; `omit(todo, ['text'])`, `Omit<Todo, 'text'>`), read whole. Its type lists what it holds: when each
   * is a field with no arguments and no selection of its own, those are read (selected here) and nothing is said
   * (`[]`); otherwise its schema types, read whole (TACTIQL1351), as `PartialObject<T>` is, which `pick` and `omit` of data
   * that may be null both return. Undefined for any other value.
   */
  /**
   * For TACTIQL1351's help: a call that gives a part of a schema type (`pick(todo, ['done'])`) whose first argument may be
   * null, where an overload of the same function takes that argument only when it is not (lodash's
   * `pick<T, U extends keyof T>(object: T, ...)`): checked first, the call gives the fields it names. The argument's
   * text when it narrows (a name, or a property of one), else undefined.
   */
  private pickedOfNullable(value: Ast.Node): string | undefined {
    const k = this.kind;
    if (value.kind !== k.CallExpression) return undefined;
    const call = value as Ast.CallExpression;
    const first = call.arguments[0] && this.skipOuter(call.arguments[0]);
    if (!first || !this.partOfSchemaType(this.withoutNullish(this.typeAt(call))).length) return undefined;
    let root: Ast.Node = first;
    while (root.kind === k.PropertyAccessExpression) root = (root as Ast.PropertyAccessExpression).expression;
    if (root.kind !== k.Identifier && root.kind !== k.ThisKeyword) return undefined;
    const { TypeFlags } = this.host.backend.sync;
    const argument = this.typeAt(first);
    const members = argument.flags & TypeFlags.Union ? (argument as Sync.UnionOrIntersectionType).getTypes() : [argument];
    if (!members.some((member) => member.flags & (TypeFlags.Null | TypeFlags.Undefined))) return undefined;
    const strict = this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(call.expression))).some((signature) =>
      signature.typeParameters?.length && signature.parameters.length > 0 && !!(this.facts.parameterType(signature, 0).flags & TypeFlags.TypeParameter));
    return strict ? this.text(first) : undefined;
  }

  private wholePart(value: Ast.Node): string[] | undefined {
    if (value.kind !== this.kind.CallExpression) return undefined;
    const type = this.withoutNullish(this.typeAt(value));
    let typenames = this.partOfSchemaType(type);
    // A copy the library computes (`merge(todo, extra)`, remeda's `pick(todo, ['text'])`): the data's fields it has, beside
    // what the other arguments add (`extra`'s).
    const copy = typenames.length ? undefined : this.libraryCopy(value as Ast.CallExpression);
    if (Array.isArray(copy)) typenames = [...copy];
    if (!typenames.length) return undefined;
    const names = this.checker.getPropertiesOfType(type).map((property) => property.name).filter((name) => name !== '__typename' &&
      (!copy || typenames.every((typename) => !!this.schema.field(typename, name))));
    const leaves = names.every((name) => typenames.every((typename) => {
      const field = this.schema.field(typename, name);
      return !!field && !field.args.length && !isCompositeType(getNamedType(field.type));
    }));
    if (!leaves) return [...typenames];
    const targets = this.resolve(value).targets;
    for (const name of names) this.selectPath(targets, typenames, [name], value, this.calleeText(value as Ast.CallExpression));
    return [];
  }

  /**
   * Schema data handed whole to a library function that reads every field the object has (QA13 #10): `JSON.stringify`,
   * `Response.json`, `Object.keys`, `values`, `entries`, `getOwnPropertyNames`, `Reflect.ownKeys`, a `for...in`,
   * `Object.assign` into an object that is not a literal made there. Not `structuredClone` or `Object.assign({}, todo)`:
   * copies the compiler follows to where they are read (`copyOf`). A selection cannot answer "every field" (fields with arguments, objects that refer back): it gets what other
   * code reads, and TACTIQL1351 says to name the fields. Whatever else the module reads of the data. (`console.log` prints
   * what the query fetched: TACTIQL1096's, a warning when nothing is read.) The globals as the module sees them (`isGlobalObject`).
   */
  private checkWholeReads(calls: readonly CallLike[]): void {
    const k = this.kind;
    // What is read whole: the data itself or anything holding it (`JSON.stringify({ todo })`). What is listed: the object's
    // own keys, so the data itself or a copy of it (`{ ...todo }`, a rest pattern's), not a literal that holds it, whose keys
    // are its own and whose values are followed (`Object.values({ item: todo })[0].text`).
    const data = (node: Ast.Node | undefined, lists: boolean): string[] => {
      if (!node) return [];
      const value = this.skipOuter(node.kind === k.SpreadElement ? (node as Ast.SpreadElement).expression : node);
      // A list's own keys are its indices (`Object.values(todos)`, `for (const i in todos)`), and a dictionary's are its own
      // (`Object.keys(groupBy(todos, 'done'))`, typed with an index signature): its values, whose reads are followed.
      if (lists) {
        const type = this.withoutNullish(this.typeAt(value));
        const members = type.flags & this.host.backend.sync.TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
        if (members.every((member) => this.facts.isList(member) ||
          (this.checker.getIndexInfosOfType(member).length > 0 && !this.checker.getPropertiesOfType(member).length))) return [];
      }
      const carried = this.carriedAt(value);
      // Typed with the fields it has (`todo: { id: string; text: string }`): those were selected where it was so typed.
      if (carried.length) return this.facts.carried(this.typeAt(value)).length ? [...carried] : [];
      const part = this.wholePart(value);
      if (part) return part;
      if (!lists) return this.copiedData(value);
      if (value.kind === k.ObjectLiteralExpression) {
        return [...new Set((value as Ast.ObjectLiteralExpression).properties.flatMap((property) =>
          property.kind === k.SpreadAssignment ? data((property as Ast.SpreadAssignment).expression, true) : []))];
      }
      return value.kind === k.Identifier ? this.copiedData(value) : [];
    };
    const report = (expression: Ast.Node, typenames: readonly string[], reader: string, lists: boolean, before = '') => {
      const name = this.shortText(expression);
      const type = this.schema.schema.getType(typenames[0]!);
      const fields = type && 'getFields' in type ? Object.values((type as { getFields(): Record<string, GraphQLField<unknown, unknown>> }).getFields()) : [];
      // Of a part of the type (`omit(todo, ['text'])`), the fields it has.
      const part = this.withoutNullish(this.typeAt(expression));
      const has = (field: string) => !this.partOfSchemaType(part).length || !!this.checker.getPropertyOfType(part, field);
      const shown = fields.filter((field) => !field.args.length && !isCompositeType(getNamedType(field.type)) && has(field.name)).slice(0, 2).map((field) => field.name);
      const named = shown.length ? shown : ['id'];
      // The fields named on the data itself: in a literal that holds or copies it (`{ todo: one }`, `{ ...todo }`), there.
      const fieldsOf = (value: Ast.Node) => {
        const text = this.shortText(value);
        const operand = this.isPlainOperand(value) ? text : `(${text})`;
        return lists ? named.map((field) => `${operand}.${field}`).join(', ') : `{ ${named.map((field) => `${field}: ${operand}.${field}`).join(', ')} }`;
      };
      let fix = fieldsOf(expression);
      const literal = this.skipOuter(expression);
      if (literal.kind === k.ObjectLiteralExpression) {
        for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
          if (property.kind === k.SpreadAssignment && this.carriedAt((property as Ast.SpreadAssignment).expression).length) {
            fix = fieldsOf((property as Ast.SpreadAssignment).expression);
            break;
          }
          const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
            : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name as Ast.Node : undefined;
          if (value && !lists && this.carriedAt(value).length) {
            fix = `{ ${this.shortText((property as Ast.PropertyAssignment).name)}: ${fieldsOf(value)} }`;
            break;
          }
        }
      }
      const holds = literal.kind === k.ObjectLiteralExpression || literal.kind === k.ArrayLiteralExpression;
      const checked = lists ? undefined : this.pickedOfNullable(literal);
      if (checked) {
        this.report('error', codes.wholeRead, expression,
          `"${name}" is ${typenames.join(' | ')} data handed whole to ${reader}, which reads every field the object has: "${checked}" may be ` +
            `null, and ${this.calleeText(literal as Ast.CallExpression)}() of data that may be null is typed with every field of it. Check it ` +
            `first, and what it gives has only the fields it names: ${checked} && ${reader.replace(/\(\)$/, '')}(${before}${this.shortText(literal)}).`,
          { recipe: 'check-before-picking' });
        return;
      }
      this.report('error', codes.wholeRead, expression,
        `"${name}" ${holds ? 'holds' : 'is'} ${typenames.join(' | ')} data handed whole to ${reader}, which ${lists ? 'lists' : 'reads'} every field the object has. The query ` +
          'selects the fields code reads by name, and "every field" is no selection (fields with arguments, objects that refer back), so it would get ' +
          `only what other code happens to read. Name the fields: ${lists ? `read them by name (${fix})` : `${reader.replace(/\(\)$/, '')}(${before}${fix})`}.`,
        { recipe: lists ? 'read-fields-by-name' : 'name-the-fields' });
    };
    // The arguments' types and their symbols in two round trips to the checker, not one per argument (`libraryCopy` asks
    // whether each call is handed a schema object).
    const handedValues = calls.flatMap((node) => node.kind === k.CallExpression
      ? (node as Ast.CallExpression).arguments.filter((argument) => argument.kind !== k.SpreadElement && !this.isFunctionLiteral(this.skipOuter(argument)))
      : []);
    this.prefetchTypes(handedValues);
    this.facts.prefetchInputs(handedValues.flatMap((argument) => this.unionMembers([this.typeAt(argument)])));
    for (const node of calls) {
      if (node.kind !== k.CallExpression) continue;
      const call = node as Ast.CallExpression;
      if (this.libraryCopy(call) === 'unrelated') this.unrelatedCopy(call);
      const callee = this.skipOuter(call.expression);
      let reader: string | undefined;
      let lists = false;
      let handed: readonly Ast.Node[] = call.arguments.slice(0, 1);
      // (`structuredClone()` is not one: a copy, followed where it is read.)
      if (callee.kind === k.PropertyAccessExpression) {
        const owner = (callee as Ast.PropertyAccessExpression).expression;
        const member = (callee as Ast.PropertyAccessExpression).name.text;
        if (this.isGlobalObject(owner, 'JSON') && member === 'stringify') reader = 'JSON.stringify()';
        else if (this.isGlobalObject(owner, 'Response') && member === 'json') reader = 'Response.json()';
        else if (this.isGlobalObject(owner, 'Reflect') && member === 'ownKeys') [reader, lists] = ['Reflect.ownKeys()', true];
        else if (this.isGlobalObject(owner, 'Object') && ['keys', 'values', 'entries', 'getOwnPropertyNames', 'getOwnPropertyDescriptors'].includes(member)) {
          [reader, lists] = [`Object.${member}()`, true];
        } else if (this.isGlobalObject(owner, 'Object') && member === 'assign') {
          // Into an object made there (`Object.assign({}, todo)`): a copy, followed where it is read.
          const target = call.arguments[0] && this.skipOuter(call.arguments[0]);
          const declaration = target?.kind === k.Identifier ? this.declarationOf(target) : undefined;
          const fresh = target?.kind === k.ObjectLiteralExpression || (declaration?.kind === k.VariableDeclaration &&
            !!(declaration as Ast.VariableDeclaration).initializer && this.skipOuter((declaration as Ast.VariableDeclaration).initializer!).kind === k.ObjectLiteralExpression);
          if (!fresh) [reader, handed] = ['Object.assign()', call.arguments.slice(1)];
        }
      }
      // A library function whose declaration derives its result from every key of what it is handed (`keys<T>(x: T):
      // Array<keyof T>`, `values`, `toPairs`, `mapValues<T, K extends keyof T, V>(object: T, ...): Record<K, V>`).
      if (!reader && this.isExternalCall(call)) {
        const at = call.arguments.findIndex((_, index) => this.enumeratesArgument(call, index));
        if (at >= 0) [reader, lists, handed] = [`${this.calleeText(call)}()`, true, [call.arguments[at]!]];
      }
      if (!reader) continue;
      // (Said already of the call or a value around it: `JSON.parse(JSON.stringify(todo)) as Todo` is TACTIQL1001.)
      if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start <= call.getStart(this.sourceFile) && diagnostic.end >= call.end)) continue;
      for (const argument of handed) {
        const typenames = data(argument, lists || reader === 'Object.assign()');
        const before = reader === 'Object.assign()' ? `${this.shortText(call.arguments[0]!)}, ` : '';
        if (typenames.length) report(argument.kind === k.SpreadElement ? (argument as Ast.SpreadElement).expression : argument, typenames, reader, lists, before);
      }
    }
    // `for (const key in todo)`: every key the object has.
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.ForInStatement) {
        const object = (node as Ast.ForInStatement).expression;
        const typenames = data(object, true);
        if (typenames.length) report(object, typenames, 'for...in', true);
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
  }

  /**
   * For `checkWholeReads`: whether a library call's declaration derives its result from every key of the argument at
   * `index`, by its shape (`keys`, `values`, `toPairs`, `entries`, `mapValues`): the argument fills a type parameter `T`
   * that no other parameter names, and only functions are handed beside it (a key, a path or a list of keys binds which
   * are read: `pick(todo, ['text'])`, `get(todo, 'a.b')`); a function handed beside it is called with each key or value
   * (`forOwn`, `findKey`), or the declared result is built from `T` (`Array<keyof T>`,
   * `ValueOfUnion<T>[]`, a type mapped over `keyof T`) but is not `T` or a list of it; and the result the call gets holds
   * none of the argument's own types (`clone(todo)`, `merge(todo, extra)`, `groupBy`'s record of rows are copies,
   * followed where they are read; a function returned is called later).
   */
  private enumeratesArgument(call: Ast.CallExpression, index: number): boolean {
    const argument = call.arguments[index];
    if (!argument || argument.kind === this.kind.SpreadElement) return false;
    // (A function another call returns, `prop('text')(todo)`: what it reads is in the call that made it.)
    if (this.skipOuter(call.expression).kind === this.kind.CallExpression) return false;
    const signature = this.signatureOf(call);
    if (this.checker.isUnknownSignature(signature)) return false;
    const declaration = signature.declaration;
    if (!declaration || !isExternalPath(declaration.path)) return false;
    const resolved = declaration.resolve();
    if (!resolved) return false;
    const declared = this.facts.declaredSignature(resolved);
    const parameters = declared.typeParameters ?? [];
    if (!parameters.length || index >= declared.parameters.length) return false;
    const filled = parameters.filter((parameter) => this.typeMentions(this.facts.parameterType(declared, index), parameter, 0));
    if (!filled.length) return false;
    // `keyof T`, `T[keyof T]`: one key of the argument, or the value at one.
    const keyed = (type: Sync.Type) => this.unionMembers([type]).some((member) => filled.some((parameter) =>
      (member.isIndexType() && this.typeMentions(member.getTarget(), parameter, 0)) ||
      (member.isIndexedAccessType() && this.typeMentions(member.getObjectType(), parameter, 0) && member.getIndexType().isIndexType())));
    let iterated = false;
    for (let other = 0; other < declared.parameters.length; other++) {
      if (other === index) continue;
      const type = this.withoutNullish(this.facts.parameterType(declared, other));
      const callable = this.facts.callSignaturesOf(type);
      if (callable.length) {
        // A function called with each key or value (`forOwn(todo, iteratee)`, `findKey(todo, predicate)`).
        iterated ||= !!call.arguments[other] && callable.some((each) =>
          each.parameters.some((_, at) => keyed(this.withoutNullish(this.facts.parameterType(each, at)))));
        continue;
      }
      // A value handed beside it may name what is read, typed by `T` or not (`get(todo, 'author.name')`).
      if (call.arguments[other]) return false;
      // (Through a type parameter's constraint too: `prop<K extends keyof U, U>(key: K, obj: U)`.)
      if (filled.some((parameter) => this.typeMentions(type, parameter, 0))) return false;
    }
    // (A function made of it, `fn.bind(todo)`: what it reads is in the function's body.)
    if (this.facts.callSignaturesOf(this.withoutNullish(this.checker.getReturnTypeOfSignature(signature))).length) return false;
    if (iterated) return true;
    const result = this.checker.getReturnTypeOfSignature(declared);
    if (this.facts.callSignaturesOf(this.withoutNullish(result)).length) return false;
    if (!filled.some((parameter) => this.typeMentions(result, parameter, 0))) return false;
    // Built from `T` itself, not its keys (`T`, `T[]`, `T | undefined`): the data, followed where it is read.
    if (this.unionMembers([this.withoutNullish(result)]).some((member) => filled.includes(member.id) ||
      this.listItemTypes(member).some((item) => filled.includes(item.id)))) return false;
    // The rows themselves, or a copy of them (`groupBy`'s record, `merge(todo, extra)`): followed where they are read. Data
    // the argument holds in its fields is not a copy of it (`values(todo)` lists its author with its text).
    const own = this.facts.carried(this.withoutNullish(this.checker.getTypeAtLocation(argument)));
    const got = this.withoutNullish(this.checker.getReturnTypeOfSignature(signature));
    return ![...this.heldTypenames(got), ...this.facts.carried(got)].some((name) => own.includes(name));
  }

  /**
   * A library's copy of schema data whose type the library computes from the data's (`merge(todo, { done: true })`,
   * ramda's `mergeRight`, remeda's `set(todo, 'done', true)`, typed `Merge<T, S>`, `O.Assign<L, [R]>`, a mapped type):
   * the declared result is built from a type parameter that an argument of one schema type fills, and the result the
   * call gets is an object whose properties are fields of that type, at least one, or properties of what the call is
   * handed beside it. Its fields are the argument's, read where they are read (`libraryResult`), and listing or
   * serializing it reads every one (`wholePart`). `'unrelated'` where the result is built from the data but the
   * checker reduces it to `any` or to an index signature, so nothing ties what is read of it to the data's fields
   * (TACTIQL1352 at the call, see `checkWholeReads`). Undefined for any other call. The data itself or a list of it
   * (`clone`, `sortBy`), `Pick<T, K>` and `Omit<T, K>` are `heldTypenames`'.
   */
  protected libraryCopy(call: Ast.CallExpression): readonly string[] | 'unrelated' | undefined {
    if (this.copies.has(keyOf(call))) return this.copies.get(keyOf(call));
    const found = this.libraryCopyUncached(call);
    this.copies.set(keyOf(call), found);
    return found;
  }

  /**
   * TACTIQL1352 for a library call whose result is built from schema data's type but typed so nothing ties it to the
   * data's fields (see `libraryCopy`): what is read of the result is not followed. Not where an error is already said
   * of the call.
   */
  private unrelatedCopy(call: Ast.CallExpression): void {
    const argument = call.arguments.find((each) => each.kind !== this.kind.SpreadElement && this.facts.direct(this.withoutNullish(this.typeAt(each))).length);
    if (!argument) return;
    // (Nor where one is said of the call: `get(todo, key)` with a key known only when it runs, TACTIQL1013.)
    const start = call.getStart(this.sourceFile);
    if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start < call.end && diagnostic.end > start)) return;
    const typenames = this.facts.direct(this.withoutNullish(this.typeAt(argument)));
    const text = this.shortText(argument);
    const operand = this.isPlainOperand(this.skipOuter(argument)) ? text : `(${text})`;
    const fields = this.fieldsToShow(typenames);
    const callee = this.calleeText(call);
    this.report('error', codes.libraryAny, argument,
      `"${text}" is ${typenames.join(' | ')} data handed to "${callee}", whose result is built from it but typed ` +
        `${this.checker.typeToString(this.withoutNullish(this.checker.getReturnTypeOfSignature(this.signatureOf(call))))}, which ties no field ` +
        'of it to the data: the compiler cannot see which fields are read of the result, and a field read would be missing at run time. ' +
        `Hand it the fields that are read of the copy as a plain object: { ${fields.map((field) => `${field}: ${operand}.${field}`).join(', ')} }.`,
      { recipe: 'copy-the-fields' });
  }

  private libraryCopyUncached(call: Ast.CallExpression): readonly string[] | 'unrelated' | undefined {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    // (Asked of the arguments first: most calls are handed no schema object.)
    // (A function written in place is no schema object.)
    const data = call.arguments.map((argument) => argument.kind === k.SpreadElement || this.isFunctionLiteral(this.skipOuter(argument)) ? []
      : this.facts.direct(this.withoutNullish(this.typeAt(argument))));
    if (!data.some((typenames) => typenames.length) || !this.isExternalCall(call)) return undefined;
    const signature = this.signatureOf(call);
    if (this.checker.isUnknownSignature(signature)) return undefined;
    const declaration = signature.declaration;
    if (!declaration || !isExternalPath(declaration.path)) return undefined;
    const resolved = declaration.resolve();
    if (!resolved) return undefined;
    const declared = this.facts.declaredSignature(resolved);
    const parameters = declared.typeParameters ?? [];
    if (!parameters.length) return undefined;
    const result = this.checker.getReturnTypeOfSignature(declared);
    if (this.facts.callSignaturesOf(this.withoutNullish(result)).length) return undefined;
    const got = this.withoutNullish(this.checker.getReturnTypeOfSignature(signature));
    if (this.facts.isList(got) || this.facts.callSignaturesOf(got).length || this.facts.direct(got).length) return undefined;
    for (let index = 0; index < call.arguments.length && index < declared.parameters.length; index++) {
      const typenames = data[index]!;
      if (!typenames.length) continue;
      const filled = parameters.filter((parameter) => this.typeMentions(this.facts.parameterType(declared, index), parameter, 0));
      if (!filled.some((parameter) => this.typeMentions(result, parameter, 0))) continue;
      if (got.flags & TypeFlags.Any) return 'unrelated';
      if (!(got.flags & (TypeFlags.Object | TypeFlags.Intersection))) continue;
      const properties = this.checker.getPropertiesOfType(got);
      if (!properties.length) return this.checker.getIndexInfosOfType(got).length ? 'unrelated' : undefined;
      if (properties.length > 64) continue;
      // (And what the call that made a curried one was handed: `merge({ seen: true })(todo)`.)
      const maker = this.skipOuter(call.expression);
      const beside = maker.kind === k.CallExpression ? (maker as Ast.CallExpression).arguments : [];
      const others = [...call.arguments.filter((other, at) => at !== index), ...beside]
        .filter((other) => other.kind !== k.SpreadElement).map((other) => this.typeAt(other));
      const field = (name: string) => typenames.every((typename) => !!this.schema.field(typename, name));
      const names = properties.map((property) => property.name).filter((name) => name !== '__typename');
      if (!names.some(field)) continue;
      if (names.every((name) => field(name) || others.some((other) => !!this.checker.getPropertyOfType(this.withoutNullish(other), name)))) return typenames;
    }
    return undefined;
  }

  /**
   * Schema data handed through `f.call(self, todo)`, `f.apply(self, [todo])` or `Reflect.apply(f, self, [todo])` to an
   * `f` the compiler cannot see into (QA13 #9): typed `Function` or `(...args: any[]) => any` is TACTIQL1007 (`reportBlind`),
   * typed any TACTIQL1160, as the direct call is. (A function of the project is followed, or TACTIQL1055: see `spreadCallees`.)
   */
  private checkIndirectCalls(calls: readonly CallLike[]): void {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    // (One already said of the data inside the literal, or of the literal: `{ item: todo }` is reported at `todo`.)
    const reported = (expression: Ast.Node) => this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' &&
      diagnostic.start < expression.end && diagnostic.end > expression.getStart(this.sourceFile));
    for (const node of calls) {
      if (node.kind !== k.CallExpression) continue;
      const call = node as Ast.CallExpression;
      const member = this.calleeMember(call.expression);
      const indirect = member?.name === 'call' || member?.name === 'apply';
      // A copy or a literal holding the data, handed to a callee typed `Function` (`consumer({ ...todo })`): a literal
      // argument is taken apart into what it holds before `sinkInput` sees it.
      const literals: Ast.Node[] = [];
      for (const argument of call.arguments) {
        const value = this.skipOuter(argument.kind === k.SpreadElement ? (argument as Ast.SpreadElement).expression : argument);
        if (value.kind === k.ObjectLiteralExpression || value.kind === k.ArrayLiteralExpression) literals.push(value);
      }
      if (!indirect && !literals.length) continue;
      if (call.arguments.length && this.blindCallee(this.skipOuter(call.expression))) {
        for (const value of literals) {
          const found = this.copiedData(value);
          if (found.length && !reported(value)) this.reportBlind(this.skipOuter(call.expression), value, found);
        }
        continue;
      }
      if (!indirect) continue;
      const invoked = this.invokedBy(call);
      if (!invoked) continue;
      const reflect = member.receiver.kind === k.Identifier && (member.receiver as Ast.Identifier).text === 'Reflect';
      const handed = invoked.args ?? (reflect ? call.arguments.slice(2, 3) : call.arguments.slice(1, 2));
      const data = handed.flatMap((expression) => {
        const value = expression.kind === k.SpreadElement ? (expression as Ast.SpreadElement).expression : expression;
        const carried = this.carriedAt(value);
        const found = carried.length ? [...carried] : this.copiedData(value);
        return found.length ? [{ expression: value, found }] : [];
      });
      if (!data.length) continue;
      const fn = this.skipOuter(invoked.fn);
      if (this.blindCallee(fn)) {
        for (const { expression, found } of data) this.reportBlind(fn, expression, found);
        continue;
      }
      if (!(this.typeAt(fn).flags & TypeFlags.Any)) continue;
      const name = this.shortText(fn);
      const how = reflect ? 'Reflect.apply()' : `.${member.name}()`;
      this.report('error', codes.typedAny, call,
        `"${name}" is typed any here (${this.whyAny(fn)}) and is handed schema data through ${how}, "${this.shortText(data[0]!.expression)}": ` +
          'typed any, what it reads cannot be followed back to the query, so those fields are not fetched. ' +
          `Give "${name}" a type that says what it reads (fix the import, declare the module's types, or annotate it), or read the fields before the call and hand those.`,
        { recipe: 'type-callee' });
    }
  }

  /** Something passed where the callee has no fragment slot: the place it lands decides what to select. */
  private sinkInput(input: Input, context: SinkContext): void {
    // `setSelected(todo)` of a state the compiler follows: what is read through the state is selected where it is read.
    if (context.node.kind === this.kind.CallExpression && this.followedSetter((context.node as Ast.CallExpression).expression)) return;
    // Landing in a rest parameter of the project's: what the function reads of its items is one
    // TACTIQL1001 there, saying how to pass the list (see `restParameterWhy`).
    // (Also where the checker names no function, a function a value of the project is, `const memoPick = memo(pick)`.)
    const called = context.fn ?? (context.node.kind === this.kind.CallExpression && input.name === undefined && this.carriedAt(input.expression).length
      ? this.onlyFunctionCalled(context.node as Ast.CallExpression) : undefined);
    const rest = called?.parameters.findIndex((parameter) => !!parameter.dotDotDotToken) ?? -1;
    if (rest >= 0 && input.index >= rest && !isExternalPath(called!.getSourceFile().fileName) && (context.fn || this.genericRest(called!.parameters[rest]!))) {
      // Typed by a type parameter (`...items: T[]`, `...args: A`), the body says nothing of the data: its items followed
      // as a list where the type is a list of the function's own (see `followGeneric`), else said here.
      if (context.node.kind === this.kind.CallExpression && called!.body && input.name === undefined && !input.nested && this.carriedAt(input.expression).length &&
          this.genericRest(called!.parameters[rest]!)) {
        if (this.followGeneric(input, context.node as Ast.CallExpression, called!)) {
          this.indexedInputs.add(keyOf(input.expression));
          return;
        }
        const parameter = called!.parameters[rest]!;
        // Handed on whole, `fn(...args)` of a function the factory around it is given (`memo(pick)`, `debounce(log)`): what
        // each function bound there reads, a generic one followed with this call's arguments, a typed one as for any call.
        // (A generic one not followed to the end, or reached past other parameters, is said below.)
        const bound = this.forwardedTo(parameter, called!);
        if (bound) {
          let followed = true;
          for (const fn of bound) {
            if (!fn.body || !this.genericFlow(fn, input.index - rest, true)) continue;
            if (rest !== 0 || !this.followGeneric(input, context.node as Ast.CallExpression, fn)) followed = false;
          }
          if (followed) return;
        }
        this.report('error', codes.slotNotTraceable, input.expression,
          `"${this.text((context.node as Ast.CallExpression).expression)}" takes "${this.text(input.expression)}" in its rest parameter "${this.shortText(parameter.name)}", ` +
            `typed by a type parameter, and the compiler does not follow what it does with the arguments there, so what is read of the data there is not ` +
            `fetched. Read the fields before the call, or pass the data to a parameter of its own.`,
          { recipe: 'type-with-fields' });
      }
      return;
    }
    // A property the callee's type only has through an index signature (`Record<string, X>`)
    // has no declared type of its own; the checker's contextual type is the signature's.
    const expected = this.expectedAt(context, input.index, input.name, input.expression) ??
      (input.name !== undefined ? this.checker.getContextualType(input.expression as Ast.Expression) : undefined);
    const carried = this.carriedAt(input.expression);
    // A callee typed `Function` or `(...args: any[]) => any`: whatever else is read of the data, not what it reads. A copy
    // of the data (`{ ...todo }`, a rest pattern's) or an object holding it is the data handed to it (QA13 #9).
    const handed = carried.length ? carried : !context.fn && this.isCallLike(context.node) ? this.copiedData(input.expression) : [];
    if (handed.length && !context.fn && this.isCallLike(context.node) && this.reportBlind(context.node.expression, input.expression, handed)) return;
    if (!expected) {
      if (carried.length && this.isCallLike(context.node) && !this.checker.isUnknownSignature(this.signatureOf(context.node))) {
        // A reason that says what to do (a higher-order component, a type guard) is the whole message.
        if (this.unseen(context).endsWith('.')) {
          this.report('error', codes.slotNotTraceable, input.expression,
            `Cannot see what reads the ${carried.join(' | ')} data passed as "${this.text(input.expression)}": ${this.unseen(context)}`,
            { recipe: this.unseenRecipe(this.unseen(context)) });
        } else {
          // No parameter takes it (a type error first): whatever reads it reads all of it, as an argument too many does.
          this.serializedIn(input.expression, 0);
        }
      }
      return;
    }
    if (carried.length && context.fn?.body && context.node.kind === this.kind.CallExpression && input.name === undefined &&
        (expected.flags & this.host.backend.sync.TypeFlags.TypeParameter || !this.isLoose(expected) && this.isErased(expected)) &&
        this.facts.direct(this.typeAt(input.expression)).length &&
        this.selectIndexedParameter(input, context.node as Ast.CallExpression, context.fn)) {
      this.indexedInputs.add(keyOf(input.expression));
      return;
    }
    // Handed to a function of the project at a position of its type parameters (`pluck(todos, 'done')` of `pluck<T, K extends
    // keyof T>(items: readonly T[], key: K)`): what its body reads of each item, by the keys this call gives (see `followGeneric`).
    // A callee that may be one of several generic functions of the project (`const fn = flag ? pick : other; fn(todos,
    // 'text')`, where the checker names one of them): each followed, and the data needs nothing else here only when every
    // one is accounted for.
    const several = carried.length && context.node.kind === this.kind.CallExpression && input.name === undefined && !input.nested &&
      (!context.fn || (!!context.fn.typeParameters?.length && !this.namesItsFunction(context.node as Ast.CallExpression, context.fn)))
      ? this.genericCallees(context.node as Ast.CallExpression, input.index) : undefined;
    if (!several && carried.length && context.fn?.body && context.node.kind === this.kind.CallExpression && input.name === undefined && !input.nested &&
        this.followGeneric(input, context.node as Ast.CallExpression, context.fn)) {
      this.indexedInputs.add(keyOf(input.expression));
      return;
    }
    if (several) {
      const fns = several;
      {
        let all = true;
        for (const fn of fns) all = this.followGeneric(input, context.node as Ast.CallExpression, fn) && all;
        if (all) {
          this.indexedInputs.add(keyOf(input.expression));
          return;
        }
      }
    }
    // Handed to a library at a position of a type parameter (`sortBy<T>(collection: List<T>, ...)`): what it reads of the
    // data is what the call's other positions of that parameter name (see `libraryKeys`).
    // Handed to a form a package makes of it (react-hook-form's `useForm`, `reset`): see `formInput`.
    if (!context.fn && this.formInput(input, context)) return;
    if (!context.fn) this.filledKeys(input, context);
    if (!context.fn && this.libraryKeys(input, context)) return;
    // Handed to a library where its type lets it read anything (`data: any[]`, `value: unknown`): see `libraryReadsAnything`.
    if (!context.fn && this.libraryReadsAnything(input, context, expected)) return;
    if (expected.flags & this.host.backend.sync.TypeFlags.Any && !input.nested?.length && this.anyParameter(context, input.index, input.expression, { prop: input.name })) return;
    // Handed to a function or component of the project at a place typed loosely (`unknown`, `object`, `{}`): followed into
    // its body, which decides (see `followLoose`).
    if ((carried.length || this.looseData(input.expression).length) && this.followLoose(input, context)) return;
    // (Data that only its loose type hid until here, `todos as unknown`: said above where it goes, or nowhere, as before.)
    if (!carried.length && !this.mayHoldSchema(input.expression)) return;
    // Data a member, a tuple's element or a list's item holds where the parameter types it any or unknown (`key(pair)`
    // with `pair: readonly [any, number]` is TACTIQL1160; `(pair[0] as { text: string })` with unknown selects text), as
    // handed by name (`selectHanded`).
    const given = this.withoutNullish(this.typeAt(input.expression));
    if (context.fn?.body && input.name === undefined && this.isCallLike(context.node) && !this.isLoose(expected) && !this.facts.direct(given).length) {
      if (this.holdsInMembers(given) && this.anyStands(expected, given) && this.anyParameter(context, input.index, input.expression)) return;
      if (this.looseAt(given, expected, 0)) {
        const targets = this.rowTargets(this.resolve(input.expression));
        this.selectHanded(context.node, targets, given, expected, context.fn, this.host.entryFor(context.fn), input.index, [], input.expression, 0);
        return;
      }
    }
    // A parameter typed unknown that the function casts to what it reads (`(todo as { text: string }).text`): that is selected.
    const casts = carried.length && input.name === undefined && context.fn && this.isLoose(expected) ? this.castTypesOfParameter(context.fn, input.index) : [];
    for (const cast of casts) this.sink(input.expression, cast, undefined);
    if (casts.length) return;
    // A prop of a component of this module that spreads its props whole into a package's element (`<DataGrid {...props} />`):
    // there what it hands on is said (`spreadPassThrough`), so one cause is said once. Not into a component the code is given
    // (`<Inner {...props} />` of a higher-order component), where nothing says it.
    if (input.name !== undefined && context.fn && !this.isCallLike(context.node) && this.spreadsParameter(context.fn, input.index)) return;
    this.sink(input.expression, expected, this.unseen(context));
  }

  /**
   * Whether a function of this module spreads a parameter whole (`{...props}`), by its name, as the attributes of a
   * package's element (`tagComponent`), where `spreadPassThrough` says what it cannot see of it.
   */
  private spreadsParameter(fn: FnNode, index: number): boolean {
    const k = this.kind;
    const name = fn.parameters[index]?.name;
    if (!fn.body || name?.kind !== k.Identifier || fn.getSourceFile().fileName !== this.file) return false;
    const text = (name as Ast.Identifier).text;
    let found = false;
    const visit = (node: Ast.Node): void => {
      if (found) return;
      if (node.kind === k.JsxSpreadAttribute &&
        this.skipOuter((node as Ast.JsxSpreadAttribute).expression).kind === k.Identifier &&
        (this.skipOuter((node as Ast.JsxSpreadAttribute).expression) as Ast.Identifier).text === text &&
        this.packageCode(node.parent.parent as CallLike)) {
        found = true;
        return;
      }
      node.forEachChild(visit);
    };
    visit(fn.body);
    return found;
  }

  /**
   * Schema data handed to code outside the project at a position whose declared type is built from a type parameter
   * `T` of the signature the call resolves to (`sortBy<T>(collection: List<T>, ...iteratees)`, `useReactTable<TData>({
   * data: TData[], columns })`): the library's own types say it does not know the fields, so it reaches them only through
   * what the same call hands it in terms of `T`. A function there is called with the data (followed as any callback);
   * a string at a key position of `T` names a field (a dotted one a path), selected on the data: `T` or a type parameter
   * tied to it through a type alias (`TPath` of `GetFieldType<TObject, TPath>`), `keyof T`, an alias applied to `T`
   * (`ListIteratee<T>`, `DeepKeys<TData>`), a list of those; an object literal whose type maps over `T` names its keys.
   * A string there whose value is not known until the program runs is TACTIQL1013. True when the input is at such a
   * position (then nothing else selects on it here); false when it is not, for `sink`.
   */
  /**
   * Data at a position of a call out of sight typed by its own type parameters, each constrained to an object type that
   * names fields (`<T extends { done: boolean }>(rows: readonly T[])`, `<T extends { text: string; author?: { todos?: T[] } }>`):
   * selected as the position typed by the constraints themselves is (see `selectExpected`, which reads a type parameter
   * as its constraint, inside the constraint too). A type parameter constrained to nothing that names a field (`object`,
   * `{}`, `unknown`, an index signature alone, a union) leaves the position as it was.
   */
  private constraintFields(at: readonly Sync.Type[], own: readonly number[], targets: readonly Target[], site: Ast.Node, context: SinkContext): void {
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    const found = new Map<number, Sync.Type>();
    const visit = (type: Sync.Type, depth: number): void => {
      if (depth > 6) return;
      if (type.isTypeParameter()) {
        if (own.includes(type.id)) found.set(type.id, type);
        return;
      }
      if (type.flags & TypeFlags.UnionOrIntersection) {
        for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) visit(member, depth + 1);
      } else if (type.flags & TypeFlags.Object && (type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) {
        for (const argument of this.facts.typeArguments(type)) visit(argument, depth + 1);
      }
    };
    for (const type of at) visit(type, 0);
    if (!found.size) return;
    // (Named in an intersection or a union too: `Base & { text: string }`, `{ done: boolean } | { text: string }`. A union
    // one of whose members names nothing, or is a list, `Record<string, X> | readonly X[]`, is not: see AP-b's rule. A member
    // no row can be, `undefined`, a string, a function with no fields, is passed over: `{ done: boolean } | undefined`.)
    const noRow = (type: Sync.Type) => !!(type.flags & (TypeFlags.Undefined | TypeFlags.Null | TypeFlags.Void | TypeFlags.StringLike |
      TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike | TypeFlags.ESSymbolLike)) || (!!(type.flags & TypeFlags.Object) &&
      !this.checker.getPropertiesOfType(type).length && this.checker.getSignaturesOfType(type, this.host.backend.sync.SignatureKind.Call).length > 0);
    const names = (type: Sync.Type, depth: number): boolean => {
      if (type.flags & TypeFlags.Object) {
        return !(depth && (this.facts.isArray(type) || this.checker.isTupleType(type))) && this.checker.getPropertiesOfType(type).length > 0;
      }
      if (depth >= 4) return false;
      if (type.flags & TypeFlags.Union) {
        const members = (type as Sync.UnionOrIntersectionType).getTypes().filter((member) => !noRow(member));
        return members.length > 0 && members.every((member) => names(member, depth + 1));
      }
      return !!(type.flags & TypeFlags.Intersection) && (type as Sync.UnionOrIntersectionType).getTypes().some((member) => names(member, depth + 1));
    };
    for (const parameter of found.values()) {
      const constraint = this.checker.getBaseConstraintOfType(parameter);
      if (!constraint || constraint.id === parameter.id || !names(constraint, 0)) return;
    }
    const unseen = this.unseen(context);
    for (const type of at) this.selectExpected(targets, type, site, unseen, 0);
  }

  /**
   * Rows put into a package's object the compiler follows (`fuse.add(todo)`, `fuse.setCollection(todos)` on
   * `const fuse = new Fuse(rows, { keys: ['text'] })`): the package reads of them what it reads of the rows it was made of,
   * by the keys the call that made it names. That call's keys (`libraryKeys`), selected on what is put in.
   */
  private filledKeys(input: Input, context: SinkContext): void {
    const k = this.kind;
    if (input.name !== undefined || input.nested?.length || input.held || context.node.kind !== k.CallExpression) return;
    const callee = this.skipOuter((context.node as Ast.CallExpression).expression);
    if (callee.kind !== k.PropertyAccessExpression) return;
    const arg = (context.node as Ast.CallExpression).arguments[input.index];
    if (!arg) return;
    // (Recorded where what holds the object is resolved.)
    let root: Ast.Node = this.skipOuter((callee as Ast.PropertyAccessExpression).expression);
    while (root.kind === k.PropertyAccessExpression) root = this.skipOuter((root as Ast.PropertyAccessExpression).expression);
    if (root.kind === k.Identifier) this.resolve(root);
    const madeBy = this.packageFills.get(keyOf(arg));
    if (!madeBy) return;
    const made = this.makingCall(madeBy);
    if (made.kind !== k.CallExpression && made.kind !== k.NewExpression) return;
    const given = arg.kind === k.SpreadElement ? (arg as Ast.SpreadElement).expression : arg;
    const value = this.resolve(given);
    if (value === CYCLE || !value.targets.length) return;
    // The rows it was made of: the argument typed by what it holds (`docs` of `new Fuse(docs, options)`).
    const held = this.facts.typeArguments(this.withoutNullish(this.typeAt(made)));
    const args = (made as Ast.CallExpression).arguments ?? [];
    const index = args.findIndex((each) => {
      const expected = this.checker.getContextualType(each as Ast.Expression);
      return !!expected && this.takesIn(expected, held, true, 0) === 'direct';
    });
    // (Made of none, `new MiniSearch<Todo>({ fields: ['text'] })`: its options, typed by what it holds, are walked whole.)
    if (index < 0 && !args.length) return;
    this.libraryKeys({ index: Math.max(index, 0), name: undefined, expression: index < 0 ? made : args[index]!, spread: false,
      held: { targets: value.targets, type: this.typeAt(given), text: this.shortText(given) } }, { node: made as CallLike, fn: undefined, entry: undefined });
  }

  private libraryKeys(input: Input, context: SinkContext): boolean {
    const k = this.kind;
    const node = context.node;
    if (input.nested?.length || input.spread) return false;
    // What this call has said (a renderer of another module, TACTIQL1055): then the fallback below does not say it again.
    const saidBefore = this.diagnostics.length;
    const signature = this.signatureOf(node);
    if (this.checker.isUnknownSignature(signature) || !signature.declaration) return false;
    const declaration = signature.declaration.resolve();
    if (!declaration) return false;
    let declared = this.facts.declaredSignature(declaration);
    let parameters = declared.typeParameters ?? [];
    // lodash/fp's curried forms (`fp.sortBy<Todo>('text')(todos)`): the data goes to the function an out-of-sight call
    // returned, typed by an alias or interface over that call's type parameter (`LodashSortBy1x1<T>`). The call that made
    // it names the keys: in the call, or a const of this module it is held in. One made where the data is not (another
    // module, a parameter, a composition of such calls) is refused by name (`curriedRefused`).
    // ramda's and remeda's (`prop('text')(todo)`, `pluck('text')(todos)`): the function is the declared result of the
    // function that made it (`prop<T, Key extends KeysOfUnion<T>>(key: Key): (data: T) => ...`), generic in that one's
    // type parameters or in its own (`<U extends { [P in K]?: unknown }>(obj: U) => U[K]`); followed so where the call
    // that made it names keys itself, and refused where its keys are in functions other calls made (`sortBy(prop('text'))`).
    let curried: Ast.CallExpression | undefined;
    let byAlias = false;
    if (node.kind === k.CallExpression) {
      const source = this.curriedSource((node as Ast.CallExpression).expression, 0);
      const owner = declaration.parent;
      const alias = !!owner && (owner.kind === k.TypeAliasDeclaration || owner.kind === k.InterfaceDeclaration);
      const made = !!owner && (owner.kind === k.FunctionDeclaration || owner.kind === k.MethodSignature || owner.kind === k.MethodDeclaration) &&
        same((owner as Ast.SignatureDeclaration).type, declaration);
      const ownerParameters = alias || made ? (owner as Ast.InterfaceDeclaration).typeParameters ?? [] : [];
      const composed = source?.call ? this.composedKeys(source.call).length > 0 : false;
      const named = !!source?.call && source.call.arguments.some((argument) => {
        const value = this.skipOuter(argument);
        return this.literalKey(value) !== undefined || (value.kind === k.ArrayLiteralExpression &&
          (value as Ast.ArrayLiteralExpression).elements.length > 0 && (value as Ast.ArrayLiteralExpression).elements.every((element) => this.literalKey(element) !== undefined));
      });
      if (!parameters.length || (made && (named || composed))) {
        if (source?.call && ownerParameters.length && !composed && (alias || named)) {
          parameters = [...parameters, ...ownerParameters.map((parameter) => this.checker.getTypeAtLocation(parameter).id)];
          curried = source.call;
          byAlias = alias;
        } else if ((source?.call && (!made || composed)) || (source?.from && ownerParameters.length)) {
          return this.curriedRefused(input, node as Ast.CallExpression, source);
        }
      }
    }
    // A class component generic in its props (`class Grid<TData> extends Component<GridProps<TData>>`): the element
    // resolves to the base class's constructor, whose type parameters are the base's (`Component<P, S, SS>`); the
    // class's own construct signature takes the props' (`new <TData>(props: GridProps<TData>)`), and its props are
    // walked as a generic function component's are.
    if (!this.isCallLike(node)) {
      const tag = this.withoutNullish(this.typeAt((node as Ast.JsxOpeningLikeElement).tagName));
      const generic = this.checker.getSignaturesOfType(tag, this.host.backend.sync.SignatureKind.Construct).find((each) => (each.typeParameters ?? []).length > 0);
      if (generic) {
        declared = generic;
        parameters = generic.typeParameters ?? [];
      }
    }
    if (!parameters.length) return false;
    const call = this.isCallLike(node);
    const position = (index: number, name: string | undefined): Sync.Type[] => {
      const type = this.facts.parameterType(declared, index);
      return name === undefined ? [type] : this.genericMember([type], name);
    };
    const at = position(input.index, call ? input.name : input.name ?? undefined);
    const own = parameters.filter((parameter) => at.some((type) => this.typeMentions(type, parameter, 0)));
    if (!own.length) return false;
    let targets = input.held?.targets ?? this.resolve(input.expression).targets;
    let rowsInside: Ast.Node | undefined;
    const given = input.held?.type ?? this.typeAt(input.expression);
    let item = this.withoutNullish(given);
    for (let depth = 0; depth < 3 && this.facts.isList(item); depth++) item = this.withoutNullish(this.listItemTypes(item)[0] ?? item);
    let typenames = this.facts.direct(item);
    // The rows inside objects the code made around them (react-select's groups, `options={[{ label: 'Todos', options: todos }]}`,
    // typed `readonly (Option | GroupBase<Option>)[]`): the library reaches them there, and reads them as it reads rows given whole.
    if (!input.held && !targets.length && !typenames.length && this.madeAround(this.writtenValue(input.expression), 0)) {
      const made = this.resolve(input.expression);
      const inside = made.members || made.lazy ? this.heldWithin(made, this.heldTypenames(given), input.expression, 0) : [];
      if (inside.length) {
        targets = inside;
        typenames = [...new Set(inside.flatMap((target) => this.schema.possibleTypes(target.set.type)))];
        // Named by the list of rows written in them (`todos`), whose items a fix maps.
        const visit = (at: Ast.Node): Ast.Node | undefined => {
          const named = at.parent?.kind === k.PropertyAssignment && same((at.parent as Ast.PropertyAssignment).name, at);
          if (!named && !same(at, input.expression) && [k.Identifier, k.PropertyAccessExpression, k.ElementAccessExpression, k.CallExpression].includes(at.kind) && this.facts.isList(this.withoutNullish(this.typeAt(at))) &&
            this.carriedAt(at).some((typename) => typenames.includes(typename))) return at;
          return at.forEachChild(visit);
        };
        rowsInside = visit(input.expression);
      }
    }
    // The rows as the messages name them: a spread's member by its way (`props.rows`).
    const rowsText = input.held?.text ?? this.shortText(rowsInside ?? input.expression);
    // Columns the code makes (literals, a column helper's calls, `useMemo` of them) handed beside the data: they hold no
    // data, and what they name or read of it is the data's, found by the walk of the data's input in the same call.
    if (!input.held && !targets.length && this.madeColumns(input.expression, 0) && this.callHasData(node, input)) return true;
    if (!targets.length || !typenames.length) return false;
    // A curried function's own parameter may also take an object (`List<T> | object` of lodash/fp): only a list is its `T`'s.
    if (curried && byAlias && !this.facts.isList(this.withoutNullish(given))) return false;
    // The fields the constraint of the data's type parameter names (`doneOnly<T extends { done: boolean }>(rows: T[])`):
    // what the same position typed by the constraint itself selects, `T` inside its own constraint read as it again.
    if (call && !input.name) this.constraintFields(at, own, targets, input.expression, context);
    // The type parameters a string names a field of the data through: `T`'s own, and those a type alias takes with one
    // of them (`GetFieldType<TObject, TPath>` in what `_.get` returns ties `TPath` to `TObject`).
    const tied = new Set<number>(own);
    const aliased: Sync.Type[][] = [];
    const collect = (type: Sync.Type | undefined, depth: number): void => {
      if (!type || depth > 4) return;
      const args = type.getAliasTypeArguments();
      if (args.length) aliased.push([...args]);
      for (const arg of args) collect(arg, depth + 1);
      if (type.flags & this.host.backend.sync.TypeFlags.UnionOrIntersection) {
        for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) collect(member, depth + 1);
      }
      // `string extends TPath ? any : GetFieldType<TObject, TPath>` (what `_.get` returns): both branches.
      if (type.isConditionalType()) for (const branch of [type.getTrueType(), type.getFalseType()]) collect(branch, depth + 1);
    };
    collect(this.checker.getReturnTypeOfSignature(declared), 0);
    for (let index = 0; index < declared.parameters.length; index++) collect(this.facts.parameterType(declared, index), 0);
    // And those constrained to an item of one (`U extends C[keyof C]` of ramda's `pluck<K extends keyof U, U, C>(prop: K,
    // collection: C)`), or to one itself: a key of `U` is a key of the data's items.
    const declaredParameters = new Map<number, Sync.TypeParameter>();
    const gather = (type: Sync.Type | undefined, depth: number): void => {
      if (!type || depth > 6) return;
      if (type.isTypeParameter()) {
        if (declaredParameters.has(type.id)) return;
        if (parameters.includes(type.id)) declaredParameters.set(type.id, type);
        gather(type.getConstraint(), depth + 1);
      } else if (type.isIndexType()) gather(type.getTarget(), depth + 1);
      else if (type.isIndexedAccessType()) {
        gather(type.getObjectType(), depth + 1);
        gather(type.getIndexType(), depth + 1);
      } else if (type.flags & this.host.backend.sync.TypeFlags.UnionOrIntersection) {
        for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) gather(member, depth + 1);
      }
    };
    for (let index = 0; index < declared.parameters.length; index++) gather(this.facts.parameterType(declared, index), 0);
    for (let round = 0; round < 3; round++) {
      for (const args of aliased) {
        if (!args.some((arg) => tied.has(arg.id))) continue;
        for (const arg of args) if (parameters.includes(arg.id)) tied.add(arg.id);
      }
      for (const [id, parameter] of declaredParameters) {
        const constraint = parameter.getConstraint();
        if (!constraint || tied.has(id)) continue;
        if (tied.has(constraint.id) || (constraint.isIndexedAccessType() && tied.has(constraint.getObjectType().id))) tied.add(id);
      }
    }
    // Each field path a key names, with the argument of the call that names it: the read is recorded there, so `why` and
    // `print --fields` give the key as the reason (the data itself may start where its own root read does).
    const names = new Map<string, Ast.Node>();
    let namingArgument: Ast.Node | undefined;
    const addName = (name: string) => { if (!names.has(name)) names.set(name, namingArgument ?? input.expression); };
    /** The string written in the code that names a path, where one does: a name that is no field is said there. */
    const writtenAt = new Map<string, Ast.Node>();
    /** Paths written as one string at a position known to take a key, not a value (see `walk`): a name in it that is no field and is near one is TACTIQL1019. */
    const certainKeys = new Set<string>();
    /** Strings at a name position known to take a key whose first name is no field: TACTIQL1019 where a field is near. */
    const unfielded = new Map<string, Ast.Node>();
    // The names written in a map of names to keys beside the rows (see `recordKeys`), and where the first one is.
    const recordNamed: string[] = [];
    let recordAt: Ast.Node | undefined;
    let insideRecords = false;
    /** Strings at key positions not known here: the value, and the members of it they are (`accessorKey` of `columns`). */
    const unknown: { value: Ast.Node; where: readonly string[] }[] = [];
    // Functions the library calls with the data, in a value the walk cannot open (see `typed`): what they read is not seen.
    const opaque: { value: Ast.Node; where: readonly string[] }[] = [];
    // What `typed` walked in this call: a library's types share their members' types (antd's ColumnType<T> holds ReactNode,
    // CSSProperties and itself in `children`), and walking each again on every path asked the checker millions of times.
    const typedSeen = new Set<string>();
    // A string at a member typed `string` (MUI's `field`, react-data-grid's `key`) that names a field of the data: selected
    // where it is written, at worst fetched and not read (`headerName: 'title'`). The members that named one, and values
    // there that are no literal (TACTIQL1013 where the same member names a field elsewhere, below).
    const plainNamed = new Set<string>();
    const plainOther: { name: string; value: Ast.Node; types: readonly Sync.Type[]; containers: readonly Sync.Type[] }[] = [];
    // A list of such strings (minisearch's `fields: string[]` of `Options<T>`): each string as one at that member, the member
    // naming fields where one of its strings names one. The member a list is walked for (`plainList`), and what is said at
    // the end: a string of such a member not known here or naming no field, and a list the walk does not see.
    let plainList: string | undefined;
    // (`single`: a member typed plain `string` in a value the walk cannot open, said after the functions it may hold.)
    // (`declared`: the member's declared type, named in the message only when one is said.)
    const listOther: { name: string; declared: Sync.Type | undefined; value: Ast.Node; why: 'unknown' | 'no-field'; whole: boolean; single?: boolean; seen?: boolean;
      containers?: readonly Sync.Type[] }[] = [];
    // A function the walk followed (a column's `render` written in place): what it reads is selected where it is read.
    let followedFunction = false;
    // Whether the call has a place that names a field of the data (a key of `T`, a member typed as a field name): only then
    // is writing the field there a fix (see the end).
    let keyPlace = false;
    // What an element is given beside the data that may name its fields (props typed by `T`, its children), and whether each
    // is written empty (`columns={[]}`): see the end.
    const beside: { value: Ast.Node; empty: boolean }[] = [];
    // (By the size of `tied` too: a curried form adds the parameters of the call that made it, below.)
    const mentions = new Map<string, boolean>();
    const mentionsTied = (type: Sync.Type): boolean => {
      const key = `${type.id}:${tied.size}`;
      let found = mentions.get(key);
      if (found === undefined) {
        const mentioned = (each: Sync.Type) => [...tied].some((parameter) => this.typeMentions(each, parameter, 0));
        // (Also a function typed in place, `on?: (record: T) => void`, which `typeMentions` does not open.)
        found = mentioned(type) || this.unionMembers([type]).some((member) => !!(member.flags & this.host.backend.sync.TypeFlags.Object) && this.facts.callSignaturesOf(member).some((signature) =>
          signature.parameters.some((_, index) => mentioned(this.facts.parameterType(signature, index))) || mentioned(this.checker.getReturnTypeOfSignature(signature))));
        mentions.set(key, found);
      }
      return found;
    };
    const visited = new Set<string>();
    // A position that names a property of the data by the declaration's shape: typed as a property name
    // (`string | number | symbol`, lodash's `PropertyName`, a list of them, `...props: Many<PropertyPath>[]` of `pick` on data
    // that may be null), a type parameter constrained to one (`path: K` with `K extends PropertyName` of `has`), or a plain
    // `string` where another overload of the same function takes a key or an iteratee of the data there (`iteratee?: string`
    // of `map`). Not any string: `setItem<T>(key: string, value: T)` names no field. Handed to the call itself, or an
    // element of a list handed there.
    const { TypeFlags } = this.host.backend.sync;
    const propertyName = (types: readonly Sync.Type[], depth = 0): boolean => {
      if (depth > 4) return false;
      const members = this.unionMembers(types);
      if (members.some((member) => member.flags & TypeFlags.String) && members.some((member) => member.flags & TypeFlags.Number) &&
        members.some((member) => member.flags & TypeFlags.ESSymbol)) return true;
      return members.some((member) => member.isTypeParameter() && !!member.getConstraint() && propertyName([member.getConstraint()!], depth + 1));
    };
    let currentCall: CallLike = node;
    const siblingKeys = (index: number): boolean => {
      const callee = this.isCallLike(currentCall) ? this.withoutNullish(this.typeAt((currentCall as Ast.CallExpression).expression)) : undefined;
      return (callee ? this.facts.callSignaturesOf(callee) : []).some((sibling) => {
        const own = new Set<number>(sibling.typeParameters ?? []);
        return own.size > 0 && index < sibling.parameters.length && this.keyPosition(this.facts.parameterType(sibling, index), own, 0);
      });
    };
    // `iteratee?: ((value: T) => number) | string` of `sumBy`: a string beside a function the data is handed to.
    const besideIteratee = (types: readonly Sync.Type[]): boolean => {
      const members = this.unionMembers(types);
      return members.some((member) => member.flags & TypeFlags.String) && members.some((member) => this.facts.callSignaturesOf(member).some((signature) =>
        signature.parameters.some((_, at) => [...tied].some((parameter) => this.typeMentions(this.facts.parameterType(signature, at), parameter, 0)))));
    };
    const namePosition = (types: readonly Sync.Type[], index?: number): boolean => propertyName(types) || besideIteratee(types) ||
      (index !== undefined && this.unionMembers(types).some((member) => member.flags & TypeFlags.String) && siblingKeys(index));
    const namedElements = new Set<string>();
    let argumentIndex: number | undefined;
    /** The name in this module of another module's list the walk is in (`columnDefs={importedColumns}`). */
    let entered: Ast.Node | undefined;
    // A library's type made of the interfaces of its features (`Row_Core<TFeatures, TData> & Row_RowSorting<...>`, TanStack
    // Table 9): what each holds.
    const heldIn = (type: Sync.Type): readonly string[] => type.flags & this.host.backend.sync.TypeFlags.Intersection
      ? [...new Set((type as Sync.UnionOrIntersectionType).getTypes().flatMap((member) => this.heldTypenames(member)))]
      : this.heldTypenames(type);
    /** Whether the library may call `fn`, given where it declares `declaredTypes`, with the items: by `fn`'s parameters, or the library's. */
    const takesItems = (fn: FnNode, declaredTypes: readonly Sync.Type[]): boolean =>
      fn.parameters.some((parameter) => heldIn(this.withoutNullish(this.typeAt(parameter.name))).some((typename) => typenames.includes(typename))) ||
      declaredTypes.some((declaredType) => this.facts.callSignaturesOf(this.withoutNullish(declaredType)).some((signature) =>
        signature.parameters.some((_, index) => [...tied].some((parameter) => this.typeMentions(this.facts.parameterType(signature, index), parameter, 0)))));
    /** As `takesItems`, or given where the library types it any. */
    const callsRows = (fn: FnNode, declaredTypes: readonly Sync.Type[]): boolean => fn.parameters.length > 0 && (takesItems(fn, declaredTypes) ||
      (declaredTypes.length > 0 && declaredTypes.every((each) => this.withoutNullish(each).flags & (TypeFlags.Any | TypeFlags.Unknown))));
    // What React renders where the library also takes a function (`footer?: ReactNode | ((options: Options<TValue>) =>
    // ReactNode)` of PrimeReact's DataTable): each other member of the union is one the functions return.
    const renderedSlot = (types: readonly Sync.Type[]): boolean => {
      const members = this.unionMembers(types).filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
      const functions = members.filter((member) => this.facts.callSignaturesOf(member).length > 0);
      if (!functions.length || functions.length === members.length || !members.some((member) => member.flags & TypeFlags.StringLike)) return false;
      const returned = new Set(functions.flatMap((member) => this.facts.callSignaturesOf(member)
        .flatMap((signature) => this.unionMembers([this.checker.getReturnTypeOfSignature(signature)]).map((each) => each.id))));
      return members.every((member) => functions.includes(member) || returned.has(member.id));
    };
    /**
     * A map of names to keys written beside the rows, typed by the package as strings under any name (chart.js's dataset
     * `parsing: { xAxisKey: 'text', yAxisKey: 'done' }`, `{ [key: string]: string }`): the package reads each item by its
     * values. It is a place for keys only where each value written out names a field or is near one: a record of other
     * strings (class names, labels) is not, and its values select nothing and say nothing. Where it is, each value is a key
     * there, as any other: a field path selected, a near miss TACTIQL1019, one known only when the program runs TACTIQL1013.
     */
    const recordKeys = (initializer: Ast.Node, declaredType: readonly Sync.Type[], path: readonly string[], depth: number): boolean => {
      const record = this.skipOuter(initializer);
      if (record.kind !== k.ObjectLiteralExpression || !declaredType.length || !this.keyRecord(declaredType)) return false;
      const values = (record as Ast.ObjectLiteralExpression).properties.flatMap((property) =>
        property.kind === k.PropertyAssignment ? [this.skipOuter((property as Ast.PropertyAssignment).initializer)] : []);
      const texts = values.flatMap((value) => value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral ? [(value as Ast.StringLiteral).text] : []);
      const fieldOrNear = (text: string) => typenames.some((typename) => !!this.schema.field(typename, text.split('.')[0]!)) ||
        !!this.misspeltNear(typenames, [text.split('.')[0]!], 0, item);
      if (!texts.length || !texts.every(fieldOrNear)) return false;
      recordNamed.push(...texts.map((text) => text.split('.')[0]!));
      recordAt ??= record;
      keyPlace = true;
      for (const value of values) walk(value, [], true, false, path, depth + 1);
      return true;
    };
    const walk = (expression: Ast.Node, type: readonly Sync.Type[], keyed: boolean, mapped: boolean, path: readonly string[], depth: number): void => {
      const value = this.skipOuter(expression);
      // Deeper than the walk takes values apart (a helper's columns in a group's columns in a helper's): what its type says
      // it holds at each key position, as for any value not written out here, never nothing.
      if (depth > 8) {
        // (A function written there is followed as at any depth: what it reads walks no further.)
        if (this.isFunctionLiteral(value)) {
          if (!this.handlerType(type)) followedFunction = true;
          untied(value as FnNode, type);
        } else typed(this.typeAt(value), type, keyed, path, value, [], 0);
        return;
      }
      const named = !path.length && (depth === 0 ? namePosition(type, argumentIndex) : namedElements.has(keyOf(value)) && namePosition(type));
      if (same(value, this.skipOuter(input.expression))) {
        // Rows inside objects the code made around them (`data={{ datasets: [{ data: todos, parsing: {...} }] }}`): the
        // maps of names to keys in the object that holds them, beside them.
        const holder = rowsInside?.parent;
        if (holder && !insideRecords && (holder.kind === k.PropertyAssignment || holder.kind === k.ShorthandPropertyAssignment) &&
          holder.parent?.kind === k.ObjectLiteralExpression) {
          insideRecords = true;
          for (const property of (holder.parent as Ast.ObjectLiteralExpression).properties) {
            if (property === holder || property.kind !== k.PropertyAssignment) continue;
            const initializer = (property as Ast.PropertyAssignment).initializer;
            const contextual = this.checker.getContextualType(initializer as Ast.Expression);
            if (contextual) recordKeys(initializer, [contextual], [], depth);
          }
        }
        return;
      }
      // A map of names to keys given beside the rows as a prop or an argument of its own.
      if (depth === 0 && recordKeys(value, type, path, depth)) return;
      // A string or an element written there, in place or in a const, is what it shows: no key, no function it calls. (A
      // value that may hold a function is walked as any other.)
      if ((value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral || value.kind === k.TemplateExpression ||
        value.kind === k.JsxElement || value.kind === k.JsxSelfClosingElement || value.kind === k.JsxFragment) && renderedSlot(type)) return;
      if (this.isFunctionLiteral(value)) {
        // Handed to the call itself, it is a callback, which `callbackAt` gives what is passed beside it (followed there).
        // What it reads is how the library reads the data only where it returns a value (a label, a cell); a handler
        // (`onSubmit: (values) => void`) is given the data, which the library reads as well (see `handlerType`).
        if (!this.handlerType(type)) followedFunction = true;
        if (depth > 0) untied(value as FnNode, type);
        return;
      }
      const key = keyed || type.some((each) => this.keyPosition(each, tied, 0));
      if (key) keyPlace = true;
      if (value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral) {
        const text = (value as Ast.StringLiteral).text;
        // Known to be a key, not a value that may be data (the value of lodash's `[key, value]` pair): the string itself
        // at the position, not an item of a list there. One that names no field is said where a field is near (TACTIQL1019).
        const sure = (key || named) && !this.inList(value);
        if (key) {
          addName([...path, text].join('.'));
          if (!writtenAt.has([...path, text].join('.'))) writtenAt.set([...path, text].join('.'), value);
          if (sure) certainKeys.add([...path, text].join('.'));
        }
        // At a name position (lodash's `map(todos, 'author.name')` resolves to `iteratee?: string`, a dotted path being no
        // `keyof T`): a field path of the data, read by name, where it starts with a field. At worst fetched and not read.
        else if (named && typenames.some((typename) => this.schema.field(typename, text.split('.')[0]!))) {
          addName(text);
          if (sure) {
            certainKeys.add(text);
            if (!writtenAt.has(text)) writtenAt.set(text, value);
          }
        } else if (sure && !unfielded.has(text)) unfielded.set(text, value);
        return;
      }
      if (value.kind === k.ArrayLiteralExpression && plainList !== undefined) {
        const name = plainList;
        plainList = undefined;
        const declared = listOther.find((each) => each.name === name)?.declared;
        const other: Ast.Node[] = [];
        let found = false;
        for (const each of (value as Ast.ArrayLiteralExpression).elements) {
          // (`[...more]`: what it holds is not seen here.)
          if (each.kind === k.SpreadElement) {
            listOther.push({ name, declared, value: each, why: 'unknown', whole: true });
            continue;
          }
          const inner = this.skipOuter(each);
          const text = inner.kind === k.StringLiteral || inner.kind === k.NoSubstitutionTemplateLiteral ? (inner as Ast.StringLiteral).text : undefined;
          if (text !== undefined && typenames.some((typename) => this.schema.field(typename, text.split('.')[0]!))) {
            found = true;
            const named = [...path, text].join('.');
            if (!names.has(named)) names.set(named, inner);
          } else other.push(inner);
        }
        if (found) plainNamed.add(name);
        for (const inner of other) {
          const literal = inner.kind === k.StringLiteral || inner.kind === k.NoSubstitutionTemplateLiteral;
          listOther.push({ name, declared, value: inner, why: literal ? 'no-field' : 'unknown', whole: false });
        }
        return;
      }
      if (value.kind === k.ArrayLiteralExpression) {
        const elements = (value as Ast.ArrayLiteralExpression).elements;
        const element = this.genericElement(type);
        // A list at a name position (`pick(todo, ['done'])`, typed `Many<PropertyPath>`): its elements are names too.
        const namedList = named || (!path.length && depth === 0 && namePosition(element));
        for (const each of elements) {
          const inner = this.skipOuter(each.kind === k.SpreadElement ? (each as Ast.SpreadElement).expression : each);
          if (namedList) namedElements.add(keyOf(inner));
          walk(inner, namedList && !element.length ? type : element, key, false, path, depth + 1);
        }
        // A list of strings at a key or name position may be a path (`_.get(todo, ['author', 'name'])`): that too.
        const texts = elements.map((each) => this.literalKey(each));
        if ((key || namedList) && texts.length > 1 && texts.every((text) => text !== undefined) &&
          (key || typenames.some((typename) => this.schema.field(typename, texts[0]!)))) addName([...path, ...texts].join('.'));
        return;
      }
      if (value.kind === k.ObjectLiteralExpression) {
        for (const property of (value as Ast.ObjectLiteralExpression).properties) {
          if (property.kind === k.SpreadAssignment) {
            walk((property as Ast.SpreadAssignment).expression, type, keyed, mapped, path, depth + 1);
            continue;
          }
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          const initializer = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
            : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
          if (name === undefined || !initializer) continue;
          const declaredType = mapped ? [] : this.genericMember(type, name);
          // (Beside the rows in the object that holds them, `plot({ data: todos, parsing: {...} })`: see `recordKeys`.)
          if ((value as Ast.ObjectLiteralExpression).properties.some((other) => other.kind === k.PropertyAssignment &&
            same(this.skipOuter((other as Ast.PropertyAssignment).initializer), this.skipOuter(input.expression))) &&
            recordKeys(initializer, declaredType, path, depth)) continue;
          // A key of an object whose type maps over `T` (lodash's `PartialShallow<T>`, `{ done: true }`): a field, and
          // the keys of an object written as its value are fields under it.
          if (mapped || (!declaredType.length && type.some((each) => this.keyPosition(each, tied, 0)))) {
            addName([...path, name].join('.'));
            if (this.skipOuter(initializer).kind === k.ObjectLiteralExpression) walk(initializer, [], false, true, [...path, name], depth + 1);
            // A function there (`filterFn: (row) => row.original.done` where the definition's type is made of mapped feature
            // types, TanStack Table 9) is called with the rows all the same: followed as any other.
            else if (this.isFunctionLiteral(this.skipOuter(initializer))) walk(initializer, [], false, false, path, depth + 1);
            continue;
          }
          // (A member that is a list of them alone, `fields: string[]`, is the walk's below, see `plainList`; this one takes a
          // name, or a name or a path of them as a list, a Fuse key's `name: string | string[]`.)
          const keyMember = declaredType.length > 0 && declaredType.every((each) => this.plainKeyType(each) || this.keyOrKeyList(each)) &&
            !declaredType.some((each) => this.keyPosition(each, tied, 0));
          if (keyMember) keyPlace = true;
          if (keyMember && !declaredType.every((each) => this.plainKeyList(each))) {
            const inner = this.skipOuter(initializer);
            const text = inner.kind === k.StringLiteral || inner.kind === k.NoSubstitutionTemplateLiteral ? (inner as Ast.StringLiteral).text : undefined;
            // A list of strings where the member takes one (papaparse's `fields: ['text']`, a Fuse key's `name: ['author',
            // 'name']`): each that names a field, and the path they make where each step is one. At worst fetched and not read.
            const texts = text === undefined && inner.kind === k.ArrayLiteralExpression && declaredType.some((each) => this.keyOrKeyList(each))
              ? (inner as Ast.ArrayLiteralExpression).elements.map((element) => this.literalKey(element)) : undefined;
            if (text !== undefined && typenames.some((typename) => this.schema.field(typename, text.split('.')[0]!))) {
              plainNamed.add(name);
              const named = [...path, text].join('.');
              if (!names.has(named)) names.set(named, inner);
            } else if (texts?.length && texts.every((each) => each !== undefined)) {
              (inner as Ast.ArrayLiteralExpression).elements.forEach((element, index) => {
                const each = texts[index]!;
                if (!typenames.some((typename) => this.schema.field(typename, each.split('.')[0]!))) return;
                plainNamed.add(name);
                const named = [...path, each].join('.');
                if (!names.has(named)) names.set(named, element);
              });
              if (texts.length > 1 && this.fieldPath(typenames, texts as string[])) {
                const named = [...path, ...texts].join('.');
                if (!names.has(named)) names.set(named, inner);
              }
            } else if (text === undefined && !this.isFunctionLiteral(inner)) {
              // Any other value, by the rules of a package element's props (`childColumns`): the fields a union of string
              // literals names, nothing for one that cannot carry a field name, and a string known only when the program
              // runs is `unaccounted` (said at the end).
              const prop = this.childProp(call ? undefined : node as Ast.JsxOpeningLikeElement, '', type, new Set(), name, initializer);
              const sorted = childColumns([{ component: '', props: [prop] }], (field) => typenames.some((typename) => !!this.schema.field(typename, field)));
              for (const { path: field } of sorted.keys) {
                plainNamed.add(name);
                const named = [...path, field].join('.');
                if (!names.has(named)) names.set(named, inner);
              }
              if (sorted.unaccounted.length || sorted.opaque.length) plainOther.push({ name, value: inner, types: declaredType, containers: type });
            }
          }
          if (declaredType.length && declaredType.every((each) => this.plainKeyList(each)) && !declaredType.some((each) => this.keyPosition(each, tied, 0))) {
            const outer = plainList;
            plainList = name;
            listOther.push({ name, declared: declaredType[0], value: initializer, why: 'unknown', whole: true });
            walk(initializer, declaredType, false, false, path, depth + 1);
            // (Seen: the list as written, here or in a const. Not: a parameter, a call's result.)
            if (plainList === undefined) listOther.splice(listOther.findIndex((each) => each.whole && same(each.value, initializer)), 1);
            plainList = outer;
            continue;
          }
          walk(initializer, declaredType, false, false, path, depth + 1);
        }
        return;
      }
      if (value.kind === k.Identifier) {
        // A const, of this module or another (`import { columns } from './columns'`, see `importedRegistry`): its value as
        // written, where no module changes what it holds (the host's `listWriter`); else what its type says, below.
        const declaration = this.declarationOf(value);
        const variable = declaration?.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
          ? declaration as Ast.VariableDeclaration : undefined;
        const initializer = !variable ? undefined
          : variable.getSourceFile().fileName === this.file ? (this.host.listWriter(variable) ? undefined : variable.initializer)
          : this.importedRegistry(variable);
        // A function of the project named there (`cell: renderText`, `cellRenderer: DoneCell`), declared or held in a const,
        // whose parameters reach the items through the library's types (`renderText(info: CellContext<Todo>)`), or given
        // where the library types it any. One that takes an item itself is a function handed with the data, which the
        // analysis follows (or refuses) where it is handed.
        const given = declaration?.kind === k.FunctionDeclaration ? declaration as FnNode
          : variable?.initializer && this.isFunctionLiteral(this.skipOuter(variable.initializer)) ? this.skipOuter(variable.initializer) as FnNode : undefined;
        const takesItem = !!given?.body && !isExternalPath(given.getSourceFile().fileName) &&
          given.parameters.some((parameter) => this.facts.direct(this.withoutNullish(this.typeAt(parameter.name))).length > 0);
        // (One that takes an item itself is followed where it is handed, `spreadsByReference`: a function beside the data. So is
        // one given at a prop or member whose every read of the data the package's type hands it, `spreadHandedByName`.)
        if ((takesItem || (depth === 0 && given?.kind === k.FunctionDeclaration && this.followedByName(node, value, given))) && !this.handlerType(type)) {
          followedFunction = true;
        }
        if (depth > 0 && given?.body && !takesItem && !isExternalPath(given.getSourceFile().fileName)) {
          // Of this module: followed as one written in place, and said where it is given.
          if (given.getSourceFile().fileName === this.file) {
            untied(given, type, value);
            return;
          }
          // Of another module: what it reads of the rows is not followed into its module (where nothing calls it with
          // them), so TACTIQL1055 at the name, when the library may call it with them.
          if (callsRows(given, type)) {
            const once = `untied:${keyOf(node)}:${keyOf(value)}`;
            if (!this.reportedKeys.has(once)) {
              this.reportedKeys.add(once);
              const callee = this.shortText(call ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
              const property = value.parent?.kind === k.PropertyAssignment || value.parent?.kind === k.ShorthandPropertyAssignment
                ? this.nameOfProperty((value.parent as Ast.PropertyAssignment).name) : undefined;
              const text = this.shortText(value);
              this.report('error', codes.callbackUnbound, value,
                `"${text}" is a function of another module, given${property === undefined ? '' : ` as "${property}"`} to "${callee}", ` +
                  `which calls it with the rows of "${rowsText}": what it reads of them is not followed into its ` +
                  `module, so it would not be fetched. Write it in this module${property === undefined ? '' : ` (${property}: (...) => ...)`}, ` +
                  'where what it reads is followed, or hand the library plain rows of the fields it needs.',
                { recipe: 'pass-function-written' });
            }
            return;
          }
        }
        if (initializer && !visited.has(keyOf(initializer))) {
          visited.add(keyOf(initializer));
          // Another module's list: what its functions cannot have followed is said at the name that hands it, here.
          const outer = entered;
          if (initializer.getSourceFile().fileName !== this.file) entered ??= value;
          walk(initializer, type, keyed, mapped, path, depth + 1);
          entered = outer;
          return;
        }
      }
      const memo = value.kind === k.CallExpression ? this.memoValue(value as Ast.CallExpression) : undefined;
      if (memo) {
        walk(memo, type, keyed, mapped, path, depth + 1);
        return;
      }
      if (value.kind === k.CallExpression && this.libraryColumn(value as Ast.CallExpression, (argument) => walk(argument, [], true, false, path, depth + 1),
        (argument, declared, ties) => {
          // The helper's own data type (`TData` of `ColumnHelper<TFeatures, TData>`), where it is the rows' type: a key of it
          // in what the argument holds (`helper.columns([{ accessorKey: 'author.name' }])`) is a key of the rows. Walked by
          // its declared type only where that names it: a definition typed without it (`{ id: string }`) names no key.
          const rows = ties.filter((tie) => this.facts.direct(this.withoutNullish(tie.type)).some((typename) => typenames.includes(typename)));
          for (const tie of rows) tied.add(tie.id);
          walk(argument, rows.length ? declared : [], false, false, path, depth + 1);
        })) return;
      // A string at a name position known only when the program runs (`map(todos, column)`, `column: string`): TACTIQL1013,
      // as at a key position; a union of string literals names each that is a field.
      if (named && !key) {
        const members = this.unionMembers([this.typeAt(value)]);
        if (members.some((member) => member.flags & this.host.backend.sync.TypeFlags.StringLike)) {
          if (members.every((member) => member.isStringLiteralType())) {
            for (const member of members) {
              const text = (member as Sync.StringLiteralType).value;
              if (typenames.some((typename) => this.schema.field(typename, text.split('.')[0]!))) addName(text);
            }
          } else unknown.push({ value, where: [] });
          return;
        }
      }
      // Any other value (a call's result, a parameter, a prop): what its type says it holds at each key position.
      typed(this.typeAt(value), type, key, path, value, [], 0);
    };
    /**
     * A function the same call hands the data's items to, directly or inside the library's own types (`accessorFn: (row:
     * TData) => ...`, a column's `cell: (info) => info.row.original.text`, a comparator's `(a, b) => a.original.done`): what
     * it reads of an item is the data's, a path of fields each. A parameter is followed by its type, through the library's
     * members, methods and lists (`info.row.original`, `info.cell.getContext().row`, `info.rows[0].original`), into the
     * consts the function keeps it in and the functions written inside it. Where an item, or a value that holds one, goes
     * anywhere else (handed on, kept whole, read by a computed key, a method of a list of objects), it is not followed
     * from here: TACTIQL1001, with plain rows. Every read of an item either selects a field or is said.
     */
    const untied = (fn: FnNode, declaredTypes: readonly Sync.Type[], written: Ast.Node = fn): void => {
      // A function beside the data, by name too (`cellRenderer: TextCell`): followed or said here, so not the fallback's.
      // (Not a handler: see `handlerType`.)
      if (!this.handlerType(declaredTypes)) followedFunction = true;
      const typeOf = (at: Ast.Node) => this.withoutNullish(this.typeAt(at));
      const isItem = (at: Ast.Node) => this.facts.direct(typeOf(at)).some((typename) => typenames.includes(typename));
      const holdsData = (at: Ast.Node) => heldIn(typeOf(at)).length > 0;
      const takesData = takesItems(fn, declaredTypes);
      // A callback the analysis follows already (given what is passed beside the list that holds it), or says it cannot.
      // Once for each call it is handed to: a const of columns two tables share is read for the rows of each.
      const once = `untied:${keyOf(node)}:${keyOf(fn)}`;
      // Given where the library types it `any` (AG Grid's `cellRenderer`), with parameters whose own types do not carry the
      // items (`(p: any) => p.data.done`): the library may call it with the rows, and nothing says what it reads of them.
      // A function of another module's list (`importedRegistry`) is followed for what it selects; what it reads that is not
      // followed is said once, TACTIQL1055 at the name that hands the list here (a report at the function's own nodes would
      // be placed in this module's text), unless an error stands there already (`registryHandedOut`'s).
      const foreign = written.getSourceFile().fileName !== this.file;
      const sayForeign = (why: string) => {
        const at = entered;
        const key = `foreign:${keyOf(node)}:${at ? keyOf(at) : ''}`;
        if (!at || this.reportedKeys.has(key)) return;
        this.reportedKeys.add(key);
        const start = at.getStart(this.sourceFile);
        if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start === start && diagnostic.end === at.end)) return;
        const property = fn.parent?.kind === k.PropertyAssignment ? this.nameOfProperty((fn.parent as Ast.PropertyAssignment).name) : undefined;
        const holder = this.shortText(call ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
        this.report('error', codes.callbackUnbound, at,
          `"${this.shortText(at)}" is a list of another module handed to "${holder}" with the rows of "${rowsText}", and ` +
            `its function "${this.shortText(fn)}"${property === undefined ? '' : ` (${property})`} ${why}, so what it reads of them would ` +
            'not be fetched. Write the list in this module, where what its functions read is followed, or hand the library plain rows of the fields it needs.',
          { recipe: 'const-written-list' });
      };
      if (!takesData && foreign && fn.parameters.length && declaredTypes.length &&
        declaredTypes.every((each) => this.withoutNullish(each).flags & (TypeFlags.Any | TypeFlags.Unknown))) {
        sayForeign('is typed any by the library, and its parameters do not say it gets the rows');
        return;
      }
      if (!takesData && !foreign && fn.parameters.length && declaredTypes.length && !this.reportedKeys.has(once) &&
        declaredTypes.every((each) => this.withoutNullish(each).flags & (TypeFlags.Any | TypeFlags.Unknown))) {
        this.reportedKeys.add(once);
        const holder = this.shortText(call ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
        // Said where it is given (`cellRenderer: PlainCell`), naming the member it is given as.
        const property = written.parent?.kind === k.PropertyAssignment || written.parent?.kind === k.ShorthandPropertyAssignment
          ? this.nameOfProperty((written.parent as Ast.PropertyAssignment).name) : undefined;
        const where = property === undefined ? `where "${holder}" types it any` : `as "${property}", which "${holder}" types any`;
        this.report('error', codes.libraryAny, written,
          `"${this.shortText(written)}" is given ${where}, beside the rows "${rowsText}": the ` +
            'library may call it with them, and its parameters do not say so, so what it reads of them would not be fetched. Type ' +
            `its parameter with the library's type that names ${typenames.join(' or ')}, or hand the library plain rows of the fields it needs.`,
          { recipe: 'map-to-fields' });
        return;
      }
      if (!takesData || this.reportedKeys.has(once)) return;
      this.reportedKeys.add(once);
      const callee = this.shortText(call ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
      const names = (name: Ast.Node, into: Ast.Identifier[]): Ast.Identifier[] => {
        if (name.kind === k.Identifier) into.push(name as Ast.Identifier);
        else if (name.kind === k.ObjectBindingPattern || name.kind === k.ArrayBindingPattern) {
          for (const element of (name as Ast.ObjectBindingPattern).elements) {
            const bound = element.kind === k.BindingElement ? (element as Ast.BindingElement).name : undefined;
            if (bound) names(bound, into);
          }
        }
        return into;
      };
      const unfollowed = (at: Ast.Node, item: boolean) => {
        if (foreign) return sayForeign('hands a row on where the compiler does not follow it');
        if (this.reportedKeys.has(keyOf(at))) return;
        this.reportedKeys.add(keyOf(at));
        // Said already where it goes (TACTIQL1007 for a function declared without a body): one diagnostic for the one cause.
        const start = at.getStart(this.sourceFile);
        if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start === start && diagnostic.end === at.end)) return;
        const what = item ? `is an item of "${rowsText}"` : `holds data of the items of "${rowsText}"`;
        this.report('error', codes.untraceable, at,
          `"${this.text(at)}" ${what} that "${callee}" calls "${this.shortText(fn)}" with, handed on ` +
            'here where the compiler does not follow it, so what is read of it would not be fetched. Read its fields in the function ' +
            `(${item ? this.text(at) : 'row'}.${this.keyExample(typenames).slice(1, -1)}), or give the library plain rows made from the query's data ` +
            '(the guide\'s "Tables" section).',
          { recipe: 'plain-rows' });
      };
      const outerOf = (at: Ast.Node) => {
        let outer = at.parent;
        while (outer && (outer.kind === k.NonNullExpression || outer.kind === k.ParenthesizedExpression)) outer = outer.parent;
        return outer;
      };
      const follow = (name: Ast.Identifier, depth: number): void => {
        if (!holdsData(name)) return;
        for (const use of this.usesOf(name)) {
          let at: Ast.Node = use;
          // The fields read from an item on, once the chain reaches one (`info.row.original` is one, `.text` its field).
          let read: string[] | undefined = isItem(use) ? [] : undefined;
          let escaped = !read && this.facts.direct(typeOf(use)).length > 0;
          while (!escaped) {
            const outer = outerOf(at);
            if (!outer) break;
            const receiver = (outer.kind === k.PropertyAccessExpression || outer.kind === k.ElementAccessExpression || outer.kind === k.CallExpression) &&
              same(this.skipOuter((outer as Ast.PropertyAccessExpression).expression), this.skipOuter(at));
            if (!receiver) break;
            if (read) {
              if (outer.kind !== k.PropertyAccessExpression) break;
              const field = (outer as Ast.PropertyAccessExpression).name.text;
              // A member of a value of the data that is no field of it (`.map` of a list of objects): what it reads of them is not followed.
              const owners = this.facts.direct(typeOf(at));
              if (holdsData(at) && !owners.some((typename) => this.schema.field(typename, field)) && !(field === 'length' && this.facts.isList(typeOf(at)))) break;
              read.push(field);
            }
            at = outer;
            if (!read && isItem(at)) read = [];
            else if (!read && this.facts.direct(typeOf(at)).length) escaped = true;
          }
          if (read?.length) this.selectPath(targets, typenames, read, use, callee);
          if (!holdsData(at)) continue;
          // Kept in a const of the function (`const { row } = info`, `const todo = info.row.original`): its names, the same way.
          const outer = outerOf(at);
          if (!escaped && depth < 4 && outer?.kind === k.VariableDeclaration && same(this.skipOuter((outer as Ast.VariableDeclaration).initializer!), this.skipOuter(at)) &&
            this.isConstName((outer as Ast.VariableDeclaration).name)) {
            for (const each of names((outer as Ast.VariableDeclaration).name, [])) follow(each, depth + 1);
            continue;
          }
          // Spread back into an element of the package that typed it (`<components.Option {...props}>`): see `handedBackToPackage`.
          if (outer?.kind === k.JsxSpreadAttribute && this.handedBackToPackage(at, outer.parent.parent as Ast.JsxOpeningLikeElement)) continue;
          unfollowed(at, !!read && !read.length);
        }
      };
      // The function's parameters, and those of the functions written in it (`info.rows.map((row) => row.original.done)`).
      const visit = (each: Ast.Node): void => {
        if (this.isFunctionLiteral(each) || each.kind === k.FunctionDeclaration) {
          for (const parameter of (each as FnNode).parameters) for (const name of names(parameter.name, [])) follow(name, 0);
        }
        each.forEachChild(visit);
      };
      // A callback the analysis follows already (given what is passed beside the list that holds it): what it reads is
      // selected there, but items it gives back to the library are rows again (`getSubRows: (row) => row.children`), which
      // the columns read as they read the data's.
      if (this.callbackOf(fn)) {
        for (const returned of this.returnsOf(fn)) {
          if (heldIn(typeOf(returned)).some((typename) => typenames.includes(typename))) unfollowed(returned, isItem(returned));
        }
        return;
      }
      visit(fn);
    };
    /**
     * A value the walk cannot open, by its type against the declared one: at a key position, a type of field names
     * (`'text' | 'done'`) names each, and a string (`(string & {}) | keyof Todo`, `string`) is not known here; inside an
     * object or a list, the same at each member the declared type has.
     */
    const typed = (valueType: Sync.Type, declaredTypes: readonly Sync.Type[], keyed: boolean, path: readonly string[], value: Ast.Node,
      where: readonly string[], depth: number): void => {
      if (depth > 6) return;
      const seen = `${valueType.id}:${declaredTypes.map((each) => each.id).join(',')}:${keyed ? 1 : 0}:${path.join('.')}:${keyOf(value)}`;
      if (typedSeen.has(seen)) return;
      typedSeen.add(seen);
      const { TypeFlags } = this.host.backend.sync;
      const members = this.unionMembers([valueType]);
      // A string at a key position; an object or a list there (`ColumnDef<TData>`, an alias applied to `T`) is looked into.
      // Inside an object, only a member typed as a key of `T` (TanStack's `accessorKey: (string & {}) | keyof TData`), not
      // one typed by an alias of it (`aggregationFn: AggregationFnOption<TData>`, whose strings name built-in functions).
      if (members.some((member) => member.flags & TypeFlags.StringLike) && (keyed || declaredTypes.some((each) => this.keyPosition(each, tied, 0, where.length > 0)))) {
        if (members.every((member) => member.isStringLiteralType())) {
          for (const member of members) addName([...path, (member as Sync.StringLiteralType).value].join('.'));
        } else {
          unknown.push({ value, where });
        }
        return;
      }
      // A string inside an object whose type lists paths of the rows' fields among other strings (AG Grid's `field:
      // ColDefField<TData>`, `'text' | 'author.name' | `tags.${number}``): one of them, not known here.
      if (where.length && members.some((member) => member.flags & TypeFlags.StringLike) && !members.every((member) => member.isStringLiteralType()) &&
        members.some((member) => member.isStringLiteralType() && typenames.some((typename) => this.schema.field(typename, (member as Sync.StringLiteralType).value.split('.')[0]!)))) {
        unknown.push({ value, where });
        return;
      }
      for (const member of members) {
        if (this.facts.isList(member)) {
          for (const item of this.listItemTypes(member)) typed(item, this.genericElement(declaredTypes), false, path, value, where, depth + 1);
        } else if (member.flags & (TypeFlags.Object | TypeFlags.Intersection) && !this.facts.callSignaturesOf(member).length && !this.facts.direct(member).length) {
          // An object at a position whose type maps over `T` (`filter(todos, shape)`, `shape: { done: boolean }` where lodash
          // takes `PartialShallow<T>`): its keys are fields, as those of an object written there are.
          const keys = !where.length && !declaredTypes.some((each) => this.facts.callSignaturesOf(this.withoutNullish(each)).length && !(each.flags & TypeFlags.Union)) &&
            declaredTypes.some((each) => this.keyPosition(each, tied, 0));
          const properties = this.checker.getPropertiesOfType(member);
          // What each member is, here and where declared, asked for all of them at once: a library's column type has dozens.
          for (const each of [member, ...this.unionMembers(declaredTypes)]) {
            if (each.flags & (TypeFlags.Object | TypeFlags.Intersection)) this.facts.prefetchCallbacks(each, properties);
          }
          for (const property of properties) {
            if (keys && typenames.some((typename) => this.schema.field(typename, property.name))) {
              addName([...path, property.name].join('.'));
              continue;
            }
            // (A member whose declared type does not mention the data's type parameter, `style: CSSProperties`, can name no key
            // of it and is called with none of it: not walked.)
            const declaredAll = this.genericMember(declaredTypes, property.name);
            // A list of plain strings (`fields: string[]`, see `plainList`): the strings its type holds, where each is one
            // (`as const`), else not known here.
            if (declaredAll.length && declaredAll.every((each) => this.plainKeyList(each)) && !declaredAll.some((each) => this.keyPosition(each, tied, 0))) {
              const held = this.withoutNullish(this.facts.propertyType(member, property.name) ?? this.checker.getTypeOfSymbol(property));
              const items = this.facts.isList(held) ? this.unionMembers(this.listItemTypes(held)) : [];
              if (items.length && items.every((item) => item.isStringLiteralType())) {
                const texts = items.map((item) => (item as Sync.StringLiteralType).value);
                const fields = texts.filter((text) => typenames.some((typename) => this.schema.field(typename, text.split('.')[0]!)));
                if (fields.length) plainNamed.add(property.name);
                for (const text of fields) addName([...path, text].join('.'));
                if (fields.length < texts.length) listOther.push({ name: property.name, declared: declaredAll[0], value, why: 'no-field', whole: false });
              } else listOther.push({ name: property.name, declared: declaredAll[0], value, why: 'unknown', whole: true });
              continue;
            }
            // A plain string (`field: string`, see `plainNamed`): the fields a type of them names (`'text' | 'done'`), each
            // selected; any other string is not known here (`options` a parameter, a prop, what a call returns).
            if (declaredAll.length && declaredAll.every((each) => this.plainKeyType(each)) && !declaredAll.some((each) => this.keyPosition(each, tied, 0))) {
              const held = this.unionMembers([this.withoutNullish(this.facts.propertyType(member, property.name) ?? this.checker.getTypeOfSymbol(property))])
                .filter((each) => each.flags & TypeFlags.StringLike);
              if (held.every((each) => each.isStringLiteralType())) {
                for (const each of held) {
                  const text = (each as Sync.StringLiteralType).value;
                  if (!typenames.some((typename) => this.schema.field(typename, text.split('.')[0]!))) continue;
                  plainNamed.add(property.name);
                  addName([...path, text].join('.'));
                }
              } else {
                listOther.push({ name: property.name, declared: declaredAll[0], value, why: 'unknown', whole: true, single: true, containers: declaredTypes });
              }
              continue;
            }
            const declaredMember = declaredAll.filter((each) => mentionsTied(each));
            if (!declaredMember.length) {
              // A member the library types `any` or `unknown` (AG Grid's `cellRenderer?: any`) holding what may be a function: the
              // library may call it with the data, and the walk cannot see the one the value holds (said at the value, below).
              if (declaredAll.some((each) => each.flags & (TypeFlags.Any | TypeFlags.Unknown))) {
                const held = this.facts.propertyType(member, property.name) ?? this.checker.getTypeOfSymbol(property);
                if (this.unionMembers([held]).some((each) => each.flags & TypeFlags.Any || this.facts.callSignaturesOf(each).length > 0)) {
                  opaque.push({ value, where: [...where, property.name] });
                }
              }
              continue;
            }
            const memberType = this.facts.propertyType(member, property.name) ?? this.checker.getTypeOfSymbol(property);
            // A function there that the library calls with the data (antd's `render: (value, record: RecordType) => ReactNode`):
            // the walk cannot see the one the value holds, so what it reads is not followed (said at the value, below).
            if (this.facts.callSignaturesOf(this.withoutNullish(memberType)).length) {
              opaque.push({ value, where: [...where, property.name] });
              continue;
            }
            typed(memberType, declaredMember, false, path, value, [...where, property.name], depth + 1);
          }
        }
      }
    };
    if (call) {
      const args = (node as Ast.CallExpression).arguments ?? [];
      // A list spread where it can be read hands its items at their places (see `callInputs`).
      let shift = 0;
      args.forEach((argument, at) => {
        const spread = argument.kind === k.SpreadElement;
        const items = spread ? this.spreadItems((argument as Ast.SpreadElement).expression) : undefined;
        if (items) {
          items.forEach((item, offset) => {
            argumentIndex = at + shift + offset;
            namingArgument = item;
            walk(item, [this.facts.parameterType(declared, at + shift + offset)], false, false, [], 0);
          });
          shift += items.length - 1;
          return;
        }
        if (spread) shift = 0;
        const index = at + shift;
        argumentIndex = index;
        namingArgument = argument;
        walk(spread ? (argument as Ast.SpreadElement).expression : argument, spread ? [] : [this.facts.parameterType(declared, index)], false, false, [], 0);
      });
      argumentIndex = undefined;
      // The call that made a curried function: its arguments in terms of its own type parameters, which the alias the
      // function is typed by passes on (`<T>(iteratees: Many<ValueIteratee<T>>): LodashSortBy1x1<T>`).
      if (curried) {
        const made = this.signatureOf(curried).declaration?.resolve();
        if (made) {
          const madeDeclared = this.facts.declaredSignature(made);
          for (const parameter of madeDeclared.typeParameters ?? []) tied.add(parameter);
          currentCall = curried;
          curried.arguments.forEach((argument, index) => {
            const spread = argument.kind === k.SpreadElement;
            argumentIndex = index;
            namingArgument = argument;
            walk(spread ? (argument as Ast.SpreadElement).expression : argument, spread ? [] : [this.facts.parameterType(madeDeclared, index)], false, false, [], 0);
          });
          argumentIndex = undefined;
          currentCall = node;
        }
      }
      // `_(todos).sortBy('text').value()`, `chain(todos).orderBy(['done'])`: a wrapper of the data whose methods are declared on
      // an interface over it (lodash's `Collection<T>`): what each method of the chain names of the interface's `T` is the
      // data's too. Up to a method that gives anything but such a wrapper (`.value()`).
      const wrapper = (at: Ast.Node): boolean => {
        const type = this.withoutNullish(this.typeAt(at));
        const symbol = type.getSymbol();
        return !!(type.flags & TypeFlags.Object) && !this.facts.isList(type) && !this.facts.direct(type).length &&
          !this.facts.callSignaturesOf(type).length && !!symbol?.declarations.length &&
          symbol.declarations.every((handle) => isExternalPath(handle.path)) && this.heldTypenames(type).length > 0;
      };
      let outer: Ast.Node = node;
      for (let steps = 0; steps < 32 && wrapper(outer); steps++) {
        let access = outer.parent;
        while (access && (access.kind === k.ParenthesizedExpression || access.kind === k.NonNullExpression)) access = access.parent;
        const method = access?.parent;
        if (access?.kind !== k.PropertyAccessExpression || !same(this.skipOuter((access as Ast.PropertyAccessExpression).expression), this.skipOuter(outer)) ||
          method?.kind !== k.CallExpression || !same((method as Ast.CallExpression).expression, access)) break;
        const methodSignature = this.signatureOf(method as Ast.CallExpression);
        const handle = this.checker.isUnknownSignature(methodSignature) ? undefined : methodSignature.declaration;
        const methodDeclaration = handle && isExternalPath(handle.path) ? handle.resolve() : undefined;
        const owner = methodDeclaration?.parent;
        if (!methodDeclaration || !owner || (owner.kind !== k.InterfaceDeclaration && owner.kind !== k.ClassDeclaration)) break;
        for (const parameter of (owner as Ast.InterfaceDeclaration).typeParameters ?? []) tied.add(this.checker.getTypeAtLocation(parameter).id);
        const methodDeclared = this.facts.declaredSignature(methodDeclaration);
        currentCall = method as Ast.CallExpression;
        ((method as Ast.CallExpression).arguments ?? []).forEach((argument, index) => {
          const spread = argument.kind === k.SpreadElement;
          argumentIndex = index;
          namingArgument = argument;
          walk(spread ? (argument as Ast.SpreadElement).expression : argument, spread ? [] : [this.facts.parameterType(methodDeclared, index)], false, false, [], 0);
        });
        argumentIndex = undefined;
        outer = method;
      }
      currentCall = node;
    } else {
      // Each prop as the element ends up with it, a later attribute or spread winning. A spread's members are walked where
      // its object is written (`spreadObject`); one the compiler cannot read is read by its type against the props' type, so
      // what it may hold is said (`typed`), never left out.
      const props = new Map<string, Ast.Node>();
      const unread: Ast.Node[] = [];
      for (const attribute of (node as Ast.JsxOpeningLikeElement).attributes.properties) {
        if (attribute.kind === k.JsxSpreadAttribute) {
          const expression = (attribute as Ast.JsxSpreadAttribute).expression;
          const held = this.spreadObject(expression);
          if (held) {
            for (const [name, value] of held) props.set(name, value);
            continue;
          }
          unread.push(expression);
          for (const property of this.checker.getPropertiesOfType(this.withoutNullish(this.typeAt(expression)))) props.delete(property.name);
          continue;
        }
        if (attribute.kind !== k.JsxAttribute) continue;
        const name = this.nameOfProperty((attribute as Ast.JsxAttribute).name);
        const value = (attribute as Ast.JsxAttribute).initializer;
        const initializer = value?.kind === k.JsxExpression ? (value as Ast.JsxExpression).expression : value;
        if (name !== undefined && initializer) props.set(name, initializer);
      }
      // Rows a later prop or spread takes the place of (`rowData={other} {...{ rowData: todos }}`): the element never gets them.
      const winner = input.name !== undefined && !input.held ? props.get(input.name) : undefined;
      if (winner && !(winner.pos <= input.expression.pos && input.expression.end <= winner.end) &&
        !unread.some((expression) => expression.pos <= input.expression.pos && input.expression.end <= expression.end)) return true;
      for (const [name, initializer] of props) {
        namingArgument = initializer;
        walk(initializer, position(0, name), false, false, [], 0);
        const inner = this.skipOuter(initializer);
        // (A list or object written there too: react-data-grid types `columns` by `NoInfer<R>`.)
        if (name !== input.name && (position(0, name).some((each) => mentionsTied(each)) ||
          inner.kind === k.ArrayLiteralExpression || inner.kind === k.ObjectLiteralExpression)) {
          const empty = (inner.kind === k.ArrayLiteralExpression && !(inner as Ast.ArrayLiteralExpression).elements.length) ||
            (inner.kind === k.ObjectLiteralExpression && !(inner as Ast.ObjectLiteralExpression).properties.length);
          beside.push({ value: initializer, empty });
        }
      }
      namingArgument = undefined;
      for (const expression of unread) {
        if (same(this.skipOuter(expression), this.skipOuter(input.expression))) continue;
        beside.push({ value: expression, empty: false });
        typed(this.typeAt(expression), [this.facts.parameterType(declared, 0)], false, [], expression, [], 0);
      }
      if (node.kind === k.JsxOpeningElement) {
        const child = (node.parent as Ast.JsxElement).children.find((each) => each.kind !== k.JsxText || (each as Ast.JsxText).text.trim() !== '');
        if (child) beside.push({ value: child, empty: false });
      }
      // Children that read the data by keys of their own (`<BarChart data={todos}><Bar dataKey="done" /></BarChart>`,
      // `<DataTable value={todos}><Column field="text" />...`): see `childColumns`. When everything handed to the element
      // and its children is accounted for, the fields named are selected and a key known only when the program runs is
      // TACTIQL1013; otherwise the prop that keeps it is named in the element's TACTIQL1352.
      if (!opaque.length && !unknown.length) {
        const instances = this.childInstances(node as Ast.JsxOpeningLikeElement, this.facts.parameterType(declared, 0),
          (name) => name === input.name || position(0, name).some((each) => mentionsTied(each)));
        const columns = childColumns(instances, (name) => typenames.some((typename) => !!this.schema.field(typename, name)));
        // (A key of the child's type parameter that names no field: TACTIQL1019 or TACTIQL1013 at it, or the rows' own.)
        for (const { path, prop } of columns.unfielded) {
          this.unfieldedKey(typenames, path.split('.'), 0, prop.value, this.shortText((node as Ast.JsxOpeningLikeElement).tagName), input.expression, item);
        }
        // (A child with a prop that takes a field name, `<Column field>`, `<Bar dataKey>`: a place to write one, see the end.
        // Not a `children` prop alone: chart.js's and react-window's come from the DOM's attributes and name nothing.)
        if (instances.some((instance) => !instance.parent && instance.props.some((prop) => prop.typedKey || prop.plainString))) keyPlace = true;
        // (A function among them the analysis follows as called with a row: what it reads is selected where it reads it.)
        if (instances.some((instance) => instance.props.some((prop) => prop.followed))) followedFunction = true;
        const tag = this.shortText((node as Ast.JsxOpeningLikeElement).tagName);
        const blocking = columns.blocking;
        if (!blocking && (columns.keys.length || columns.computed.length) && instances.some((instance) => !instance.parent)) {
          for (const prop of columns.computed) {
            if (this.reportedKeys.has(keyOf(prop.value))) continue;
            this.reportedKeys.add(keyOf(prop.value));
            this.report('error', codes.computedKey, prop.value,
              `Cannot tell which field "${tag}" and its children read on "${rowsText}": ${prop.text} names one by a value ` +
                'not known until the program runs, and only the fields the code names are fetched. Write the field name out ' +
                `(${prop.name}="${this.keyExample(typenames).slice(1, -1)}") where the compiler can see it.`,
              { recipe: 'type-key' });
          }
          for (const { path, prop } of columns.keys) {
            if (!names.has(path)) names.set(path, prop.value);
            if (!writtenAt.has(path)) writtenAt.set(path, prop.value);
            if (prop.typedKey && prop.literal !== undefined) certainKeys.add(path);
          }
        } else if (blocking && instances.some((instance) => !instance.parent)) {
          const keys = columns.keys.map(({ path }) => path);
          const fields = keys.length ? [...new Set(keys.map((key) => key.split('.')[0]!))] : this.fieldsToShow(typenames);
          const text = rowsText;
          const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
          const why = blocking.opaque === 'function' ? 'is a function it calls with a row, and what that reads of it the compiler does not see'
            : blocking.opaque === 'spread' ? 'hands it props the compiler cannot read'
            : blocking.opaque === 'component' ? 'is a component of this project the library may hand rows to, and what it reads of them the compiler does not see'
            : columns.unaccounted.includes(blocking) ? 'may name a field by a value known only when the program runs'
            : `names no field of ${typenames.join(' or ')}`;
          // A function whose row parameter the app left untyped, so the library's `any` types it (PrimeReact's `body`).
          const fn = blocking.opaque === 'function' ? this.skipOuter(blocking.value) : undefined;
          const untyped = fn && this.isFunctionLiteral(fn) ? (fn as Ast.ArrowFunction).parameters.find((parameter) =>
            !parameter.type && parameter.name.kind === this.kind.Identifier && !!(this.typeAt(parameter).flags & this.host.backend.sync.TypeFlags.Any)) : undefined;
          const loose = untyped ? ` Its parameter "${this.shortText(untyped.name)}" has no type, so the library types it any and nothing ties it to these rows.` : '';
          // Written as a prop (`body={(row) => row.author}`) and reading a field of the rows by name: typed as a row, it is
          // followed (see `annotatedRowsOf`). (`(v) => v.toFixed(1)` is given no row.)
          const readsField = (node: Ast.Node): boolean => (node.kind === k.PropertyAccessExpression &&
            this.skipOuter((node as Ast.PropertyAccessExpression).expression).kind === k.Identifier &&
            (this.skipOuter((node as Ast.PropertyAccessExpression).expression) as Ast.Identifier).text === this.text(untyped!.name) &&
            typenames.some((typename) => !!this.schema.field(typename, (node as Ast.PropertyAccessExpression).name.text))) || !!node.forEachChild(readsField);
          const typed = untyped && fn!.parent?.kind === k.JsxExpression && fn!.parent.parent?.kind === k.JsxAttribute && readsField((fn as Ast.ArrowFunction).body)
            ? this.typedParameter(fn as Ast.ArrowFunction, untyped, typenames.join(' | ')) : undefined;
          const change = typed ? `Type it as a row, ${typed}, and what it reads is selected; or hand it` : 'Change that, or hand it';
          this.report('error', codes.libraryAny, input.expression,
            `"${text}" is ${typenames.join(' | ')} data handed to "${tag}" as <${tag} ${input.name ?? 'data'}>, which with its children reads it by keys ` +
              `of their own, and ${blocking.text} ${why}, so the compiler cannot see every field they read.${loose} Only the fields the code names are ` +
              `fetched, and a field they read would be missing at run time. ${change} plain rows of the fields they read: ` +
              `${text}.map((${item}) => ({ ${fields.map((field) => `${field}: ${item}.${field}`).join(', ')} })).`,
            { recipe: typed ? 'type-the-row' : 'rows-for-the-children' });
          return true;
        }
      }
    }
    const callee = this.shortText(call ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
    // A member that names a field by a string in one place and holds a value known only when it runs in another
    // (`[{ field: 'title' }, { field: name }]`): which field the other names is not seen.
    // Otherwise the library may read the rows by it as well as it may show it (`headerName: t('title')`): TACTIQL1352, with
    // the member that takes a label where the object's type has one.
    for (const { name, value, types, containers } of plainOther) {
      if (plainNamed.has(name)) unknown.push({ value, where: [] });
      else listOther.push({ name, declared: types[0], value, why: 'unknown', whole: true, single: true, seen: true, containers });
    }
    // A list of strings that name fields (see `plainList`): one of its strings not known here or naming no field, or the list
    // itself not seen, as the strings name what the library reads of the rows.
    const sayKeys = ({ name, declared, value, why, whole, single, containers }: (typeof listOther)[number]): void => {
      if ((!whole && !plainNamed.has(name)) || this.reportedKeys.has(keyOf(value))) return;
      this.reportedKeys.add(keyOf(value));
      const typed = declared ? this.checker.typeToString(this.withoutNullish(declared)) : 'string[]';
      const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
      const of = typenames.join(' or ');
      const rendered = single && containers ? this.renderedMembers(containers, name, call ? undefined : node) : [];
      this.report('error', codes.libraryAny, value,
        `Cannot tell which fields "${callee}" reads on "${rowsText}": it reads them by the ${single ? 'name' : 'names'} in "${name}", typed ${typed}, which nothing ties to ` +
          `${typenames.join(' | ')}, and "${this.shortText(value)}" ${why === 'no-field' ? `names no field of ${of}` : 'is not known until the program runs'}. Only the ` +
          `fields the code names are fetched, so a field it reads would be missing at run time. ` +
          (rendered.length
            ? `If "${name}" holds a label, give it at ${rendered.map((each) => `"${each}"`).join(' or ')} instead, which ${rendered.length > 1 ? 'take' : 'takes'} what React renders and names no field. ` +
              'Otherwise hand it plain rows that name the fields: '
            : `Write ${single ? `"${name}"` : `each name in "${name}"`} as a field of ${of} (${this.keyExample(typenames)}), or hand it plain rows that name the fields: `) +
          `${rowsText}.map((${item}) => ({ ${this.fieldsToShow(typenames).map((field) => `${field}: ${item}.${field}`).join(', ')} })).`,
        { recipe: rendered.length ? 'label-where-rendered' : 'plain-rows-that-name-the-fields' });
    };
    // (A value not seen here that also holds a function the library calls or a string at a key position (AG Grid's `columnDefs`
    // kept in state, typed `ColDef<TData>[]`): said below with those, whose fix, the value written where the compiler sees it,
    // covers its lists of strings too; the strings at a key position (`field`) are named first.)
    const heldElsewhere = (value: Ast.Node): boolean => [...opaque, ...unknown].some((other) => keyOf(other.value) === keyOf(value));
    const listsIn = (value: Ast.Node): string[] => listOther.filter((each) => !each.single && keyOf(each.value) === keyOf(value)).map((each) => each.name);
    for (const each of listOther) if (!each.single && !heldElsewhere(each.value)) sayKeys(each);
    // Functions first: a value that also holds strings not known here is said once, with both (see `keys`).
    for (const { value } of opaque) {
      if (this.reportedKeys.has(keyOf(value))) continue;
      // Another module's list handed to the call (`renderTable(todos, columns)`): `registryHandedOut` says it, with the fix for it.
      if (call && value.kind === k.Identifier && (() => { const declaration = this.declarationOf(value); return !!declaration && !!this.importedLiteral(declaration); })()) continue;
      this.reportedKeys.add(keyOf(value));
      // Said there already (`spreadPassThrough`'s TACTIQL1007 for a member of a spread it cannot see): one cause, one diagnostic.
      const start = value.getStart(this.sourceFile);
      if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start === start && diagnostic.end === value.end)) continue;
      const members = [...new Set(opaque.filter((each) => keyOf(each.value) === keyOf(value)).map((each) => each.where.join('.')))];
      // Strings it holds that are not known here (`field`, `dataIndex` typed by the row type), said in the same diagnostic:
      // its fix, the value written where the compiler sees it, covers them too.
      const keys = [...new Set([...unknown.filter((each) => keyOf(each.value) === keyOf(value)).map((each) => each.where.join('.') || this.shortText(value)),
        ...listOther.filter((each) => each.single && keyOf(each.value) === keyOf(value)).map((each) => each.name)])];
      const text = rowsText;
      const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
      this.report('error', codes.libraryAny, value,
        `Cannot tell which fields "${callee}" reads on "${text}": "${this.shortText(value)}" may hold functions it calls with the data ` +
          `(${members.slice(0, 3).join(', ')}${members.length > 3 ? ', ...' : ''}), and the compiler cannot see the ones it holds${keys.length ? `, nor which fields the strings it holds name (${keys.slice(0, 3).join(', ')}${keys.length > 3 ? ', ...' : ''})` : ''}, ` +
          'so what they read is not fetched and would be missing at run time. Write the value in the call, or in a const of this module that nothing ' +
          `changes, where the compiler follows each function${keys.length ? ' and sees each string' : ''}; or hand plain rows of the fields they read: ${text}.map((${item}) => ({ ${this.fieldsToShow(typenames).map((field) => `${field}: ${item}.${field}`).join(', ')} })).`,
        { recipe: 'functions-in-sight' });
    }
    // (Not one that also holds functions: said with them above, or by `registryHandedOut`, one cause, one diagnostic.)
    for (const each of listOther) if (each.single && !each.seen && !opaque.some((other) => keyOf(other.value) === keyOf(each.value))) sayKeys(each);
    for (const { value, where } of unknown) {
      if (this.reportedKeys.has(keyOf(value))) continue;
      this.reportedKeys.add(keyOf(value));
      const held = [...new Set([...unknown.filter((each) => keyOf(each.value) === keyOf(value) && each.where.length).map((each) => each.where.join('.')), ...listsIn(value)])];
      const named = held.length > 1 ? `"${this.shortText(value)}" holds field names as strings (${held.slice(0, 3).join(', ')}${held.length > 3 ? ', ...' : ''})`
        : where.length ? `"${this.shortText(value)}" holds one (${where.join('.')}) as a string` : `"${this.shortText(value)}" names one by a string`;
      this.report('error', codes.computedKey, value,
        `Cannot tell which field "${callee}" reads on "${rowsText}": ${named} ` +
          'not known until the program runs, and only the fields the code names are fetched. Pass the field name written out ' +
          `(${this.keyExample(typenames)}) where the compiler can see it, or a value typed as the field names it may be.`,
        { recipe: 'type-key' });
    }
    // An element out of sight (a package's, or one declared without a body) given the data whole, where nothing beside
    // it names a field the compiler can see (no string naming one, no function it follows) and nothing above said so
    // (`<Grid rows={rows} columns={[{ field: name }]} />`, a grid given rows alone, which may show every field), nor in this
    // call (a renderer of another module, TACTIQL1055): which fields it reads is not seen. Quiet only where what is beside the data is written empty (`columns={[]}`).
    // Keys a call leaves out of what it returns (lodash's `omit(todo, ['comments'])`, see `leftOutArguments`): the fields
    // they name are not read, so neither selected nor said.
    const leftOut = call && node.kind === k.CallExpression ? this.leftOutArguments(node as Ast.CallExpression, declaration) : [];
    const outside = (at: Ast.Node) => !leftOut.some((argument) => argument.pos <= at.pos && at.end <= argument.end);
    for (const [name, at] of unfielded) if (outside(at)) this.unfieldedKey(typenames, name.split('.'), 0, at, callee, input.expression, item);
    // A package that reads its items by the keys a map beside them names reads by a default name the keys it leaves out (or
    // all of them, with no map: chart.js's `x`, `y` and `r`). Where the item type has a field by such a name that the map
    // does not name, the package may read it there, out of sight: said at the map. With no field by those names, nothing of
    // the schema's is read by default, and the names written are the whole story. (Without a map nothing changes: the data
    // given whole is said below.)
    const defaulted = recordAt ? DEFAULT_KEY_NAMES.filter((name) => !recordNamed.includes(name) &&
      typenames.some((typename) => !!this.schema.field(typename, name))) : [];
    if (recordAt && defaulted.length && !this.reportedKeys.has(keyOf(recordAt))) {
      this.reportedKeys.add(keyOf(recordAt));
      const fields = this.fieldsToShow(typenames);
      const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
      this.report('error', codes.libraryAny, recordAt,
        `Cannot tell whether "${callee}" reads ${defaulted.map((name) => `"${name}"`).join(' and ')} on "${rowsText}": the keys written beside it ` +
          `leave ${defaulted.length > 1 ? 'those fields' : 'that field'} of ${typenames.join(' | ')} out, and a package may read a key left out by its default ` +
          `name, where the compiler cannot see it. Name ${defaulted.length > 1 ? 'them' : 'it'} there too, or hand it plain rows of the fields it shows: ` +
          `${rowsText}.map((${item}) => ({ ${fields.map((field) => `${field}: ${item}.${field}`).join(', ')} })).`,
        { recipe: 'plain-rows-for-the-library' });
    }
    const whole = !call && !names.size && !followedFunction && !unknown.length && !opaque.length && this.diagnostics.length === saidBefore &&
      (!beside.length || beside.some((each) => !each.empty));
    if (whole) {
      // (At the data where only handlers are beside it: what they read is not the question.)
      const at = plainOther[0]?.value ?? beside.find((each) => !each.empty && !this.isFunctionLiteral(this.skipOuter(each.value)))?.value ?? input.expression;
      if (!this.reportedKeys.has(keyOf(at))) {
        this.reportedKeys.add(keyOf(at));
        const text = rowsText;
        const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
        const tag = this.shortText((node as Ast.JsxOpeningLikeElement).tagName);
        const fields = this.fieldsToShow(typenames);
        this.report('error', codes.libraryAny, at,
          `Cannot tell which fields "${tag}" reads on "${text}": it is given ${typenames.join(' | ')} data whole, and nothing beside it names a field ` +
            'where the compiler can see it (a field name written out, a function it follows), so only the fields the code names are fetched, ' +
            `and a field it shows would be missing at run time. ${keyPlace ? `Name the fields written out (${this.keyExample(typenames)}), or hand it` : 'Hand it'} ` +
            (this.facts.isList(this.withoutNullish(rowsInside ? this.typeAt(rowsInside) : given))
              ? `plain rows of the fields it shows: ${text}.map((${item}) => ({ ${fields.map((field) => `${field}: ${item}.${field}`).join(', ')} })).`
              : `a plain object of the fields it shows: { ${fields.map((field) => `${field}: ${text}.${field}`).join(', ')} }.`),
          { recipe: 'plain-rows-for-the-library' });
      }
    }
    // Strings written in place that the library may read the rows by (`headerName: t('title')`, see `plainOther`), where
    // the element is not said whole above, and nothing that also holds functions said them.
    if (!whole) for (const each of listOther) if (each.seen && !opaque.some((other) => keyOf(other.value) === keyOf(each.value))) sayKeys(each);
    // The call's result asked for a value of the data by a string nothing ties to it (`formik.getFieldProps('text')` of
    // `useFormik({ initialValues: todo })`, see `keyedByString`): which field it gives back is not seen.
    if (call && node.kind === k.CallExpression && !this.reportedKeys.has(keyOf(input.expression))) {
      const asked = this.keyedByString(node as Ast.CallExpression);
      if (asked.length) {
        this.reportedKeys.add(keyOf(input.expression));
        const list = this.facts.isList(this.withoutNullish(given));
        const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
        const named = asked.flatMap((each) => each.keys).filter((key): key is string => key !== undefined)
          .map((key) => key.split('.')[0]!).filter((field) => typenames.some((typename) => !!this.schema.field(typename, field)));
        const fields = [...new Set([...named, ...this.fieldsToShow(typenames)])];
        const operand = list ? item : this.isPlainOperand(this.skipOuter(input.expression)) ? rowsText : `(${rowsText})`;
        const object = `{ ${fields.map((field) => `${field}: ${operand}.${field}`).join(', ')} }`;
        // (The member and its arguments where what it is called on is not a name: `useFormik(...).getFieldProps('text')`.)
        const textOf = (member: Ast.CallExpression): string => {
          const callee = this.skipOuter(member.expression);
          if (callee.kind !== k.PropertyAccessExpression || this.skipOuter((callee as Ast.PropertyAccessExpression).expression).kind === k.Identifier) return this.shortText(member);
          return this.shortText(member).length > 60 || this.shortText(member).endsWith('...')
            ? `${(callee as Ast.PropertyAccessExpression).name.text}(${member.arguments.map((argument) => this.shortText(argument)).join(', ')})` : this.shortText(member);
        };
        const calls = asked.slice(0, 3).map((each) => `"${textOf(each.at)}"`).join(', ') + (asked.length > 3 ? ', ...' : '');
        this.report('error', codes.libraryAny, input.expression,
          `Cannot tell which fields "${callee}" reads on "${rowsText}": ${calls} ${asked.length > 1 ? 'ask' : 'asks'} its result for a value by a name ` +
            `typed string, which nothing ties to ${typenames.join(' | ')}, and ${asked.length > 1 ? 'get' : 'gets'} back the value of that name, so the ` +
            'compiler cannot see which field is read. Only the fields the code names are fetched, so a field it reads would be missing at run time. ' +
            `Hand it the fields it needs as ${list ? `plain rows: ${rowsText}.map((${item}) => (${object}))` : `a plain object: ${object}`}.`,
          {
            recipe: list ? 'map-to-fields' : 'hand-the-fields',
            related: asked.map((each) => this.host.locate(this.file, each.at.getStart(this.sourceFile), each.at.end, `asked by a name here: "${textOf(each.at)}"`)),
          });
      }
    }
    // A call or `new` of code out of sight given the data whole at a place of its own type parameter, with nothing in the
    // call that names a field or reads one, and a result that does not give the data back (`Papa.unparse(todos)`,
    // `utils.json_to_sheet(todos)`, `useForm({ values: todo })`): the library consumed the data where it may read any field.
    // (Not a call with a string at a name position that names no field: it names something, said above or the rows' own.)
    if (call && !curried && !names.size && !unfielded.size && !followedFunction && !unknown.length && !opaque.length && this.diagnostics.length === saidBefore &&
      this.consumedWhole(node as Ast.CallExpression, declared, own, tied, input, typenames)) {
      const list = this.facts.isList(this.withoutNullish(given));
      const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
      const fields = this.fieldsToShow(typenames);
      const fix = list
        ? `${rowsText}.map((${item}) => ({ ${fields.map((field) => `${field}: ${item}.${field}`).join(', ')} }))`
        : `{ ${fields.map((field) => `${field}: ${this.isPlainOperand(this.skipOuter(input.expression)) ? rowsText : `(${rowsText})`}.${field}`).join(', ')} }`;
      this.report('error', codes.libraryAny, input.expression,
        `Cannot tell which fields "${callee}" reads on "${rowsText}": it is given ${typenames.join(' | ')} data whole where its type takes any item, ` +
          'nothing in the call names a field or reads one where the compiler can see it, and what it returns does not give the data back, ' +
          'so only the fields the code names are fetched, and a field it reads would be missing at run time. ' +
          `Hand it the fields it needs as ${list ? 'plain rows' : 'a plain object'}: ${fix}.`,
        { recipe: list ? 'map-to-fields' : 'hand-the-fields' });
      return true;
    }
    for (const [name, at] of names) {
      if (!outside(at)) continue;
      this.selectPath(targets, typenames, name.split('.'), input.expression, callee, at, writtenAt.get(name), certainKeys.has(name) ? item : undefined);
    }
    return true;
  }

  /**
   * The arguments of a call of a library function that name keys its result leaves out: those at a parameter typed by a
   * type parameter that the declared result takes only as the keys `Omit` or `Exclude` remove (lodash's
   * `omit<T, K extends PropertyName[]>(object: T, ...paths: K): Pick<T, Exclude<keyof T, K[number]>>`, or `Omit<T, K>`). The
   * function copies what it is given without them, so it reads none of the fields they name. Read from the declaration's
   * syntax, the overload the checker resolved.
   */
  private leftOutArguments(call: Ast.CallExpression, declaration: Ast.Node): Ast.Node[] {
    const k = this.kind;
    const signature = declaration as Ast.SignatureDeclaration;
    const result = signature.type;
    if (!result || !signature.typeParameters?.length || !signature.parameters) return [];
    const typeNames = new Set(signature.typeParameters.map((parameter) => parameter.name.text));
    // The type parameters a type node names.
    const named = (node: Ast.Node, into: Set<string>): Set<string> => {
      if (node.kind === k.TypeReference) {
        const name = (node as Ast.TypeReferenceNode).typeName;
        if (name.kind === k.Identifier && typeNames.has((name as Ast.Identifier).text)) into.add((name as Ast.Identifier).text);
      }
      node.forEachChild((child) => { named(child, into); });
      return into;
    };
    // Where each type parameter is taken in the result: as the keys `Omit`/`Exclude` remove, or anywhere else.
    const removed = new Set<string>();
    const kept = new Set<string>();
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.TypeReference) {
        const reference = node as Ast.TypeReferenceNode;
        const name = reference.typeName.kind === k.Identifier ? (reference.typeName as Ast.Identifier).text : '';
        const args = reference.typeArguments ?? [];
        if ((name === 'Omit' || name === 'Exclude') && args.length === 2) {
          visit(args[0]!);
          named(args[1]!, removed);
          return;
        }
        if (typeNames.has(name)) kept.add(name);
      }
      node.forEachChild((child) => { visit(child); });
    };
    visit(result);
    const leftOut = new Set([...removed].filter((name) => !kept.has(name)));
    if (!leftOut.size) return [];
    const out: Ast.Node[] = [];
    signature.parameters.forEach((parameter, index) => {
      if (!parameter.type || ![...named(parameter.type, new Set())].some((name) => leftOut.has(name))) return;
      out.push(...(parameter.dotDotDotToken ? call.arguments.slice(index) : call.arguments.slice(index, index + 1)));
    });
    return out;
  }

  /**
   * Where the result of a call of code out of sight asks for a value by a string typed `string`, which nothing ties to what
   * the call was given, and gives back what it finds there (formik's `useFormik(...)`, whose `getFieldProps('text')` and
   * `getFieldMeta('text')` hand back the value at that name): a member of the result called with a string at a parameter
   * typed `string`, that returns an object with a property typed any or by its own type parameter (`FieldInputProps<any>`'s
   * `value`, `FieldMetaProps<Value>`'s): the value it found. A
   * member that takes a name and gives back no value of it (`setFieldValue('done', true)`, `getFieldHelpers`) is not one.
   * The result as the call gives it (`useFormik(...).getFieldProps('text')`), held in a const (`formik.getFieldProps`) or
   * destructured (`const { getFieldProps } = useFormik(...)`), its uses found in this module. Each member call, with the
   * strings it is given (undefined where one is not written out).
   */
  private keyedByString(call: Ast.CallExpression): { at: Ast.CallExpression; keys: (string | undefined)[] }[] {
    const k = this.kind;
    const TypeFlags = this.host.backend.sync.TypeFlags;
    const out: { at: Ast.CallExpression; keys: (string | undefined)[] }[] = [];
    const asks = (member: Ast.CallExpression, type: Sync.Type): void => {
      const keys: (string | undefined)[] = [];
      for (const signature of this.facts.callSignaturesOf(this.withoutNullish(type))) {
        const own = signature.typeParameters ?? [];
        const returned = this.withoutNullish(this.checker.getReturnTypeOfSignature(signature));
        const gives = this.checker.getPropertiesOfType(returned).some((property) =>
          this.unionMembers([this.checker.getTypeOfSymbol(property)]).some((each) => !!(each.flags & TypeFlags.Any) || own.includes(each.id)));
        if (!gives) continue;
        member.arguments.forEach((argument, index) => {
          if (argument.kind === k.SpreadElement) return;
          if (!this.unionMembers([this.facts.parameterType(signature, index)]).some((each) => !!(each.flags & TypeFlags.String))) return;
          if (!(this.typeAt(argument).flags & TypeFlags.StringLike)) return;
          keys.push(this.literalKey(this.skipOuter(argument)));
        });
      }
      if (keys.length) out.push({ at: member, keys });
    };
    const calledOn = (access: Ast.Node | undefined, object: Ast.Node): void => {
      if (access?.kind !== k.PropertyAccessExpression || !same((access as Ast.PropertyAccessExpression).expression, object)) return;
      const member = access.parent;
      if (member?.kind === k.CallExpression && same((member as Ast.CallExpression).expression, access)) asks(member as Ast.CallExpression, this.typeAt(access));
    };
    const usesOf = (binding: Ast.Node, use: (reference: Ast.Node) => void): void => {
      const symbol = this.checker.getSymbolAtLocation(binding);
      if (!symbol) return;
      for (const handle of this.referencesTo(symbol)) {
        const reference = handle.resolve();
        if (reference && !same(reference, binding)) use(reference);
      }
    };
    let outer: Ast.Node = call;
    while (outer.parent && (outer.parent.kind === k.ParenthesizedExpression || outer.parent.kind === k.NonNullExpression)) outer = outer.parent;
    const parent = outer.parent;
    calledOn(parent, outer);
    if (parent?.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).initializer && same((parent as Ast.VariableDeclaration).initializer!, outer)) {
      const name = (parent as Ast.VariableDeclaration).name;
      if (name.kind === k.Identifier) usesOf(name, (reference) => calledOn(reference.parent, reference));
      else if (name.kind === k.ObjectBindingPattern) {
        for (const element of (name as Ast.ObjectBindingPattern).elements) {
          const binding = element.name;
          if (binding?.kind !== k.Identifier) continue;
          usesOf(binding, (reference) => {
            const member = reference.parent;
            if (member?.kind === k.CallExpression && same((member as Ast.CallExpression).expression, reference)) asks(member as Ast.CallExpression, this.typeAt(reference));
          });
        }
      }
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Forms a package makes of schema data (react-hook-form's `useForm`)
  // ---------------------------------------------------------------------------

  /**
   * Whether a call of a package makes a form of the data it is given or later takes (react-hook-form's `useForm`): a
   * generic function of code out of sight whose result is an object type written out (not a class nor an interface), that
   * holds no data as a plain member (`{ data: T }` gives it back where it is read, see `consumedWhole`), and has a method
   * that gives data back with no argument (`getValues(): T`). Its methods take the paths of the fields the code shows
   * (`register('text')`) and give back the values, at a path or whole: what the form reads of the data is what those
   * name (see `formUses`), and what it gives back is followed where it is read (see `formValue`).
   */
  /**
   * Whether this module may make a package's form: it imports from react-hook-form, or from a package that depends on it
   * (a kit that hands on its `useForm`), by name, by a relative path into it, or by an alias that may lead to one, by the
   * imports' text and `formImports` (the program's files and package.json files, path arithmetic), so a module that
   * imports none, and every module of a program without react-hook-form, asks the checker nothing for the form rule.
   * (react-hook-form's hook re-exported by a module of the app's own package and called here is not followed as a form:
   * what it is given stays TACTIQL1352, see `libraryAny`.)
   */
  private formsPossible(): boolean {
    if (this.formsGate !== undefined) return this.formsGate;
    const k = this.kind;
    const specifiers: string[] = [];
    for (const statement of this.sourceFile.statements) {
      if (statement.kind !== k.ImportDeclaration) continue;
      const declaration = statement as Ast.ImportDeclaration;
      // (One that imports only types opens it too: a form's method typed by it may be handed here.)
      if (!declaration.importClause || declaration.moduleSpecifier.kind !== k.StringLiteral) continue;
      specifiers.push((declaration.moduleSpecifier as Ast.StringLiteral).text);
    }
    this.formsGate = specifiers.length > 0 && this.host.formImports(this.sourceFile.fileName, specifiers);
    return this.formsGate;
  }

  private formMade(node: Ast.Node): boolean {
    if (node.kind !== this.kind.CallExpression || !this.formsPossible()) return false;
    const key = keyOf(node);
    const known = this.formsMade.get(key);
    if (known !== undefined) return known;
    const made = this.formMadeUncached(node as Ast.CallExpression);
    this.formsMade.set(key, made);
    return made;
  }

  private formMadeUncached(call: Ast.CallExpression): boolean {
    const k = this.kind;
    const signature = this.signatureOf(call);
    if (this.checker.isUnknownSignature(signature) || !signature.declaration) return false;
    const path = signature.declaration.path;
    if (!isExternalPath(path) || path === this.host.generatedPath || /[\\/]lib\.[\w.]+\.d\.ts$/.test(path) || !!tactiqlPackageOf(path)) return false;
    const declaration = signature.declaration.resolve();
    if (!declaration || !(this.facts.declaredSignature(declaration).typeParameters ?? []).length) return false;
    const callee = this.skipOuter(call.expression);
    if (this.libraryHook(call) || (callee.kind === k.Identifier && HOOKS_THAT_DO_NOT_THROW.has((callee as Ast.Identifier).text))) return false;
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    const type = this.withoutNullish(this.typeAt(call));
    if (!(type.flags & TypeFlags.Object) || !((type as Sync.ObjectType).objectFlags & ObjectFlags.Anonymous) || this.facts.isList(type) ||
      this.facts.callSignaturesOf(type).length || this.facts.direct(type).length) return false;
    // What it gives back with no argument (`getValues(): T`), whose members the paths name.
    const properties = this.checker.getPropertiesOfType(type);
    let names: Set<string> | undefined;
    for (const property of properties) {
      const member = this.withoutNullish(this.checker.getTypeOfSymbol(property));
      const signatures = this.facts.callSignaturesOf(member);
      if (!signatures.length) {
        if (this.dataTypenames(member).length || (this.facts.isList(member) && this.listItemTypes(member).some((item) => this.dataTypenames(this.withoutNullish(item)).length))) return false;
        continue;
      }
      for (const each of signatures) {
        if (each.parameters.length) continue;
        const given = this.withoutNullish(this.checker.getReturnTypeOfSignature(each));
        if (!(given.flags & (TypeFlags.Object | TypeFlags.Intersection)) || this.facts.callSignaturesOf(given).length || this.facts.isList(given)) continue;
        const members = this.checker.getPropertiesOfType(given).map((each) => each.name);
        if (members.length && this.formHolds(given, 0, new Set())) names = new Set(members);
      }
    }
    if (!names) return false;
    // A method that takes a path of them (`register<TFieldName extends FieldPath<T>>(name: TFieldName)`): the form reads its
    // data by the paths the code gives it.
    const known = names;
    return properties.some((property) => this.facts.callSignaturesOf(this.withoutNullish(this.checker.getTypeOfSymbol(property))).some((each) =>
      each.parameters.some((_, at) => this.formPathType(this.facts.parameterType(each, at), known))));
  }

  /** A type of paths (`FieldPath<Todo>`, or a type parameter constrained to it): string literals and templates, one of whose first steps is a member of `names`. */
  private formPathType(type: Sync.Type, names: ReadonlySet<string>): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const members = this.unionMembers([this.constraintOf(this.withoutNullish(type))]);
    return members.length > 1 && members.every((member) => !!(member.flags & (TypeFlags.StringLiteral | TypeFlags.TemplateLiteral))) &&
      members.some((member) => !!(member.flags & TypeFlags.StringLiteral) && String((member as Sync.LiteralType).value).includes('.') &&
        names.has(String((member as Sync.LiteralType).value).split('.')[0]!));
  }

  /**
   * Whether a value of a type a form gives may hold schema data: it is the data (or a copy of it), a list of it, `any` or
   * `unknown` (which may be anything), or an object with a member that may, 5 levels deep. Not a function.
   */
  private formHolds(type: Sync.Type, depth: number, seen: Set<number>): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const own = this.withoutNullish(type);
    if (seen.has(own.id) || depth > 5) return false;
    seen.add(own.id);
    if (own.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;
    if (own.flags & TypeFlags.Union) return (own as Sync.UnionOrIntersectionType).getTypes().some((member) => this.formHolds(member, depth, seen));
    if (this.dataTypenames(own).length) return true;
    if (!(own.flags & (TypeFlags.Object | TypeFlags.Intersection)) || this.facts.callSignaturesOf(own).length) return false;
    if (this.facts.isList(own) || this.checker.isTupleType(own)) return this.listItemTypes(own).some((item) => this.formHolds(item, depth + 1, seen));
    if (this.checker.getIndexInfosOfType(own).some((info) => this.formHolds(info.valueType, depth + 1, seen))) return true;
    return this.checker.getPropertiesOfType(own).some((property) => this.formHolds(this.checker.getTypeOfSymbol(property), depth + 1, seen));
  }

  /** Whether a type holds no object: strings, numbers, booleans, null and undefined, and unions of them. */
  private plainType(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const loose = TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter | TypeFlags.NonPrimitive |
      TypeFlags.IndexedAccess | TypeFlags.Conditional | TypeFlags.Substitution;
    return this.unionMembers([type]).every((member) => !(member.flags & loose));
  }

  /**
   * The schema types a type is, as data: itself (`Todo`), or a copy of it that keeps its fields (`DeepPartial<Todo>`), or a
   * copy of such a copy (`Readonly<DeepPartial<Todo>>`): an object type whose alias is given one, every member of which is
   * a field of it.
   */
  private dataTypenames(type: Sync.Type, depth = 0): readonly string[] {
    const direct = this.facts.direct(type);
    if (direct.length) return direct;
    const part = this.partOfSchemaType(type);
    const { TypeFlags } = this.host.backend.sync;
    if (part.length || depth > 3 || !(type.flags & TypeFlags.Object)) return part;
    const source = type.getAliasTypeArguments()[0];
    let typenames = source ? this.dataTypenames(this.withoutNullish(source), depth + 1) : [];
    // (A copy with no alias left, as a conditional type resolves it: by the `__typename` it keeps, `"Todo" | undefined`.)
    if (!typenames.length) {
      const typename = this.checker.getPropertyOfType(type, '__typename');
      const named = typename ? this.unionMembers([this.withoutNullish(this.checker.getTypeOfSymbol(typename))]) : [];
      typenames = named.length && named.every((member) => member.flags & TypeFlags.StringLiteral && this.schema.isComposite(String((member as Sync.LiteralType).value)))
        ? named.map((member) => String((member as Sync.LiteralType).value)) : [];
    }
    if (!typenames.length) return [];
    const fields = this.checker.getPropertiesOfType(type).filter((property) => property.name !== '__typename');
    return fields.length && fields.every((property) => typenames.every((typename) => this.schema.field(typename, property.name))) ? typenames : [];
  }

  /**
   * The form an expression is, or a part of (`form`, `form.control`, `register` of `const { register } = useForm(...)`,
   * a `const` of one): the call that made it, and the names from it to the part.
   */
  private formPart(expression: Ast.Node, depth = 0): { made: Ast.CallExpression; path: string[] } | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (depth > 6) return undefined;
    if (this.formMade(node)) return { made: node as Ast.CallExpression, path: [] };
    if (node.kind === k.PropertyAccessExpression) {
      const access = node as Ast.PropertyAccessExpression;
      if (access.name.kind !== k.Identifier) return undefined;
      const base = this.formPart(access.expression, depth + 1);
      return base && { made: base.made, path: [...base.path, access.name.text] };
    }
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (!declaration || declaration.getSourceFile().fileName !== this.file) return undefined;
    if (declaration.kind === k.VariableDeclaration) {
      const variable = declaration as Ast.VariableDeclaration;
      if (variable.name.kind !== k.Identifier || !this.isConstName(variable.name) || !variable.initializer) return undefined;
      return this.formPart(variable.initializer, depth + 1);
    }
    if (declaration.kind !== k.BindingElement || !this.isConstName((declaration as Ast.BindingElement).name!)) return undefined;
    const path: string[] = [];
    let element: Ast.Node = declaration;
    while (element.kind === k.BindingElement) {
      const binding = element as Ast.BindingElement;
      if (binding.dotDotDotToken || element.parent?.kind !== k.ObjectBindingPattern) return undefined;
      const name = this.nameOfProperty(binding.propertyName ?? binding.name);
      if (name === undefined) return undefined;
      path.unshift(name);
      element = element.parent.parent!;
    }
    if (element.kind !== k.VariableDeclaration || !(element as Ast.VariableDeclaration).initializer) return undefined;
    const base = this.formPart((element as Ast.VariableDeclaration).initializer!, depth + 1);
    return base && { made: base.made, path: [...base.path, ...path] };
  }

  /**
   * A call or element of a package given a part of a form beside the path it takes (`useWatch({ control, name: 'tags' })`,
   * `<Controller control={control} name="done" render={...} />`): the form, and the part it is given.
   */
  private formHook(node: Ast.Node): { made: Ast.CallExpression; part: Ast.Node } | undefined {
    const k = this.kind;
    if (node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      if (this.formMade(call) || this.formPart(call.expression) || this.mayBeProjectFunction(call.expression) || !this.isExternalCall(call)) return undefined;
      for (const argument of call.arguments) {
        const inner = this.skipOuter(argument);
        if (inner.kind !== k.ObjectLiteralExpression) continue;
        for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
          const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
            : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
          const part = value && this.formPart(value);
          if (part) return { made: part.made, part: value! };
        }
      }
      return undefined;
    }
    if (node.kind !== k.JsxOpeningElement && node.kind !== k.JsxSelfClosingElement) return undefined;
    const element = node as Ast.JsxOpeningLikeElement;
    if (this.mayBeProjectFunction(element.tagName)) return undefined;
    for (const attribute of element.attributes.properties) {
      if (attribute.kind !== k.JsxAttribute) continue;
      const initializer = (attribute as Ast.JsxAttribute).initializer;
      const value = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
      const part = value && this.formPart(value);
      if (part) return { made: part.made, part: value };
    }
    return undefined;
  }

  /** The values handed to a call or element, but `except`: its arguments, or its attributes' values. */
  private formSiteValues(site: Ast.Node, except: Ast.Node | undefined): Ast.Node[] {
    const k = this.kind;
    if (site.kind === k.CallExpression) return (site as Ast.CallExpression).arguments.filter((argument) => !except || !same(argument, except));
    const out: Ast.Node[] = [];
    for (const attribute of (site as Ast.JsxOpeningLikeElement).attributes.properties) {
      if (attribute.kind !== k.JsxAttribute) continue;
      const initializer = (attribute as Ast.JsxAttribute).initializer;
      const value = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : initializer;
      if (value && (!except || !same(value, except))) out.push(value);
    }
    return out;
  }

  /**
   * The paths written in a value handed where a form takes one (`'text'`, `` `tags.${at}` ``, `['author.name']`, the
   * members of an options object), each as its steps with where it is written: a step the program fills in between two
   * others (`comments.${i}.body`) is an item of a list there, and dropped. A value known only when the program runs
   * goes to `runtime`, said where its type takes a path (see `formInput`). Functions are not looked into: what they are
   * given is followed where they read it (see `formValue`).
   */
  private formKeys(node: Ast.Node, keys: FormKey[], runtime: Ast.Node[], depth: number): void {
    const k = this.kind;
    if (depth > 4) return;
    const inner = this.skipOuter(node);
    if (inner.kind === k.StringLiteral || inner.kind === k.NoSubstitutionTemplateLiteral) {
      keys.push({ path: (inner as Ast.StringLiteral).text.split('.'), at: inner });
      return;
    }
    if (inner.kind === k.TemplateExpression) {
      const template = inner as Ast.TemplateExpression;
      const text = [template.head.text, ...template.templateSpans.map((span) => span.literal.text)].join('\u0000');
      const steps = text.split('.');
      if (steps[0]!.includes('\u0000') || steps.some((step) => step !== '\u0000' && step.includes('\u0000'))) runtime.push(inner);
      else keys.push({ path: steps.filter((step) => step !== '\u0000'), at: inner });
      return;
    }
    if (inner.kind === k.ConditionalExpression) {
      this.formKeys((inner as Ast.ConditionalExpression).whenTrue, keys, runtime, depth + 1);
      this.formKeys((inner as Ast.ConditionalExpression).whenFalse, keys, runtime, depth + 1);
      return;
    }
    if (inner.kind === k.ArrayLiteralExpression) {
      for (const element of (inner as Ast.ArrayLiteralExpression).elements) this.formKeys(element, keys, runtime, depth + 1);
      return;
    }
    if (inner.kind === k.ObjectLiteralExpression) {
      for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.PropertyAssignment) this.formKeys((property as Ast.PropertyAssignment).initializer, keys, runtime, depth + 1);
        else if (property.kind === k.ShorthandPropertyAssignment) this.formKeys((property as Ast.ShorthandPropertyAssignment).name, keys, runtime, depth + 1);
        else if (property.kind === k.SpreadAssignment) runtime.push((property as Ast.SpreadAssignment).expression);
      }
      return;
    }
    if (this.isFnNode(inner) || this.primitiveOnly(inner) && inner.kind !== k.Identifier && inner.kind !== k.PropertyAccessExpression &&
      inner.kind !== k.ElementAccessExpression && inner.kind !== k.CallExpression) return;
    // A `const` of this module written as a path: what it is written as.
    if (inner.kind === k.Identifier) {
      const declaration = this.declarationOf(inner);
      if (declaration?.kind === k.VariableDeclaration && declaration.getSourceFile().fileName === this.file &&
        this.isConstName((declaration as Ast.VariableDeclaration).name) && (declaration as Ast.VariableDeclaration).initializer) {
        this.formKeys((declaration as Ast.VariableDeclaration).initializer!, keys, runtime, depth + 1);
        return;
      }
    }
    if (this.formPart(inner)) return;
    runtime.push(inner);
  }

  /**
   * How a form is used in this module (see `formMade`): the data it is given, where it is made (`defaultValues`,
   * `values`) and to its methods (`reset(todo)`); the paths its methods and the hooks given a part of it take; and the
   * first place it, or its values, go where the compiler does not follow them: a package's element given it whole
   * (`<FormProvider {...form}>`), a function of the app given it, a hook's result or a ref it is kept in, a function of
   * the options that is given the values and is not written there (a `resolver`), a function that gives the data
   * (`defaultValues: async () => todo`).
   */
  private formUses(made: Ast.CallExpression): FormUses {
    const key = keyOf(made);
    const known = this.forms.get(key);
    if (known) return known;
    const uses: FormUses = { data: [], keys: [], runtime: [], leaves: undefined, returned: [] };
    this.forms.set(key, uses);
    const k = this.kind;
    const leave = (at: Ast.Node, where: string) => {
      uses.leaves ??= { at, where };
    };
    // What the call that makes it is given: the data, and functions of its options.
    for (const argument of made.arguments) {
      const inner = this.skipOuter(argument);
      if (inner.kind !== k.ObjectLiteralExpression) {
        if (this.heldTypenames(this.typeAt(argument)).length) leave(argument, `it is made with "${this.shortText(argument)}", whose members the compiler does not follow there`);
        continue;
      }
      for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.SpreadAssignment) {
          if (this.heldTypenames(this.typeAt((property as Ast.SpreadAssignment).expression)).length) {
            leave(property, `it is made with the members of "${this.shortText((property as Ast.SpreadAssignment).expression)}", which the compiler does not follow there`);
          }
          continue;
        }
        const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
        const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
          : property.kind === k.MethodDeclaration ? property : undefined;
        if (!value || name === undefined) continue;
        const written = this.skipOuter(value);
        if (this.isFnNode(written)) {
          // A function that gives the data (`defaultValues: async () => todo`): what it returns is not followed there.
          const returned = (written as FnNode).body ? this.returnsOf(written as FnNode).filter((node) => this.heldTypenames(this.typeAt(node)).length > 0) : [];
          if (returned.length) {
            uses.returned.push(...returned);
            leave(written, `"${this.shortText(returned[0]!)}" is given to the form by the function at "${name}", whose result the compiler does not follow there`);
          }
          continue;
        }
        const type = this.withoutNullish(this.typeAt(value));
        const signatures = this.facts.callSignaturesOf(type);
        if (signatures.length) {
          // A function of the options given the values, not written there (`resolver`, `zodResolver(schema)`).
          if (signatures.some((each) => each.parameters.some((_, at) => this.heldTypenames(this.withoutNullish(this.facts.parameterType(each, at))).length > 0))) {
            leave(value, `the form gives its values to its ${name} "${this.shortText(value)}", which may read any field of them where the compiler does not follow it`);
          }
          continue;
        }
        if (this.heldTypenames(type).length) uses.data.push({ node: value, prefix: [] });
      }
    }
    let use: Ast.Node = made;
    while (use.parent && this.isWrapper(use.parent)) use = use.parent;
    this.formUse(use, [], uses, leave, 0);
    return uses;
  }

  /** For `formUses`: a use of a form or of a part of it, at `path` below the form. */
  private formUse(node: Ast.Node, path: readonly string[], uses: FormUses, leave: (at: Ast.Node, where: string) => void, depth: number): void {
    const k = this.kind;
    if (depth > 6) return leave(node, `it is handed on further than the compiler follows`);
    let at = node;
    const steps = [...path];
    for (;;) {
      while (at.parent && this.isWrapper(at.parent)) at = at.parent;
      // A value the form gives back (`formState.defaultValues`), or one that holds no data (`formState.isDirty`): read as
      // the ordinary rules say (see `formValue`).
      if (steps.length && !this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(at))).length &&
        (this.plainType(this.typeAt(at)) || this.dataTypenames(this.withoutNullish(this.typeAt(at))).length)) return;
      const parent = at.parent;
      if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, at) &&
        (parent as Ast.PropertyAccessExpression).name.kind === k.Identifier &&
        !(parent.parent && this.isAssignment(parent.parent) && same((parent.parent as Ast.BinaryExpression).left, parent))) {
        steps.push((parent as Ast.PropertyAccessExpression).name.text);
        at = parent;
        continue;
      }
      break;
    }
    const parent = at.parent;
    if (!parent) return;
    // A method of the form called: the paths it is given, and the data (`reset(todo)`).
    if (parent.kind === k.CallExpression && same((parent as Ast.CallExpression).expression, at) && steps.length) {
      const call = parent as Ast.CallExpression;
      const data = call.arguments.filter((argument) => !this.isFnNode(this.skipOuter(argument)) && this.heldTypenames(this.typeAt(argument)).length > 0);
      const keys: FormKey[] = [];
      for (const argument of call.arguments) if (!data.includes(argument)) this.formKeys(argument, keys, uses.runtime, 0);
      uses.keys.push(...keys);
      const prefix = this.formPrefix(keys);
      for (const node of data) uses.data.push({ node, prefix });
      this.formHandlers(call, undefined, leave);
      return;
    }
    // A hook's list of dependencies, which React compares and never calls.
    if (this.isDependencyList(parent)) return;
    if (parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, at)) {
      return this.formBinding((parent as Ast.VariableDeclaration).name, steps, uses, leave, depth + 1);
    }
    // Given to a package's call or element beside the path it takes (`useWatch({ control, name: 'tags' })`).
    let site: Ast.Node | undefined;
    let part: Ast.Node | undefined;
    if (parent.kind === k.ShorthandPropertyAssignment || (parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, at))) {
      let holder: Ast.Node = parent.parent!;
      while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
      if (holder.parent?.kind === k.CallExpression && (holder.parent as Ast.CallExpression).arguments.some((argument) => same(argument, holder))) {
        site = holder.parent;
        part = holder;
      }
    } else if (parent.kind === k.JsxExpression && parent.parent?.kind === k.JsxAttribute) {
      site = parent.parent.parent?.parent;
      part = at;
    }
    if (site && this.formHook(site)) {
      const found = uses.keys.length + uses.runtime.length;
      for (const value of this.formSiteValues(site, site.kind === k.CallExpression ? undefined : part)) this.formKeys(value, uses.keys, uses.runtime, 0);
      if (uses.keys.length + uses.runtime.length > found) {
        this.formHandlers(site, part, leave);
        return;
      }
    }
    leave(at, this.formWhere(at, parent));
  }

  /** For `formUses`: the names a form, or a part of it, is kept in (`const form = ...`, `const { register } = ...`). */
  private formBinding(name: Ast.Node, path: readonly string[], uses: FormUses, leave: (at: Ast.Node, where: string) => void, depth: number): void {
    const k = this.kind;
    if (name.kind === k.Identifier) {
      if (!this.isConstName(name)) return leave(name, `the form it makes is kept in "${this.text(name)}", which the code may change`);
      for (const use of this.usesOf(name as Ast.Identifier)) this.formUse(use, path, uses, leave, depth);
      return;
    }
    if (name.kind !== k.ObjectBindingPattern) return leave(name, `the form it makes is taken apart as "${this.shortText(name)}"`);
    for (const element of (name as Ast.ObjectBindingPattern).elements) {
      const member = this.nameOfProperty(element.propertyName ?? element.name);
      if (element.dotDotDotToken || member === undefined) return leave(element, `the form it makes is taken apart as "${this.shortText(element)}"`);
      this.formBinding(element.name!, [...path, member], uses, leave, depth + 1);
    }
  }

  /** For `formUses`: where a form, or a part of it, goes at `parent`, as a message says it. */
  private formWhere(at: Ast.Node, parent: Ast.Node): string {
    const k = this.kind;
    const what = 'the form it makes';
    if (parent.kind === k.ReturnStatement || (this.isFunctionLiteral(parent) && same((parent as FnNode).body, at))) {
      let fn: Ast.Node | undefined = parent;
      while (fn && !this.isFnNode(fn)) fn = fn.parent;
      const name = fn ? this.functionName(fn as FnNode) : undefined;
      return `${what} is returned from ${name ? `"${name}"` : 'a function'}, where the compiler does not follow it`;
    }
    if (parent.kind === k.JsxSpreadAttribute) {
      return `${what} goes to "${this.text((parent.parent!.parent as Ast.JsxOpeningLikeElement).tagName)}", where the compiler does not follow it`;
    }
    for (let outer: Ast.Node | undefined = parent; outer; outer = outer.parent) {
      if (outer.kind === k.CallExpression || outer.kind === k.NewExpression) return `${what} goes to "${this.shortText((outer as Ast.CallExpression).expression)}", where the compiler does not follow it`;
      if (outer.kind === k.JsxOpeningElement || outer.kind === k.JsxSelfClosingElement) return `${what} goes to "${this.text((outer as Ast.JsxOpeningLikeElement).tagName)}", where the compiler does not follow it`;
      if (outer.kind === k.BinaryExpression) return `${what} is kept in "${this.shortText((outer as Ast.BinaryExpression).left)}", where the compiler does not follow it`;
      if (this.isFnNode(outer) || outer.kind === k.Block || outer.kind === k.SourceFile) break;
    }
    return `${what} is used as "${this.shortText(parent)}", where the compiler does not follow it`;
  }

  /** The path a method of a form names, where it names one (`setValue('author', ...)`): what it is given beside it is there. */
  private formPrefix(keys: readonly FormKey[]): string[] {
    const paths = [...new Set(keys.map((key) => key.path.filter((step) => !/^\d+$/.test(step)).join('.')))];
    return paths.length === 1 && paths[0] ? paths[0].split('.') : [];
  }

  /**
   * For `formUses`: functions handed to a form's method or hook that are not written there (`handleSubmit(save)`): one of
   * this module that only forms are handed is followed as one written there (see `formCallbackSite`); any other, given
   * what may be the values, is where they go out of sight.
   */
  private formHandlers(site: Ast.Node, except: Ast.Node | undefined, leave: (at: Ast.Node, where: string) => void): void {
    for (const value of this.formSiteValues(site, except)) {
      const values: Ast.Node[] = [];
      const collect = (node: Ast.Node, depth: number) => {
        const inner = this.skipOuter(node);
        if (depth > 3 || this.isFnNode(inner)) return;
        if (inner.kind === this.kind.ObjectLiteralExpression) {
          for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
            if (property.kind === this.kind.PropertyAssignment) collect((property as Ast.PropertyAssignment).initializer, depth + 1);
            else if (property.kind === this.kind.ShorthandPropertyAssignment) collect((property as Ast.ShorthandPropertyAssignment).name, depth + 1);
          }
          return;
        }
        if (inner.kind === this.kind.ArrayLiteralExpression) {
          for (const element of (inner as Ast.ArrayLiteralExpression).elements) collect(element, depth + 1);
          return;
        }
        values.push(inner);
      };
      collect(value, 0);
      for (const node of values) {
        if (this.primitiveOnly(node) || this.formPart(node)) continue;
        const signatures = this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(node)));
        if (!signatures.some((each) => each.parameters.some((_, at) => this.formHolds(this.facts.parameterType(each, at), 0, new Set())))) continue;
        const found = node.kind === this.kind.Identifier ? this.declarationOf(node) : undefined;
        const declared = found && found.getSourceFile().fileName === this.file ? found : undefined;
        const fn = declared?.kind === this.kind.FunctionDeclaration ? declared
          : declared?.kind === this.kind.VariableDeclaration && (declared as Ast.VariableDeclaration).initializer && this.isFunctionLiteral(this.skipOuter((declared as Ast.VariableDeclaration).initializer!))
            ? this.skipOuter((declared as Ast.VariableDeclaration).initializer!) : undefined;
        if (fn && this.formCallbackSite(fn)) continue;
        leave(node, `the form gives its values to "${this.shortText(node)}", where the compiler does not follow them`);
      }
    }
  }

  /**
   * The call or element a function is handed to where a form gives it values: a function literal written there (through
   * object and array literals and a JSX attribute), or a function of this module (declared, or a `const` of a function
   * literal) every use of which is so handed to the same form. Undefined otherwise.
   */
  protected formCallbackSite(fn: Ast.Node): Ast.Node | undefined {
    if (!this.formsPossible()) return undefined;
    const k = this.kind;
    let name: Ast.Node | undefined;
    if (fn.kind === k.FunctionDeclaration) name = (fn as Ast.FunctionDeclaration).name;
    else {
      let outer = fn;
      while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
      if (outer.parent?.kind === k.VariableDeclaration && same((outer.parent as Ast.VariableDeclaration).initializer, outer) &&
        this.isConstName((outer.parent as Ast.VariableDeclaration).name)) name = (outer.parent as Ast.VariableDeclaration).name;
    }
    if (name) {
      if (name.kind !== k.Identifier || fn.getSourceFile().fileName !== this.file) return undefined;
      // Only a name handed somewhere as written can be given only to forms: the rest are not asked for their uses.
      if (!this.formHandedNames) {
        const names = new Set<string>();
        const walk = (node: Ast.Node): void => {
          if (node.kind === k.Identifier && this.formHandedSite(node)) names.add((node as Ast.Identifier).text);
          node.forEachChild(walk);
        };
        walk(fn.getSourceFile());
        this.formHandedNames = names;
      }
      if (!this.formHandedNames.has((name as Ast.Identifier).text)) return undefined;
      const uses = this.usesOf(name as Ast.Identifier);
      let first: Ast.Node | undefined;
      let made: Ast.CallExpression | undefined;
      for (const use of uses) {
        const site = this.formHandedSite(use);
        const form = site && this.formSite(site);
        if (!form || (made && !same(made, form.made))) return undefined;
        first ??= site;
        made = form.made;
      }
      return first;
    }
    return this.formHandedSite(fn);
  }

  /** The call or element a value is handed to as written (through object and array literals and a JSX attribute). */
  private formHandedSite(fn: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    let at = fn;
    for (let depth = 0; depth < 6; depth++) {
      while (at.parent && this.isWrapper(at.parent)) at = at.parent;
      const parent = at.parent;
      if (!parent) return undefined;
      if ((parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, at)) || parent.kind === k.ArrayLiteralExpression) {
        at = parent.kind === k.PropertyAssignment ? parent.parent! : parent;
        continue;
      }
      if (parent.kind === k.CallExpression) return (parent as Ast.CallExpression).arguments.some((argument) => same(argument, at)) ? parent : undefined;
      if (parent.kind === k.JsxExpression && parent.parent?.kind === k.JsxAttribute) return parent.parent.parent?.parent;
      return undefined;
    }
    return undefined;
  }

  /** The form a call or element is a method or hook of, and the paths it is given; undefined when it is none. */
  protected formSite(site: Ast.Node): { made: Ast.CallExpression; keys: FormKey[]; runtime: Ast.Node[] } | undefined {
    if (!this.formsPossible()) return undefined;
    const k = this.kind;
    let made: Ast.CallExpression | undefined;
    let except: Ast.Node | undefined;
    if (site.kind === k.CallExpression) {
      if (this.formMade(site)) return { made: site as Ast.CallExpression, keys: [], runtime: [] };
      const part = this.formPart((site as Ast.CallExpression).expression);
      if (part?.path.length) made = part.made;
    }
    if (!made) {
      const hook = this.formHook(site);
      made = hook?.made;
      except = hook?.part;
    }
    if (!made) return undefined;
    const keys: FormKey[] = [];
    const runtime: Ast.Node[] = [];
    for (const value of this.formSiteValues(site, site.kind === k.CallExpression ? undefined : except)) this.formKeys(value, keys, runtime, 0);
    return { made, keys, runtime };
  }

  /**
   * What a form gives back, typed `type` (a method's result, a parameter of a function it is given, a member of either):
   * the data at the one path the call names (`getValues('author')`, `useFieldArray({ control, name: 'author.todos' })`),
   * where it is typed as what is there; the data it was given, where typed as that; the members of an object around them
   * (`{ field: { value } }`), each the same way. Where it holds schema data that is none of these (a list of values of
   * several paths, a loose type), reading it is said (TACTIQL1001).
   */
  protected formValue(type: Sync.Type, made: Ast.CallExpression, keys: readonly FormKey[], at: Ast.Node, depth: number): Value {
    const { TypeFlags } = this.host.backend.sync;
    const uses = this.formUses(made);
    // (Gone out of sight, the data it was given is said where it is given: see `formInput`.)
    if (uses.leaves) return { targets: EMPTY.targets, why: REPORTED };
    const whole = uses.data.filter((each) => !each.prefix.length).map((each) => each.node);
    const roots = [...new Set(whole.flatMap((node) => this.formDataTypenames(node)))];
    const named = keys.filter((key) => roots.some((typename) => this.schema.field(typename, key.path[0]!)));
    const key = named.length === 1 || (named.length && named.every((each) => each.path.join('.') === named[0]!.path.join('.'))) ? named[0] : undefined;
    const why = `"${this.shortText(at)}" is a value the form made by "${this.shortText(made.expression)}" gives back, and the compiler cannot tell which of the data it was given it holds`;
    const value = (type: Sync.Type, depth: number): Value => {
      const own = this.withoutNullish(type);
      if (own.flags & (TypeFlags.Any | TypeFlags.Unknown)) return { targets: EMPTY.targets, why };
      const items = this.facts.isList(own) ? this.listItemTypes(own).map((item) => this.withoutNullish(item)) : [own];
      const kinds = items.flatMap((item) => this.dataTypenames(item));
      if (kinds.length) {
        const out: Value[] = [];
        // (A list at the path, `useFieldArray`'s fields of `author.todos`, is that list, also where the data is of its type.)
        const there = key ? uses.data.flatMap((each) => each.prefix.every((step, index) => key.path[index] === step)
          ? this.typenamesAtPath(this.formDataTypenames(each.node), key.path.slice(each.prefix.length)) : []) : [];
        const atPath = !!key && kinds.some((kind) => there.includes(kind));
        if (atPath) out.push(this.formPathValue(uses.data, key!));
        if (kinds.some((kind) => roots.includes(kind)) && !(atPath && this.facts.isList(own) && this.listAtPath(roots, key!.path))) out.push(this.union(whole));
        return out.length ? this.mergeValues(out) : { targets: EMPTY.targets, why };
      }
      if (!this.formHolds(own, 0, new Set())) return EMPTY;
      if (depth > 3 || this.facts.isList(own) || this.checker.isTupleType(own) || this.facts.callSignaturesOf(own).length ||
        !(own.flags & (TypeFlags.Object | TypeFlags.Intersection))) return { targets: EMPTY.targets, why };
      const lazy = new Map<string, Lazy<Value>>();
      for (const property of this.checker.getPropertiesOfType(own)) {
        const member = this.checker.getTypeOfSymbol(property);
        lazy.set(property.name, lazyValue(() => value(member, depth + 1)));
      }
      return { targets: EMPTY.targets, lazy };
    };
    return value(type, depth);
  }

  /** The schema types of data given to a form: its own, or for an object made of spreads (`{ ...todo, ...viewer }`), theirs. */
  private formDataTypenames(node: Ast.Node): readonly string[] {
    const own = this.dataTypenames(this.withoutNullish(this.typeAt(node)));
    if (own.length) return own;
    const inner = this.skipOuter(node);
    if (inner.kind !== this.kind.ObjectLiteralExpression) return [];
    return (inner as Ast.ObjectLiteralExpression).properties.flatMap((property) =>
      property.kind === this.kind.SpreadAssignment ? this.dataTypenames(this.withoutNullish(this.typeAt((property as Ast.SpreadAssignment).expression))) : []);
  }

  /** The schema types at a path below some (`author.todos` of Todo: Todo), lists stepped through. */
  private typenamesAtPath(typenames: readonly string[], path: readonly string[]): string[] {
    let types = [...typenames];
    for (const step of path) {
      if (/^\d+$/.test(step)) continue;
      const next = new Set<string>();
      for (const typename of types) {
        const field = this.schema.field(typename, step);
        const named = field && this.schema.compositeFieldType(field);
        if (named) for (const possible of this.schema.possibleTypes(named)) next.add(possible);
      }
      types = [...next];
    }
    return types;
  }

  /** Whether the field at the end of a path below some schema types is a list (`author.todos`). */
  private listAtPath(typenames: readonly string[], path: readonly string[]): boolean {
    const steps = path.filter((step) => !/^\d+$/.test(step));
    if (!steps.length) return false;
    const owners = this.typenamesAtPath(typenames, steps.slice(0, -1));
    return owners.some((typename) => {
      const field = this.schema.field(typename, steps[steps.length - 1]!);
      return !!field && isListType(getNullableType(field.type));
    });
  }

  /**
   * The data given to a form at a path written out: each one's member at each step below where it is given (an item of a
   * list where a step is a number).
   */
  private formPathValue(data: readonly { node: Ast.Node; prefix: readonly string[] }[], key: FormKey): Value {
    const values = data.filter((each) => each.prefix.every((step, index) => key.path[index] === step)).map((each) => {
      let value = this.resolve(each.node);
      for (const step of key.path.slice(each.prefix.length)) {
        if (/^\d+$/.test(step)) continue;
        value = this.memberOf(value, step, key.at, undefined);
      }
      return value;
    });
    return this.mergeValues(values);
  }

  /**
   * For the call that hands schema data to a form, where it is made or to a method of it (see `formMade`): each path the
   * code writes where the form takes one selects that field of the data (`register('text')`), a path known only when the
   * program runs is TACTIQL1013, and where the form goes out of sight (see `formUses`) the data is said there
   * (TACTIQL1352). True when the data is accounted for here.
   */
  private formInput(input: Input, context: SinkContext): boolean {
    if (!this.formsPossible()) return false;
    const k = this.kind;
    const node = context.node;
    if (node.kind !== k.CallExpression || input.held) return false;
    const call = node as Ast.CallExpression;
    const part = this.formMade(call) ? undefined : this.formPart(call.expression);
    const made = this.formMade(call) ? call : part?.path.length ? part.made : undefined;
    if (!made) return false;
    // The data, and below which path of the form it is: an object made of it (`{ ...todo, ...viewer }`, `{ author: todo.author }`)
    // gives each its own.
    const sources: { expression: Ast.Node; prefix: string[] }[] = [];
    const inner = this.skipOuter(input.expression);
    if (inner.kind === k.ObjectLiteralExpression && !this.formDataTypenames(inner).length) return false;
    if (inner.kind === k.ObjectLiteralExpression && !this.dataTypenames(this.withoutNullish(this.typeAt(inner))).length) {
      for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.SpreadAssignment) sources.push({ expression: (property as Ast.SpreadAssignment).expression, prefix: [] });
        else if (property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment) {
          const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : (property as Ast.ShorthandPropertyAssignment).name;
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          if (name !== undefined && this.carriedAt(value).length) sources.push({ expression: value, prefix: [name] });
        }
      }
    } else sources.push({ expression: input.expression, prefix: [] });
    // Given to a method beside a path (`setValue('author', todo.author)`): the data is there.
    if (part?.path.length) {
      const keys: FormKey[] = [];
      call.arguments.forEach((argument, index) => {
        if (index !== input.index && !this.heldTypenames(this.typeAt(argument)).length) this.formKeys(argument, keys, [], 0);
      });
      const prefix = this.formPrefix(keys);
      for (const source of sources) source.prefix = [...prefix, ...source.prefix];
    }
    const uses = this.formUses(made);
    const callee = this.shortText(made.expression);
    let handled = false;
    for (const source of sources) {
      const targets = this.resolve(source.expression).targets;
      const typenames = [...new Set(targets.flatMap((target) => this.schema.possibleTypes(target.set.type)))];
      if (!typenames.length) continue;
      handled = true;
      // (What the place's type reads of it, `DeepPartial<T>` of every field, is what the form reads: see `sinkFlows`.)
      this.indexedInputs.add(keyOf(source.expression));
      if (uses.leaves) {
        if (this.reportedKeys.has(keyOf(source.expression))) continue;
        this.reportedKeys.add(keyOf(source.expression));
        this.formLeaves(source.expression, typenames, callee, uses.leaves.where);
        continue;
      }
      const text = this.shortText(source.expression);
      for (const key of uses.keys) {
        if (key.path.length <= source.prefix.length || source.prefix.some((step, at) => key.path[at] !== step)) continue;
        const path = key.path.slice(source.prefix.length);
        if (!typenames.some((typename) => this.schema.field(typename, path[0]!))) continue;
        this.selectPath(targets, typenames, path, source.expression, callee, key.at);
      }
      for (const at of uses.runtime) this.formRuntimeKey(at, typenames, text);
    }
    if (handled) this.indexedInputs.add(keyOf(input.expression));
    return handled;
  }

  /**
   * Data a function of a form's options gives it (`defaultValues: async () => todo`), said where it is returned: what the
   * form reads of it there is not followed (TACTIQL1352).
   */
  private formReturned(call: Ast.CallExpression, inputs: readonly Input[]): void {
    if (!inputs.some((input) => this.isFnNode(this.skipOuter(input.expression))) || !this.formMade(call)) return;
    const uses = this.formUses(call);
    if (!uses.leaves) return;
    const callee = this.shortText(call.expression);
    for (const node of uses.returned) {
      const typenames = [...new Set(this.resolve(node).targets.flatMap((target) => this.schema.possibleTypes(target.set.type)))];
      if (!typenames.length || this.reportedKeys.has(keyOf(node))) continue;
      this.reportedKeys.add(keyOf(node));
      this.indexedInputs.add(keyOf(node));
      this.formLeaves(node, typenames, callee, uses.leaves.where);
    }
  }

  /** TACTIQL1352 at data given to a form that goes out of sight, at `where`. */
  private formLeaves(at: Ast.Node, typenames: readonly string[], callee: string, where: string): void {
    const text = this.shortText(at);
    const fields = this.fieldsToShow(typenames);
    const object = this.isPlainOperand(this.skipOuter(at)) ? text : `(${text})`;
    this.report('error', codes.libraryAny, at,
      `Cannot tell which fields "${callee}" reads on "${text}": ${where}, so a field read there would be missing at run time. ` +
        'Read the form only where it is made, by the paths written out to its methods and what they give back, or hand it the fields it needs ' +
        `as a plain object: { ${fields.map((field) => `${field}: ${object}.${field}`).join(', ')} }.`,
      { recipe: 'hand-the-fields' });
  }

  /** TACTIQL1013 where a form takes a path of the data and is given one known only when the program runs. */
  private formRuntimeKey(at: Ast.Node, typenames: readonly string[], text: string): void {
    const { TypeFlags } = this.host.backend.sync;
    const expected = this.checker.getContextualType(at as Ast.Expression) ?? this.typeAt(at);
    const members = this.unionMembers([expected]);
    const paths = members.some((member) => {
      if (member.flags & TypeFlags.StringLiteral) {
        const first = String((member as Sync.LiteralType).value).split('.')[0]!;
        return typenames.some((typename) => !!this.schema.field(typename, first));
      }
      return !!(member.flags & TypeFlags.TemplateLiteral);
    });
    if (!paths || this.reportedKeys.has(`form:${keyOf(at)}`)) return;
    this.reportedKeys.add(`form:${keyOf(at)}`);
    this.report('error', codes.computedKey, at,
      `"${this.shortText(at)}" is a path of the form's data known only when the program runs, so the compiler cannot tell which field of "${text}" it ` +
        `reads. Write the path out where the form takes it (${this.keyExample(typenames)}), or pick it from paths written out ('a' or 'b' by a condition).`,
      { recipe: 'type-key' });
  }

  /**
   * For `libraryKeys`: whether a call of code out of sight that is given schema data at a place of its own type parameter
   * consumes it there, so whatever it reads of it is not seen: its result does not give the data back (`string`,
   * `WorkSheet`, an object written out whose members hold only functions and objects of their own, as react-hook-form's
   * `UseFormReturn`), where a container that holds it (`[S, Dispatch]` of `useState`, `Promise<T>`, `Map<K, V>`, `Fuse<T>`,
   * `Readonly<T>`, `{ data: T }`) is read where its contents are. Not the language's own functions, React's hooks, a
   * function that lists every key (TACTIQL1351's), a type parameter constrained to fields of the data, nor a
   * call that is given an item beside the rows at a place of the same parameter (`includes(todos, todo)`, `indexOf`),
   * which compares them.
   */
  private consumedWhole(call: Ast.CallExpression, declared: Sync.Signature, own: readonly number[], tied: ReadonlySet<number>, input: Input,
    typenames: readonly string[]): boolean {
    const k = this.kind;
    const signature = this.signatureOf(call);
    const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
    const path = declaration?.path;
    if (!path || path === this.host.generatedPath || /[\\/]lib\.[\w.]+\.d\.ts$/.test(path) || !!tactiqlPackageOf(path)) return false;
    // A test's assertion (`expect(todo)`, `assert.deepStrictEqual(value, todo)`): it compares what it is given, and a
    // field missing there fails the test (see `ASSERTION_PACKAGES`).
    const declaredAt = declaration?.resolve();
    if (declaredAt && this.assertionPackage(declaredAt)) return false;
    const callee = this.skipOuter(call.expression);
    if (this.libraryHook(call) || (callee.kind === k.Identifier && HOOKS_THAT_DO_NOT_THROW.has((callee as Ast.Identifier).text))) return false;
    // (A function that lists every key of it, `keys(todo)`, is TACTIQL1351's: see `checkWholeReads`.)
    if (input.name === undefined && this.enumeratesArgument(call, input.index)) return false;
    const { TypeFlags } = this.host.backend.sync;
    const mentions = (type: Sync.Type) => [...tied].some((parameter) => this.typeMentions(type, parameter, 0));
    // A function, or an object of functions (rxjs's `Partial<Observer<T>>`), that is called with the data.
    const calledWith = (type: Sync.Type, depth: number): boolean => depth <= 2 && this.unionMembers([this.withoutNullish(type)]).some((member) => {
      const signatures = this.facts.callSignaturesOf(member);
      if (signatures.length) return signatures.some((each) => each.parameters.some((_, at) => mentions(this.facts.parameterType(each, at))));
      return !!(member.flags & TypeFlags.Object) && !this.facts.isList(member) &&
        this.checker.getPropertiesOfType(member).some((property) => calledWith(this.checker.getTypeOfSymbol(property), depth + 1));
    });
    const opening = new Set<number>();
    const carries = (type: Sync.Type | undefined, opened: boolean, depth: number): boolean => {
      if (!type || depth > 5) return false;
      if (tied.has(type.id)) return true;
      const next = (each: Sync.Type | undefined) => carries(each, opened, depth + 1);
      if (type.flags & TypeFlags.UnionOrIntersection) return (type as Sync.UnionOrIntersectionType).getTypes().some(next);
      if (type.flags & TypeFlags.Substitution) return next((type as Sync.SubstitutionType).getBaseType());
      if (type.isIndexedAccessType()) return next(type.getObjectType());
      if (type.isConditionalType()) return [type.getCheckType(), type.getTrueType(), type.getFalseType()].some(next);
      if (type.isMappedType()) return next(type.getConstraintType()) || next(type.getTemplateType());
      if (type.isTypeReference()) {
        if (!this.checker.getTypeArguments(type).some(next)) return false;
        // The language's own containers (`Promise<T>`, `Map<K, V>`, a list, a tuple) hold what they are made of. A class
        // or interface of a package (`Fuse<T>`, `Exporter<T>`) gives the data back only through its members: one that
        // holds it, a method that returns it or calls back with it, an index signature of it. One that only takes it and
        // gives back strings (`new Exporter(todos).toCsv()`) consumed it where it may read any field.
        const declarations = type.getSymbol()?.declarations ?? [];
        if (this.facts.isList(type) || this.checker.isTupleType(type) || !declarations.length ||
          declarations.every((declaration) => /[\\/]lib\.[\w.]+\.d\.ts$/.test(declaration.path))) return true;
        if (opening.has(type.id)) return false;
        opening.add(type.id);
        // What it holds is what a generic of the project is taken to hold (`TypeFacts.heldTypes`): its members' types, its
        // methods' results, its index signatures. Beside that, a method that calls back with the data gives it back there.
        if (this.facts.heldTypes(type).some((held) => carries(held, false, depth + 1))) return true;
        return this.facts.typesOfSymbols(this.facts.recordMembers(type)[0]).some((member) => !!member &&
          this.facts.callSignaturesOf(this.withoutNullish(member)).some((each) => each.parameters.some((_, at) => calledWith(this.facts.parameterType(each, at), 0))));
      }
      // An object written out (`{ data: T; refetch(): void }`): a member that holds the data, not a function, nor what the
      // objects in it hold (react-hook-form's `control._options.values`).
      if (opened || !(type.flags & TypeFlags.Object)) return false;
      return this.checker.getPropertiesOfType(type).some((property) => {
        const member = this.checker.getTypeOfSymbol(property);
        return !this.facts.callSignaturesOf(this.withoutNullish(member)).length && carries(member, true, depth + 1);
      });
    };
    if (carries(this.checker.getReturnTypeOfSignature(declared), false, 0)) return false;
    // A type parameter constrained to fields of the data (`<T extends { done: boolean }>(todos: T[])`): those are what it
    // reads, selected where the constraint is taken; with an index signature beside them (`{ done: boolean; [key: string]:
    // unknown }`) it may read any other field too.
    const at = input.name === undefined ? [this.facts.parameterType(declared, input.index)] : this.genericMember([this.facts.parameterType(declared, input.index)], input.name);
    const parameters: Sync.TypeParameter[] = [];
    const find = (type: Sync.Type, depth: number): void => {
      if (depth > 4) return;
      if (type.isTypeParameter()) {
        if (own.includes(type.id)) parameters.push(type);
        return;
      }
      for (const member of this.unionMembers([type])) {
        if (member !== type) find(member, depth + 1);
        else for (const item of this.listItemTypes(member)) find(item, depth + 1);
      }
    };
    for (const type of at) find(type, 0);
    // (A union of them, `{ done: boolean } | { text: string }`, names what each member names, beside a member no row can be:
    // `undefined`, a function. See `libraryConstrained`'s fixture.)
    const namesFields = (constraint: Sync.Type | undefined): boolean => {
      if (!constraint) return false;
      const members = this.unionMembers([this.withoutNullish(constraint)]).filter((member) => !this.facts.callSignaturesOf(member).length);
      return members.some((member) => this.checker.getPropertiesOfType(member).some((property) => typenames.some((typename) => !!this.schema.field(typename, property.name)))) &&
        members.every((member) => !this.checker.getIndexInfosOfType(member).length);
    };
    if (parameters.some((parameter) => namesFields(parameter.getConstraint()))) return false;
    // A function handed beside the data at a place that takes it (`R.pipe(todos, R.map(...))`): the data goes to it, which
    // is followed, or said where it is not (TACTIQL1055).
    const hands = (call.arguments ?? []).some((argument, index) => index !== input.index && argument.kind !== k.SpreadElement &&
      this.unionMembers([this.facts.parameterType(declared, index)]).some((member) => this.facts.callSignaturesOf(member).some((each) =>
        each.parameters.some((_, at) => [...tied].some((parameter) => this.typeMentions(this.facts.parameterType(each, at), parameter, 0))))));
    if (hands) return false;
    // The same in the object the data is given in, at a member the call gives (`useReactTable({ data, columns })`, whose
    // columns take a row in `accessorFn`), in a list or an object there. Not a member it leaves out (react-hook-form's
    // `resolver`), nor a handler (`onRow`), which do not read the data for what the call makes of it.
    const argument = call.arguments?.[input.index];
    if (input.name !== undefined && argument && argument.kind !== k.SpreadElement) {
      const takesData = (type: Sync.Type, depth: number): boolean => depth <= 3 && this.unionMembers([type]).some((member) => {
        const signatures = this.facts.callSignaturesOf(member);
        if (signatures.length) return !this.handlerType([member]) && signatures.some((each) =>
          each.parameters.some((_, at) => [...tied].some((parameter) => this.typeMentions(this.facts.parameterType(each, at), parameter, 0))));
        const items = this.listItemTypes(member);
        if (items.length) return items.some((item) => takesData(item, depth + 1));
        return !!(member.flags & TypeFlags.Object) &&
          this.checker.getPropertiesOfType(member).some((property) => takesData(this.withoutNullish(this.checker.getTypeOfSymbol(property)), depth + 1));
      });
      const given = this.checker.getPropertiesOfType(this.withoutNullish(this.typeAt(argument))).map((property) => property.name).filter((name) => name !== input.name);
      const parameter = this.facts.parameterType(declared, input.index);
      if (given.some((name) => this.genericMember([parameter], name).some((member) => takesData(this.withoutNullish(member), 0)))) return false;
    }
    // A method of what holds the same data (`expect(todo).toBe(todo)`, `_(todos).includes(todo)`): it compares them.
    if (callee.kind === k.PropertyAccessExpression &&
      this.heldTypenames(this.withoutNullish(this.typeAt((callee as Ast.PropertyAccessExpression).expression))).some((typename) => typenames.includes(typename))) return false;
    if (input.name !== undefined) return true;
    // An item of the rows beside them at a place of the same type parameter: the call compares them.
    return !(call.arguments ?? []).some((argument, index) => index !== input.index && argument.kind !== k.SpreadElement &&
      own.some((parameter) => this.typeMentions(this.facts.parameterType(declared, index), parameter, 0)) &&
      this.carriedAt(argument).some((typename) => typenames.includes(typename)));
  }

  /**
   * For `libraryKeys`: a member type a library reads a field by, typed as any string (MUI's `field: string`, react-data-grid's
   * `key: string`, React's `Key`, `PropertyKey`): some string, and nothing but strings, numbers and null or undefined.
   */
  private plainKeyType(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    return members.some((member) => member.flags & TypeFlags.String) && members.every((member) =>
      member.flags & (TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BigIntLike | TypeFlags.ESSymbolLike | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void));
  }

  /**
   * For `libraryKeys`' `recordKeys`: a map of names to strings, under any name (`{ [key: string]: string }`, chart.js's
   * `parsing`), beside `false` or nothing: no named member, and each index signature's value a plain string.
   */
  private keyRecord(types: readonly Sync.Type[]): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const members = this.unionMembers(types.map((type) => this.withoutNullish(type))).filter((member) =>
      !(member.flags & (TypeFlags.BooleanLiteral | TypeFlags.Boolean | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
    return members.length > 0 && members.every((member) => {
      if (!(member.flags & TypeFlags.Object) || this.facts.callSignaturesOf(member).length) return false;
      const [properties, indexes] = this.facts.recordMembers(member);
      return !properties.length && indexes.length > 0 && indexes.every((info) => this.plainKeyType(info.valueType));
    });
  }

  /** For `libraryKeys`: a list of such strings (minisearch's `fields: string[]`, `readonly string[]`). */
  private plainKeyList(type: Sync.Type): boolean {
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    const list = this.withoutNullish(type);
    // (Told by the type's flags first: the checker's array test is a round trip, and a library's column type has dozens of
    // members typed as functions and objects of their own, which no array is.)
    if (!(list.flags & TypeFlags.Object) || !((list as Sync.ObjectType).objectFlags & ObjectFlags.Reference)) return false;
    const element = this.facts.isArray(list) ? this.facts.typeArguments(list)[0] : undefined;
    return !!element && this.plainKeyType(element);
  }

  /**
   * For `libraryKeys`: whether a function's declared type is a handler's, called for what it does and not for a value
   * (Formik's `onSubmit: (values, helpers) => void | Promise<any>`, `onChange`): every call signature returns `void`,
   * `undefined`, or a promise of nothing in particular. What such a function reads of the data is not how the library
   * reads it to show it. False where no type says (a function the library types `any`).
   */
  private handlerType(types: readonly Sync.Type[]): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const signatures = this.unionMembers(types).flatMap((member) => this.facts.callSignaturesOf(member));
    if (!signatures.length) return false;
    const nothing = (type: Sync.Type) => !!(type.flags & (TypeFlags.Void | TypeFlags.Undefined | TypeFlags.Never));
    return signatures.every((signature) => this.unionMembers([this.checker.getReturnTypeOfSignature(signature)]).every((member) => {
      if (nothing(member)) return true;
      const name = member.getSymbol()?.name;
      if (!member.isTypeReference() || (name !== 'Promise' && name !== 'PromiseLike')) return false;
      return this.checker.getTypeArguments(member).every((argument) => nothing(argument) || !!(argument.flags & (TypeFlags.Any | TypeFlags.Unknown)));
    }));
  }

  /**
   * For `libraryKeys`: a member type a library reads a field or a path of fields by, written as a list or as one name (a Fuse
   * key's `name: string | string[]`), or a list alone (papaparse's `fields: string[]`, see `plainKeyList`).
   */
  private keyOrKeyList(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const members = this.unionMembers([type]);
    return members.some((member) => this.plainKeyList(member)) && members.every((member) => this.plainKeyList(member) ||
      !!(member.flags & (TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
  }

  /** Whether names make a path of fields from the data's types (`['author', 'name']`): each a field, each before the last of an object type. */
  private fieldPath(typenames: readonly string[], parts: readonly string[]): boolean {
    let types = typenames;
    for (const [index, part] of parts.entries()) {
      const field = types.map((type) => this.schema.field(type, part)).find((each) => !!each);
      if (!field) return false;
      if (index === parts.length - 1) return true;
      const named = this.schema.compositeFieldType(field);
      if (!named) return false;
      types = this.schema.possibleTypes(named);
    }
    return false;
  }

  /**
   * For `libraryKeys`: the members of a library's object type (`types`, but `except`) that take what React renders
   * (`header?: ReactNode`), or a function given no row that returns it (`renderHeader: () => ReactNode`): where a label
   * goes that names no field. Told by the type: the element type of `element`'s JSX, or React's element type (`props`,
   * `type` and `key`).
   */
  private renderedMembers(types: readonly Sync.Type[], except: string, element: Ast.Node | undefined): string[] {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const elementType = element && (element.kind === k.JsxOpeningElement || element.kind === k.JsxSelfClosingElement)
      ? this.typeAt(element.parent?.kind === k.JsxElement ? element.parent : element) : undefined;
    const renders = (type: Sync.Type): boolean => this.unionMembers([this.withoutNullish(type)]).some((member) => {
      if (member.flags & (TypeFlags.Any | TypeFlags.Unknown) || !(member.flags & (TypeFlags.Object | TypeFlags.Intersection)) || this.facts.callSignaturesOf(member).length) return false;
      if (elementType && member.id === elementType.id) return true;
      const names = new Set(this.checker.getPropertiesOfType(member).map((property) => property.name));
      return names.has('props') && names.has('type') && names.has('key');
    });
    const out: string[] = [];
    for (const container of this.unionMembers(types.map((each) => this.withoutNullish(each)))) {
      if (!(container.flags & (TypeFlags.Object | TypeFlags.Intersection))) continue;
      for (const property of this.checker.getPropertiesOfType(container)) {
        if (property.name === except || out.includes(property.name)) continue;
        const type = this.withoutNullish(this.facts.propertyType(container, property.name) ?? this.checker.getTypeOfSymbol(property));
        const signatures = this.facts.callSignaturesOf(type);
        const label = signatures.length
          ? signatures.some((signature) => !signature.parameters.some((_, index) => this.reachesRow(this.facts.parameterType(signature, index), 0)) &&
            renders(this.checker.getReturnTypeOfSignature(signature)))
          : renders(type);
        if (label) out.push(property.name);
      }
    }
    return out.slice(0, 2);
  }

  /**
   * What a package's element given rows hands the library, as `childColumns` (children-columns.ts) sorts it: the
   * element's own props (`parent`; not the rows, nor those typed by its type parameters, which `libraryKeys` walks), and
   * each element inside it: a package's component, one child per item for one made by `.map` over a list the compiler
   * sees (written in place, or a const of this module nothing writes), its props those the item holds (`{...column}`,
   * `dataKey={bar.dataKey}`); a component of this project, whose reads the library may reach, is opaque. A child generic
   * in its props (recharts' `<Bar>`, `dataKey?: DataKey<T>` with `Bar`'s own `T`) has its keys typed; one given data of
   * its own at a position of its type parameter (`<Bar data={rows} dataKey="x" />`) reads that data, and is left to its
   * own walk.
   */
  private childInstances(element: Ast.JsxOpeningLikeElement, props: Sync.Type, skip: (name: string) => boolean): ChildInstance<Ast.Node>[] {
    const k = this.kind;
    if (element.kind !== k.JsxOpeningElement) return [];
    const out: ChildInstance<Ast.Node>[] = [];
    const component = this.shortText(element.tagName);
    const own = this.writtenProps(element).filter(({ name, spread }) => spread || !skip(name));
    out.push({ component, parent: true, props: own.map(({ name, value, spread }) => spread
      ? { name: '', value, typedKey: false, plainString: false, inert: false, opaque: 'spread' as const, text: `<${component} {...${this.shortText(value)}}>` }
      : this.childProp(element, component, props, new Set(), name, value)) });
    const visit = (node: Ast.Node, depth: number): void => {
      if (depth > 12) return;
      if (node.kind === k.JsxElement || node.kind === k.JsxSelfClosingElement) {
        const child = (node.kind === k.JsxElement ? (node as Ast.JsxElement).openingElement : node) as Ast.JsxOpeningLikeElement;
        const tag = child.tagName;
        const intrinsic = tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text);
        if (!intrinsic) {
          if (this.tagComponent(child).packaged) {
            const instances = this.childInstancesOf(child);
            if (instances) out.push(...instances);
          } else {
            out.push({ component: this.shortText(tag), props: [{ name: '', value: child, typedKey: false, plainString: false, inert: false, opaque: 'component',
              text: `<${this.shortText(tag)}>` }] });
          }
        }
        // Its children (not its props: a function or an element handed there is the prop's, told by `childProp`).
        if (node.kind === k.JsxElement) for (const each of (node as Ast.JsxElement).children) visit(each, depth + 1);
        return;
      }
      node.forEachChild((each) => visit(each, depth + 1));
    };
    for (const child of (element.parent as Ast.JsxElement).children) visit(child, 0);
    return out;
  }

  /** The props an element is written with: by name, those of a spread of an object read where it is written; another spread as itself. */
  private writtenProps(element: Ast.JsxOpeningLikeElement): { name: string; value: Ast.Node; spread?: boolean }[] {
    const k = this.kind;
    const written: { name: string; value: Ast.Node; spread?: boolean }[] = [];
    for (const attribute of element.attributes.properties) {
      if (attribute.kind === k.JsxSpreadAttribute) {
        const expression = (attribute as Ast.JsxSpreadAttribute).expression;
        const held = this.spreadObject(expression);
        if (held) for (const [name, value] of held) written.push({ name, value });
        else written.push({ name: '', value: expression, spread: true });
        continue;
      }
      const name = this.nameOfProperty((attribute as Ast.JsxAttribute).name);
      const initializer = (attribute as Ast.JsxAttribute).initializer;
      const value = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : initializer;
      if (name !== undefined && value && name !== 'key' && name !== 'ref') written.push({ name, value });
    }
    return written;
  }

  /** For `childInstances`: one package element inside the rows' element, as one child or one per item of its list. */
  private childInstancesOf(child: Ast.JsxOpeningLikeElement): ChildInstance<Ast.Node>[] | undefined {
    const k = this.kind;
    const signature = this.signatureOf(child);
    const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration?.resolve();
    const declared = declaration && this.facts.declaredSignature(declaration);
    // Generic in its props by its own signatures (recharts' `<Bar>`), not by those of a class it extends: PrimeReact's
    // `class Column extends Component<ColumnProps>` resolves to `Component`'s constructor, whose `P` the class fixes.
    const tag = this.withoutNullish(this.typeAt(child.tagName));
    const { SignatureKind } = this.host.backend.sync;
    const generic = [...this.checker.getSignaturesOfType(tag, SignatureKind.Construct), ...this.checker.getSignaturesOfType(tag, SignatureKind.Call)]
      .some((each) => (each.typeParameters ?? []).length > 0);
    const own = new Set<number>(generic ? declared?.typeParameters ?? [] : []);
    // A child not generic in its props: the props the element is checked against.
    const props = own.size && declared ? this.facts.parameterType(declared, 0) : this.checker.getContextualType(child.attributes as unknown as Ast.Expression);
    if (!props) return undefined;
    const component = this.shortText(child.tagName);
    const written = this.writtenProps(child);
    // (Given data of its own at a position of its type parameter, `<Bar data={rows} dataKey="x" />`: its keys are that data's.)
    if (own.size && written.some(({ name, value, spread }) => !spread && this.quoted(value) === undefined && !this.isFunctionLiteral(this.skipOuter(value)) &&
      this.genericMember([props], name).some((type) => [...own].some((parameter) => this.typeMentions(type, parameter, 0)) && !this.keyPosition(type, own, 0)))) {
      return undefined;
    }
    // Made by `.map` over a list: the item each prop reads (`column` of `columns.map((column) => ...)`).
    const items = this.mappedItems(written.map((each) => each.value));
    const instance = (item: ReadonlyMap<string, Ast.Node> | undefined): ChildInstance<Ast.Node> => {
      const out: ChildProp<Ast.Node>[] = [];
      for (const { name, value, spread } of written) {
        if (spread) {
          const at = items?.parameter && this.skipOuter(value);
          if (item && at && at.kind === k.Identifier && this.declarationOf(at) === items!.parameter) {
            for (const [member, held] of item) {
              if (member !== 'key' && member !== 'ref') out.push(this.childProp(child, component, props, own, member, held, `${member}={${this.shortText(held)}}`));
            }
          } else {
            out.push({ name: '', value, typedKey: false, plainString: false, inert: false, opaque: 'spread', text: `<${component} {...${this.shortText(value)}}>` });
          }
          continue;
        }
        const member = item && items ? this.itemMember(value, items.parameter) : undefined;
        if (member !== undefined) {
          const held = item!.get(member);
          if (held) out.push(this.childProp(child, component, props, own, name, held, `${name}={${this.shortText(value)}}`));
          continue;
        }
        out.push(this.childProp(child, component, props, own, name, value));
      }
      return { component, props: out };
    };
    return items?.list ? items.list.map((item) => instance(item)) : [instance(undefined)];
  }

  /** A string written as one (`"x"`, `'x'`, `` `x` ``), through parentheses and casts. */
  private quoted(value: Ast.Node): string | undefined {
    const literal = this.skipOuter(value);
    return literal.kind === this.kind.StringLiteral || literal.kind === this.kind.NoSubstitutionTemplateLiteral ? (literal as Ast.StringLiteral).text : undefined;
  }

  /**
   * For `childInstances`: what one prop of the element or a child hands the library, by its type and its value (see
   * `childColumns`). Also for `libraryKeys`: a member of an object written in a call or a prop typed by the rows' type
   * parameter (`props` the types declared there; `element` the element whose prop it is, none in a call).
   */
  private childProp(element: Ast.JsxOpeningLikeElement | undefined, component: string, props: Sync.Type | readonly Sync.Type[], own: ReadonlySet<number>,
    name: string, value: Ast.Node, shown?: string): ChildProp<Ast.Node> {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const node = this.skipOuter(value);
    const containers = 'flags' in props ? [props as Sync.Type] : props as readonly Sync.Type[];
    const types = this.genericMember(containers, name);
    const literal = this.quoted(value);
    const text = `<${component} ${shown ?? (literal !== undefined && value.kind === k.StringLiteral ? `${name}=${this.shortText(value)}` : `${name}={${this.shortText(value)}}`)}>`;
    const typedKey = own.size > 0 && types.some((type) => this.keyPosition(type, own, 0));
    const plainString = types.some((type) => this.plainKeyType(type));
    const base = { name, value, literal, typedKey, plainString, inert: false, text };
    // What React renders (`header?: ReactNode`), told by an element of this module's JSX fitting it.
    const renderable = () => {
      if (!element) return false;
      const elementType = this.typeAt(element.parent.kind === k.JsxElement ? element.parent : element);
      // (The element's type itself, or React's element type it fits, which has `props`: not any object type an empty
      // `JSX.Element` would fit.)
      return this.unionMembers(types).some((member) => member.id === elementType.id || (!(member.flags & (TypeFlags.Any | TypeFlags.Unknown)) &&
        !!(member.flags & (TypeFlags.Object | TypeFlags.Intersection)) && this.checker.getPropertiesOfType(member).some((property) => property.name === 'props') &&
        this.checker.isTypeAssignableTo(elementType, member)));
    };
    // One the analysis follows as called with a row (see `annotatedRowsOf`): what it reads is selected where it reads it.
    const held = node.kind === k.Identifier ? this.declarationOf(node) : undefined;
    const written = this.isFunctionLiteral(node) ? node : held?.kind === k.VariableDeclaration && this.isConstName((held as Ast.VariableDeclaration).name) &&
      (held as Ast.VariableDeclaration).initializer && this.isFunctionLiteral(this.skipOuter((held as Ast.VariableDeclaration).initializer!))
      ? this.skipOuter((held as Ast.VariableDeclaration).initializer!) : undefined;
    if (written) {
      const site = this.callbackSite(written as FnNode);
      if (site && this.annotatedRowsOf(written as Ast.ArrowFunction, site)) return { ...base, typedKey: false, inert: true, followed: true };
    }
    if (this.isFunctionLiteral(node)) return this.functionReadsRow(node) ? { ...base, opaque: 'function' } : { ...base, inert: true };
    if (node.kind === k.JsxElement || node.kind === k.JsxSelfClosingElement || node.kind === k.JsxFragment) {
      // An element handed as a prop (`content={<CustomTooltip />}`): a component of this project there may be given rows.
      const opening = (node.kind === k.JsxElement ? (node as Ast.JsxElement).openingElement : node) as Ast.JsxOpeningLikeElement;
      const project = node.kind !== k.JsxFragment && !(opening.tagName.kind === k.Identifier && /^[a-z]/.test((opening.tagName as Ast.Identifier).text)) &&
        !this.tagComponent(opening).packaged;
      const reaches = project && this.componentReachesRow(opening);
      return reaches ? { ...base, opaque: 'component' } : { ...base, inert: true };
    }
    if (literal !== undefined) return { ...base, inert: !typedKey && (renderable() || this.domAttribute(containers, name, 0)) };
    const type = this.withoutNullish(this.typeAt(node));
    // A function by name (`tickFormatter={format}`): what its parameters may hold.
    const signatures = this.facts.callSignaturesOf(type);
    if (signatures.length && !(type.flags & (TypeFlags.Any | TypeFlags.Unknown))) {
      const reaches = signatures.some((signature) => signature.parameters.some((_, index) => this.reachesRow(this.facts.parameterType(signature, index), 0)));
      return reaches ? { ...base, opaque: 'function' } : { ...base, inert: true };
    }
    // Strings the compiler sees all of: a list of them, the keys of an object for a prop typed with a string index
    // signature (`filters={{ title: ... }}`), a union of string literals (`sortKey: 'title' | 'number'`).
    let literals: string[] | undefined;
    if (node.kind === k.ArrayLiteralExpression) {
      const strings = (node as Ast.ArrayLiteralExpression).elements.map((each) => this.quoted(each));
      if (strings.every((each) => each !== undefined)) literals = strings as string[];
    } else if (node.kind === k.ObjectLiteralExpression) {
      // Its keys where the prop is typed with a string index signature (`filters={{ title: ... }}`), and the strings
      // written as its values (`tableStyle={{ minWidth: '50rem' }}`); a value known only when the program runs that may
      // be a string leaves it unseen.
      const keyed = this.unionMembers(types).some((member) => this.checker.getIndexInfosOfType(member).some((info) => !!(info.keyType.flags & TypeFlags.String)));
      literals = this.writtenStrings(node as Ast.ObjectLiteralExpression, keyed, 0);
    } else {
      const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
      if (members.every((member) => !!(member.flags & TypeFlags.StringLiteral))) literals = members.map((member) => (member as Sync.StringLiteralType).value);
    }
    if (literals && !typedKey && (renderable() || this.domAttribute(containers, name, 0))) return { ...base, inert: true };
    if (literals) return { ...base, literals };
    if (typedKey) return base;
    // Nothing of a field name it can carry, or what React renders, or the DOM's (`className={styles.table}`, `stroke={color}`).
    const inert = !this.carriesString(type, 0) || renderable() || this.domAttribute(containers, name, 0);
    return { ...base, inert };
  }

  /**
   * For `childProp`: the strings an object written in place holds: its keys where `keyed` (a prop typed with a string
   * index signature), else its values, nested objects and lists of them; undefined when one of those values may be a
   * string the compiler does not see.
   */
  private writtenStrings(node: Ast.ObjectLiteralExpression, keyed: boolean, depth: number): string[] | undefined {
    const k = this.kind;
    if (depth > 3) return undefined;
    const out: string[] = [];
    const value = (expression: Ast.Node): boolean => {
      const inner = this.skipOuter(expression);
      const quoted = this.quoted(inner);
      if (quoted !== undefined) return out.push(quoted), true;
      if (inner.kind === k.ObjectLiteralExpression) {
        const nested = this.writtenStrings(inner as Ast.ObjectLiteralExpression, false, depth + 1);
        return nested ? (out.push(...nested), true) : false;
      }
      if (inner.kind === k.ArrayLiteralExpression) return (inner as Ast.ArrayLiteralExpression).elements.every((each) => value(each));
      return !this.carriesString(this.withoutNullish(this.typeAt(inner)), 0) || this.isFunctionLiteral(inner) && !this.functionReadsRow(inner);
    };
    for (const property of node.properties) {
      if (property.kind !== k.PropertyAssignment && property.kind !== k.ShorthandPropertyAssignment) return undefined;
      const name = this.nameOfProperty(property.name!);
      if (name === undefined) return undefined;
      // (Keyed, `filters={{ title: { value, matchMode } }}`: its keys name what it reads; what it holds at each is no key.)
      if (keyed) {
        out.push(name);
        continue;
      }
      if (!value(property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : (property as Ast.ShorthandPropertyAssignment).name)) return undefined;
    }
    return out;
  }

  /**
   * For `childProp`: whether a function handed to a library reads into a row: a parameter typed so it may hold one (any,
   * unknown, a type parameter, schema data, or an object with such a member) whose row it reads anything of (`row.x`,
   * `row[key]`, spread, handed to a function other than `String`, `Number` or `Boolean`, destructured). Formatted,
   * compared, returned or put in a template, a row is not read; a member of an object that holds one (`event.index` of
   * `{ data: any; index: number }`) is read only where that member may itself be a row (`event.data.text`).
   *
   * Never read into, either: a value that may be a row used only by a member no field of the schema is named by
   * (`v.toFixed(1)`, `v.toLocaleDateString()`), called with nothing but plain values, whose result is not read into in
   * turn; and one handed to a built-in that converts it to a primitive (`new Date(v)`, `Math.round(v)`, `takesAsValue`).
   * On a row such a member is undefined, so no field it has is missed. A field named on it (`new Date(row.createdAt)`), a
   * member that hands the row or its keys back (`ROW_MEMBERS`), a function handed to the member (`v.map((row) =>
   * row.text)`) or a key in brackets read it.
   */
  private functionReadsRow(fn: Ast.ArrowFunction | Ast.FunctionExpression): boolean {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const isRow = (type: Sync.Type) => !!(type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) || this.heldTypenames(type).length > 0;
    const outerOf = (node: Ast.Node): Ast.Node => {
      let outer = node;
      while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
      return outer;
    };
    // A value that can hold no row and hand none on: a primitive, or an object written in place of them (`{ month: 'short' }`).
    const plain = (argument: Ast.Node): boolean => {
      const node = this.skipOuter(argument);
      if (node.kind === k.ObjectLiteralExpression) {
        return (node as Ast.ObjectLiteralExpression).properties.every((property) => property.kind === k.PropertyAssignment &&
          plain((property as Ast.PropertyAssignment).initializer));
      }
      const members = this.unionMembers([this.typeAt(node)]);
      return members.length > 0 && members.every((member) => !!(member.flags & (TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BigIntLike |
        TypeFlags.BooleanLike | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
    };
    // A built-in of the language that takes what it is handed as a value (`new Date(v)`, `takesAsValue`): its value declared
    // in the language's library (an interface of the app's that adds to `Date` changes nothing of what the call does).
    const valueBuiltin = (callee: Ast.Node): boolean => {
      const target = this.calleeTarget(callee);
      const declared = target?.symbol?.valueDeclaration;
      if (!target || !declared || !isLanguageLibPath(declared.path)) return false;
      const receiver = target.receiver && this.skipOuter(target.receiver);
      if (target.receiver && receiver?.kind !== k.Identifier) return false;
      return takesAsValue(receiver ? (receiver as Ast.Identifier).text : undefined, target.text);
    };
    // Whether a use of a value that may reach a row reads into one.
    const reads = (value: Ast.Node, type: Sync.Type): boolean => {
      const use = outerOf(value);
      const parent = use.parent;
      if ((parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression) &&
        (parent as Ast.PropertyAccessExpression).expression === use) {
        if (isRow(this.withoutNullish(type))) {
          if (parent.kind !== k.PropertyAccessExpression) return true;
          const name = (parent as Ast.PropertyAccessExpression).name.text;
          if (this.schema.isFieldName(name) || ROW_MEMBERS.has(name)) return true;
          // A member no field is named by (`v.toFixed(1)`): undefined on a row, so what it gives is followed instead,
          // itself a value that may be a row, as long as nothing but plain values is handed to it.
          const member = outerOf(parent);
          const call = member.parent;
          const result = call?.kind === k.CallExpression && (call as Ast.CallExpression).expression === member ? call as Ast.CallExpression : undefined;
          if (result && !result.arguments.every(plain)) return true;
          const given = this.typeAt(result ?? parent);
          return this.reachesRow(given, 0) && reads(result ?? parent, given);
        }
        const member = this.typeAt(parent);
        return this.reachesRow(member, 0) && reads(parent, member);
      }
      if ((parent.kind === k.CallExpression || parent.kind === k.NewExpression) && (parent as Ast.CallExpression).expression !== use &&
        valueBuiltin((parent as Ast.CallExpression).expression)) return false;
      return !(parent.kind === k.TemplateSpan || parent.kind === k.BinaryExpression || parent.kind === k.PrefixUnaryExpression ||
        parent.kind === k.PostfixUnaryExpression || parent.kind === k.TypeOfExpression || parent.kind === k.ReturnStatement ||
        parent.kind === k.ConditionalExpression || parent === fn ||
        (parent.kind === k.CallExpression && (parent as Ast.CallExpression).expression !== use &&
          (parent as Ast.CallExpression).expression.kind === k.Identifier &&
          ['String', 'Number', 'Boolean'].includes(((parent as Ast.CallExpression).expression as Ast.Identifier).text)));
    };
    for (const parameter of fn.parameters) {
      const type = this.typeAt(parameter.name);
      if (!this.reachesRow(type, 0)) continue;
      if (parameter.name.kind !== k.Identifier) return true;
      const symbol = this.checker.getSymbolAtLocation(parameter.name);
      let found = false;
      const visit = (node: Ast.Node): void => {
        if (found) return;
        if (node.kind === k.Identifier && node !== parameter.name && (node as Ast.Identifier).text === (parameter.name as Ast.Identifier).text &&
          this.checker.getSymbolAtLocation(node) === symbol) {
          if (reads(node, type)) found = true;
          return;
        }
        node.forEachChild(visit);
      };
      if (fn.body) visit(fn.body);
      if (found) return true;
    }
    return false;
  }

  /**
   * For `childProp`: whether a component of this project handed to a package's element as a prop (`content={<CustomTooltip
   * />}`) may be given a row where it reads. A function whose parameter is destructured where it is declared, with no
   * rest element and no use of `arguments`, can read nothing but the props it names (`{ active, payload }`, defaults or
   * not): those are looked into, also through `memo(...)`, whose function the checker names as the tag's. Anything else,
   * its props whole: a parameter by name (`props`, destructured in the body or not), a function that also takes a `ref`
   * (`forwardRef(...)`), a class, one made by a wrapper of this project (the function it returns takes its props by name).
   */
  private componentReachesRow(opening: Ast.JsxOpeningLikeElement): boolean {
    const k = this.kind;
    const props = this.checker.getContextualType(opening.attributes as unknown as Ast.Expression) ?? this.typeAt(opening.attributes);
    const fn = this.tagComponent(opening).fn;
    const pattern = fn?.body && fn.parameters.length === 1 ? fn.parameters[0]!.name : undefined;
    if (pattern?.kind !== k.ObjectBindingPattern) return this.reachesRow(props, 0);
    const elements = (pattern as Ast.ObjectBindingPattern).elements;
    const names = elements.map((element) => element.dotDotDotToken ? undefined : this.nameOfProperty((element.propertyName ?? element.name) as Ast.PropertyName));
    let reads = false;
    const visit = (node: Ast.Node): void => {
      if (reads) return;
      if (node.kind === k.Identifier && (node as Ast.Identifier).text === 'arguments') reads = true;
      else node.forEachChild(visit);
    };
    visit(fn!.body!);
    if (reads || names.some((name) => name === undefined)) return this.reachesRow(props, 0);
    const own = this.withoutNullish(props);
    return names.some((name) => {
      const type = this.facts.propertyType(own, name!);
      return !type || this.reachesRow(type, 1);
    });
  }

  /** For `childProp`: whether a value of this type may hold a row (any, unknown, a type parameter, schema data, or such a member). */
  private reachesRow(type: Sync.Type, depth: number): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) return true;
    if (this.heldTypenames(type).length) return true;
    if (depth > 4) return false;
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.reachesRow(member, depth));
    if (!(type.flags & TypeFlags.Object) || this.facts.callSignaturesOf(type).length) return false;
    if (this.facts.isList(type)) return this.listItemTypes(type).some((item) => this.reachesRow(item, depth + 1));
    if (this.checker.getIndexInfosOfType(type).some((info) => this.reachesRow(info.valueType, depth + 1))) return true;
    return this.checker.getPropertiesOfType(type).slice(0, 40).some((property) => this.reachesRow(this.checker.getTypeOfSymbol(property), depth + 1));
  }

  /** For `childProp`: whether a value of this type may hold a string (one that could name a field). */
  private carriesString(type: Sync.Type, depth: number): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (type.flags & (TypeFlags.StringLike | TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) return true;
    if (depth > 2) return false;
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.carriesString(member, depth + 1));
    if (!(type.flags & TypeFlags.Object) || this.facts.callSignaturesOf(type).length) return false;
    if (this.facts.isList(type)) return this.listItemTypes(type).some((item) => this.carriesString(item, depth + 1));
    if (this.checker.getIndexInfosOfType(type).some((info) => this.carriesString(info.valueType, depth + 1))) return true;
    return this.checker.getPropertiesOfType(type).slice(0, 40).some((property) => this.carriesString(this.checker.getTypeOfSymbol(property), depth + 1));
  }

  /**
   * For `childProp`: whether the props an element takes have `name` from React's DOM attribute types (`HTMLAttributes`,
   * `SVGAttributes`, ... as React declares them, in `@types/react` or a module `react`), also where the element's own
   * interface declares it again (PrimeReact's DataTable declares `className` and extends the input's attributes). Read
   * off the declarations in the program, not a list.
   */
  private domAttribute(types: readonly Sync.Type[], name: string, depth: number): boolean {
    const k = this.kind;
    const fromReact = (node: Ast.Node | undefined): boolean => {
      const owner = node?.parent;
      if (owner?.kind !== k.InterfaceDeclaration || !/Attributes$/.test((owner as Ast.InterfaceDeclaration).name.text)) return false;
      if (owner.getSourceFile().fileName.includes('/@types/react/')) return true;
      for (let at: Ast.Node | undefined = owner.parent; at; at = at.parent) {
        if (at.kind === k.ModuleDeclaration && /^["']?react["']?$/i.test(this.shortText((at as Ast.ModuleDeclaration).name))) return true;
      }
      return false;
    };
    const members = this.unionMembers(types).flatMap((member) => member.flags & this.host.backend.sync.TypeFlags.Intersection
      ? [...(member as Sync.UnionOrIntersectionType).getTypes()] : [member]);
    for (const member of members) {
      const property = this.checker.getPropertiesOfType(member).find((each) => each.name === name);
      if (!property) continue;
      if (property.declarations.some((declaration) => fromReact(declaration.resolve()))) return true;
      if (depth > 3) continue;
      for (const declaration of member.getSymbol()?.declarations ?? []) {
        const node = declaration.resolve();
        if (node?.kind !== k.InterfaceDeclaration) continue;
        for (const clause of (node as Ast.InterfaceDeclaration).heritageClauses ?? []) {
          for (const base of clause.types) if (this.domAttribute([this.typeAt(base)], name, depth + 1)) return true;
        }
      }
    }
    return false;
  }

  /**
   * For `childInstancesOf`: the parameter of the `.map` callback a child element's props read (`column` of
   * `columns.map((column) => <Column {...column} />)`), and the items of its list where the compiler reads them: objects
   * written in a list in place, or in a const of this module nothing writes. Undefined when no prop reads such a parameter;
   * `list` undefined when its list is out of sight (imported, a parameter).
   */
  private mappedItems(values: readonly Ast.Node[]): { parameter: Ast.Node; list?: ReadonlyMap<string, Ast.Node>[] } | undefined {
    const k = this.kind;
    for (const value of values) {
      let node = this.skipOuter(value);
      if (node.kind === k.PropertyAccessExpression) node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
      if (node.kind !== k.Identifier) continue;
      const parameter = this.declarationOf(node);
      if (parameter?.kind !== k.Parameter) continue;
      const fn = parameter.parent;
      if (!fn || !this.isFunctionLiteral(fn) || (fn as Ast.ArrowFunction).parameters[0] !== parameter) continue;
      let outer: Ast.Node = fn;
      while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
      const call = outer.parent;
      if (call?.kind !== k.CallExpression || (call as Ast.CallExpression).arguments[0] !== outer) continue;
      const callee = (call as Ast.CallExpression).expression;
      if (callee.kind !== k.PropertyAccessExpression || (callee as Ast.PropertyAccessExpression).name.text !== 'map') continue;
      let list = this.skipOuter((callee as Ast.PropertyAccessExpression).expression);
      if (list.kind === k.Identifier) {
        const declaration = this.declarationOf(list);
        const held = declaration?.kind === k.VariableDeclaration && declaration.getSourceFile().fileName === this.file &&
          this.isConstName((declaration as Ast.VariableDeclaration).name) && !this.host.listWriter(declaration as Ast.VariableDeclaration)
          ? (declaration as Ast.VariableDeclaration).initializer : undefined;
        if (!held) return { parameter };
        list = this.skipOuter(held);
      }
      if (list.kind !== k.ArrayLiteralExpression) return { parameter };
      const items = (list as Ast.ArrayLiteralExpression).elements.map((element) => this.spreadObject(element));
      return items.every((item) => !!item) ? { parameter, list: items as ReadonlyMap<string, Ast.Node>[] } : { parameter };
    }
    return undefined;
  }

  /** For `childInstancesOf`: the member of a `.map` item a prop reads (`bar.dataKey`: `dataKey`). */
  private itemMember(value: Ast.Node, parameter: Ast.Node): string | undefined {
    const k = this.kind;
    const node = this.skipOuter(value);
    if (node.kind !== k.PropertyAccessExpression) return undefined;
    const object = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    return object.kind === k.Identifier && this.declarationOf(object) === parameter ? (node as Ast.PropertyAccessExpression).name.text : undefined;
  }

  /**
   * What a function called with schema data was made by, when it was made by a call of code out of sight (lodash/fp's
   * `fp.sortBy<Todo>('text')`): that call, written in place or held in a const of this module; or the name it is
   * reached by when it was made where this module cannot see the call (imported, a parameter, a `let`). Undefined for
   * anything else (a project function, a library function itself, a parameter: what is handed in is followed as before).
   */
  private curriedSource(callee: Ast.Node, depth: number): { call?: Ast.CallExpression; name?: Ast.Node; from?: string } | undefined {
    const k = this.kind;
    const value = this.skipOuter(callee);
    if (depth > 4) return undefined;
    if (value.kind === k.CallExpression) return this.isExternalCall(value as Ast.CallExpression) ? { call: value as Ast.CallExpression } : undefined;
    if (value.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(value);
    if (!declaration || isExternalPath(declaration.getSourceFile().fileName)) return undefined;
    if (declaration.getSourceFile().fileName !== this.file) {
      const specifier = this.importedFrom((value as Ast.Identifier).text);
      return { name: value, from: specifier ? `"${specifier}"` : 'another module' };
    }
    const variable = declaration.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
      ? declaration as Ast.VariableDeclaration : undefined;
    return variable?.initializer ? this.curriedSource(variable.initializer, depth + 1) : undefined;
  }

  /**
   * The keys the steps of a composition name (`fp.flow(fp.sortBy('text'), fp.map('id'))`): string literals, or lists of
   * them, handed to the out-of-sight calls given to a call of code out of sight. Each with the step that names it.
   */
  private composedKeys(call: Ast.CallExpression): { step: Ast.CallExpression; key: string }[] {
    const k = this.kind;
    const out: { step: Ast.CallExpression; key: string }[] = [];
    for (const argument of call.arguments) {
      const step = this.skipOuter(argument);
      if (step.kind !== k.CallExpression || !this.isExternalCall(step as Ast.CallExpression)) continue;
      for (const given of (step as Ast.CallExpression).arguments) {
        const value = this.skipOuter(given);
        const text = (node: Ast.Node) => {
          const literal = this.skipOuter(node);
          return literal.kind === k.StringLiteral || literal.kind === k.NoSubstitutionTemplateLiteral ? (literal as Ast.StringLiteral).text : undefined;
        };
        const texts = value.kind === k.ArrayLiteralExpression ? (value as Ast.ArrayLiteralExpression).elements.map(text) : [text(value)];
        for (const key of texts) if (key !== undefined) out.push({ step: step as Ast.CallExpression, key });
      }
    }
    return out;
  }

  /**
   * Schema data handed to a function made by a call of code out of sight where this module cannot tie the keys that call
   * was given to the data (`curriedSource`): made in another module or handed in, or composed (`fp.flow(...)`). TACTIQL1013,
   * naming the function and the keys it can see, with the forms that hand the keys and the data to one call. True when
   * it reported; false when the input is not schema data, or a composition names no key (then the data is what the
   * declared types say: a callback, or TACTIQL1352).
   */
  private curriedRefused(input: Input, node: Ast.CallExpression, source: { call?: Ast.CallExpression; name?: Ast.Node; from?: string }): boolean {
    const targets = this.resolve(input.expression).targets;
    let item = this.withoutNullish(this.typeAt(input.expression));
    for (let depth = 0; depth < 3 && this.facts.isList(item); depth++) item = this.withoutNullish(this.listItemTypes(item)[0] ?? item);
    const typenames = this.facts.direct(item);
    if (!targets.length || !typenames.length || input.nested?.length || input.spread) return false;
    const data = this.shortText(input.expression);
    const callee = this.shortText(node.expression);
    if (source.call) {
      const keys = this.composedKeys(source.call);
      if (!keys.length) return false;
      const first = keys[0]!;
      const step = this.shortText(first.step.expression).replace(/<[^<>]*>$/, '');
      const member = step.split('.').at(-1)!;
      this.report('error', codes.computedKey, input.expression,
        `Cannot tell which fields "${callee}" reads on "${data}": the keys its steps name (${keys.map((each) => `'${each.key}'`).join(', ')}) meet ` +
          'the data only when the composed function runs, where the compiler cannot tie them to it, and only the fields the code names are fetched. ' +
          `Hand each step the key and the data in one call, ${step}('${first.key}', ${data}), or use lodash's own form, ${member}(${data}, '${first.key}').`,
        { recipe: 'key-beside-the-data' });
      return true;
    }
    const name = this.shortText(source.name!);
    this.report('error', codes.computedKey, input.expression,
      `Cannot tell which fields "${name}" reads on "${data}": it is a function made in ${source.from} by a call of code out of sight, with the ` +
        'keys that call was given there, and the compiler ties keys to the data only where the call that takes them and the data meet in one ' +
        `module. Make the function in this module, beside the data, or call it with the data in ${source.from}.`,
      { recipe: 'curry-beside-the-data' });
    return true;
  }

  /**
   * Schema data handed to code outside the project (a declaration without code: a package's, the language's, a
   * `declare`) at a position typed so that it can read any field: `any`, `unknown`, `object`, `{}`, an index signature,
   * a list of those (`<BarChart data={todos}>` with `data?: any[]`). No type says which fields it reads, so none is
   * selected for it: TACTIQL1352, with the fields handed as a plain object. Quiet where the library only compares or
   * keeps the reference, or prints it (`QUIET_ANY_CALLEES`, React's and Preact's hooks: their dependency lists), and
   * where another code says it (TACTIQL1351's serializers and key listers). True when it reported.
   */
  private libraryReadsAnything(input: Input, context: SinkContext, expected: Sync.Type): boolean {
    const k = this.kind;
    const node = context.node;
    // (Spread into an object written in the call, `isEqual({ ...todo }, {})`, it hands every field it has, as itself would.)
    if (input.spread && (!this.isCallLike(node) || input.name !== undefined)) return false;
    // (Also data typed so that it says nothing of it where it is handed, `rows as readonly unknown[]`, a const annotated
    // so: still the data, and whatever the library's own type, what it is handed tells it nothing of the fields.)
    const typed = this.heldData(this.typeAt(input.expression), 0);
    if (typed.length && !this.readsAnything(expected, 0)) return false;
    const carried = typed.length ? typed : this.looseData(input.expression);
    // A live query's signal handed on is TACTIQL1148's (`checkSignalSites`).
    if (!carried.length || this.isSignalType(this.typeAt(input.expression))) return false;
    const signature = this.signatureOf(node);
    if (this.checker.isUnknownSignature(signature) || !signature.declaration) return false;
    const path = signature.declaration.path;
    if (path === this.host.generatedPath || !!tactiqlPackageOf(path)) return false;
    const declaration = signature.declaration.resolve();
    if (!declaration || (declaration as { body?: Ast.Node }).body) return false;
    // A test's assertion typed any or unknown (chai's `expect(val: any)`, node's `deepEqual(actual: unknown)`): it compares
    // the whole value, and a field the expected value has and the fetched one lacks fails it out loud (`ASSERTION_PACKAGES`).
    if (this.assertionPackage(declaration)) return false;
    // A type guard or assertion (`isComment(value: unknown): value is Comment`) tells what the value is, as TACTIQL1096
    // takes it (`checkSerialized`); a read it guards is selected on the type it narrows to.
    if ((declaration as { type?: Ast.Node }).type?.kind === k.TypePredicate) return false;
    const call = this.isCallLike(node);
    // (Data typed loosely handed alone to a call whose own type there is a type parameter, `expect<T>(actual: T)`: the
    // package takes it as it takes the data typed, which the test above decides. Not beside other arguments or in an
    // element, whose keys, `sortBy(rows as unknown[], 'text')`, `<Bar dataKey="text">`, nothing ties to its fields.)
    if (!typed.length && call && node.kind === k.CallExpression && (node as Ast.CallExpression).arguments.length === 1 && input.name === undefined) {
      const own = (declaration as Ast.SignatureDeclaration).parameters?.[0];
      if (own && this.mentionsTypeParameter(this.withoutNullish(this.typeAt(own)), 0)) return false;
    }
    const calleeNode = call ? this.skipOuter((node as Ast.CallExpression).expression) : (node as Ast.JsxOpeningLikeElement).tagName;
    const owner = calleeNode.kind === k.PropertyAccessExpression ? this.skipOuter((calleeNode as Ast.PropertyAccessExpression).expression) : undefined;
    const member = calleeNode.kind === k.PropertyAccessExpression ? (calleeNode as Ast.PropertyAccessExpression).name.text
      : calleeNode.kind === k.Identifier ? (calleeNode as Ast.Identifier).text : undefined;
    const ownerName = owner?.kind === k.Identifier ? (owner as Ast.Identifier).text : undefined;
    const qualified = ownerName ? `${ownerName}.${member}` : member;
    const library = /[\\/]lib\.[\w.]+\.d\.ts$/.test(path);
    if (library && qualified !== undefined && (QUIET_ANY_CALLEES.has(qualified) || (ownerName === 'console') || WHOLE_READERS.has(qualified))) return false;
    // `.call()`, `.apply()`, `.bind()` and `Reflect.apply()` hand the data to the function they run, which is followed
    // or refused as that function (TACTIQL1007, TACTIQL1160), not to themselves.
    if (library && (qualified === 'Reflect.apply' || qualified === 'Reflect.construct' || (owner && (member === 'call' || member === 'apply' || member === 'bind')))) return false;
    // React's and Preact's hooks keep their dependencies to compare them: imported, or declared without code by name.
    if (call && node.kind === k.CallExpression && (this.libraryHook(node as Ast.CallExpression) || (member !== undefined && !owner && HOOKS_THAT_DO_NOT_THROW.has(member)))) return false;
    const callee = this.shortText(calleeNode);
    const parameter = call ? (declaration as Ast.SignatureDeclaration).parameters?.[input.index] : undefined;
    const place = input.name !== undefined ? (call ? `"${input.name}" of its argument` : `<${callee} ${input.name}>`)
      : parameter?.name.kind === k.Identifier ? `its parameter "${this.foreignText(parameter.name)}"` : `its argument ${input.index + 1}`;
    const typeText = this.checker.typeToString(typed.length ? expected : this.typeAt(input.expression));
    const list = this.facts.isList(this.withoutNullish(this.typeAt(input.expression)));
    // The fields the call names beside the data (`dataKey="votes"`), else two of the type's.
    const written = new Set<string>();
    const look = (value: Ast.Node | undefined) => {
      const key = value && this.literalKey(value);
      if (key !== undefined && carried.some((type) => !!this.schema.field(type, key))) written.add(key);
    };
    if (call) {
      for (const argument of (node as Ast.CallExpression).arguments) {
        look(argument);
        const literal = this.skipOuter(argument);
        if (literal.kind === k.ObjectLiteralExpression) {
          for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
            if (property.kind === k.PropertyAssignment) look((property as Ast.PropertyAssignment).initializer);
          }
        }
      }
    } else {
      for (const attribute of (node as Ast.JsxOpeningLikeElement).attributes.properties) {
        const value = attribute.kind === k.JsxAttribute ? (attribute as Ast.JsxAttribute).initializer : undefined;
        look(value?.kind === k.JsxExpression ? (value as Ast.JsxExpression).expression : value);
      }
    }
    const fields = written.size ? [...written] : this.fieldsToShow(carried);
    const text = this.shortText(input.expression);
    const item = carried[0]!.charAt(0).toLowerCase() + carried[0]!.slice(1);
    // Data itself, or an object holding it in a property (`{ todo }` kept in a const, a class component's props).
    const itself = this.facts.carried(this.typeAt(input.expression)).length > 0 || !typed.length;
    // (Data cast to a loose type where it is handed, `todos as unknown[]`: the fix starts from what is cast.)
    const base = typed.length ? text : this.shortText(this.skipOuter(input.expression));
    const fix = !itself
      ? `an object of the fields it needs, read by name from "${text}"`
      : list
        ? `${base}.map((${item}) => ({ ${fields.map((field) => `${field}: ${item}.${field}`).join(', ')} }))`
        : `{ ${fields.map((field) => `${field}: ${this.isPlainOperand(this.skipOuter(input.expression)) ? base : `(${base})`}.${field}`).join(', ')} }`;
    this.report('error', codes.libraryAny, input.expression,
      `"${text}" ${itself ? 'is' : 'holds'} ${carried.join(' | ')} data ${input.spread ? 'spread into an object ' : ''}handed to "${callee}" as ${place}, typed ${typeText}, which lets it read any field, and the compiler ` +
        'cannot see which it reads: only the fields the code names are fetched, so a field it reads would be missing at run time. ' +
        `Hand it the fields it needs as a plain object: ${fix}.`,
      { recipe: list ? 'map-to-fields' : 'hand-the-fields' });
    return true;
  }

  /**
   * Whether what a call or element runs is code the compiler does not see: a package's (`packageCode`), or a function or
   * const of the project declared without code (`declare function Table(...)`), not an overload with an implementation.
   * Not a method of an interface, which the project's own classes may implement.
   */
  private codeUnseen(node: CallLike): boolean {
    const k = this.kind;
    if (this.packageCode(node)) return true;
    const bodiless = (declared: Ast.Node | undefined): boolean => {
      if (!declared) return false;
      if (declared.kind === k.FunctionDeclaration) return !(declared as FnNode).body && !this.implementationOf(declared);
      return declared.kind === k.VariableDeclaration && !(declared as Ast.VariableDeclaration).initializer &&
        !!(declared.parent.parent.flags & this.host.backend.ast.NodeFlags.Ambient);
    };
    if (!this.isCallLike(node)) {
      const { fn } = this.tagComponent(node);
      if (fn) return bodiless(fn);
      const tag = node.tagName;
      return bodiless(tag.kind === k.Identifier ? this.declarationOf(tag) : undefined);
    }
    const declaration = this.signatureOf(node).declaration;
    if (!declaration || declaration.path === this.host.generatedPath || !!tactiqlPackageOf(declaration.path)) return false;
    return bodiless(declaration.resolve());
  }

  /**
   * Schema data that a function handed to code out of sight returns where that code's type lets it read anything
   * (react-virtualized's `rowGetter: (info: Index) => any`, whose rows come back to a `<Column cellRenderer>` typed any, or
   * are read by its `dataKey`): no type says which fields it reads, so none would be fetched. TACTIQL1352 at what is
   * returned, with the fields returned as a plain object. Each return of a block, both sides of a conditional, a module
   * helper's result. Not where the return type is `void` (the value is dropped), a type parameter or a type that names
   * the data (followed as any callback), nor for a scalar read off the data, nor for what the function returns of its own
   * parameters: the code it is handed to gave it that (lodash's iteratees return `NotVoid`, which is unknown:
   * `sortBy(todos, (todo) => todo.author)`), and what it reads of its own data is the call's that handed it over.
   */
  private returnedToAnything(node: CallLike, inputs: readonly Input[]): void {
    const k = this.kind;
    // (A name, only where its declaration may be a function the compiler follows: `rows = todos.filter(...)` is not one,
    // and asking the checker for every name handed to a package would cost each module a round trip.)
    const mayBeFunction = (name: Ast.Node): boolean => {
      const declared = this.declarationOf(name);
      if (!declared) return false;
      if (declared.kind === k.FunctionDeclaration) return true;
      const initializer = declared.kind === k.VariableDeclaration ? (declared as Ast.VariableDeclaration).initializer : undefined;
      if (!initializer) return false;
      const value = this.skipOuter(initializer);
      return this.isFunctionLiteral(value) || [k.ConditionalExpression, k.BinaryExpression, k.Identifier, k.PropertyAccessExpression,
        k.ElementAccessExpression].includes(value.kind) ||
        (value.kind === k.CallExpression && /\buseCallback$/.test(this.shortText((value as Ast.CallExpression).expression)));
    };
    const candidates = inputs.filter((input) => {
      if (input.spread) return false;
      const value = this.skipOuter(input.expression);
      return this.isFunctionLiteral(value) || (value.kind === k.Identifier && mayBeFunction(value));
    });
    // (A call's function literals are not among its inputs: each at its place, up to a spread, after which places are not known.)
    if (this.isCallLike(node)) {
      for (const [index, argument] of (node.arguments ?? []).entries()) {
        if (argument.kind === k.SpreadElement) break;
        if (this.isFunctionLiteral(this.skipOuter(argument))) candidates.push({ index, name: undefined, expression: argument, spread: false });
      }
    }
    if (!candidates.length || !this.codeUnseen(node)) return;
    const { TypeFlags } = this.host.backend.sync;
    const context: SinkContext = { node, fn: undefined, entry: undefined };
    const callee = this.shortText(this.isCallLike(node) ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
    for (const input of candidates) {
      const value = this.skipOuter(input.expression);
      const fns = this.isFunctionLiteral(value) ? [value as FnNode] : this.followedFunctions(value);
      if (!fns?.length) continue;
      // (As the checker types the function where it stands: a prop's type with the element's type arguments, `(info) => any`.)
      const expected = this.checker.getContextualType(input.expression as Ast.Expression) ?? this.expectedAt(context, input.index, input.name, input.expression);
      if (!expected) continue;
      const returns = this.facts.callSignaturesOf(this.withoutNullish(expected)).map((signature) => this.checker.getReturnTypeOfSignature(signature));
      const loose = returns.find((type) => !(type.flags & (TypeFlags.Void | TypeFlags.Undefined | TypeFlags.Never)) && this.readsAnything(type, 0));
      if (!loose) continue;
      const leaves = (at: Ast.Node, into: Ast.Node[]): Ast.Node[] => {
        const inner = this.skipOuter(at);
        if (inner.kind === k.ConditionalExpression) {
          leaves((inner as Ast.ConditionalExpression).whenTrue, into);
          leaves((inner as Ast.ConditionalExpression).whenFalse, into);
        } else if (inner.kind === k.BinaryExpression && [k.QuestionQuestionToken, k.BarBarToken, k.AmpersandAmpersandToken]
          .includes((inner as Ast.BinaryExpression).operatorToken.kind)) {
          if ((inner as Ast.BinaryExpression).operatorToken.kind !== k.AmpersandAmpersandToken) leaves((inner as Ast.BinaryExpression).left, into);
          leaves((inner as Ast.BinaryExpression).right, into);
        } else into.push(inner);
        return into;
      };
      const what = input.name !== undefined ? `"${input.name}"` : 'the function';
      for (const fn of fns) {
        // The names the function's parameters bind (`({ index })`, `(todo)`): what it returns of them is what the code it is
        // handed to gave it (lodash's `sortBy(todos, (todo) => todo.author)`), whose reads are that code's call's to follow.
        const own = new Set<string>();
        const bind = (name: Ast.Node): void => {
          if (name.kind === k.Identifier) own.add((name as Ast.Identifier).text);
          else if (name.kind === k.ObjectBindingPattern || name.kind === k.ArrayBindingPattern) {
            for (const element of (name as Ast.ObjectBindingPattern).elements) if (element.kind === k.BindingElement && (element as Ast.BindingElement).name) bind((element as Ast.BindingElement).name!);
          }
        };
        for (const parameter of fn.parameters) bind(parameter.name);
        const fromOwn = (leaf: Ast.Node): boolean => {
          const root = this.rootOf(leaf);
          if (root.kind === k.Identifier) return own.has((root as Ast.Identifier).text);
          if (root.kind !== k.CallExpression) return false;
          const roots = ((root as Ast.CallExpression).arguments ?? []).map((argument) => this.rootOf(argument)).filter((each) => each.kind === k.Identifier);
          return roots.some((each) => own.has((each as Ast.Identifier).text)) && roots.every((each) => own.has((each as Ast.Identifier).text) || !this.carriedAt(each).length);
        };
        for (const returned of this.returnsOf(fn).flatMap((each) => leaves(each, []))) {
          if (fromOwn(returned)) continue;
          const typenames = this.heldData(this.typeAt(returned), 0);
          if (!typenames.length || this.reportedKeys.has(`returned:${keyOf(returned)}`)) continue;
          this.reportedKeys.add(`returned:${keyOf(returned)}`);
          const text = this.shortText(returned);
          const fields = this.fieldsToShow(typenames);
          const list = this.facts.isList(this.withoutNullish(this.typeAt(returned)));
          const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
          const plain = list ? `${text}.map((${item}) => ({ ${fields.map((field) => `${field}: ${item}.${field}`).join(', ')} }))`
            : `({ ${fields.map((field) => `${field}: ${text}${this.mayBeNullish(returned) ? '?.' : '.'}${field}`).join(', ')} })`;
          this.report('error', codes.libraryAny, returned,
            `"${text}" is ${typenames.join(' | ')} data that ${what} returns to "${callee}", whose type for it (${this.checker.typeToString(loose)}) ` +
              'lets it read any field, and the compiler cannot see which it reads: only the fields the code names are fetched, so a field it ' +
              `reads would be missing at run time. Return the fields it needs as a plain object: ${plain}.`,
            { recipe: 'return-the-fields' });
        }
      }
    }
  }

  /** Whether a library's declared type lets it read any field of what it is handed (see `libraryReadsAnything`). */
  private readsAnything(expected: Sync.Type, depth: number): boolean {
    if (depth > 3) return false;
    const { TypeFlags } = this.host.backend.sync;
    // A type parameter is the library's promise that it does not know the fields (see `libraryKeys`).
    if (expected.flags & TypeFlags.TypeParameter) return false;
    const type = this.withoutNullish(expected);
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.NonPrimitive)) return true;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.readsAnything(member, depth + 1));
    if (!(type.flags & TypeFlags.Object)) return false;
    if (this.facts.isList(type)) return this.listItemTypes(type).some((item) => this.readsAnything(item, depth + 1));
    if (this.facts.callSignaturesOf(type).length) return false;
    // `{}`, `Record<string, any>`, `{ [key: string]: unknown }`: an object of any keys.
    if (this.checker.getIndexInfosOfType(type).some((info) => this.readsAnything(info.valueType, depth + 1))) return true;
    return !this.checker.getPropertiesOfType(type).length && !this.facts.direct(type).length;
  }

  /** Two fields of the data's type to show in a fix (scalars without arguments, the key last). */
  private fieldsToShow(typenames: readonly string[]): string[] {
    const type = this.schema.schema.getType(typenames[0]!);
    const fields = type && 'getFields' in type ? Object.values((type as { getFields(): Record<string, GraphQLField<unknown, unknown>> }).getFields()) : [];
    const shown = fields.filter((field) => !field.args.length && !isCompositeType(getNamedType(field.type)) && field.name !== 'id').slice(0, 2).map((field) => field.name);
    return shown.length ? shown : ['id'];
  }

  /** For `libraryKeys`: a field of the data's type, to show in a message. */
  private keyExample(typenames: readonly string[]): string {
    const type = this.schema.schema.getType(typenames[0]!);
    const fields = type && 'getFields' in type ? Object.values((type as { getFields(): Record<string, GraphQLField<unknown, unknown>> }).getFields()) : [];
    const field = fields.find((each) => !each.args.length && !isCompositeType(getNamedType(each.type)) && each.name !== 'id') ?? fields[0];
    return `'${field?.name ?? 'id'}'`;
  }

  /**
   * For `libraryKeys`: select a path of field names a library reads by key on data of `typenames`. An index after a list
   * (`'author.todos.0.text'`, AG Grid's paths) is its item, whose fields follow. A first name that is no field of the type
   * is none of the data's, or no key at all (the value of lodash's `[key, value]` pair, `find(todos, ['text', 'x'])`):
   * left out. A later one (`'author.bogus'`) reads undefined at run time, whatever is fetched: TACTIQL1013 at the string. A
   * field that takes arguments cannot be read by key: TACTIQL1007. Where `rows` is given (the type of the rows, the path
   * written as one string at a position known to take a key), a name that is no field and is near one is TACTIQL1019.
   */
  private selectPath(targets: readonly Target[], typenames: readonly string[], path: readonly string[], site: Ast.Node, callee: string,
    read: Ast.Node = site, written: Ast.Node = read, rows?: Sync.Type): void {
    let current = targets;
    let types = typenames;
    let list = false;
    for (const [at, name] of path.entries()) {
      if (list && /^\d+$/.test(name)) {
        list = false;
        continue;
      }
      const fields = types.map((type) => this.schema.field(type, name)).filter((field) => !!field);
      if (name === '__typename') {
        this.selectField(current, types, name, read);
        return;
      }
      if (!fields.length) {
        if (rows) this.unfieldedKey(types, path, at, written, callee, site, rows);
        else if (at) this.noFieldKey(types, path, at, written, callee, site);
        return;
      }
      if (fields.some((field) => field!.args.some((arg) => isNonNullType(arg.type)) || field!.args.length > 0)) {
        if (this.reportedKeys.has(`${keyOf(site)}:${name}`)) return;
        this.reportedKeys.add(`${keyOf(site)}:${name}`);
        this.report('error', codes.slotNotTraceable, site,
          `"${callee}" reads "${path.slice(0, at + 1).join('.')}" of "${this.shortText(site)}" by key, and "${name}" takes arguments, which a read by ` +
            'key does not pass. Read the field before the call and hand the library what it needs.',
          { recipe: 'type-with-fields' });
        return;
      }
      current = this.selectField(current, types, name, read);
      list = isListType(getNullableType(fields[0]!.type));
      const named = this.schema.compositeFieldType(fields[0]!);
      if (!named) return;
      types = this.schema.possibleTypes(named);
    }
  }

  /**
   * A name, `path[at]`, written in `written` at a position known to take a key of the rows (see `libraryKeys`'
   * `certainKeys`), that is no field of `types`: TACTIQL1019 where a field is near it (`misspeltKey`); nothing where the
   * rows' own type has it or a name as near (`texts` of `Todo & { texts: number }`: the code's), or may have any (`any`);
   * else TACTIQL1013, as a later name of a path that is no field: the library reads undefined there.
   */
  private unfieldedKey(types: readonly string[], path: readonly string[], at: number, written: Ast.Node, callee: string, site: Ast.Node, rows: Sync.Type): void {
    if (this.misspeltKey(types, path, at, written, callee, site, rows)) return;
    const name = path[at]!;
    const own = /^\d+$/.test(name) ? undefined : this.rowsNames(rows, path.slice(0, at));
    if (!own || own.includes(name)) return;
    // (Near none of the fields, as `misspeltKey` found: one near here is a name of the rows' own.)
    if (nearestNames(name, [...this.byKeyFields(types).keys(), ...own]).length) return;
    this.noFieldKey(types, path, at, written, callee, site);
  }

  /** TACTIQL1013: a library reads `path` by key, and `path[at]` is no field of `types`, so it reads undefined at run time. */
  private noFieldKey(types: readonly string[], path: readonly string[], at: number, written: Ast.Node, callee: string, site: Ast.Node): void {
    if (this.reportedKeys.has(`${keyOf(written)}:${path.join('.')}`)) return;
    this.reportedKeys.add(`${keyOf(written)}:${path.join('.')}`);
    this.report('error', codes.computedKey, written,
      `"${callee}" reads "${path.join('.')}" of "${this.shortText(site)}" by key, and "${path[at]}" is no field of ${types.join(' or ')}: ` +
        `it reads undefined at run time. Name a field of ${types.join(' or ')} there (${this.keyExample(types)}).`,
      { recipe: 'type-key' });
  }

  /**
   * TACTIQL1019: `path[at]`, written in `written` where a key of the rows goes (see `libraryKeys`' `certainKeys`), names no
   * field of `types`, and a field of theirs is near it (`nearestNames`): the library reads undefined there, and the field it
   * is near is most likely the one meant. Not where the rows' own type has a property by that name (`texts` of `Todo & {
   * texts: number }`: a name the code gave them), or one as near (see `misspeltNear`). The fix, where one field is nearest and the string is written in this module as it reads,
   * writes that field in its place, the rest of the path kept; it is a suggestion. True when said.
   */
  private misspeltKey(types: readonly string[], path: readonly string[], at: number, written: Ast.Node, callee: string, site: Ast.Node, rows: Sync.Type): boolean {
    const name = path[at]!;
    const near = this.misspeltNear(types, path, at, rows);
    if (!near) return false;
    const { owners, nearest } = near;
    const once = `misspelt:${keyOf(written)}:${path.slice(0, at + 1).join('.')}`;
    if (this.reportedKeys.has(once)) return true;
    this.reportedKeys.add(once);
    const whose = (field: string) => `"${field}" of ${owners.get(field)!.join(' and ')}`;
    const replaced = (field: string) => [...path.slice(0, at), field, ...path.slice(at + 1)].join('.');
    const string = this.skipOuter(written);
    const raw = (string.kind === this.kind.StringLiteral || string.kind === this.kind.NoSubstitutionTemplateLiteral) && string.getSourceFile().fileName === this.file
      ? this.sourceFile.text.slice(string.getStart(this.sourceFile) + 1, string.end - 1) : undefined;
    const fix = nearest.length === 1 && raw === path.join('.') ? (() => {
      const start = string.getStart(this.sourceFile) + 1 + path.slice(0, at).reduce((sum, each) => sum + each.length + 1, 0);
      return { description: `Write '${replaced(nearest[0]!)}'`, suggested: true, edits: [{ file: this.file, start, end: start + name.length, text: nearest[0]! }] };
    })() : undefined;
    this.report('error', codes.misspeltField, written,
      `"${callee}" reads "${path.join('.')}" of "${this.shortText(site)}" by key, and "${name}" names no field of ${types.join(' or ')}, so nothing ` +
        'is fetched for it and it reads undefined at run time. ' +
        (nearest.length === 1
          ? `It is most likely a misspelling of ${whose(nearest[0]!)}: write '${replaced(nearest[0]!)}'.`
          : `It is as near to ${nearest.map(whose).join(' as to ')}: write the one meant (${nearest.map((field) => `'${replaced(field)}'`).join(' or ')}).`),
      { recipe: 'nearest-field', ...(fix ? { fix } : {}) });
    return true;
  }

  /**
   * For `misspeltKey`: the fields of `types` that `path[at]`, no field of theirs, is near, with the types that have each.
   * Undefined where none is, or where the name is the rows' own or as near to one of theirs that is no field (`texts` of
   * `Todo & { texts: number }`): the code's, not a misspelling.
   */
  private misspeltNear(types: readonly string[], path: readonly string[], at: number, rows: Sync.Type): { owners: Map<string, string[]>; nearest: string[] } | undefined {
    const name = path[at]!;
    const own = /^\d+$/.test(name) ? undefined : this.rowsNames(rows, path.slice(0, at));
    if (!own || own.includes(name)) return undefined;
    const owners = this.byKeyFields(types);
    const nearest = nearestNames(name, [...owners.keys(), ...own]);
    return nearest.length && nearest.every((each) => owners.has(each)) ? { owners, nearest } : undefined;
  }

  /** The fields of `types` a library can read by key (no arguments), each with the types that have it. */
  private byKeyFields(types: readonly string[]): Map<string, string[]> {
    const owners = new Map<string, string[]>();
    for (const type of types) {
      const named = this.schema.schema.getType(type);
      const fields = named && 'getFields' in named ? Object.values((named as { getFields(): Record<string, GraphQLField<unknown, unknown>> }).getFields()) : [];
      for (const field of fields) if (!field.args.length) owners.set(field.name, [...owners.get(field.name) ?? [], type]);
    }
    return owners;
  }

  /**
   * The TypeScript types the rows hold at `path` (a list's items by an index, or by the next name), each member of a union
   * apart; undefined where one is any or unknown, which may hold any name.
   */
  private rowsAt(rows: Sync.Type, path: readonly string[]): Sync.Type[] | undefined {
    const { TypeFlags } = this.host.backend.sync;
    let current: Sync.Type[] = [rows];
    for (const step of path) {
      const next: Sync.Type[] = [];
      for (const member of this.unionMembers(current)) {
        if (member.flags & (TypeFlags.Any | TypeFlags.Unknown)) return undefined;
        const items = this.facts.isList(member) ? this.listItemTypes(member) : [];
        if (items.length && /^\d+$/.test(step)) next.push(...items);
        for (const owner of items.length ? items : [member]) {
          const property = owner.flags & TypeFlags.Object || owner.flags & TypeFlags.Intersection ? this.facts.propertyType(owner, step) : undefined;
          if (property) next.push(property);
        }
      }
      current = next;
    }
    return this.unionMembers(current);
  }

  /** The names of the properties the TypeScript types of the rows have at `path`; undefined where they may have any. */
  private rowsNames(rows: Sync.Type, path: readonly string[]): string[] | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const types = this.rowsAt(rows, path);
    if (!types || types.some((type) => type.flags & (TypeFlags.Any | TypeFlags.Unknown))) return undefined;
    return types.flatMap((type) => type.flags & (TypeFlags.Object | TypeFlags.Intersection) ? this.checker.getPropertiesOfType(type).map((property) => property.name) : []);
  }

  /** Whether a value is an item of a list written in place (`['text', 'x']`), through parentheses and casts. */
  private inList(value: Ast.Node): boolean {
    const k = this.kind;
    let parent = value.parent;
    while (parent && (parent.kind === k.ParenthesizedExpression || parent.kind === k.AsExpression || parent.kind === k.SatisfiesExpression ||
      parent.kind === k.NonNullExpression || parent.kind === k.TypeAssertionExpression)) parent = parent.parent;
    return parent?.kind === k.ArrayLiteralExpression || parent?.kind === k.SpreadElement;
  }

  /** The declared type of a property of an object type (each member of a union that has it), generic or not. */
  private genericMember(types: readonly Sync.Type[], name: string): Sync.Type[] {
    return this.unionMembers(types).flatMap((member) => {
      if (!(member.flags & (this.host.backend.sync.TypeFlags.Object | this.host.backend.sync.TypeFlags.Intersection))) return [];
      const property = this.facts.propertyType(member, name);
      return property ? [property] : [];
    });
  }

  /** The declared type of the items of a list type, or of each member of a union that is one (`Many<X>`: `X`). */
  private genericElement(types: readonly Sync.Type[]): Sync.Type[] {
    return this.unionMembers(types).flatMap((member) => this.listItemTypes(member));
  }

  /** The item types of a list, also one intersected with a function (a list field with optional arguments) or with more (`ColumnDef<TData>[] & [...TColumns]` of TanStack Table 9): those of each list in it. */
  protected listItemTypes(type: Sync.Type): Sync.Type[] {
    if (!this.facts.isList(type)) return [];
    if (type.flags & this.host.backend.sync.TypeFlags.Intersection) {
      return (type as Sync.UnionOrIntersectionType).getTypes().flatMap((member) => this.listItemTypes(member));
    }
    return [...this.facts.typeArguments(type)];
  }

  /** The members of each type, a union taken apart, without null and undefined. */
  private unionMembers(types: readonly Sync.Type[]): Sync.Type[] {
    return types.flatMap((type) => {
      const object = this.withoutNullish(type);
      return object.flags & this.host.backend.sync.TypeFlags.Union ? [...(object as Sync.UnionOrIntersectionType).getTypes()] : [object];
    });
  }

  /**
   * The schema types a value holds, as `carried` says, and also through the properties of an object it is typed as
   * (`{ todo: Todo }`, a class component's `Readonly<{ todo: Todo }>` props): what a library given it may read.
   */
  private heldData(type: Sync.Type, depth: number): readonly string[] {
    const carried = this.facts.carried(type);
    if (carried.length || depth > 2) return carried;
    const { TypeFlags } = this.host.backend.sync;
    const held = new Set<string>();
    for (const member of this.unionMembers([type])) {
      if (!(member.flags & (TypeFlags.Object | TypeFlags.Intersection)) || this.facts.isList(member) || this.facts.callSignaturesOf(member).length) continue;
      const properties = this.checker.getPropertiesOfType(member);
      if (properties.length > 64) continue;
      for (const property of properties) for (const name of this.heldData(this.checker.getTypeOfSymbol(property), depth + 1)) held.add(name);
    }
    return [...held].sort();
  }

  /** Whether a type is built from a type parameter: it, a type or alias applied to it, `keyof` it, a list of it. */
  protected typeMentions(type: Sync.Type, parameter: number, depth: number): boolean {
    if (depth > 6) return false;
    if (type.id === parameter) return true;
    const { TypeFlags } = this.host.backend.sync;
    const next = (each: Sync.Type | undefined) => !!each && this.typeMentions(each, parameter, depth + 1);
    if (type.getAliasTypeArguments().some(next)) return true;
    if (type.flags & TypeFlags.UnionOrIntersection) return (type as Sync.UnionOrIntersectionType).getTypes().some(next);
    if (type.isIndexType()) return next(type.getTarget());
    if (type.isIndexedAccessType()) return next(type.getObjectType());
    if (type.isTypeParameter()) return next(type.getConstraint());
    // `NoInfer<R>` (react-data-grid's `columns: readonly ColumnOrColumnGroup<NoInfer<R>>[]`): `R`.
    if (type.flags & TypeFlags.Substitution) return next((type as Sync.SubstitutionType).getBaseType());
    if (type.isTypeReference()) return this.checker.getTypeArguments(type).some(next);
    // `T extends unknown ? keyof T : never`, `{ [K in keyof T]: [K, T[K]] }`.
    if (type.isConditionalType()) return [type.getCheckType(), type.getTrueType(), type.getFalseType()].some(next);
    if (type.isMappedType()) return next(type.getConstraintType()) || next(type.getTemplateType());
    return false;
  }

  /** `useMemo(() => value, deps)`: the value its factory returns, when it returns one expression. */
  protected memoValue(call: Ast.CallExpression): Ast.Node | undefined {
    if (this.hookName(call.expression) !== 'useMemo') return undefined;
    const factory = call.arguments[0] && this.skipOuter(call.arguments[0]);
    if (!factory || !this.isFunctionLiteral(factory)) return undefined;
    const returned = this.returnedExpressions(factory as FnNode);
    return returned?.length === 1 ? returned[0] : undefined;
  }

  /**
   * For `libraryKeys`: whether a value is one the code makes that holds no schema data, only what names or reads it:
   * literals, lists and objects of them, functions, a `const` of one in this module that no code adds to, `useMemo` of
   * one, and what a call of code out of sight makes of them (a column helper's `accessor('title')`, `display({ id })`):
   * code out of sight cannot make up schema data (unless it is handed a function). Not another module's `const`: what its functions read is not followed
   * from here, and `registryHandedOut` says so (TACTIQL1055).
   */
  private madeColumns(expression: Ast.Node, depth: number): boolean {
    const k = this.kind;
    if (depth > 8) return false;
    const value = this.skipOuter(expression);
    if (value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral || value.kind === k.NumericLiteral ||
      value.kind === k.TrueKeyword || value.kind === k.FalseKeyword || value.kind === k.NullKeyword || this.isFunctionLiteral(value)) return true;
    if (value.kind === k.ArrayLiteralExpression) {
      return (value as Ast.ArrayLiteralExpression).elements.every((element) =>
        this.madeColumns(element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element, depth + 1));
    }
    if (value.kind === k.ObjectLiteralExpression) {
      return (value as Ast.ObjectLiteralExpression).properties.every((property) =>
        property.kind === k.PropertyAssignment ? this.madeColumns((property as Ast.PropertyAssignment).initializer, depth + 1)
          : property.kind === k.ShorthandPropertyAssignment ? this.madeColumns((property as Ast.ShorthandPropertyAssignment).name, depth + 1)
          : property.kind === k.MethodDeclaration);
    }
    if (value.kind === k.Identifier) {
      const declaration = this.declarationOf(value);
      if (!declaration || declaration.getSourceFile().fileName !== this.file) return false;
      const variable = declaration.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
        ? declaration as Ast.VariableDeclaration : undefined;
      const initializer = variable && !this.host.listWriter(variable) ? variable.initializer : undefined;
      return !!initializer && this.madeColumns(initializer, depth + 1);
    }
    if (value.kind !== k.CallExpression) return false;
    const memo = this.memoValue(value as Ast.CallExpression);
    if (memo) return this.madeColumns(memo, depth + 1);
    // Every function the callee may be is the library's (`mayBeProjectFunction`, not the checker's one).
    if (this.mayBeProjectFunction((value as Ast.CallExpression).expression)) return false;
    // A function handed to it (`helper.accessor((todo) => todo.author.name, ...)`) is called where the column meets the
    // table, which is not followed: the handoff stays what the callback's report points at.
    return (value as Ast.CallExpression).arguments.every((argument) => argument.kind !== k.SpreadElement &&
      !this.isFunctionLiteral(this.skipOuter(argument)) && this.madeColumns(argument, depth + 1));
  }

  /** For `libraryKeys`: whether a call is handed schema data besides `input`, as an argument or a property of an object written as one. */
  private callHasData(node: CallLike, input: Input): boolean {
    const k = this.kind;
    const values: Ast.Node[] = [];
    const add = (value: Ast.Node | undefined) => {
      const inner = value && this.skipOuter(value);
      if (!inner) return;
      if (inner.kind === k.ObjectLiteralExpression) {
        for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
          if (property.kind === k.PropertyAssignment) values.push((property as Ast.PropertyAssignment).initializer);
          else if (property.kind === k.ShorthandPropertyAssignment) values.push((property as Ast.ShorthandPropertyAssignment).name);
        }
      } else values.push(inner);
    };
    if (this.isCallLike(node)) for (const argument of (node as Ast.CallExpression).arguments ?? []) add(argument);
    else for (const attribute of (node as Ast.JsxOpeningLikeElement).attributes.properties) {
      const initializer = attribute.kind === k.JsxAttribute ? (attribute as Ast.JsxAttribute).initializer : undefined;
      add(initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined);
    }
    return values.some((value) => !same(this.skipOuter(value), this.skipOuter(input.expression)) && this.resolve(value).targets.length > 0);
  }

  /**
   * For `libraryColumn`: the type parameters of the type a helper's method is declared in that the declared types name
   * (`TFeatures` and `TData` of `ColumnHelper<TFeatures, TData>`, in `ReadonlyArray<ColumnDef<TFeatures, TData>>`), each with
   * what the receiver's type gives it (`createColumnHelper<typeof features, Todo>()`: `TData` is `Todo`), matched by name
   * to the type alias or interface the receiver's type is, whatever they are called; each given the rows' type ties (see
   * `libraryKeys`). None where the receiver's type says no such thing.
   */
  private helperTies(call: Ast.CallExpression, declared: readonly Sync.Type[], own: ReadonlySet<number>): { id: number; type: Sync.Type }[] {
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    if (callee.kind !== k.PropertyAccessExpression) return [];
    const receiver = this.withoutNullish(this.typeAt((callee as Ast.PropertyAccessExpression).expression));
    const alias = receiver.getAliasSymbol();
    const symbol = alias ?? receiver.getSymbol();
    const args = alias ? receiver.getAliasTypeArguments() : this.facts.typeArguments(receiver);
    const declaration = symbol?.declarations[0]?.resolve() as { typeParameters?: readonly Ast.TypeParameterDeclaration[] } | undefined;
    const names = (declaration?.typeParameters ?? []).map((parameter) => parameter.name.text);
    if (!names.length || names.length !== args.length) return [];
    const found = new Map<number, Sync.Type>();
    const gather = (type: Sync.Type | undefined, depth: number): void => {
      if (!type || depth > 6) return;
      if (type.isTypeParameter()) {
        // (The method's own, `<TColumns>`, is none of them, even under the same name.)
        const at = own.has(type.id) ? -1 : names.indexOf(type.getSymbol()?.name ?? '');
        if (at >= 0) found.set(type.id, args[at]!);
        return;
      }
      for (const arg of type.getAliasTypeArguments()) gather(arg, depth + 1);
      if (this.facts.isList(type)) for (const item of this.listItemTypes(type)) gather(item, depth + 1);
      if (type.flags & this.host.backend.sync.TypeFlags.UnionOrIntersection) for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) gather(member, depth + 1);
    };
    for (const type of declared) gather(type, 0);
    return [...found].map(([id, type]) => ({ id, type }));
  }

  /**
   * For `libraryKeys`: a value made by a call of code out of sight (`helper.accessor('text', { header })` of TanStack's
   * column helper, declared `accessor<K extends keyof T>(key: K, ...)`). Each argument at a position its declaration
   * types `keyof` something names fields: `key` is given it. A function it is given reads the data itself, as any
   * callback: followed, or reported where it is handed (`groupKept`). Any other argument is given to `other` (the
   * rest of a column's definition, whose functions the table calls with its rows). True when a key or a function says what
   * the value holds.
   */
  private libraryColumn(call: Ast.CallExpression, key: (argument: Ast.Node) => void,
    other?: (argument: Ast.Node, declared: readonly Sync.Type[], ties: readonly { id: number; type: Sync.Type }[]) => void): boolean {
    const k = this.kind;
    const made = this.signatureOf(call);
    const handle = this.checker.isUnknownSignature(made) ? undefined : made.declaration;
    if (!handle || !isExternalPath(handle.path)) return false;
    const declaration = handle.resolve();
    if (!declaration || (declaration as { body?: Ast.Node }).body) return false;
    const generic = this.facts.declaredSignature(declaration);
    // The type parameters of what declares it (`TData` of `ColumnHelper<TData>`), not its own: a key of one of those is a
    // key of the data the column is for (`TAccessor extends AccessorFn<TData> | DeepKeys<TData>`, TanStack Table 8).
    const own = new Set<number>(generic.typeParameters ?? []);
    const outer = new Set<number>();
    const collect = (type: Sync.Type | undefined, depth: number): void => {
      if (!type || depth > 6) return;
      if (type.isTypeParameter()) {
        if (!own.has(type.id)) outer.add(type.id);
        else collect(type.getConstraint(), depth + 1);
        return;
      }
      for (const arg of type.getAliasTypeArguments()) collect(arg, depth + 1);
      if (type.flags & this.host.backend.sync.TypeFlags.UnionOrIntersection) for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) collect(member, depth + 1);
      if (type.isIndexType()) collect(type.getTarget(), depth + 1);
    };
    for (let index = 0; index < call.arguments.length; index++) collect(this.facts.parameterType(generic, index), 0);
    const keyOf = (type: Sync.Type): boolean => !outer.has(type.id) && (type.isIndexType() ||
      (type.isTypeParameter() && !!type.getConstraint() && keyOf(type.getConstraint()!)) || this.keyPosition(type, outer, 0) ||
      (!!(type.flags & this.host.backend.sync.TypeFlags.Union) && (type as Sync.UnionOrIntersectionType).getTypes().some(keyOf)));
    let said = false;
    call.arguments.forEach((argument, index) => {
      if (argument.kind === k.SpreadElement) return;
      if (this.isFunctionLiteral(this.skipOuter(argument)) || this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(argument))).length) {
        said = true;
      } else if (this.skipOuter(argument).kind !== k.ObjectLiteralExpression && keyOf(this.facts.parameterType(generic, index))) {
        // (An object written there is a column's definition, not a key, also where its type is an alias applied to the
        // data's type, `group(column: GroupColumnDef<TFeatures, TData>)`.)
        key(argument);
        said = true;
      } else if (other) {
        // The rest of a column's definition (`{ cell: (info) => info.row.original.text }`): its functions are given the rows
        // too. Written out there (an object or a list, `column.columns([...])`, `column.group({ columns: [...] })`), it says
        // what the column holds, by its declared type, whose members name the keys of the data (`accessorKey`): the
        // method's own type parameter by its constraint, also as the items of a list (`[...TColumns]`,
        // `ReadonlyArray<ColumnDef<TFeatures, TData>>`).
        const bare = (type: Sync.Type): Sync.Type | undefined => type.isTypeParameter() ? own.has(type.id) ? type.getConstraint() : undefined : type;
        const declared = this.facts.parameterType(generic, index);
        const items = this.facts.isList(declared) ? this.listItemTypes(declared) : [];
        const types = (items.length > 0 && items.every((each) => each.isTypeParameter()) ? items.map(bare) : [bare(declared)])
          .filter((each): each is Sync.Type => !!each);
        other(argument, types, this.helperTies(call, types, own));
        const inner = this.skipOuter(argument);
        if (inner.kind === k.ObjectLiteralExpression || inner.kind === k.ArrayLiteralExpression) said = true;
      }
    });
    return said;
  }

  /**
   * Whether a string at a position of this declared type names a field of data typed by one of the `tied` type
   * parameters: the parameter itself (or one constrained by it, `K extends keyof T`), `keyof` it, an alias applied to it
   * (`ListIteratee<T>`, `DeepKeys<TData>`, `PartialShallow<T>`), a template of those, a list of those. Not an
   * interface or a function built from it (`header: ColumnDefTemplate<HeaderContext<TData>>` takes any text).
   */
  private keyPosition(type: Sync.Type, tied: ReadonlySet<number>, depth: number, strict = false): boolean {
    if (depth > 6) return false;
    if (tied.has(type.id)) return true;
    const { TypeFlags } = this.host.backend.sync;
    const next = (each: Sync.Type | undefined) => !!each && this.keyPosition(each, tied, depth + 1, strict);
    // An alias applied to `T` (lodash's `ListIteratee<T>`, whose strings are `PropertyName`): a key position only where
    // not `strict`; strict, only what names a key of `T` in the type itself (`keyof T`, a tied parameter).
    if (!strict && type.getAliasTypeArguments().some((arg) => tied.has(arg.id) || (arg.getAliasSymbol() !== undefined && next(arg)))) return true;
    if (type.flags & TypeFlags.UnionOrIntersection) return (type as Sync.UnionOrIntersectionType).getTypes().some(next);
    if (type.isIndexType()) return tied.has(type.getTarget().id) || next(type.getTarget());
    if (type.isTypeParameter()) return next(type.getConstraint());
    if (type.isTemplateLiteralType()) return type.getTypes().some(next);
    if (this.facts.isList(type)) return this.listItemTypes(type).some(next);
    return false;
  }

  /**
   * A built-in item method of a list of schema data handed a function whose item parameter is typed by a type parameter
   * (`todos.map(<T extends { text: string }>(x: T) => x.text)`, `todos.map(prop('text'))` of a curried `prop`): the
   * reads there are of no schema type, so nothing else sees them. Followed where the type is the function's own (see
   * `followGeneric`), with the list as the data; else, or where that leaves a use unfollowed, said.
   */
  private genericItemCallbacks(call: Ast.CallExpression, receiver: Ast.Node): void {
    const builtin = this.builtinCalled(call);
    const given = call.arguments[0];
    if (!builtin || !ITEM_CALLBACKS.has(builtin.name) || !given || !this.carriedAt(receiver).length || !this.facts.isList(this.withoutNullish(this.typeAt(receiver)))) return;
    const found = this.functionsCalled(given);
    for (const fn of found.fns) {
      const parameter = fn.parameters[0];
      if (!fn.body || !parameter || isExternalPath(fn.getSourceFile().fileName)) continue;
      const declared = this.withoutNullish(this.typeAt(parameter));
      // (Or a type written with one, `(x: Record<K, unknown>) => x[key]` of `by<K>(key)`: no schema type either.)
      const written = !declared.isTypeParameter() && !!parameter.type && this.namesTypeParameter(parameter.type, fn);
      if (!declared.isTypeParameter() && !written) continue;
      const input: Input = { index: 0, name: undefined, expression: receiver, spread: false };
      // (The reads recorded at the function given, not at the call, which begins where the list's own field does.)
      // (A type parameter of a function around it, `(arg: T)` of `memo<T>(fn)`, or a type written with one: followed, and
      // what it leaves left to the analysis that follows calls of the functions bound around it, which may see it.)
      const own = this.genericFlow(fn, 0);
      const flow = own ?? (parameter.name.kind === this.kind.Identifier ? { index: 0, items: false } : undefined);
      // (Not its own, `(arg: T)` of `memo<T>`: followed only where the body accounts for every use, so that it says nothing of
      // its own there, the outer factory's state, `cache`, being no store of the caller's; else said here, as for its own.)
      const clean = !own && flow && fn.getSourceFile().fileName === this.file && !this.genericEffects(fn, 0, false, 0)?.unresolved.length;
      if (flow && (own || clean) && this.followGeneric(input, call, fn, given, flow)) continue;
      // (A type written with one that the walk does not account for, `readonly [U, number]` of `U extends { text: string }`:
      // left to the analysis before this one, which reads it by what the type says.)
      if (written) continue;
      // (Not its own, and only a key of the wrapper's own map and an argument of the function the wrapper is given, `memo(fn)`'s
      // `cache.get(arg)` and `fn(arg)`: what that function's written parameter type says it reads, as for a call of it.)
      if (!own && this.keyedForwardSelects(receiver, given, fn, parameter)) continue;
      this.report('error', codes.slotNotTraceable, receiver,
        `"${this.text(call.expression)}" hands each item of "${this.text(receiver)}" to "${this.shortText(given)}", whose parameter "${this.shortText(parameter.name)}" ` +
          `is typed by a type parameter, and the compiler does not follow what it reads there, so it is not fetched. Type the parameter with the fields it ` +
          `reads, or read them in a function written in the call.`,
        { recipe: 'type-with-fields' });
    }
  }

  /**
   * Items of a list handed to a callback whose parameter is typed by a type parameter of a function around it, where every
   * use of it is a key of a map that function keeps to itself or an argument of a function it is given (see
   * `keyedAndForwarded`): selected by the written parameter type of each function bound there, the one this call of the
   * wrapper is given where it is written in the call (`todos.map(memo(textOf))`), else every one its calls are given. False,
   * selecting nothing, where any of them is not one with a written type of its own.
   */
  private keyedForwardSelects(receiver: Ast.Node, given: Ast.Node, fn: FnNode, parameter: Ast.ParameterDeclaration): boolean {
    const place = this.keyedAndForwarded(fn, parameter);
    if (!place) return false;
    const made = this.skipOuter(given);
    const passed = made.kind === this.kind.CallExpression && (made as Ast.CallExpression).arguments.length > place.index &&
      !(made as Ast.CallExpression).arguments.some((arg) => arg.kind === this.kind.SpreadElement) && same(this.onlyFunctionCalled(made as Ast.CallExpression), place.owner)
      ? this.functionsCalled((made as Ast.CallExpression).arguments[place.index]!) : undefined;
    const binders = passed ? { ...passed, overflow: false } : this.host.bindersOf(place.owner, place.index, []);
    if (!binders.fns.length || binders.overflow || binders.unknown || binders.untyped || (passed && passed.params.length)) return false;
    const types: Sync.Type[] = [];
    for (const binder of binders.fns) {
      const taken = binder.parameters[place.at];
      if (!taken?.type || taken.dotDotDotToken || this.namesTypeParameter(taken.type, binder)) return false;
      const type = this.withoutNullish(this.typeAt(taken));
      if (this.isLoose(type) || type.isTypeParameter()) return false;
      types.push(type);
    }
    const targets = this.resolve(receiver).targets;
    if (!targets.length) return false;
    for (const type of types) this.selectExpected(targets, type, receiver, undefined, 0);
    return true;
  }

  /**
   * Where every use of a callback's parameter is a key of a `Map` or `WeakMap` declared in a function around it and used
   * only by `get`, `set`, `has` and `delete` (`cache.has(arg)`, `cache.set(arg, ...)`), or an argument at one place of
   * a parameter of a function around it that is never assigned (`fn(arg)` in `memo(fn)`): that parameter and place.
   */
  private keyedAndForwarded(fn: FnNode, parameter: Ast.ParameterDeclaration): { owner: FnNode; index: number; at: number } | undefined {
    const k = this.kind;
    if (parameter.name.kind !== k.Identifier) return undefined;
    let target: { owner: FnNode; index: number; at: number } | undefined;
    for (const use of this.usesOf(parameter.name as Ast.Identifier)) {
      const call = use.parent;
      if (call?.kind !== k.CallExpression) return undefined;
      const at = (call as Ast.CallExpression).arguments.indexOf(use as Ast.Expression);
      if (at < 0) return undefined;
      const callee = this.skipOuter((call as Ast.CallExpression).expression);
      if (callee.kind === k.PropertyAccessExpression) {
        if (at !== 0 || !MAP_KEYED.has((callee as Ast.PropertyAccessExpression).name.text) || !this.privateMap((callee as Ast.PropertyAccessExpression).expression, fn)) return undefined;
        continue;
      }
      let found: { owner: FnNode; index: number; at: number } | undefined;
      for (let up: Ast.Node | undefined = fn.parent; up && !found; up = up.parent) {
        if (!this.isFnNode(up)) continue;
        const index = this.unwrittenParameter(up as FnNode, callee);
        if (index !== undefined) found = { owner: up as FnNode, index, at };
      }
      if (!found || (target && (target.owner !== found.owner || target.index !== found.index || target.at !== found.at))) return undefined;
      target = found;
    }
    return target;
  }

  /** Whether a name is a `Map` or `WeakMap` declared by a `const` in a function around `fn`, used only by `get`, `set`, `has` and `delete`. */
  private privateMap(node: Ast.Node, fn: FnNode): boolean {
    const k = this.kind;
    const name = this.skipOuter(node);
    if (name.kind !== k.Identifier) return false;
    const symbol = this.checker.getNonNullableType(this.typeAt(name)).getSymbol();
    if (!symbol || !['Map', 'WeakMap'].includes(symbol.name)) return false;
    let declared: Ast.Identifier | undefined;
    for (let up: Ast.Node | undefined = fn.parent; up && !declared; up = up.parent) {
      if (!this.isFnNode(up) || (up as FnNode).body?.kind !== k.Block) continue;
      for (const statement of ((up as FnNode).body as Ast.Block).statements) {
        if (statement.kind !== k.VariableStatement || !((statement as Ast.VariableStatement).declarationList.flags & this.host.backend.ast.NodeFlags.Const)) continue;
        for (const declaration of (statement as Ast.VariableStatement).declarationList.declarations) {
          if (declaration.name.kind === k.Identifier && (declaration.name as Ast.Identifier).text === (name as Ast.Identifier).text &&
              this.symbolAt(declaration.name) === this.symbolAt(name)) declared = declaration.name as Ast.Identifier;
        }
      }
    }
    if (!declared) return false;
    return this.usesOf(declared).every((use) => {
      const access = use.parent;
      return access?.kind === k.PropertyAccessExpression && same((access as Ast.PropertyAccessExpression).expression, use) &&
        MAP_KEYED.has((access as Ast.PropertyAccessExpression).name.text) && access.parent?.kind === k.CallExpression &&
        same((access.parent as Ast.CallExpression).expression, access);
    });
  }

  /**
   * The functions bound to a parameter of a function around `fn` that `fn` hands its rest parameter to whole, as its
   * only use (`(...args) => func(...args)` in `debounce(func)`): what the factory's calls pass there. Undefined where the
   * rest parameter has another use, or nothing is bound.
   */
  private forwardedTo(rest: Ast.ParameterDeclaration, fn: FnNode): FnNode[] | undefined {
    if (rest.name.kind !== this.kind.Identifier) return undefined;
    const uses = this.usesOf(rest.name as Ast.Identifier);
    let target: { owner: FnNode; index: number } | undefined;
    for (const use of uses) {
      const spread = use.parent;
      const call = spread?.parent;
      if (spread?.kind !== this.kind.SpreadElement || call?.kind !== this.kind.CallExpression || (call as Ast.CallExpression).arguments[0] !== spread) return undefined;
      const callee = this.skipOuter((call as Ast.CallExpression).expression);
      if (callee.kind !== this.kind.Identifier) return undefined;
      let found: { owner: FnNode; index: number } | undefined;
      for (let up: Ast.Node | undefined = fn.parent; up && !found; up = up.parent) {
        if (!this.isFnNode(up)) continue;
        const index = this.unwrittenParameter(up as FnNode, callee);
        if (index !== undefined) found = { owner: up as FnNode, index };
      }
      if (!found || (target && (target.owner !== found.owner || target.index !== found.index))) return undefined;
      target = found;
    }
    if (!target) return undefined;
    const fns = this.host.bindersOf(target.owner, target.index, []).fns;
    return fns.length ? [...fns] : undefined;
  }

  /** Whether a written type names a type parameter of `fn` or of a function around it (`Record<K, unknown>`). */
  private namesTypeParameter(type: Ast.Node, fn: FnNode): boolean {
    const names = new Set<string>();
    for (let up: Ast.Node | undefined = fn; up; up = up.parent) {
      if (this.isFnNode(up)) for (const declared of (up as FnNode).typeParameters ?? []) names.add(declared.name.text);
    }
    let found = false;
    const visit = (node: Ast.Node): void => {
      if (found) return;
      if (node.kind === this.kind.TypeReference && (node as Ast.TypeReferenceNode).typeName.kind === this.kind.Identifier &&
          names.has(((node as Ast.TypeReferenceNode).typeName as Ast.Identifier).text)) found = true;
      else node.forEachChild(visit);
    };
    visit(type);
    return found;
  }

  /** A key a function around `fn` is given (`key` of `prop(key)` in the function it returns): the keys its calls pass. */
  private keyFromAround(key: Ast.Node, fn: FnNode): string[] | undefined {
    const name = this.skipOuter(key);
    if (name.kind !== this.kind.Identifier) return undefined;
    // (A parameter of a function around `fn`, by the uses of its name.)
    for (let up: Ast.Node | undefined = fn.parent; up; up = up.parent) {
      if (!this.isFnNode(up)) continue;
      const parameter = (up as FnNode).parameters.find((each) => each.name.kind === this.kind.Identifier && (each.name as Ast.Identifier).text === (name as Ast.Identifier).text);
      if (parameter) return this.usesOf(parameter.name as Ast.Identifier).some((use) => same(use, name)) ? this.keysPassed(name) : undefined;
    }
    return undefined;
  }

  /** The one function of the project with a body a call whose callee the checker names no declaration of runs (`memoPick(...)`). */
  private onlyFunctionCalled(call: Ast.CallExpression): FnNode | undefined {
    const found = this.functionsCalled(call.expression);
    if (found.unknown || found.untyped || found.params.length || found.fns.length !== 1) return undefined;
    const fn = this.implementationOf(found.fns[0]!) ?? found.fns[0]!;
    return fn.body && !isExternalPath(fn.getSourceFile().fileName) ? fn : undefined;
  }

  /** Whether a rest parameter's type is made of a type parameter: one (`...args: A`) or a list of one (`...items: T[]`). */
  private genericRest(parameter: Ast.ParameterDeclaration): boolean {
    const type = this.withoutNullish(this.typeAt(parameter));
    if (type.isTypeParameter()) return true;
    const items = this.facts.isList(type) ? this.listItemTypes(type) : [];
    return items.length === 1 && this.withoutNullish(items[0]!).isTypeParameter();
  }

  /** Whether a call names the function it runs by that function's own name (`pick(...)` of `function pick`), or a method of it. */
  private namesItsFunction(call: Ast.CallExpression, fn: FnNode): boolean {
    const callee = this.skipOuter(call.expression);
    const name = callee.kind === this.kind.Identifier ? (callee as Ast.Identifier).text
      : callee.kind === this.kind.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text : undefined;
    const own = (fn as Ast.FunctionDeclaration).name;
    return !!name && own?.kind === this.kind.Identifier && (own as Ast.Identifier).text === name;
  }

  /** Whether a call spreads lists only into the rest parameter of a generic function of the project (`...items: T[]`). */
  private spreadsIntoGenericRest(call: Ast.CallExpression): boolean {
    if (call.kind !== this.kind.CallExpression) return false;
    const fn = this.onlyFunctionCalled(call);
    const rest = fn ? fn.parameters.findIndex((parameter) => !!parameter.dotDotDotToken) : -1;
    return rest >= 0 && this.genericRest(fn!.parameters[rest]!) && call.arguments.every((arg, at) => arg.kind !== this.kind.SpreadElement || at >= rest);
  }

  /** Whether a call runs a generic function of the project that has no rest parameter (`pick(...args)`). */
  private genericWithoutRest(call: Ast.CallExpression): boolean {
    if (call.kind !== this.kind.CallExpression) return false;
    const found = this.functionsCalled(call.expression);
    const fn = found.fns.length === 1 && !found.unknown ? this.implementationOf(found.fns[0]!) ?? found.fns[0] : undefined;
    return !!fn?.body && !!fn.typeParameters?.length && !fn.parameters.some((parameter) => !!parameter.dotDotDotToken) && !isExternalPath(fn.getSourceFile().fileName);
  }

  /**
   * The functions of the project a call whose callee the checker does not name may run (`flag ? pick : other`), when
   * every one has a body and takes the data at `index` at a position of its type parameters (see `genericFlow`).
   */
  private genericCallees(call: Ast.CallExpression, index: number): FnNode[] | undefined {
    const found = this.functionsCalled(call.expression);
    if (found.unknown || found.untyped || found.params.length || found.fns.length < 2) return undefined;
    const fns = found.fns.map((fn) => this.implementationOf(fn) ?? fn);
    return fns.every((fn) => !!fn.body && !isExternalPath(fn.getSourceFile().fileName) && !!this.genericFlow(fn, index)) ? fns : undefined;
  }

  /**
   * Where a function of the project takes data at a position of one of its own type parameters: as the value (`row: T`)
   * or as the items of a list (`items: readonly T[]`). Undefined anywhere else, where its parameter's type
   * says what it reads.
   */
  protected genericFlow(fn: FnNode, index: number, rest = false): { index: number; items: boolean } | undefined {
    // (Given to a rest parameter, `...items: T[]`, where `rest`: the list of the arguments from there on.)
    const at = rest ? fn.parameters.findIndex((parameter) => !!parameter.dotDotDotToken) : -1;
    if (at >= 0 && index >= at) {
      const list = fn.parameters[at]!;
      if (list.name.kind !== this.kind.Identifier || !fn.typeParameters?.length) return undefined;
      const items = this.listItemTypes(this.withoutNullish(this.typeAt(list)));
      const item = items.length === 1 ? this.withoutNullish(items[0]!) : undefined;
      return item?.isTypeParameter() && fn.typeParameters.some((declared) => this.typeAt(declared.name).id === item.id) ? { index: at, items: true } : undefined;
    }
    const parameter = fn.parameters[index];
    if (!parameter || parameter.dotDotDotToken || parameter.name.kind !== this.kind.Identifier || !fn.typeParameters?.length) return undefined;
    const own = (type: Sync.Type) => type.isTypeParameter() && fn.typeParameters!.some((declared) => this.typeAt(declared.name).id === type.id);
    const type = this.withoutNullish(this.typeAt(parameter));
    if (own(type)) return { index, items: false };
    const items = this.facts.isList(type) ? this.listItemTypes(type) : [];
    return items.length === 1 && own(this.withoutNullish(items[0]!)) ? { index, items: true } : undefined;
  }

  /**
   * Schema data handed to a function of the project at a position of its type parameters (see `genericFlow`): the fields
   * its body reads of the data, by literal keys and by the keys this call passes for its other parameters (`pluck(todos,
   * 'done')` reads done of each todo; `pluck(todos, 'text')` elsewhere, text there), selected here, also when the result
   * is never used. The body confirms each read (`checkBody`); these are merged with whatever else selects, never in place
   * of it. True when the body's every use of the data is accounted for and nothing of it leaves the function: then nothing
   * else needs to see the data here. A key this call gives that the compiler cannot tell is TACTIQL1013.
   */
  private followGeneric(input: Input, call: Ast.CallExpression, fn: FnNode, readAt: Ast.Node = call, given?: { index: number; items: boolean }): boolean {
    const flow = given ?? this.genericFlow(fn, input.index, true);
    if (!flow) return false;
    // Handed by a spread (`pick(...args)`): which key lands at which parameter is not followed, and that is said. (Not a
    // list spread into the rest parameter, `pluck('title', ...rows)` of `...items: T[]`: its items are the rest's.)
    const rest = fn.parameters.findIndex((parameter) => !!parameter.dotDotDotToken);
    const intoRest = rest >= 0 && input.index >= rest && call.arguments.every((arg, at) => arg.kind !== this.kind.SpreadElement || at >= rest);
    if (!intoRest && call.arguments.some((arg) => arg.kind === this.kind.SpreadElement)) {
      this.report('error', codes.slotNotTraceable, input.expression,
        `"${this.text(call.expression)}" is given "${this.text(input.expression)}" in a spread, and the compiler does not follow which key each of its ` +
          'parameters gets from one, so what it reads of the data is not fetched. Pass the arguments one by one.',
        { recipe: 'type-with-fields' });
      return true;
    }
    const effects = fn.getSourceFile().fileName === this.file ? this.genericEffects(fn, flow.index, flow.items, 0) : this.host.genericEffectsFor(fn, flow.index, flow.items, 0);
    if (!effects) return false;
    const targets = this.resolve(input.expression).targets;
    const typenames = this.carriedAt(input.expression);
    if (!targets.length || !typenames.length) return false;
    const callee = this.text(call.expression);
    const paths: string[][] = [];
    // Reads whose every step is a name written in the body (`x.author`): the analysis before this one follows them.
    const named = new Set<string[]>();
    // (Per path, the names a step's key could be where the call gives it a union of several, `key: keyof Todo`.)
    const unions = new Map<string[], (readonly string[] | undefined)[]>();
    for (const read of effects.reads) {
      let each: string[][] = [[]];
      const wide: (readonly string[] | undefined)[] = [];
      for (const step of read.path) {
        const names = this.boundKey(step, call, fn);
        if (!names) {
          this.report('error', codes.computedKey, input.expression,
            `Cannot tell which field "${callee}" reads on "${this.text(input.expression)}". Pass a literal field name or a union of field names, or pass an object with the fields it needs.`,
            { recipe: 'type-key' });
          return true;
        }
        each = each.flatMap((path) => names.map((name) => [...path, name]));
        wide.push(!('names' in step) && names.length > 1 ? names : undefined);
        if (each.length > 64) return false;
      }
      paths.push(...each);
      if (wide.some(Boolean)) for (const path of each) unions.set(path, wide);
      if (read.path.every((step) => 'names' in step)) for (const path of each) named.add(path);
    }
    // Each read by a key the call gives ends at a field that takes no arguments and holds no object: what the body does
    // with an object it reads by key is not followed further, so that is said (as for `selectIndexedParameter`). A read by
    // names written in the body that ends at an object (`const author = x.author; author?.name`) is left with the rest
    // of the data's uses to the analysis that follows them, as before generic helpers were followed.
    let leave = false;
    const selected: string[][] = [];
    for (const path of paths) {
      let types: readonly string[] = typenames;
      let ok = true;
      for (const [at, name] of path.entries()) {
        if (name === '__typename') break;
        const fields = types.map((type) => this.schema.field(type, name));
        const last = at === path.length - 1;
        if (fields.some((field) => !field || field.args.length > 0) || (last && fields.some((field) => this.schema.compositeFieldType(field!)))) {
          if (named.has(path)) {
            leave = true;
            ok = false;
            break;
          }
          // (A key the call gives as a union, of which this name is one: the key the compiler cannot tell, said with the union.)
          const union = unions.get(path)?.[at];
          if (union) {
            this.report('error', codes.computedKey, input.expression,
              `Cannot tell which field "${callee}" reads on "${this.text(input.expression)}": the key it is given can be any of ${union.map((each) => `"${each}"`).join(', ')}, ` +
                `and "${name}" is not a field it can read by key (it holds an object or takes arguments). Pass a literal field name or a union of the scalar fields it reads.`,
              { recipe: 'type-key' });
            return true;
          }
          this.report('error', codes.slotNotTraceable, input.expression,
            `"${callee}" reads "${path.slice(0, at + 1).join('.')}" by key. Pass a scalar field that takes no arguments, or read the field and the data it needs before passing it.`,
            { recipe: 'type-with-fields' });
          return true;
        }
        const composite = this.schema.compositeFieldType(fields[0]!);
        if (!composite) break;
        types = this.schema.possibleTypes(composite);
      }
      if (ok) selected.push(path);
    }
    // (Recorded as reads at the call: the argument is often a read of its own, `startQuery().todos(...)`, whose field is another.)
    for (const path of selected) this.selectPath(targets, typenames, path, input.expression, callee, readAt);
    // Where the body lets the data go out of the call's sight, or reads it by a key it makes: said here, once each.
    const escapes = effects.unresolved.filter((each) => each.kind === 'escape');
    for (const escape of escapes) this.reportEscape(escape, input, call, fn);
    const key = effects.unresolved.find((each) => each.kind === 'key');
    if (key) {
      const where = key.at.getSourceFile().fileName === this.file ? `line ${this.lineOf(key.at)}` : this.host.position(key.at);
      this.report('error', codes.computedKey, input.expression,
        `Cannot tell which field "${callee}" reads on "${this.text(input.expression)}": ${key.why} ("${this.shortText(key.at)}", ${where}). ` +
        'Read each item with the key parameter itself, or with a literal field name.',
        { recipe: 'index-with-parameter' });
    }
    // Handed whole to code that reads or lists every field (TACTIQL1351, as `JSON.stringify(todo)` is), or to a use the
    // walk cannot follow and the rest of the analysis does not see either (a function that calls this one back).
    const whole = effects.unresolved.find((each) => each.kind === 'whole');
    if (whole) {
      const where = whole.at.getSourceFile().fileName === this.file ? `line ${this.lineOf(whole.at)}` : this.host.position(whole.at);
      this.report('error', codes.wholeRead, input.expression,
        `"${this.text(input.expression)}" is ${typenames.join(' | ')} data that "${callee}" hands whole to ${whole.reader} ("${this.shortText(whole.at)}", ${where}), ` +
          `which ${whole.lists ? 'lists' : 'reads'} every field the object has. The query selects the fields code reads by name, and "every field" is no ` +
          `selection, so it would get only what other code happens to read. Name the fields in "${callee}", or pass it an object of the fields it needs.`,
        { recipe: whole.lists ? 'read-fields-by-name' : 'name-the-fields' });
    }
    // Handed to a place typed to take anything: TACTIQL1352, as plain code says it (see `libraryReadsAnything`).
    const loose = effects.unresolved.find((each) => each.kind === 'loose');
    if (loose) {
      this.report('error', codes.libraryAny, input.expression,
        `"${this.text(input.expression)}" is ${typenames.join(' | ')} data that "${callee}" hands to "${loose.reader}" as ${loose.place}, typed ${loose.typed}, ` +
          'which lets it read any field, and the compiler cannot see which it reads: only the fields the code names are fetched, so a field it reads ' +
          `would be missing at run time. Hand "${callee}" the fields it needs as a plain object, or have it hand them to "${loose.reader}".`,
        { recipe: 'hand-the-fields' });
    }
    // (Of an item typed by a constraint that names fields, in a function with no key parameter, every field code can read
    // without a cast is one the constraint names, which the analysis that follows the rest of the uses selects.)
    const unfollowed = effects.unresolved.find((each) => each.kind === 'unfollowed');
    if (unfollowed && this.constraintSelects(fn, flow.index, flow.items)) leave = true;
    else if (unfollowed) {
      const where = unfollowed.at.getSourceFile().fileName === this.file ? `line ${this.lineOf(unfollowed.at)}` : this.host.position(unfollowed.at);
      this.report('error', codes.slotNotTraceable, input.expression,
        `"${callee}" ${unfollowed.why.replace(/^it /, '')} ("${this.shortText(unfollowed.at)}", ${where}), and the compiler does not follow the data there, so what is read of ` +
          `"${this.text(input.expression)}" there is not fetched. Read the fields before the call, or have one function read them.`,
        { recipe: 'type-with-fields' });
    }
    if (escapes.length || key || whole || loose || (unfollowed && !leave)) return true;
    return !leave && !effects.unresolved.length && !effects.transfers.length;
  }

  /**
   * Data a generic function of the project lets out of the call's sight (`Unresolved` of kind `escape`), as TACTIQL1007:
   * stored outside the function, said at the store when it is in this module; put into a container or handed to a
   * function the caller passes, said at the call, naming what it passes there.
   */
  private reportEscape(escape: Unresolved, input: Input, call: Ast.CallExpression, fn: FnNode): void {
    const callee = this.text(call.expression);
    const data = this.text(input.expression);
    if (escape.parameter !== undefined) {
      const given = call.arguments[escape.parameter];
      const parameter = fn.parameters[escape.parameter];
      const passed = given ? this.text(given) : parameter?.initializer ? this.shortText(parameter.initializer) : 'nothing';
      const name = parameter ? this.shortText(parameter.name) : `#${escape.parameter + 1}`;
      if (escape.handed) {
        this.report('error', codes.slotNotTraceable, input.expression,
          `"${callee}" hands "${data}" to "${passed}", the function this call passes for "${name}", whose parameter is not typed with the ` +
          'type parameter, so the compiler does not follow the data into it and what it reads is not fetched. Type that parameter with the ' +
          'type parameter (`(item: T) => void`), or read the fields before the call.',
          { recipe: 'callback-of-type-parameter' });
        return;
      }
      this.report('error', codes.slotNotTraceable, input.expression,
        `"${callee}" puts "${data}" into "${passed}", the container this call passes for "${name}", so what reads it there is not fetched. ` +
        `Return it from "${callee}" and keep it where the call's result goes, or read the fields before the call.`,
        { recipe: 'keep-in-caller' });
      return;
    }
    const store = escape.store ?? 'a value outside the function';
    const here = escape.at.getSourceFile().fileName === this.file;
    if (store === 'this') {
      this.report('error', codes.slotNotTraceable, here ? escape.at : input.expression,
        `"${callee}" stores the data it is given ${here ? '' : `(${this.host.position(escape.at)}) `}in "this", the object it is called on or the "this" a ` +
          'callback is given, so what reads it there is not fetched for the data a call passes. ' +
          `Return it from "${callee}" and keep it where the call's result goes, or read the fields before the call.`,
        { recipe: 'keep-in-caller' });
      return;
    }
    this.report('error', codes.slotNotTraceable, here ? escape.at : input.expression,
      `"${callee}" ${here ? 'stores the data it is given' : `stores "${data}" (${this.host.position(escape.at)})`} in "${store}", which is declared ` +
      'outside the function, so what reads it there is not fetched for the data a call passes. ' +
      `Return it from "${callee}" and keep it where the call's result goes (a state or a const of the component), or read the fields before the call.`,
      { recipe: 'keep-in-caller' });
  }

  /**
   * Whether the items a generic function takes at `index` are typed by a type parameter whose constraint names fields
   * (`T extends { text: string }`), in a function that names no key of a type (`K extends keyof T`, `key: keyof T`): then
   * every field its body can read of an item without a cast is one the constraint names.
   */
  private constraintSelects(fn: FnNode, index: number, items: boolean): boolean {
    const k = this.kind;
    const keyed = (node: Ast.Node | undefined): boolean => {
      if (!node) return false;
      if (node.kind === k.TypeOperator && (node as Ast.TypeOperatorNode).operator === k.KeyOfKeyword) return true;
      let found = false;
      node.forEachChild((child) => {
        found ||= keyed(child);
      });
      return found;
    };
    if (fn.typeParameters?.some((declared) => keyed(declared.constraint)) || fn.parameters.some((parameter) => keyed(parameter.type))) return false;
    const given = fn.parameters[index] ? this.withoutNullish(this.typeAt(fn.parameters[index]!)) : undefined;
    const item = given && (items ? this.listItemTypes(given)[0] : given);
    if (!item || !this.withoutNullish(item).isTypeParameter()) return false;
    const base = this.checker.getBaseConstraintOfType(this.withoutNullish(item));
    return !!base && this.checker.getPropertiesOfType(base).length > 0;
  }

  /**
   * The keys a name stands for that an item callback of a list of keys takes first (`keys.map((key) => row[key])`), the
   * list a parameter of `fn` it never assigns: each key the call gives there (see `listedKeys`).
   */
  private eachKeyOf(key: Ast.Node, fn: FnNode, call: Ast.CallExpression): readonly string[] | undefined {
    const name = this.skipOuter(key);
    if (name.kind !== this.kind.Identifier) return undefined;
    // (The nearest function around it that takes that name first, by the uses of its name.)
    let callback: FnNode | undefined;
    for (let up: Ast.Node | undefined = name.parent; up && !same(up, fn); up = up.parent) {
      if (up.kind !== this.kind.ArrowFunction && up.kind !== this.kind.FunctionExpression) continue;
      const first = (up as FnNode).parameters[0];
      if (first?.name.kind !== this.kind.Identifier || (first.name as Ast.Identifier).text !== (name as Ast.Identifier).text) continue;
      callback = up as FnNode;
      break;
    }
    const declared = callback?.parameters[0];
    if (!declared || !this.usesOf(declared.name as Ast.Identifier).some((use) => same(use, name))) return undefined;
    const writes: Write[] = [];
    for (const use of this.usesOf(declared.name as Ast.Identifier)) this.classifyWrite(use, writes);
    if (writes.length) return undefined;
    const outer = callback!.parent;
    if (outer?.kind !== this.kind.CallExpression || (outer as Ast.CallExpression).arguments[0] !== callback) return undefined;
    const builtin = this.builtinCalled(outer as Ast.CallExpression);
    if (!builtin?.receiver || !ITEM_CALLBACKS.has(builtin.name)) return undefined;
    const index = this.unwrittenParameter(fn, builtin.receiver, true);
    return index === undefined ? undefined : this.listedKeys(call, fn, index);
  }

  /**
   * The keys a call gives a parameter that is a list of keys: each argument from there on, for a rest parameter
   * (`pick(xs, 'text', 'done')`), or the literal items of the list it passes (`pick(row, ['text', 'done'])`).
   */
  private listedKeys(call: Ast.CallExpression, fn: FnNode, index: number): readonly string[] | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const literals = (type: Sync.Type): string[] | undefined => {
      const names: string[] = [];
      for (const member of type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type]) {
        if (member.flags & TypeFlags.StringLiteral) names.push((member as Sync.StringLiteralType).value);
        else if (member.flags & TypeFlags.NumberLiteral) names.push(String((member as Sync.NumberLiteralType).value));
        else return undefined;
      }
      return names;
    };
    if (fn.parameters[index]?.dotDotDotToken) {
      const names: string[] = [];
      for (const given of call.arguments.slice(index)) {
        const each = given.kind === this.kind.SpreadElement ? undefined : this.computedNames(given);
        if (!each) return undefined;
        names.push(...each);
      }
      return names;
    }
    const given = call.arguments[index];
    if (!given || given.kind === this.kind.SpreadElement) return undefined;
    const literal = this.skipOuter(given);
    if (literal.kind === this.kind.ArrayLiteralExpression) {
      const names: string[] = [];
      for (const element of (literal as Ast.ArrayLiteralExpression).elements) {
        const each = element.kind === this.kind.SpreadElement ? undefined : this.computedNames(element);
        if (!each) return undefined;
        names.push(...each);
      }
      return names;
    }
    const items = this.listItemTypes(this.withoutNullish(this.typeAt(this.skipOuter(given))));
    return items.length === 1 ? literals(items[0]!) : undefined;
  }

  /** The names a step of a generic function's read can be at this call: its literals, or what the call passes for that parameter. */
  private boundKey(step: EffectKey, call: Ast.CallExpression, fn: FnNode, depth = 0): readonly string[] | undefined {
    if ('names' in step) return step.names;
    if ('returned' in step) return this.returnedKeyNames(call.arguments[step.returned]);
    if (step.each) return this.listedKeys(call, fn, step.parameter);
    // The parameter's default, written in the function, where the call gives it nothing: a literal, another parameter
    // (`key: K = first`, what the call passes there), or, optional with none, no field (no read reaches it).
    const parameter = fn.parameters[step.parameter];
    const fallback = (): readonly string[] | undefined => {
      const initializer = parameter?.initializer;
      if (!initializer) return parameter?.questionToken ? [] : undefined;
      const other = this.unwrittenParameter(fn, initializer);
      if (other !== undefined) return other !== step.parameter && depth < 4 ? this.boundKey({ parameter: other }, call, fn, depth + 1) : undefined;
      return this.computedNames(initializer);
    };
    const given = call.arguments[step.parameter];
    if (!given) return fallback();
    const names = this.computedNames(given);
    if (names) return names;
    // A value that may be `undefined` (`undefined`, `flag ? 'done' : undefined`): its names, and the default for undefined.
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(this.skipOuter(given));
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const absent = TypeFlags.Undefined | TypeFlags.Void;
    if (!members.some((member) => member.flags & absent)) return undefined;
    const known: string[] = [];
    for (const member of members) {
      if (member.flags & absent) continue;
      if (member.flags & TypeFlags.StringLiteral) known.push((member as Sync.StringLiteralType).value);
      else if (member.flags & TypeFlags.NumberLiteral) known.push(String((member as Sync.NumberLiteralType).value));
      else return undefined;
    }
    const otherwise = fallback();
    return otherwise ? [...known, ...otherwise] : undefined;
  }

  /**
   * What a function of this module does with data at parameter `index` of a type parameter (`items` true: a list of it), as
   * `checkBody` finds it, symbolic in the keys its other parameters are given. Kept per function: each call binds it.
   */
  genericEffects(fn: FnNode, index: number, items: boolean, depth: number): Effects | undefined {
    const id = `${keyOf(fn)}:${index}:${items}`;
    const known = this.genericSummaries.get(id);
    // Too deep, here or in a summary kept from a call nearer its own (its height): said the same whichever call came
    // first, and marked so that no summary holding it is kept.
    if (depth + (known?.height ?? 0) > CALL_DEPTH) {
      return { reads: [], transfers: [], sources: [], unresolved: [{ at: fn, why: 'it hands the data on through more functions than the compiler follows', kind: 'unfollowed', capped: true }] };
    }
    if (known) return known;
    // Being walked (a function that calls itself with the data): not followed.
    if (known === null) return { reads: [], transfers: [], sources: [], unresolved: [{ at: fn, why: 'it calls itself with the data', kind: 'unfollowed' }], recursive: fn };
    this.genericSummaries.set(id, null);
    // The type one item of the data has: the parameter's, or its list's items'.
    const given = fn.parameters[index] ? this.withoutNullish(this.typeAt(fn.parameters[index]!)) : undefined;
    const item = given && (items ? this.listItemTypes(given)[0] : given);
    const itemId = item && this.withoutNullish(item).isTypeParameter() ? this.withoutNullish(item).id : undefined;
    let height = 0;
    const effects = checkBody(fn, this.bodyRelations(fn, depth, (node) => itemId !== undefined && this.withoutNullish(this.typeAt(node)).id === itemId,
      (each) => height = Math.max(height, each)), { index, items });
    if (effects.unresolved.some((each) => each.capped)) {
      this.genericSummaries.delete(id);
      return effects;
    }
    const kept = { ...effects, height };
    this.genericSummaries.set(id, kept);
    return kept;
  }

  /**
   * What `checkBody` asks of the analyzer, for a walk of `fn` `depth` calls deep: `isItem` says which values are one item of the
   * data, `grew` hears the height of each function the data is handed on to, `loose` is set for data typed loosely.
   */
  private bodyRelations(fn: FnNode, depth: number, isItem: (node: Ast.Node) => boolean, grew: (height: number) => void, loose?: LooseRelations): Relations {
    return {
      isItem,
      kind: this.kind,
      uses: (name) => this.usesOf(name),
      keyParameter: (owner, key) => this.unwrittenParameter(owner, key),
      keyList: (owner, list) => this.unwrittenParameter(owner, list, true),
      looseAt: (call, use) => {
        const index = call.arguments.indexOf(use as Ast.Expression);
        if (index < 0) return undefined;
        const { TypeFlags } = this.host.backend.sync;
        const loose = (node: Ast.Node) => {
          const type = this.checker.getContextualType(node as Ast.Expression);
          return type && type.flags & (TypeFlags.Any | TypeFlags.Unknown) ? this.checker.typeToString(type) : undefined;
        };
        const callee = this.shortText(call.expression);
        const found = this.functionsCalled(call.expression);
        // (A function of the app with a body, `readRow(value: { row: unknown })`, is looked into: see `plainCallee`.)
        if (found.fns.length && found.fns.every((each) => !!each.body)) return undefined;
        const declared = found.fns.length === 1 ? found.fns[0]!.parameters[index] : undefined;
        const literal = this.skipOuter(use);
        if (literal.kind === this.kind.ObjectLiteralExpression) {
          // The property that holds the item (`{ row: xs[0] }`), by its type.
          for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
            const value = property.kind === this.kind.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
              : property.kind === this.kind.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
            const named = value && (property as Ast.PropertyAssignment | Ast.ShorthandPropertyAssignment).name;
            const name = named?.kind === this.kind.Identifier ? (named as Ast.Identifier).text : undefined;
            if (!value || name === undefined || !isItem(value)) continue;
            // (The argument typed `unknown` gives its properties no type: the argument's is the place's.)
            const typed = loose(value) ?? loose(literal);
            if (typed) return { callee, place: `"${name}" of its argument`, typed };
          }
          return undefined;
        }
        const typed = isItem(use) ? loose(use) : undefined;
        if (!typed) return undefined;
        return { callee, place: declared?.name.kind === this.kind.Identifier ? `its parameter "${this.text(declared.name)}"` : `its argument ${index + 1}`, typed };
      },
      plainCallee: (call, at) => {
        if (at < 0 || this.skipOuter(call.expression).kind !== this.kind.Identifier) return false;
        const found = this.functionsCalled(call.expression);
        if (found.unknown || found.untyped || found.params.length || !found.fns.length) return false;
        return found.fns.every((each) => {
          const parameter = each.parameters[at];
          if (!parameter || parameter.dotDotDotToken) return false;
          const type = this.withoutNullish(this.typeAt(parameter));
          const items = this.facts.isList(type) ? this.listItemTypes(type) : [];
          return !type.isTypeParameter() && !items.some((item) => this.withoutNullish(item).isTypeParameter());
        });
      },
      callbackParameter: (owner, call, at) => {
        const index = this.unwrittenParameter(owner, call.expression);
        if (index === undefined) return undefined;
        const signatures = this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(owner.parameters[index]!)));
        return signatures.length && signatures.every((signature) => {
          if (at >= signature.parameters.length) return false;
          const type = this.facts.parameterType(signature, at);
          return type.isTypeParameter() && !!owner.typeParameters?.some((declared) => this.typeAt(declared.name).id === type.id);
        }) ? index : undefined;
      },
      holdsNothing: (node) => {
        if (this.primitiveOnly(node)) return true;
        const { TypeFlags } = this.host.backend.sync;
        const primitive = TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike | TypeFlags.ESSymbolLike | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void;
        // (A generic lookup, `acc[id]` of `Record<TId, number>`: what its constraint allows.)
        const base = (type: Sync.Type) => type.flags & (TypeFlags.TypeParameter | TypeFlags.IndexedAccess) ? this.checker.getBaseConstraintOfType(type) ?? type : type;
        return this.unionMembers([base(this.typeAt(node))]).every((member) => !!(member.flags & primitive));
      },
      // (Also a key a function around this one is given, `prop(key)` returning `(x) => x[key]`: what its calls pass.)
      literalNames: (key) => this.computedNames(key) ?? this.keyFromAround(key, fn),
      builtin: (call) => this.builtinCalled(call),
      isConst: (name) => this.isConstName(name),
      builtinValue: (node, name) => {
        const symbol = node.kind === this.kind.Identifier && (node as Ast.Identifier).text === name ? this.symbolAt(node) : undefined;
        return !!symbol && this.libraryDeclarations(symbol.declarations);
      },
      callee: (call, at, list) => {
        // A name that declares the function, or a `const` of it; else every function the callee can be (a method of a
        // const object, either arm of a conditional), each followed, their effects together.
        const name = this.skipOuter(call.expression);
        const named = name.kind === this.kind.Identifier ? this.declarationOf(name) : undefined;
        const target = this.calleeFunction(call);
        const direct = !!target && (same(named, target) || (named?.kind === this.kind.VariableDeclaration && this.isConstName((named as Ast.VariableDeclaration).name) &&
            !!(named as Ast.VariableDeclaration).initializer && same(this.skipOuter((named as Ast.VariableDeclaration).initializer!), target)));
        let fns: FnNode[] = direct ? [target!] : [];
        if (!direct) {
          const found = this.functionsCalled(call.expression);
          if (found.unknown || found.untyped || found.params.length) return undefined;
          fns = found.fns.map((fn) => this.implementationOf(fn) ?? fn);
        }
        if (!fns.length) return undefined;
        const all: Effects[] = [];
        for (const fn of fns) {
          if (!fn.body || isExternalPath(fn.getSourceFile().fileName)) return undefined;
          const flow = this.genericFlow(fn, at);
          // (Data typed loosely handed on to a parameter typed loosely too: that function's walk, from there.)
          const place = !flow && loose ? this.loosePlace(fn, at, list) : undefined;
          if (!place && (!flow || flow.items !== list)) return undefined;
          const effects = place ? this.looseEffectsOf(fn, at, [], list, depth + 1)
            : fn.getSourceFile().fileName === this.file ? this.genericEffects(fn, at, list, depth + 1) : this.host.genericEffectsFor(fn, at, list, depth + 1);
          if (!effects) return undefined;
          grew((effects.height ?? 0) + 1);
          all.push(effects);
        }
        return all.length === 1 ? all[0] : {
          reads: all.flatMap((each) => each.reads), transfers: all.flatMap((each) => each.transfers),
          sources: [...new Set(all.flatMap((each) => each.sources))], unresolved: all.flatMap((each) => each.unresolved),
        };
      },
      ...(loose ? { loose } : {}),
    };
  }

  /**
   * The schema types of data a value typed loosely (see `looselyTyped`) holds where it is handed: through a cast
   * (`todo as unknown`), or what it resolves to (a const of the data annotated `unknown[]`). Empty for anything else.
   */
  private looseData(expression: Ast.Node): readonly string[] {
    // (Asked of every value handed anywhere: what the syntax rules out first, then what the type's flags do.)
    const inner = this.skipOuter(expression);
    const named = inner.kind === this.kind.Identifier || inner.kind === this.kind.PropertyAccessExpression;
    if (inner === expression && !named) return [];
    const { TypeFlags } = this.host.backend.sync;
    const own = this.withoutNullish(this.typeAt(expression));
    if (!(own.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive | TypeFlags.Object))) return [];
    const item = !this.looselyTyped(own) && this.facts.isList(own) ? this.listItem(own) : undefined;
    if (!this.looselyTyped(own) && !(item && this.looselyTyped(item))) return [];
    if (inner !== expression) {
      const carried = this.carriedAt(inner);
      if (carried.length) return carried;
    }
    if (!named) return [];
    return [...new Set(this.resolve(expression).targets.map((target) => target.set.type))];
  }

  /**
   * Whether a place's type says nothing of the fields of what it holds, so a function or component of the project that
   * takes data there decides by what it does with it (see loose-flows.ts): `unknown`, `object`, `{}`, an object of any keys
   * whose values are such (`Record<string, unknown>`), also beside `null` or `undefined`. Not `any` (TACTIQL1160's), nor a
   * type parameter (a generic helper's, `followGeneric`).
   */
  private looselyTyped(type: Sync.Type, depth = 0): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const own = this.withoutNullish(type);
    if (own.flags & (TypeFlags.Any | TypeFlags.TypeParameter)) return false;
    if (own.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive)) return true;
    if (!(own.flags & TypeFlags.Object) || depth > 3 || this.facts.isList(own) || this.facts.callSignaturesOf(own).length) return false;
    if (this.checker.getPropertiesOfType(own).length || this.facts.direct(own).length) return false;
    return this.checker.getIndexInfosOfType(own).every((info) => this.looselyTyped(info.valueType, depth + 1));
  }

  /**
   * Where schema data a value of type `given` holds sits at a place typed loosely in `own` (see `looselyTyped`): by the
   * members down to it, and whether the data there is a list. `deep` where the data sits below a list's items whose own
   * type is loose there, which the walk does not start from.
   */
  private loosePlaces(given: Sync.Type, own: Sync.Type, path: readonly string[], depth: number): { path: string[]; items: boolean }[] | 'deep' {
    const row = this.withoutNullish(given);
    const mine = this.withoutNullish(own);
    if (depth > 4) return [];
    const list = this.facts.isList(row) && !this.checker.isTupleType(row);
    const item = list ? this.listItem(row) : undefined;
    const direct = this.facts.direct(row).length > 0 || (!!item && this.facts.direct(this.withoutNullish(item)).length > 0);
    if (this.looselyTyped(mine)) return direct ? [{ path: [...path], items: list }] : this.heldTypenames(row).length ? 'deep' : [];
    if (direct && !list) return [];
    if (list) {
      const ownItem = this.listItem(mine);
      if (!item || !ownItem) return [];
      if (this.facts.direct(this.withoutNullish(item)).length) return this.looselyTyped(ownItem) ? [{ path: [...path], items: true }] : [];
      const below = this.loosePlaces(item, ownItem, [], depth + 1);
      return below === 'deep' || below.length ? 'deep' : [];
    }
    if (!this.holdsInMembers(row)) return [];
    const found: { path: string[]; items: boolean }[] = [];
    for (const property of this.checker.getPropertiesOfType(row)) {
      const at = this.facts.propertyType(row, property.name);
      const typed = this.facts.propertyType(mine, property.name);
      if (!at || !typed || !this.heldTypenames(at).length) continue;
      const below = this.loosePlaces(at, typed, [...path, property.name], depth + 1);
      if (below === 'deep') return below;
      found.push(...below);
    }
    return found;
  }

  /** For `bodyRelations`' callee: whether `fn` takes data handed at parameter `index` (a list of it: `list`) typed loosely. */
  private loosePlace(fn: FnNode, index: number, list: boolean): boolean {
    if (this.narrows(fn)) return false;
    const parameter = fn.parameters[index];
    if (!parameter || parameter.dotDotDotToken || parameter.name.kind !== this.kind.Identifier) return false;
    const own = this.withoutNullish(this.typeAt(parameter));
    if (this.looselyTyped(own)) return true;
    const item = list ? this.listItem(own) : undefined;
    return !!item && this.looselyTyped(item);
  }

  /**
   * Whether a function is a type guard or an assertion (`isUser(x: unknown): x is User`): what it says of the value
   * narrows it where it is called, which is followed there (an inline fragment, TACTIQL1160 for one that narrows to any).
   */
  private narrows(fn: FnNode): boolean {
    return (fn as { type?: Ast.Node }).type?.kind === this.kind.TypePredicate;
  }

  /** `looseEffects`, asked of the module `fn` is in. */
  private looseEffectsOf(fn: FnNode, index: number, path: readonly string[], items: boolean, depth: number): Effects | undefined {
    return fn.getSourceFile().fileName === this.file ? this.looseEffects(fn, index, path, items, depth) : this.host.looseEffectsFor(fn, index, path, items, depth);
  }

  /**
   * What a function of this module does with schema data at parameter `index`, down `path`, typed loosely there (`items`:
   * a list of the data), as `checkBody` finds it with `LooseRelations` (see loose-flows.ts). Kept per function and place.
   */
  looseEffects(fn: FnNode, index: number, path: readonly string[], items: boolean, depth: number): Effects | undefined {
    const id = `${keyOf(fn)}:${index}:${path.join('.')}:${items}`;
    const known = this.looseSummaries.get(id);
    if (depth + (known?.height ?? 0) > CALL_DEPTH) {
      return { reads: [], transfers: [], sources: [], unresolved: [{ at: fn, why: 'it hands the data on through more functions than the compiler follows', kind: 'unfollowed', capped: true }] };
    }
    if (known) return known;
    if (known === null) return { reads: [], transfers: [], sources: [], unresolved: [{ at: fn, why: 'it calls itself with the data', kind: 'unfollowed' }], recursive: fn };
    if (!fn.body) return undefined;
    this.looseSummaries.set(id, null);
    const role = items ? 'list' : 'item';
    const parameter = fn.parameters[index];
    const found = path.length || parameter?.name.kind !== this.kind.Identifier
      ? holderStarts(fn as GenericFn, index, path, role, { kind: this.kind, uses: (name) => this.usesOf(name), isConst: (name) => this.isConstName(name) })
      : undefined;
    let height = 0;
    const effects = checkBody(fn as GenericFn, this.bodyRelations(fn, depth,
      (node) => this.looselyTyped(this.typeAt(node)), (each) => height = Math.max(height, each), this.looseRelations(depth)),
      { index, items, ...(found ? { starts: found.starts } : {}) });
    const all = found?.unfollowed
      ? { ...effects, unresolved: [...effects.unresolved, { at: found.unfollowed, why: 'it takes apart the object that holds the data where the compiler does not follow it', kind: 'unfollowed' as const }] }
      : effects;
    if (all.unresolved.some((each) => each.capped)) {
      this.looseSummaries.delete(id);
      return all;
    }
    const kept = { ...all, height };
    this.looseSummaries.set(id, kept);
    return kept;
  }

  /** What the walk of data typed loosely asks about the code it is handed to (see `LooseRelations`). */
  private looseRelations(depth: number): LooseRelations {
    const k = this.kind;
    return {
      handed: (call) => {
        const signature = this.signatureOf(call);
        const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
        const node = declaration?.resolve();
        // A type guard or assertion (`isIssue(value: unknown): value is Issue`) tells what the value is.
        if ((node as { type?: Ast.Node } | undefined)?.type?.kind === k.TypePredicate) return 'quiet';
        const callee = this.skipOuter(call.expression);
        const owner = callee.kind === k.PropertyAccessExpression ? this.skipOuter((callee as Ast.PropertyAccessExpression).expression) : undefined;
        const member = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text
          : callee.kind === k.Identifier ? (callee as Ast.Identifier).text : undefined;
        const ownerName = owner?.kind === k.Identifier ? (owner as Ast.Identifier).text : undefined;
        const qualified = ownerName ? `${ownerName}.${member}` : member;
        const library = !!declaration && /[\\/]lib\.[\w.]+\.d\.ts$/.test(declaration.path);
        if (library && qualified !== undefined && (QUIET_ANY_CALLEES.has(qualified) || ownerName === 'console')) return 'quiet';
        // React's and Preact's hooks keep their dependencies to compare them.
        if (call.kind === k.CallExpression && (this.libraryHook(call as Ast.CallExpression) || (member !== undefined && !owner && HOOKS_THAT_DO_NOT_THROW.has(member)))) return 'quiet';
        return this.packageCode(call) ? `"${this.shortText(callee)}"` : undefined;
      },
      element: (opening, name, role) => {
        const tag = opening.tagName;
        // An element of the page (`<p title={x}>`): what it is given is turned into a string, no field read.
        if (tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text)) return 'quiet';
        const component = this.tagComponent(opening);
        if (component.packaged) return { outside: `<${this.shortText(tag)}>` };
        const fn = component.fn;
        if (!fn?.body || name === undefined || role === 'box' || isExternalPath(fn.getSourceFile().fileName)) return undefined;
        const props = fn.parameters[0];
        if (!props) return 'quiet';
        const own = this.facts.propertyType(this.withoutNullish(this.typeAt(props)), name);
        if (!own) return 'quiet';
        const list = role === 'list';
        const item = list ? this.listItem(this.withoutNullish(own)) : undefined;
        if (this.looselyTyped(own) || (item && this.looselyTyped(item))) {
          const effects = this.looseEffectsOf(fn, 0, [name], list && !this.looselyTyped(own), depth + 1);
          return effects ? { effects } : undefined;
        }
        // Typed any there (read untyped), or by a type parameter: not followed. Typed otherwise, it takes the data only
        // through a cast, said where the cast is.
        const { TypeFlags } = this.host.backend.sync;
        return this.withoutNullish(own).flags & (TypeFlags.Any | TypeFlags.TypeParameter) ? undefined : 'quiet';
      },
    };
  }

  /**
   * Schema data handed to a function or component of the project at a place typed loosely (see loose-flows.ts): what its
   * body reads of the data there is selected, and where the body hands it on decides what is said at the hand-off, as for
   * the same data handed there in typed code: whole to the language's readers of every field, TACTIQL1351; to a package's
   * function or element, which may read any field, TACTIQL1352; a use the walk does not follow, TACTIQL1007. True when it
   * selected or said something; false leaves the data to what follows (TACTIQL1096 where nothing reads it).
   */
  private followLoose(input: Input, context: SinkContext): boolean {
    const fn = context.fn;
    if (!fn?.body || isExternalPath(fn.getSourceFile().fileName) || input.spread || input.nested?.length || this.narrows(fn)) return false;
    const call = this.isCallLike(context.node);
    const index = call ? input.index : 0;
    const parameter = fn.parameters[index];
    if (!parameter || parameter.dotDotDotToken) return false;
    let own: Sync.Type | undefined = this.typeAt(parameter);
    const prefix = input.name !== undefined ? [input.name] : [];
    if (input.name !== undefined) own = this.facts.propertyType(this.withoutNullish(own), input.name);
    if (!own) return false;
    // (Data typed loosely where it is handed, `todo as unknown`: the place takes it whole.)
    const typed = this.carriedAt(input.expression);
    const typenames = typed.length ? typed : this.looseData(input.expression);
    if (!typenames.length) return false;
    const whole = this.withoutNullish(own);
    const places = typed.length ? this.loosePlaces(this.typeAt(input.expression), own, prefix, 0)
      : this.looselyTyped(whole) || (this.facts.isList(whole) && !!this.listItem(whole) && this.looselyTyped(this.listItem(whole)!))
        ? [{ path: prefix, items: this.facts.isList(this.withoutNullish(this.typeAt(input.expression))) && !this.looselyTyped(whole) }] : [];
    if (places !== 'deep' && !places.length) return false;
    const data = this.shortText(input.expression);
    const callee = call ? `"${this.shortText((context.node as Ast.CallExpression).expression)}"` : `<${this.shortText((context.node as Ast.JsxOpeningLikeElement).tagName)}>`;
    const tag = call ? undefined : this.shortText((context.node as Ast.JsxOpeningLikeElement).tagName);
    const place = input.name !== undefined ? (call ? `"${input.name}" of its argument` : `<${tag} ${input.name}>`)
      : parameter.name.kind === this.kind.Identifier ? `its parameter "${this.shortText(parameter.name)}"` : `its argument ${index + 1}`;
    const typeText = this.checker.typeToString(own);
    const where = (at: Ast.Node) => at.getSourceFile().fileName === this.file ? `line ${this.lineOf(at)}` : this.host.position(at);
    const handed = this.withoutNullish(this.typeAt(input.expression));
    const list = this.facts.isList(handed) && !this.checker.isTupleType(handed);
    const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
    if (places === 'deep') {
      this.report('error', codes.slotNotTraceable, input.expression,
        `"${data}" holds ${typenames.join(' | ')} data handed to ${callee} as ${place}, typed ${typeText}, below a list's items where the compiler does ` +
          `not follow what ${callee} does with it, so what is read of it there is not fetched. Type that place with the data's type (${typenames.join(' | ')}), ` +
          'or hand it the fields it needs as plain objects.',
        { recipe: 'type-with-fields' });
      return true;
    }
    const targets = this.resolve(input.expression).targets;
    if (!targets.length) return false;
    let said = false;
    for (const { path, items } of places) {
      const effects = this.looseEffectsOf(fn, index, path, items, 0);
      if (!effects) continue;
      // (The data itself at the place, or held below it, `[todo, 1]` at `readonly [unknown, number]`: no fix written for that.)
      const itself = path.length === prefix.length;
      const shown = this.fieldsToShow(typenames);
      const inner = this.skipOuter(input.expression);
      const base = this.shortText(inner);
      const fix = !itself ? undefined : list ? `${base}.map((${item}) => ({ ${shown.map((field) => `${field}: ${item}.${field}`).join(', ')} }))`
        : `{ ${shown.map((field) => `${field}: ${this.isPlainOperand(inner) ? base : `(${base})`}.${field}`).join(', ')} }`;
      said = this.sayLoose(effects, { expression: input.expression, typenames, targets,
        lead: `"${data}" ${itself ? 'is' : 'holds'} ${typenames.join(' | ')} data handed to ${callee} as ${place}, typed ${typeText}`,
        name: callee, typeText, list: list && itself, fn, ...(fix ? { fix } : {}), ...(call && context.node.kind === this.kind.CallExpression ? { call: context.node as Ast.CallExpression, input } : {}) }) || said;
    }
    return said;
  }

  /**
   * A function written as an argument of a call of code out of sight (`todos.map((row: unknown) => track(row))`) whose
   * parameter the code types loosely: what the call hands it is followed into its body (`followHanded`, `followLoose`).
   */
  private looseLiterals(node: Ast.CallExpression | Ast.NewExpression, inputs: readonly Input[], receiver: Ast.Node | undefined): void {
    const literals = (node.arguments ?? []).flatMap((argument, index) => {
      const literal = this.skipOuter(argument);
      return this.isFunctionLiteral(literal) && (literal as FnNode).parameters.some((parameter) => !!parameter.type) ? [{ literal: literal as FnNode, index, argument }] : [];
    });
    if (!literals.length || !this.isExternalCallLike(node)) return;
    const others = inputs.filter((other) => !other.spread && !this.isFunctionLiteral(this.skipOuter(other.expression))).map((other) => other.expression);
    for (const { literal, index, argument } of literals) {
      const loose = (at: number) => !!literal.parameters[at]?.type && this.looselyTyped(this.typeAt(literal.parameters[at]!));
      if (!literal.parameters.some((_, at) => loose(at))) continue;
      const input: Input = { index, name: undefined, expression: argument, spread: false };
      this.followHanded(node, input, literal, undefined, this.rowTargets(this.union([receiver, ...others])), argument, loose);
    }
  }

  /**
   * What `followLoose` and `followHanded` say of the effects of a walk of data typed loosely (see loose-flows.ts), at the
   * data handed: its reads selected, its uses out of sight said as the same data handed there in typed code would be.
   * `call` and `input`: the call of the project function that takes it, whose arguments bind its keys and escapes. True
   * when it selected or said something.
   */
  private sayLoose(effects: Effects, at: { expression: Ast.Node; typenames: readonly string[]; targets: readonly Target[]; lead: string; name: string;
    typeText: string; list: boolean; fn: FnNode; fix?: string; call?: Ast.CallExpression; input?: Input }): boolean {
    const { expression, typenames, targets, lead, name, typeText, list, fn, call, input } = at;
    const where = (node: Ast.Node) => node.getSourceFile().fileName === this.file ? `line ${this.lineOf(node)}` : this.host.position(node);
    const typed = `${typenames.join(' | ')}${list ? '[]' : ''}`;
    const instead = at.fix ? `hand it the fields it needs as a plain object: ${at.fix}` : 'hand it plain objects of the fields it needs';
    let said = false;
    let selected = false;
    // What the body reads of the data (narrowed by `in`, cast): selected, as a read of a parameter typed so would be.
    for (const read of effects.reads) {
      const names: string[] = [];
      for (const step of read.path) {
        if ('names' in step && step.names.length === 1) names.push(step.names[0]!);
        else if ('parameter' in step && call) {
          const bound = this.boundKey(step, call, fn);
          if (bound?.length !== 1) break;
          names.push(bound[0]!);
        } else break;
      }
      if (names.length !== read.path.length) {
        this.report('error', codes.computedKey, expression,
          `Cannot tell which field is read: ${lead}, and ${name} reads it by a key the compiler cannot tell ("${this.shortText(read.at)}", ${where(read.at)}). ` +
            `Read it by a literal field name, or ${instead}.`,
          { recipe: 'type-key' });
        said = true;
        continue;
      }
      // (Paths below the data, through a list's index: the item's fields.)
      const fields = names.filter((each, at) => !(list && at === 0 && /^\d+$/.test(each)));
      let types: readonly string[] = typenames;
      let ok = fields.length > 0;
      for (const [at, field] of fields.entries()) {
        const found = types.map((type) => this.schema.field(type, field));
        if (found.some((each) => !each || each.args.length > 0)) {
          ok = false;
          break;
        }
        const composite = this.schema.compositeFieldType(found[0]!);
        if (!composite) break;
        if (at === fields.length - 1) {
          this.report('error', codes.slotNotTraceable, expression,
            `${lead}, and ${name} reads "${fields.join('.')}" of it ("${this.shortText(read.at)}", ${where(read.at)}), an object whose own reads the compiler ` +
              `does not follow there, so they are not fetched. Type that place with the data's type (${typed}), or ${instead}.`,
            { recipe: 'type-with-fields' });
          said = true;
          ok = false;
          break;
        }
        types = this.schema.possibleTypes(composite);
      }
      if (!ok) continue;
      this.selectPath(targets, typenames, fields, expression, name, call ?? expression);
      selected = true;
    }
    const whole = effects.unresolved.find((each) => each.kind === 'whole');
    if (whole) {
      this.report('error', codes.wholeRead, expression,
        `${lead}, and ${name} hands it whole to ${whole.reader} ("${this.shortText(whole.at)}", ${where(whole.at)}), ` +
          `which ${whole.lists ? 'lists' : 'reads'} every field the object has. The query selects the fields code reads by name, and "every field" is no ` +
          `selection, so it would get only what other code happens to read. Name the fields in ${name}, or ${instead}.`,
        { recipe: whole.lists ? 'read-fields-by-name' : 'name-the-fields' });
      said = true;
    }
    // (Also a function of the project with no body to look into, given it at a place typed to take anything: `loose`.)
    const outside = effects.unresolved.find((each) => each.kind === 'outside' || each.kind === 'loose');
    if (outside) {
      const reader = outside.kind === 'loose' ? `"${outside.reader}" as ${outside.place}, typed ${outside.typed}` : outside.reader;
      this.report('error', codes.libraryAny, expression,
        `${lead}, and ${name} hands it to ${reader} ("${this.shortText(outside.at)}", ${where(outside.at)}), which lets it read any field, and the ` +
          'compiler cannot see which it reads: only the fields the code names are fetched, so a field it reads would be missing at run time. ' +
          `Type that place with the data's type (${typed}), or ${instead}.`,
        { recipe: list ? 'map-to-fields' : 'hand-the-fields' });
      said = true;
    }
    const key = effects.unresolved.find((each) => each.kind === 'key');
    if (key) {
      this.report('error', codes.computedKey, expression,
        `Cannot tell which field is read: ${lead}, and ${name} ${key.why.replace(/^it /, '')} ("${this.shortText(key.at)}", ${where(key.at)}). ` +
          `Read it by a literal field name, or ${instead}.`,
        { recipe: 'type-key' });
      said = true;
    }
    if (call && input) {
      for (const escape of effects.unresolved.filter((each) => each.kind === 'escape')) {
        this.reportEscape(escape, input, call, fn);
        said = true;
      }
    }
    // A use the walk does not follow (a function it does not see into, a store): what is read there is not known.
    const other = whole || outside || key ? undefined
      : effects.unresolved.find((each) => each.kind === 'unfollowed' || each.kind === 'shape' || each.kind === 'beside' || (each.kind === 'escape' && !call));
    if (other) {
      this.report('error', codes.slotNotTraceable, expression,
        `${lead}, and ${name} ${other.why.replace(/^it /, '')} ("${this.shortText(other.at)}", ${where(other.at)}), where the compiler does not follow it, ` +
          `so what is read of it there is not fetched. Type that place with the data's type (${typed}), or ${instead}.`,
        { recipe: 'type-with-fields' });
      said = true;
    }
    return said || selected;
  }

  /** Whether a node is a call, with no arguments, of a parameter of `fn` that it never assigns (`make()`). */
  protected calledParameter(node: Ast.Node, fn: FnNode): boolean {
    const call = this.skipOuter(node);
    return call.kind === this.kind.CallExpression && !(call as Ast.CallExpression).arguments.length &&
      this.unwrittenParameter(fn, (call as Ast.CallExpression).expression) !== undefined;
  }

  /** The index of a parameter of `owner` that `node` names, when `owner` never assigns it: a key or a callback it is given. */
  protected unwrittenParameter(owner: FnNode, node: Ast.Node, rest = false): number | undefined {
    const name = this.skipOuter(node);
    if (name.kind !== this.kind.Identifier) return undefined;
    const declaration = this.declarationOf(name);
    const index = owner.parameters.findIndex((parameter) => same(parameter, declaration));
    const parameter = owner.parameters[index];
    if (!parameter || (!rest && parameter.dotDotDotToken) || parameter.name.kind !== this.kind.Identifier) return undefined;
    const writes: Write[] = [];
    for (const use of this.usesOf(parameter.name as Ast.Identifier)) this.classifyWrite(use, writes);
    return writes.length ? undefined : index;
  }

  /**
   * The names a key can be that a function the call passes returns (`readVia(todo, 'done', () => 'text')` for `item[other()]`):
   * what each of its returns can be by type. Undefined when the argument is no function written there or a return is no key.
   */
  private returnedKeyNames(arg: Ast.Node | undefined): string[] | undefined {
    const fn = arg && this.skipOuter(arg);
    if (!fn || !this.isFunctionLiteral(fn)) return undefined;
    const returns = this.returnsOf(fn);
    const names: string[] = [];
    for (const returned of returns) {
      const each = this.computedNames(returned);
      if (!each) return undefined;
      names.push(...each);
    }
    return names.length ? [...new Set(names)] : undefined;
  }

  /**
   * What a call of a generic function of the project returns where its summary loses the data (`groupBy(todos, key)`
   * returning a `Record` it fills, `keyBy`): when its body confirms that each value it returns is an item it was given, a
   * list or a container of them that it made and put nothing else into (see `checkBody`), the result holds the items of
   * what the call passes there, and nothing else. Undefined when any use of the data in the body is not accounted for, or a
   * value it returns is not one of those.
   */
  protected heldResult(call: Ast.CallExpression, fn: FnNode): Value | undefined {
    if (!fn.body || call.arguments.some((arg) => arg.kind === this.kind.SpreadElement)) return undefined;
    const transfers: Ast.Node[] = [];
    const targets: Target[] = [];
    for (const [index, arg] of call.arguments.entries()) {
      const flow = this.genericFlow(fn, index);
      if (!flow || !this.carriedAt(arg).length) continue;
      const effects = fn.getSourceFile().fileName === this.file ? this.genericEffects(fn, index, flow.items, 0) : this.host.genericEffectsFor(fn, index, flow.items, 0);
      if (!effects || effects.unresolved.length) return undefined;
      if (!effects.transfers.length) continue;
      transfers.push(...effects.transfers);
      for (const target of this.resolve(arg).targets) if (!targets.includes(target)) targets.push(target);
      // Other parameters it puts beside the data: what this call passes there is in the result too.
      for (const source of effects.sources) {
        const other = call.arguments[source];
        if (!other) continue;
        const value = this.resolve(other);
        if (!value.targets.length && (this.carriedAt(other).length || this.typeHolds(this.typeAt(other)))) return undefined;
        for (const target of value.targets) if (!targets.includes(target)) targets.push(target);
      }
    }
    if (!targets.length) return undefined;
    const returns = this.returnsOf(fn);
    if (!returns.length || !returns.every((returned) => transfers.some((transfer) => same(this.skipOuter(transfer), this.skipOuter(returned))) ||
        this.primitiveOnly(returned) || this.isEmptyLiteral(this.skipOuter(returned)))) return undefined;
    return { targets };
  }

  /**
   * The built-in a call runs, on evidence from the standard library's declarations: a method by its name with its
   * receiver (`items.map`), a function by its name (`String`, `Array.from`, `new Map`). Undefined for any other call.
   */
  private builtinCalled(call: Ast.CallExpression | Ast.NewExpression): Builtin | undefined {
    const target = this.calleeTarget(call.expression);
    if (!target?.symbol || !this.libraryDeclarations(target.symbol.declarations)) return undefined;
    if (!target.receiver) return { name: target.text };
    const owner = target.receiver.kind === this.kind.Identifier ? (target.receiver as Ast.Identifier).text : undefined;
    const global = owner && this.symbolAt(target.receiver);
    if (owner && global && this.libraryDeclarations(global.declarations) && /^[A-Z]/.test(owner)) return { name: `${owner}.${target.text}` };
    return { name: target.text, receiver: target.receiver };
  }

  /**
   * A helper reading a parameter by key (`cell<T, K extends keyof T>(row: T, key: K)`):
   * select its scalar fields at the call where the keys are known. Check every use before
   * replacing the normal structural sink, including when the row or key is handed on.
   */
  private selectIndexedParameter(input: Input, call: Ast.CallExpression, fn: FnNode): boolean {
    const k = this.kind;
    const parameter = fn.parameters[input.index];
    if (parameter?.name.kind !== k.Identifier || parameter.dotDotDotToken) return false;
    const uses = this.usesOf(parameter.name as Ast.Identifier);
    const accesses = uses.map((use) => {
      let receiver = use;
      while (receiver.parent && this.isWrapper(receiver.parent)) receiver = receiver.parent;
      const member = receiver.parent;
      if (member?.kind !== k.ElementAccessExpression && member?.kind !== k.PropertyAccessExpression) return undefined;
      const access = member as Ast.ElementAccessExpression | Ast.PropertyAccessExpression;
      return same(access.expression, receiver) ? access : undefined;
    });
    if (!accesses.some((access) => access?.kind === k.ElementAccessExpression)) {
      // A helper with a keyof parameter can also forward or alias the row before indexing it.
      // Its declared key identifies the data, but cannot prove what a second helper does with it.
      const { TypeFlags } = this.host.backend.sync;
      const row = this.typeAt(parameter);
      if (!accesses.includes(undefined) || !(row.flags & TypeFlags.TypeParameter) || !fn.parameters.some((other) => {
        const type = this.typeAt(other);
        const key = type.flags & TypeFlags.TypeParameter ? this.checker.getConstraintOfTypeParameter(type as Sync.TypeParameter) : type;
        return key && key.flags & TypeFlags.Index && (key as Sync.IndexType).getTarget().id === row.id;
      })) return false;
    }
    const targets = this.resolve(input.expression).targets;
    if (!targets.length) return false;
    const typenames = this.facts.direct(this.typeAt(input.expression));
    const names = new Set<string>();
    // A key that can name many fields (TACTIQL1343): said at the call, beside what is selected, which does not change.
    let wide: { key: Ast.Node; fields: readonly string[] } | undefined;
    for (const access of accesses) {
      if (!access) {
        this.report('error', codes.slotNotTraceable, input.expression,
          `"${this.text(call.expression)}" takes a field key and uses the whole object where the compiler cannot follow its indexed reads. Read the field directly in the helper, or pass an object with the fields it needs.`,
          { recipe: 'type-with-fields' });
        return true;
      }
      if (access.kind === k.PropertyAccessExpression) {
        names.add((access as Ast.PropertyAccessExpression).name.text);
        continue;
      }
      const key = (access as Ast.ElementAccessExpression).argumentExpression;
      let fields = this.computedNames(key);
      if (!fields && this.skipOuter(key).kind === k.Identifier) {
        const binding = this.declarationOf(this.skipOuter(key));
        const index = fn.parameters.findIndex((other) => same(other, binding));
        const slot = fn.parameters[index];
        if (slot?.name.kind === k.Identifier && !slot.dotDotDotToken && !slot.initializer && !call.arguments.some((arg) => arg.kind === k.SpreadElement)) {
          const writes: Write[] = [];
          for (const use of this.usesOf(slot.name as Ast.Identifier)) this.classifyWrite(use, writes);
          const arg = call.arguments[index];
          if (!writes.length && arg) fields = this.computedNames(arg);
          if (arg && fields && this.literalKey(arg) === undefined && fields.filter((field) => field !== '__typename').length > WIDE_KEY) wide ??= { key: arg, fields };
        }
      }
      // `keys.map((key) => [key, row[key]])` with `keys` a parameter: each key of the list this call passes.
      if (!fields) fields = this.eachKeyOf(key, fn, call)?.slice();
      // `prop(key)` returning `(x) => x[key]`: what the calls of the function around it pass for `key`.
      if (!fields) fields = this.keyFromAround(key, fn)?.slice();
      // `item[other()]` with `other` a parameter: what the function this call passes for it returns.
      const inner = this.skipOuter(key);
      if (!fields && inner.kind === k.CallExpression && !(inner as Ast.CallExpression).arguments.length && !call.arguments.some((arg) => arg.kind === k.SpreadElement)) {
        const index = this.unwrittenParameter(fn, (inner as Ast.CallExpression).expression);
        if (index !== undefined) fields = this.returnedKeyNames(call.arguments[index]);
      }
      if (!fields) {
        this.report('error', codes.computedKey, input.expression,
          `Cannot tell which field "${this.text(call.expression)}" reads on "${this.text(input.expression)}". Pass a literal field name or a union of field names, or pass an object with the fields it needs.`,
          { recipe: 'type-key' });
        return true;
      }
      for (const field of fields) names.add(field);
    }
    for (const name of names) {
      if (name !== '__typename' && typenames.some((type) => {
        const field = this.schema.field(type, name);
        return !field || field.args.length > 0 || this.schema.compositeFieldType(field);
      })) {
        this.report('error', codes.slotNotTraceable, input.expression,
          `"${this.text(call.expression)}" reads "${name}" by key. Pass a scalar field that takes no arguments, or read the field and the data it needs before passing it.`,
          { recipe: 'type-with-fields' });
        return true;
      }
      this.selectField(targets, typenames, name, input.expression);
    }
    if (wide) {
      const fields = wide.fields.filter((field) => field !== '__typename');
      this.report('warning', codes.wideKey, call,
        `"${this.text(call)}" can read ${fields.length} fields of ${typenames.join(' or ')} by "${this.text(wide.key)}" (${fields.join(', ')}), so each is selected wherever ` +
        `this is read. Type the key as the fields it reads (${fields.slice(0, 3).map((field) => `'${field}'`).join(' | ')}), or read each field by name.`,
        { recipe: 'narrow-key' });
    }
    return true;
  }

  /**
   * `expression` is handed to a place typed `expected` that the compiler cannot see
   * into. What that place can read must be selected: nothing when it is typed loosely
   * (`unknown`, a type parameter, `{}`), the properties of a structural type, and it
   * is an error when the type is schema data, since its reads are out of sight.
   * `unseen` undefined means the place is in sight: parts typed as schema data stay
   * traced where they are read, so they need nothing here.
   */
  protected sink(expression: Ast.Node, expected: Sync.Type, unseen: string | undefined): void {
    // The list `insert.into` names is rewritten to where the runtime finds it: not handed on.
    if (this.notReads.has(keyOf(this.skipOuter(expression)))) return;
    // `mockLive(feed, pages)` of @tactiql/runtime/testing reads nothing of the live query or live feed it sets.
    const call = expression.parent;
    if (call?.kind === this.kind.CallExpression && same((call as Ast.CallExpression).arguments[0], expression) && this.isMock(call as Ast.CallExpression, 'mockLive')) return;
    if (this.isLoose(expected)) {
      // `JSON.stringify(todos)`, `Response.json(data)`: whatever the place reads, it reads
      // all of it. Remembered, to warn when nothing selects a field of it (see `checkSerialized`).
      const { TypeFlags } = this.host.backend.sync;
      if (unseen !== undefined && this.constraintOf(expected).flags & (TypeFlags.Any | TypeFlags.Unknown)) this.serializedIn(expression, 0);
      return;
    }
    // A list of anything (`useEffect(..., [feed])`'s dependencies) reads only identities; a list of `any` in sight
    // (`const steps: readonly any[] = todo.steps`) is read untyped (TACTIQL1160).
    if (this.isLooseList(expected)) {
      if (unseen === undefined && this.anyStands(expected, this.typeAt(expression)) && this.carriedAt(expression).length && !this.anyQuietPlace(expression)) this.anyInside(expression);
      return;
    }
    if (this.carriedAt(expression).length) {
      const value = this.resolve(expression);
      if (!value.targets.length) {
        // A feed handed on in sight (`useMemo(() => ({ feed, filter }), [feed])`): what is read of its pages is
        // traced where it is read, through the value that holds it.
        if (unseen === undefined && (value.feed || this.isFeedType(this.typeAt(expression)))) return;
        // Made here, not fetched (column definitions typed `Column<Todo>[]`, a fixture): nothing to select.
        if (!value.why && this.madeHere(expression)) return;
        const inner = this.skipOuter(expression);
        const declaration = inner.kind === this.kind.Identifier ? this.declarationOf(inner) : undefined;
        if (!value.why && declaration && this.importedRegistry(declaration)) {
          const callee = this.calleeTextOf(expression);
          this.report('error', codes.callbackUnbound, expression,
            `"${this.text(expression)}" is a list of another module handed to "${callee}": what the functions in its items read where ` +
            `"${callee}" calls them with schema data is not followed from here. Call the functions of its items here, where the data is ` +
            `(${this.text(expression)}.map((item) => ...)), or write the list in this module.`, { recipe: 'call-items-here' });
          return;
        }
        this.untraceable(expression, value.why);
        return;
      }
      this.selectExpected(value.targets, expected, expression, unseen, 0);
      return;
    }
    if (!this.mayHoldSchema(expression) && !this.libraryHolds(expression)) return;
    const value = this.resolve(expression);
    this.sinkValue(value, expected, expression, unseen);
  }

  /** Schema data in a value handed whole to a place typed `any` or `unknown`, with where it reads from. */
  private serializedIn(expression: Ast.Node, depth: number): void {
    if (depth > 3 || (!this.carriedAt(expression).length && !this.mayHoldSchema(expression))) return;
    const value = this.resolve(expression);
    if (value.targets.length) this.serialized.push({ expression, targets: value.targets });
    for (const nodes of value.members?.values() ?? []) for (const node of nodes) this.serializedIn(node, depth + 1);
  }

  /**
   * Data handed whole to `JSON.stringify`, `Response.json`, `postMessage` and the like
   * reads no field: what it holds is what other code happens to read. Warned about when
   * this module selects nothing on it (no field, no fragment spread), so a debugging
   * `console.log(todo)` of data that is read elsewhere stays quiet.
   */
  private checkSerialized(): void {
    for (const { expression, targets, keyed } of this.serialized) {
      if (this.placeOptions.has(keyOf(this.skipOuter(expression)))) continue;
      const empty = targets.every((target) => !target.set.fields.size && !target.set.spreads.size && !target.set.inline.size);
      if (!empty && !keyed) continue;
      const call = this.callAround(expression);
      // A type guard or assertion (`asserts x is User`) looks at the value, it does not copy it.
      const declaration = call && !this.checker.isUnknownSignature(this.signatureOf(call)) ? this.signatureOf(call).declaration?.resolve() : undefined;
      if ((declaration as { type?: Ast.Node } | undefined)?.type?.kind === this.kind.TypePredicate) continue;
      // An error already says this data is lost there (a cast of what comes back).
      const start = (call ?? expression).getStart(this.sourceFile);
      if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start <= start && diagnostic.end >= (call ?? expression).end)) continue;
      // Or one about the value itself (a page's query root handed on, TACTIQL1062), or about a value holding it, handed whole
      // to a function that reads every field (`Response.json({ todo })`, TACTIQL1351).
      const own = expression.getStart(this.sourceFile);
      if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' &&
        ((diagnostic.start >= own && diagnostic.end <= expression.end) || (diagnostic.code === codes.wholeRead && diagnostic.start <= own && diagnostic.end >= expression.end)))) continue;
      const name = this.text(expression);
      // A field of the type to show in the fix: the first scalar without arguments that is not a key.
      const type = this.schema.schema.getType(targets[0]!.set.type);
      const fields = type && 'getFields' in type ? Object.values((type as { getFields(): Record<string, GraphQLField<unknown, unknown>> }).getFields()) : [];
      const field = fields.find((candidate) => !candidate.args.length && !this.host.identityOf(targets[0]!.set.type).includes(candidate.name) &&
        !isCompositeType(getNamedType(candidate.type)))?.name ?? 'name';
      const list = this.facts.isList(this.checker.getNonNullableType(this.typeAt(expression)));
      const operand = this.isPlainOperand(expression) ? name : `(${name})`;
      const fix = list ? `${operand}.map((item) => ({ ${field}: item.${field} }))` : `{ ${field}: ${operand}.${field} }`;
      // A definition's data has readers elsewhere, whose fields its one operation fetches too.
      const shared = targets.map((target) => this.definitionConsumers.has(target.root as FragmentIR) ? this.consumers.get(target.root as FragmentIR) : undefined).find(Boolean);
      const callee = this.calleeTextOf(expression);
      if (keyed) {
        this.report('error', codes.computedKey, expression,
          `"${name}" is passed where any key can be read, so the compiler cannot tell which fields to fetch. Pass an object with the fields it needs, such as ${fix}.`,
          { recipe: 'read-by-name' });
        continue;
      }
      const what = shared
        ? `Nothing here reads a field of "${name}", and code that serializes or copies it (${callee}) reads none the compiler can see: ` +
          `what is sent depends on what the other readers of the definition "${shared}" read (only its key fields when none reads one).`
        : `Nothing is read from "${name}", so only its key fields are fetched: code that serializes or copies it (${callee}) ` +
          'reads no field the compiler can see.';
      this.report('warning', codes.serializedData, expression, `${what} Send the fields you mean, ${fix}, or pass it where it is typed with the fields it needs.`,
        { recipe: 'send-fields' });
    }
  }

  /** The call an argument is passed to. */
  private callAround(expression: Ast.Node): Ast.CallExpression | Ast.NewExpression | undefined {
    for (let node = expression.parent; node; node = node.parent) {
      if (node.kind === this.kind.CallExpression || node.kind === this.kind.NewExpression) return node as Ast.CallExpression;
      if (this.isFunctionBoundary(node)) return undefined;
    }
    return undefined;
  }

  /** Whether `.x` can be written after an expression as it is: a name, a member, a call, an expression in parentheses. */
  private isPlainOperand(expression: Ast.Node): boolean {
    const k = this.kind;
    return [k.Identifier, k.PropertyAccessExpression, k.ElementAccessExpression, k.CallExpression, k.ParenthesizedExpression,
      k.NonNullExpression, k.ThisKeyword].includes(expression.kind);
  }

  /** The callee of the call an argument is passed to, for messages. */
  private calleeTextOf(expression: Ast.Node): string {
    const call = this.callAround(expression);
    if (call) return this.text(call.expression);
    // A prop: the component it is passed to.
    for (let node = expression.parent; node && !this.isFunctionBoundary(node); node = node.parent) {
      if (node.kind === this.kind.JsxAttributes) return `<${this.text((node.parent as Ast.JsxOpeningElement).tagName)}>`;
    }
    return 'a library';
  }

  /** `sink` for an already resolved value: schema data, an object literal or a props object. */
  private sinkValue(value: Value, expected: Sync.Type, site: Ast.Node, unseen: string | undefined, depth = 0): void {
    const { TypeFlags } = this.host.backend.sync;
    if (this.isLoose(expected)) return;
    if (value.targets.length) this.selectExpected(value.targets, expected, site, unseen, depth);
    if (!value.members && !value.param && !value.lazy && !value.computed) {
      // An object that may hold schema data the compiler cannot trace (a helper's result it
      // cannot follow): what the place reads from it cannot be selected.
      if (value.why && !value.targets.length) this.untraceable(site, value.why);
      return;
    }
    const type = this.withoutNullish(this.constraintOf(expected));
    if (type.flags & TypeFlags.Union) {
      // `{ kind: 'a'; t: { text: string } } | { kind: 'b' }`: whichever member the object is.
      const objects = { ...value, targets: EMPTY.targets };
      for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) this.sinkValue(objects, member, site, unseen, depth);
      return;
    }
    if (!(type.flags & (TypeFlags.Object | TypeFlags.Intersection))) return;
    const properties = this.checker.getPropertiesOfType(type);
    for (const property of properties) {
      const nodes = value.members?.get(property.name);
      const propertyType = this.facts.propertyType(type, property.name);
      if (!propertyType) continue;
      if (nodes) {
        for (const member of nodes) this.sink(member, propertyType, unseen);
        continue;
      }
      const lazy = value.lazy?.get(property.name);
      if (lazy) {
        const member = lazy();
        if (member.why && !member.targets.length) this.untraceable(site, member.why);
        else this.sinkValue(member, propertyType, site, unseen, depth + 1);
        continue;
      }
      if (value.param && !value.members) {
        const path: ParamPath = { ...value.param, path: [...value.param.path, property.name] };
        const slot = this.slotTarget(path);
        if (slot.length) this.selectExpected(slot, propertyType, site, unseen, depth + 1);
      }
    }
    // Members only an index signature types (`Record<string, { text: string }>`,
    // `Record<number, ...>`, `{ [key: \`item-${number}\`]: ... }`).
    // Members of an object a call returned (`lazy`) count as much as those written inline.
    const named = new Set(properties.map((property) => property.name));
    const unnamed = [...(value.members?.keys() ?? []), ...(value.lazy?.keys() ?? [])].filter((name) => !named.has(name));
    const infos = unnamed.length ? this.checker.getIndexInfosOfType(type) : [];
    for (const name of infos.length ? unnamed : []) {
      for (const info of this.indexInfosFor(infos, name)) {
        const nodes = value.members?.get(name);
        if (nodes) {
          for (const member of nodes) this.sink(member, info.valueType, unseen);
          continue;
        }
        const member = value.lazy!.get(name)!();
        if (member.why && !member.targets.length) this.untraceable(site, member.why);
        else this.sinkValue(member, info.valueType, site, unseen, depth + 1);
      }
    }
    // `{ [key]: todo }`: each property and index signature the key may name.
    for (const { key, get } of value.computed ?? []) {
      const keyType = key && this.typeAt(key);
      const places = [
        ...properties.filter((property) => this.keyMayName(keyType, property.name)).map((property) => this.facts.propertyType(type, property.name)),
        ...this.checker.getIndexInfosOfType(type).filter((info) => this.keyMayIndex(keyType, info.keyType)).map((info) => info.valueType),
      ];
      if (!places.length) continue;
      const member = get();
      if (member.why && !member.targets.length) this.untraceable(site, member.why);
      else for (const place of places) if (place) this.sinkValue(member, place, site, unseen, depth + 1);
    }
  }

  /** Whether a computed key of this type (undefined: a key out of sight) may be the property `name`. */
  private keyMayName(keyType: Sync.Type | undefined, name: string): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (!keyType || keyType.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;
    const numeric = name !== '' && String(Number(name)) === name;
    return this.checker.isTypeAssignableTo(this.checker.getStringLiteralType(name), keyType) ||
      (numeric && this.checker.isTypeAssignableTo(this.checker.getNumberLiteralType(Number(name)), keyType));
  }

  /** Whether a computed key of this type may be covered by an index signature keyed by `indexType`. */
  private keyMayIndex(keyType: Sync.Type | undefined, indexType: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (!keyType || keyType.flags & (TypeFlags.Any | TypeFlags.Unknown) || indexType.flags & TypeFlags.String) return true;
    return this.checker.isTypeAssignableTo(keyType, indexType) || this.checker.isTypeAssignableTo(indexType, keyType);
  }

  /** The index signatures a property name is typed by: string ones, number ones for numeric names, matching patterns. */
  private indexInfosFor(infos: readonly Sync.IndexInfo[], name: string): Sync.IndexInfo[] {
    const { TypeFlags } = this.host.backend.sync;
    const numeric = name !== '' && String(Number(name)) === name;
    return infos.filter((info) => {
      const key = info.keyType;
      if (key.flags & TypeFlags.String) return true;
      if (key.flags & TypeFlags.Number) return numeric;
      const literal = numeric
        ? [this.checker.getStringLiteralType(name), this.checker.getNumberLiteralType(Number(name))]
        : [this.checker.getStringLiteralType(name)];
      return literal.some((candidate) => this.checker.isTypeAssignableTo(candidate, key));
    });
  }

  /** An object type, or a union or intersection with one: what may hold schema data under a structural type. */
  protected isObjectish(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (type.flags & TypeFlags.Object) return !this.checker.getSignaturesOfType(type, this.host.backend.sync.SignatureKind.Call).length;
    if (!(type.flags & (TypeFlags.Union | TypeFlags.Intersection))) return false;
    return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.isObjectish(member));
  }

  /** Types that give no typed reads: nothing needs to be selected for them. */
  /** A list of loosely typed items (`readonly unknown[]`, a hook's dependency list): nothing in it can be read either. */
  /**
   * Whether `any` stands in a type at the place of what is put there, or below it through lists, tuples, type arguments
   * and the members of an object type (`readonly any[]`, `[any]`, `Promise<any>`, `Map<string, any>`, `{ items: any[] }`;
   * an alias is the type it names). What is read of schema data through it is read untyped (TACTIQL1160). `unknown` is not:
   * it is read only after a narrowing or a cast, the place then.
   *
   * Members are the data's places only in an object type of the project: not those of a library type (Promise's `then`,
   * an array's methods: their type arguments and elements are followed instead) or of the generated module (a scalar
   * typed `any` is what the schema says), not a method or a member typed as a function (what it is given is another
   * place, followed where it is called), and not an index signature (`{ [k: string]: any }` reads by name: TACTIQL1013).
   * Given `source`, the type of what is put there, only the members it has and holds schema data in are followed (a
   * scalar under `any` loses no field; a member the data does not have holds none of it).
   */
  protected anyStands(type: Sync.Type, source?: Sync.Type, seen = new Set<Sync.Type>(), depth = 0): boolean {
    const { TypeFlags, ObjectFlags, SymbolFlags, SignatureKind, IndexKind } = this.host.backend.sync;
    if (type.flags & TypeFlags.Any) return true;
    if (depth > 6 || seen.has(type)) return false;
    seen.add(type);
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
      return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.anyStands(member, source, seen, depth + 1));
    }
    if (!(type.flags & TypeFlags.Object)) return false;
    const flags = (type as Sync.ObjectType).objectFlags;
    if (flags & ObjectFlags.Reference) {
      const list = this.facts.isList(type);
      const item = list && source ? this.checker.getIndexTypeOfType(this.withoutNullish(source), IndexKind.Number) : undefined;
      if (this.dataArguments(type).some((argument) => this.anyStands(argument, item, seen, depth + 1))) return true;
      if (list) return false;
    }
    const declarations = type.getSymbol()?.declarations ?? [];
    if (!(flags & ObjectFlags.Mapped) && declarations.some((declaration) => isExternalPath(declaration.path) || declaration.path === this.host.generatedPath)) return false;
    const properties = this.checker.getPropertiesOfType(type).filter((property) => !(property.flags & SymbolFlags.Method));
    const types = this.facts.typesOfSymbols(properties);
    return properties.some((property, index) => {
      const at = types[index]!;
      if (this.checker.getSignaturesOfType(this.withoutNullish(at), SignatureKind.Call).length) return false;
      if (!source) return this.anyStands(at, undefined, seen, depth + 1);
      const own = this.facts.propertySymbol(this.withoutNullish(source), property.name);
      const below = own && this.facts.typesOfSymbols([own])[0];
      return !!below && this.holdsDeep(below, 0) && this.anyStands(at, below, seen, depth + 1);
    });
  }

  /**
   * The type arguments of a reference that hold what is put in it: each of a list or tuple, the first of an iterable or
   * iterator (`Iterable<T, TReturn = any, TNext = any>`: what it returns at the end and is given are no data), every
   * one of another.
   */
  private dataArguments(type: Sync.Type): readonly Sync.Type[] {
    const all = this.facts.typeArguments(type);
    if (this.facts.isList(type)) return all;
    const name = type.getSymbol()?.name ?? '';
    return /^(?:Async)?(?:Iterable|Iterator|IterableIterator|Generator)$|^(?:Array|Map|Set|String|RegExpString)Iterator$/.test(name) ? all.slice(0, 1) : all;
  }

  /**
   * A place whose type says nothing the code wrote: `satisfies` checks a type and leaves the value's own; a destructuring
   * without annotation (`const [todo] = await Promise.all(...)`) gives its initializer a type of `any`s from its pattern.
   */
  private anyQuietPlace(node: Ast.Node): boolean {
    const k = this.kind;
    let at = node;
    while (at.parent && (at.parent.kind === k.ParenthesizedExpression || at.parent.kind === k.AwaitExpression)) at = at.parent;
    const parent = at.parent;
    if (parent?.kind === k.SatisfiesExpression) return true;
    if (parent && (parent.kind === k.VariableDeclaration || parent.kind === k.BindingElement || parent.kind === k.Parameter)) {
      const declaration = parent as Ast.VariableDeclaration;
      return same(declaration.initializer, at) && !declaration.type &&
        (declaration.name.kind === k.ObjectBindingPattern || declaration.name.kind === k.ArrayBindingPattern);
    }
    return false;
  }

  /**
   * For `sinkFlows`: a place typed `any` without the word `any` on a const or a cast (`checkAnyTyped` reports those): a
   * const or cast typed by an alias of it, or a return from a function with a return type.
   */
  protected anyByName(node: Ast.Node): boolean {
    const k = this.kind;
    const parent = node.parent;
    if (!parent) return false;
    if (parent.kind === k.VariableDeclaration) {
      const type = (parent as Ast.VariableDeclaration).type;
      return !!type && type.kind !== k.AnyKeyword;
    }
    if (parent.kind === k.AsExpression || parent.kind === k.TypeAssertionExpression) {
      let outer = parent.parent;
      while (outer?.kind === k.ParenthesizedExpression) outer = outer.parent;
      // (`x as Loose as Todo` is a cast on the way to another type: TACTIQL1001.)
      if (outer && (outer.kind === k.AsExpression || outer.kind === k.TypeAssertionExpression || outer.kind === k.SatisfiesExpression)) return false;
      return (parent as Ast.AsExpression).type.kind !== k.AnyKeyword;
    }
    if (parent.kind === k.ReturnStatement || (parent.kind === k.ArrowFunction && same((parent as Ast.ArrowFunction).body, node))) {
      let fn: Ast.Node | undefined = parent;
      while (fn && fn.kind !== k.FunctionDeclaration && fn.kind !== k.FunctionExpression && fn.kind !== k.ArrowFunction &&
        fn.kind !== k.MethodDeclaration && fn.kind !== k.GetAccessor) fn = fn.parent;
      return !!(fn as Ast.SignatureDeclaration | undefined)?.type;
    }
    return false;
  }

  /**
   * Schema data put where its type has `any` in place of it or of data inside it (TACTIQL1160): a cast, an annotation, a
   * parameter, a return type. The fields read from it after that are not followed. Reported at the place, once.
   */
  protected anyInside(site: Ast.Node): void {
    this.anyPending.push(site);
  }

  /** `anyInside`'s reports, where no other error is already on the place (TACTIQL1352 for a library's `any[]`). */
  private reportAnyInside(): void {
    const pending = this.anyPending;
    this.anyPending = [];
    for (const site of pending) {
      const start = site.getStart(this.sourceFile);
      if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' &&
        ((diagnostic.start >= start && diagnostic.end <= site.end) || (diagnostic.start <= start && diagnostic.end >= site.end && diagnostic.code !== codes.typedAny)))) continue;
      this.anyInsideNow(site);
    }
  }

  private anyInsideNow(site: Ast.Node): void {
    const k = this.kind;
    let at = site;
    while (at.parent?.kind === k.ParenthesizedExpression) at = at.parent;
    const parent = at.parent;
    const own = this.checker.typeToString(this.typeAt(site));
    const place = this.checker.getContextualType(at as Ast.Expression);
    const given = place ? this.checker.typeToString(place) : 'a type with any in it';
    const lost = `"${this.shortText(site)}" is schema data (${own}) typed ${given} here, where any stands for it or for data inside it, ` +
      'so the fields read from it after that cannot be followed back to the query and are not fetched.';
    if (parent && (parent.kind === k.AsExpression || parent.kind === k.TypeAssertionExpression)) {
      const cast = parent as Ast.AsExpression;
      const removed = parent.kind === k.TypeAssertionExpression ? { start: cast.getStart(this.sourceFile), end: at.getStart(this.sourceFile) } : { start: at.end, end: cast.end };
      this.report('error', codes.typedAny, cast, `${lost} Remove the cast; to name its type, use ${own}${this.importNote(own, this.file)}.`,
        { recipe: 'remove-any', fix: { description: 'Remove the cast', edits: [{ file: this.file, ...removed, text: '' }] } });
      return;
    }
    if (parent?.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).type) {
      const declaration = parent as Ast.VariableDeclaration;
      this.report('error', codes.typedAny, declaration.type!, `${lost} Remove the annotation, or type it as ${own}${this.importNote(own, this.file)}.`,
        { recipe: 'remove-any', fix: { description: 'Remove the annotation', edits: [{ file: this.file, start: declaration.name.end, end: declaration.type!.end, text: '' }] } });
      return;
    }
    const argument = !!parent && (parent.kind === k.CallExpression || parent.kind === k.NewExpression) &&
      !!(parent as Ast.CallExpression).arguments?.some((each) => same(each, at));
    // Typed so by type arguments written at the call (`useState<readonly any[]>(todo.steps)`): those are what to change.
    const written = argument && (parent as Ast.CallExpression).typeArguments?.some((each) => this.anyStands(this.typeAt(each)));
    this.report('error', codes.typedAny, at,
      `${lost} ${written ? `Leave the type arguments out, or write ${own} in them` : argument ? `Type the parameter as ${own}` : `Type it as ${own}`}${this.importNote(own, this.file)}.`,
      { recipe: argument && !written ? 'type-parameter' : 'remove-any' });
  }

  private isLooseList(expected: Sync.Type): boolean {
    const type = this.checker.getNonNullableType(this.constraintOf(expected));
    if (!this.facts.isArray(type)) return false;
    const [item] = this.facts.typeArguments(type);
    return !!item && this.isLoose(item);
  }

  protected isLoose(expected: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.constraintOf(expected);
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.Never | TypeFlags.NonPrimitive | TypeFlags.TypeParameter)) return true;
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) return false;
    return !(type.flags & TypeFlags.Object);
  }

  /**
   * Selects on schema data what a structural type can read: each of its properties
   * that is a field of the data, recursing into object-typed properties with the
   * field's selections (through lists and nullability). A list's targets are those
   * of its items, so arrays in the expected type are looked through.
   */
  private selectExpected(targets: readonly Target[], expected: Sync.Type, site: Ast.Node, unseen: string | undefined, depth: number, listDepth = 0,
    via: readonly string[] = []): void {
    const { TypeFlags } = this.host.backend.sync;
    if (depth > 8) {
      // (Under TACTIQL1352, a package's type that reads every field: its fix, the fields handed as a plain object, is the one.)
      const start = site.getStart(this.sourceFile);
      if (this.diagnostics.some((diagnostic) => diagnostic.code === codes.libraryAny && diagnostic.start <= start && site.end <= diagnostic.end)) return;
      this.report('error', codes.structuralDepth, site,
        `The type "${this.text(site)}" is passed as nests deeper than the compiler follows (it may be recursive). ` +
        'Pass it to a function or component that takes the schema type itself (it gets a fragment), or use a type that stops nesting.');
      return;
    }
    // Not `getNonNullableType`: that turns a type parameter into `T & {}`.
    const type = this.constraintOf(expected);
    // `any` below the type of the place (`Promise<any>`, `{ labels: any }`): the data there is read untyped (TACTIQL1160).
    if (depth > 0 && unseen === undefined && type.flags & TypeFlags.Any && targets.length && !this.anyQuietPlace(site)) {
      this.anyInside(site);
      return;
    }
    if (this.isLoose(type)) return;
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
      for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) this.selectExpected(targets, member, site, unseen, depth, listDepth, via);
      return;
    }
    const memo = `${targets.map((target) => this.setId(target.set)).join(',')}:${type.id}`;
    if (this.selectedExpected.has(memo)) return;
    this.selectedExpected.add(memo);

    // Lists select on their items: TypeScript only lets lists go where arrays are expected.
    if (this.facts.isList(type)) {
      for (const element of this.listItemTypes(type)) {
        this.selectExpected(targets, element, site, unseen, depth + 1, listDepth + 1, via);
      }
      return;
    }
    const typenames = [...new Set(targets.flatMap((target) => this.schema.possibleTypes(target.set.type)))].sort();
    const direct = this.facts.direct(type);
    if (direct.length && unseen === undefined) return; // stays schema data, traced where it is read
    if (direct.length === 1 && via.length && !unseen!.endsWith('.') && !targets.some((target) => this.schema.isAbstract(target.set.type))) {
      // A member of a type of some fields (`todo: Pick<Todo, 'text' | 'author'>`) that is the whole schema object: what is
      // read of it is what that type does not say. Not for a member of a union or interface (`result: SearchResult`): a
      // Pick of one of its types is no fix there.
      const member = [this.text(site), ...via].join('.');
      this.report('error', codes.slotNotTraceable, site,
        `Cannot see what reads the ${direct[0]} data passed as "${this.text(site)}": ${unseen}. "${member}" is the whole ${direct[0]} ` +
        `there: type it with only the fields read of it, like ${via.at(-1)}: ${this.pickHint(direct[0])}, or pass the data to a component or ` +
        'function defined in this project.', { recipe: this.unseenRecipe(unseen!) });
      return;
    }
    // Data of a union or interface (`result: SearchResult`): named as such, and typed by what is read of each type it can be,
    // or narrowed where it is passed; a Pick of one of its types is not its type.
    const abstract = direct.length ? targets.map((target) => target.set.type).find((name) => this.schema.isAbstract(name)) : undefined;
    if (abstract) {
      const possible = this.schema.possibleTypes(abstract);
      const picks = possible.slice(0, 3).map((name) => this.pickHint(name)).join(' | ') + (possible.length > 3 ? ' | ...' : '');
      const recipe = this.unseenRecipe(unseen!);
      this.report('error', codes.slotNotTraceable, site,
        `Cannot see what reads the ${abstract} data passed as "${this.text(site)}": ${unseen}` +
        (unseen!.endsWith('.') ? '' : `. ${abstract} can be any of ${possible.join(', ')}: pass it to a component or function defined in this ` +
          `project, or type the parameter with the fields it reads of each, like ${picks}, or narrow it by __typename where it is passed ` +
          'and type the parameter with the fields it reads of that type.'),
        { recipe: recipe === 'type-with-fields' ? 'type-each-type' : recipe });
      return;
    }
    if (direct.length) {
      this.report('error', codes.slotNotTraceable, site,
        `Cannot see what reads the ${direct.join(' | ')} data passed as "${this.text(site)}": ${unseen}` +
        // A reason that says what to do (a higher-order component) is the whole message.
        (unseen!.endsWith('.') ? '' : '. Pass it to a component or function defined in this project, or type the parameter with only the fields it reads, ' +
          `like ${this.pickHint(direct[0])} (a callback prop: (value: ${this.pickHint(direct[0])}) => void), or pass the id.`),
        { recipe: this.unseenRecipe(unseen!) });
      return;
    }
    // A container made of the data (`new Map(todos.map(...))`, `Object.fromEntries(...)`; see `boxedTargets`) typed by
    // where it is written (`Map<string, { text: string }>`, `Record<string, { text: string }>`): what it holds is read.
    const { ObjectFlags } = this.host.backend.sync;
    if (type.flags & TypeFlags.Object && (type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) {
      const places = this.dataArguments(type);
      for (const argument of this.facts.typeArguments(type)) {
        // (`Iterable<T, any, any>`: an `any` that holds no data is no place of it.)
        if (argument.flags & TypeFlags.Any && !places.includes(argument)) continue;
        this.selectExpected(targets, argument, site, unseen, depth + 1, 0, via);
      }
    }
    const properties = this.checker.getPropertiesOfType(type);
    const indexes = this.checker.getIndexInfosOfType(type);
    // A type that can consume any field. Direct indexed reads of a project helper were handled at its call.
    if (!properties.length && indexes.some((info) => !this.holdsObjects(info.valueType, 0))) {
      // A record of rows (`Object.entries(byId)`) exposes its own keys. Only an
      // actual schema object can lose field reads here, including each item when
      // an array of schema objects is assigned to an array of unbounded records.
      let source: Sync.Type | undefined = this.typeAt(site);
      for (let level = 0; level < listDepth && source; level++) {
        source = this.checker.getIndexTypeOfType(this.withoutNullish(source), this.host.backend.sync.IndexKind.Number);
      }
      if (source && this.facts.direct(source).length) this.serialized.push({ expression: site, targets, keyed: true });
      // The items of a list read through index values typed `any` (`todo.steps as Partial<any>`): TACTIQL1160.
      else if (unseen === undefined && source && this.facts.isList(this.withoutNullish(source)) && indexes.some((info) => this.anyStands(info.valueType)) &&
        !this.anyQuietPlace(site)) this.anyInside(site);
      return;
    }
    for (const info of indexes) this.selectExpected(targets, info.valueType, site, unseen, depth + 1, 0, via);
    if (!properties.length) return;
    const types = this.facts.typesOfSymbols(properties);
    properties.forEach((property, index) => {
      const name = property.name;
      const definition = typenames.map((typename) => this.schema.field(typename, name)).find(Boolean);
      if (!definition) {
        if (name === '__typename') this.selectField(targets, typenames, name, site, undefined, property);
        return;
      }
      if (definition.args.length && !readableWithout(definition)) {
        // (Where TACTIQL1352 stands over it, a package's type that reads every field, `defaultValues: DeepPartial<T>`, the fix
        // is the fields handed as a plain object, said there; calling a field here is not one the user can make.)
        const start = site.getStart(this.sourceFile);
        if (this.diagnostics.some((diagnostic) => diagnostic.code === codes.libraryAny && diagnostic.start <= start && site.end <= diagnostic.end)) return;
        // A type of some of a schema type's fields (`Omit<User, 'id'>`) that includes it: said of the type the reader wrote.
        const projected = direct.length ? undefined : this.projectedFrom(properties);
        if (projected) {
          this.report('error', codes.structuralArguments, site, this.argumentsInTypeMessage(site, type, name, projected, {}), { recipe: 'pick-what-is-read' });
          return;
        }
        this.report('error', codes.structuralArguments, site,
          `"${this.text(site)}" is passed where "${name}" is read as a plain property, but ${name} takes arguments. ` +
          `Call ${name}({ ... }) here and pass the result instead.`, { recipe: 'call-and-pass' });
        return;
      }
      const child = this.selectField(targets, typenames, name, site, undefined, property);
      if (child.length) this.selectExpected(child, types[index]!, site, unseen, depth + 1, 0, [...via, name]);
    });
  }

  private setId(set: SelectionSet): number {
    let id = this.setIds.get(set);
    if (id === undefined) this.setIds.set(set, (id = this.setIds.size));
    return id;
  }

  /**
   * `holder.todo = todo`: reads of the property cannot be followed back to this
   * assignment (an object can be written anywhere), so it is a sink typed as the property.
   */
  private storeInProperty(store: Ast.BinaryExpression): void {
    const carried = this.carriedAt(store.right);
    if (!carried.length && !this.mayHoldSchema(store.right)) return;
    const target = this.skipOuter(store.left);
    // `list[i] = todo` into a list the code makes here: what reads the list is followed to it (see withFills),
    // or into the accumulator of a `reduce` that starts from one (`acc[todo.id] = todo`).
    if (target.kind === this.kind.ElementAccessExpression) {
      const declaration = this.declarationOf(this.skipOuter((target as Ast.ElementAccessExpression).expression));
      if (declaration?.kind === this.kind.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer &&
          declaration.getSourceFile().fileName === this.sourceFile.fileName && this.isContainer((declaration as Ast.VariableDeclaration).initializer!)) return;
      if (declaration?.kind === this.kind.Parameter && this.isReduceAccumulator(declaration as Ast.ParameterDeclaration)) return;
    }
    const expected = this.typeAt(target);
    const where = `"${this.text(target)}" is a property, and reads of a property cannot be followed back to what is assigned to it`;
    if (carried.length && this.facts.carried(expected).length) {
      this.report('error', codes.slotNotTraceable, store.right,
        `Cannot see what reads the ${carried.join(' | ')} data assigned here: ${where}. ${this.storageHint()}`, { recipe: 'keep-the-id' });
      return;
    }
    this.sink(store.right, expected, where);
  }

  /**
   * The accumulator of a `reduce` callback written inline, starting from a list, record or
   * collection made there (`todos.reduce((acc, todo) => { acc[todo.id] = todo; return acc; }, {})`):
   * nothing else holds it, so what the callback puts in is what the result holds.
   */
  protected isReduceAccumulator(parameter: Ast.ParameterDeclaration): boolean {
    const k = this.kind;
    const fn = parameter.parent;
    if (!fn || !this.isFnNode(fn) || !same(fn.parameters[0], parameter) || parameter.name.kind !== k.Identifier || parameter.dotDotDotToken) return false;
    const call = this.skipOuterUp(fn.parent);
    if (call?.kind !== k.CallExpression || !same(this.skipOuter((call as Ast.CallExpression).arguments[0]!), fn)) return false;
    const member = this.calleeMember((call as Ast.CallExpression).expression);
    const initial = (call as Ast.CallExpression).arguments[1];
    return !!member?.name?.startsWith('reduce') && !!initial && this.isContainer(initial) && this.isListValue(member.receiver);
  }

  /** How to keep schema data across renders without storing it. */
  protected storageHint(): string {
    return 'Keep the id instead (in state, a ref or a store) and look the object up in the current query data, ' +
      'e.g. todos.find((todo) => todo.id === selectedId), which the compiler can follow.';
  }

  /**
   * A default parameter value is what the function gets when a caller passes nothing,
   * so the parameter's fragment is spread on it like on any argument.
   */
  private spreadDefaults(fn: FnNode): void {
    const k = this.kind;
    const entry = this.entryOf(fn);
    if (!entry) return;
    for (const slot of entry.slots) {
      const parameter = fn.parameters[slot.index];
      if (!parameter) continue;
      let fallback: Ast.Node | undefined;
      if (!slot.path.length) fallback = parameter.initializer;
      else if (slot.path.length === 1) {
        fallback = parameter.initializer && this.objectProperties(parameter.initializer)?.get(slot.path[0]!);
        if (parameter.name.kind === k.ObjectBindingPattern) {
          const element = (parameter.name as Ast.ObjectBindingPattern).elements.find(
            (candidate) => this.nameOfProperty(candidate.propertyName ?? candidate.name) === slot.path[0],
          );
          if (element?.initializer) this.spreadDefault(element.initializer, slot, entry);
        }
      }
      if (fallback) this.spreadDefault(fallback, slot, entry);
    }
  }

  private spreadDefault(fallback: Ast.Node, slot: Slot, entry: Entry): void {
    if (!this.carriedAt(fallback).length) return;
    const value = this.resolve(fallback);
    if (!value.targets.length) this.untraceable(fallback, value.why);
    else this.addSpread(value.targets, slot, entry, fallback, undefined);
  }

  // ---------------------------------------------------------------------------
  // Driver
  // ---------------------------------------------------------------------------

  /** Turns conditions into `@include` variables once all reads of a module are known. */
  private finalize(operation: OperationIR): void {
    const variable = (cond: Condition): string | undefined => {
      if (!cond) return undefined;
      // Read on both sides of a condition (`b ? a.x : c.x`): always needed.
      const alternatives = simplifyGuards([...cond].map((part) => this.conjuncts.get(part) ?? [part]));
      if (!alternatives) return undefined;
      const parts = alternatives.map((guards) => guards.join(' && ')).sort();
      const expr = parts.length === 1 ? parts[0]! : parts.map((part) => `(${part})`).join(' || ');
      // `!!(props.showAuthor)` reads best as `$showAuthor`.
      const simple = /^(!!?)\(([\w$.]+)\)$/.exec(expr);
      const hint = this.guardNames.get(expr) ?? (simple ? `${simple[1] === '!' ? 'not_' : ''}${simple[2]!.split('.').pop()}` : 'include');
      const name = this.addVariable(operation, hint, 'Boolean!', expr);
      this.noteGuardVariable(operation, name, alternatives.flat().flatMap((part) => this.guardSites.get(part) ?? []));
      return name;
    };
    const keyed = this.keyedFields(operation.set, undefined);
    walkSelectionSets(operation.set, (set) => {
      for (const field of set.fields.values()) field.include = keyed.get(set)?.has(field.key) ? undefined : variable(field.cond);
      for (const spread of set.spreads.values()) spread.include = variable(spread.cond);
    });
  }

  /**
   * The key fields printing selects in each set whatever the code reads (see `withKeys` in
   * print.ts): a read of one behind a guard gets no variable, which would go unused.
   * `inherited` is what the enclosing set selects; undefined at an operation's root.
   */
  protected keyedFields(set: SelectionSet, inherited: readonly string[] | undefined): Map<SelectionSet, Set<string>> {
    const result = new Map<SelectionSet, Set<string>>();
    const visit = (set: SelectionSet, inherited: readonly string[] | undefined) => {
      const keys = inherited === undefined ? [] : this.host.keyFieldsOf(set.type);
      const missing = keys.filter((key) => !inherited?.includes(key));
      if (missing.length) result.set(set, new Set(missing));
      for (const field of set.fields.values()) if (field.set) visit(field.set, []);
      for (const inline of set.inline.values()) visit(inline, inherited && keys);
    };
    visit(set, inherited);
    return result;
  }

  /**
   * Collects what `run` works through and creates operations in source order, so that
   * their names do not depend on which module asks for something first.
   */
  protected prepare(): NonNullable<ModuleAnalysis['collected']> {
    if (this.collected) return this.collected;
    this.preparing = true;
    const k = this.kind;

    const accesses: Ast.Node[] = [];
    const bindings: Ast.BindingElement[] = [];
    const stores: Ast.BinaryExpression[] = [];
    const calls: CallLike[] = [];
    const tags: Ast.TaggedTemplateExpression[] = [];
    const flows: Ast.Node[] = [];
    const casts: Ast.Node[] = [];
    const typed: Ast.Node[] = [];
    const names: Ast.Node[] = [];
    const visit = (node: Ast.Node) => {
      if (this.isFlowPosition(node)) flows.push(node);
      switch (node.kind) {
        case k.ImportSpecifier:
        case k.NamespaceImport:
          names.push((node as Ast.ImportSpecifier | Ast.NamespaceImport).name);
          break;
        case k.ImportClause: {
          const name = (node as Ast.ImportClause).name;
          if (name) names.push(name);
          break;
        }
        case k.VariableDeclaration:
          names.push((node as Ast.VariableDeclaration).name);
          break;
        case k.AsExpression:
        case k.TypeAssertionExpression:
          casts.push(node);
          break;
        case k.PropertyAccessExpression:
        case k.ElementAccessExpression:
          accesses.push(node);
          typed.push((node as Ast.PropertyAccessExpression).expression);
          break;
        case k.BindingElement:
          if (node.parent.kind === k.ObjectBindingPattern && !(node as Ast.BindingElement).dotDotDotToken) {
            bindings.push(node as Ast.BindingElement);
            typed.push(node.parent);
          }
          break;
        case k.CallExpression:
        case k.NewExpression:
        case k.JsxSelfClosingElement:
        case k.JsxOpeningElement: {
          const call = node as CallLike;
          calls.push(call);
          const name = this.nameNodeOf(this.isCallLike(call) ? call.expression : call.tagName);
          if (name) names.push(name);
          break;
        }
        case k.TaggedTemplateExpression: {
          tags.push(node as Ast.TaggedTemplateExpression);
          const name = this.nameNodeOf((node as Ast.TaggedTemplateExpression).tag);
          if (name) names.push(name);
          break;
        }
        case k.BinaryExpression: {
          const binary = node as Ast.BinaryExpression;
          const target = this.skipOuter(binary.left);
          if (this.isAssignment(binary) && (target.kind === k.PropertyAccessExpression || target.kind === k.ElementAccessExpression)) {
            stores.push(binary);
            typed.push(binary.right);
          }
          break;
        }
        case k.FunctionDeclaration:
        case k.FunctionExpression:
        case k.ArrowFunction:
        case k.MethodDeclaration:
          this.functions.push(node as FnNode);
          typed.push(...(node as FnNode).parameters);
          break;
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    this.prefetchSignatures(calls);
    this.prefetchReceivers(typed, names);

    this.collected = { accesses, bindings, stores, calls, tags, flows, casts };
    // Operations exist even when nothing is read from them yet.
    for (const call of calls) {
      if (call.kind === k.CallExpression) this.operationFor(call as Ast.CallExpression);
    }
    // Once every mutation's promise was followed: what is left is said by type.
    for (const operation of this.operations) {
      const meta = this.operationMeta.get(operation);
      if (operation.operation === 'mutation' && meta?.executor) this.promiseTyped(meta.call);
    }
    return this.collected;
  }

  /** Where the analysis last asked the checker, for the watchdog's line about a slow request: the node's `pos` (before its trivia), or -1. */
  askedAt(): number {
    return this.lastAsked?.pos ?? -1;
  }

  /** Where the analysis was when the checker failed: the node it last asked about, or the start of the module. */
  failurePlace(): { start: number; end: number } {
    const node = this.lastAsked;
    return node ? { start: node.getStart(this.sourceFile), end: node.end } : { start: 0, end: 0 };
  }

  /**
   * This analysis, not run, as the module whose analysis the checker failed (see `checker-failure.ts`): it compiles to
   * nothing, and its one diagnostic says why.
   */
  markFailed(at: { start: number; end: number }, message: string): this {
    this.ran = true;
    this.diagnostics.push(this.diagnostic('error', codes.checkerFailed, at.start, at.end, message, { recipe: 'report-checker-failure' }));
    return this;
  }

  /**
   * TACTIQL1372: each read written in this module of a field the schema deprecates, by the schema type of what it reads
   * from, and each deprecated argument it sends. A field the compiler adds without a read here (a key field, one kept
   * for the cache) is not one; the snapshot shows those. Asks the checker nothing the reads have not asked.
   */
  private checkDeprecatedReads(accesses: readonly Ast.Node[], bindings: readonly Ast.BindingElement[]): void {
    const k = this.kind;
    const sentence = (reason: string) => (/[.!?]$/.test(reason.trim()) ? reason.trim() : `${reason.trim()}.`);
    // An interface's own deprecation, else those of the types that implement it.
    const typesOf = (typenames: readonly string[], deprecated: (type: string) => boolean) => [...new Set(typenames.flatMap((typename) =>
      this.schema.isAbstract(typename) && !deprecated(typename) ? this.schema.possibleTypes(typename) : [typename]))];
    const said = (reasons: Map<string, string[]>) => [...reasons].map(([reason, coordinates]) =>
      `${coordinates.join(' and ')} ${coordinates.length > 1 ? 'are' : 'is'} deprecated: ${sentence(reason)}`).join(' ');
    const check = (node: Ast.Node, typenames: readonly string[], names: readonly string[]) => {
      for (const name of names) {
        const reasons = new Map<string, string[]>();
        for (const type of typesOf(typenames, (type) => this.schema.field(type, name)?.deprecationReason != null)) {
          const reason = this.schema.field(type, name)?.deprecationReason;
          if (reason != null) reasons.set(reason, [...(reasons.get(reason) ?? []), `${type}.${name}`]);
        }
        if (reasons.size) {
          const first = [...reasons.values()][0]![0]!;
          this.report('warning', codes.deprecatedRead, node, `${said(reasons)} Every read of it: tactiql why ${first}.`, { recipe: 'read-replacement' });
        }
        const call = this.callOf(node);
        const literal = call?.arguments[0] && this.skipOuter(call.arguments[0]);
        if (literal?.kind !== k.ObjectLiteralExpression) continue;
        for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
          const argument = property.kind === k.SpreadAssignment ? undefined : this.nameOfProperty((property as Ast.PropertyAssignment).name);
          if (argument === undefined) continue;
          const sent = new Map<string, string[]>();
          for (const type of typesOf(typenames, () => false)) {
            const reason = this.schema.field(type, name)?.args.find((each) => each.name === argument)?.deprecationReason;
            if (reason != null) sent.set(reason, [...(sent.get(reason) ?? []), `${type}.${name}`]);
          }
          if (!sent.size) continue;
          const fields = [...new Set([...sent.values()].flat())];
          const reason = [...sent.keys()].map(sentence).join(' ');
          this.report('warning', codes.deprecatedRead, property, `The argument "${argument}" of ${fields.join(' and ')} is deprecated: ${reason}`, { recipe: 'send-replacement' });
        }
      }
    };
    for (const access of accesses) {
      if (this.notReads.has(keyOf(access))) continue;
      check(access, this.facts.direct(this.typeAt((access as Ast.PropertyAccessExpression).expression)), this.accessNames(access));
    }
    for (const binding of bindings) {
      const name = this.nameOfProperty(binding.propertyName ?? binding.name);
      if (name !== undefined) check(binding, this.facts.direct(this.typeAt(binding.parent)), [name]);
    }
  }

  run(): this {
    if (this.ran) return this;
    this.ran = true;
    const collected = this.prepare();
    const { accesses, bindings, stores, calls, tags, casts } = collected;
    const flows = collected.flows.filter((node) => node.kind !== this.kind.ObjectLiteralExpression &&
      node.kind !== this.kind.ArrayLiteralExpression && !this.isFunctionLiteral(node) && !this.primitiveOnly(node));
    this.prefetchLocations(collected, flows);
    this.checkGeneratedImports();
    this.checkExecutorUses(accesses, bindings);
    this.checkApiMethods(accesses, bindings);

    const { TypeFlags } = this.host.backend.sync;
    const objectLike = TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection | TypeFlags.TypeParameter;
    const followed = accesses.filter((access) => {
      const type = this.typeAt((access as Ast.PropertyAccessExpression).expression);
      // Schema data may also be read through a structural type, a copy or an object
      // literal: reads of names that are fields somewhere are followed too.
      return this.facts.direct(type).length > 0 ||
        (type.flags & objectLike && this.accessNames(access).some((name) => this.schema.isFieldName(name)));
    });
    this.prefetchSymbols(followed.map((access) => this.rootOf(access)));
    for (const access of followed) if (!this.notReads.has(keyOf(access))) this.resolve(access);
    // The key fields of data handed to `remove` and `insert` are read by the runtime.
    for (const node of this.keyReads) {
      const types = this.facts.carried(this.typeAt(node));
      const targets = this.resolve(node).targets;
      if (!targets.length) continue;
      for (const key of new Set(types.flatMap((type) => this.host.identityOf(type)))) this.selectField(targets, types, key, node);
    }
    for (const binding of bindings) {
      const type = this.typeAt(binding.parent);
      if (this.facts.direct(type).length) this.resolveBindingElement(binding);
      else if (type.flags & objectLike && this.schema.isFieldName(this.nameOfProperty(binding.propertyName ?? binding.name) ?? '')) {
        this.resolveBindingElement(binding);
      }
    }
    this.checkDeprecatedReads(followed, bindings);
    // Callbacks are found by what a callee and the values handed to it are declared as
    // (see `callbackSlot`, `passCallbacks`, `bindCallbacks`): look those names up together.
    this.prefetchSymbols(calls.flatMap((call) => {
      const callee = this.isCallLike(call) ? call.expression : call.tagName;
      const expressions = [callee, ...this.callInputs(call).inputs.filter((input) => !input.spread).map((input) => input.expression)];
      return expressions.flatMap((expression) => {
        const name = this.nameNodeOf(expression);
        return name ? [name, this.rootOf(expression)] : [];
      });
    }));
    for (const call of calls) this.spreadsFor(call);
    for (const tagged of tags) this.spreadsForTag(tagged);
    for (const store of stores) this.storeInProperty(store);
    this.sinkFlows(flows);
    this.checkErasures(casts);
    this.checkAnyTyped(casts);
    this.reportAnyInside();
    this.checkAnyCalls(calls);
    this.checkUntypedCalls(calls, tags);
    this.checkUntypedTags(calls);
    this.checkUndeclaredProps(calls);
    this.checkIndirectCalls(calls);
    this.checkWholeReads(calls);
    for (const fn of this.functions) this.spreadDefaults(fn);
    // Callers may ask for these after this module is done; their reads belong here.
    for (const fn of this.functions) if (fn.body) this.summaryOf(fn);
    this.ensureConsumers(calls);
    this.ensureContextReaders(calls);
    this.ensureSignalReaders();
    for (const fn of this.functions) this.spreadConsumers(fn);
    this.spreadContextReaders(calls);
    this.checkContextUses();
    for (const operation of this.operations) if (operation.operation === 'subscription') this.spreadReducer(operation);
    for (const operation of this.operations) this.checkPages(operation);
    for (const operation of this.operations) if (this.operationMeta.get(operation)?.keyed) this.keyedPath(operation);
    this.checkDefinitionUses(calls);
    this.checkSignalSites();
    this.checkPackageFills(calls);
    this.checkAddedMembers();
    this.checkLater(calls);

    // Every fragment a caller may spread has to exist, even when nothing is read.
    for (const fn of this.functions) {
      const entry = this.entryOf(fn);
      if (!entry) continue;
      for (const slot of entry.slots) {
        const existing = this.fragments.get(slot.fragment);
        const fragment = this.fragmentFor(fn, slot);
        if (existing && existing.start !== fn.getStart(this.sourceFile)) {
          this.report('error', codes.duplicateName, fn,
            `Two functions in this module produce the fragment "${fragment.name}". Rename one of them.`);
        }
      }
    }

    this.checkSerialized();
    for (const operation of this.operations) this.finalize(operation);
    for (const fragment of this.fragments.values()) this.finalizeFragment(fragment);
    for (const operation of this.operations) this.checkReadsSomething(operation);
    // A list `insert.into` names by a read: the response key replaces the read (see `listOptions`).
    for (const { access, emit } of this.keyedReads) {
      const id = keyOf(access);
      const alias = this.aliasEdits.get(id);
      for (const part of [id, `${id}:call`, `${id}:close`]) this.aliasEdits.delete(part);
      const key = alias && /^[A-Za-z_]\w*$/.test(alias.text) ? alias.text : undefined;
      // The variables its arguments are, where only queries read it: the runtime inserts into
      // the list whose query has the values the call passes. A fragment's are its arguments,
      // which each query names its own way: then the paths into the arguments where they are,
      // and the runtime reads the values the field has in the query's document.
      const read = this.checkedReads.get(id);
      const same = read && read.key === key && read.paths.length > 0;
      const operations = same && [...read.roots.values()].every((places) => places.size === 0);
      emit(key, operations ? read.paths : undefined, same && !operations ? read.paths.filter((_, index) => index % 2 === 0) : undefined);
    }
    this.edits.push(...this.aliasEdits.values());
    this.groupUntraced();
    this.groupKept();
    return this;
  }

  /**
   * TACTIQL1175: a component's `startQuery()` that nothing is read from, nor handed to
   * anything the compiler follows (a component, a hook's callers, a context's readers
   * spread into it), would ask for `{ __typename }`. Not when a read in its function is
   * already an error: that is what lost the reads.
   */
  private checkReadsSomething(operation: OperationIR): void {
    const meta = this.operationMeta.get(operation);
    if (operation.operation !== 'query' || !meta || meta.pages || meta.executor) return;
    const set = operation.set;
    if (set.spreads.size || set.inline.size || [...set.fields.keys()].some((key) => key !== '__typename')) return;
    const boundary = meta.boundary;
    const start = boundary ? boundary.getStart(this.sourceFile) : 0;
    const end = boundary ? boundary.end : this.sourceFile.end;
    if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start >= start && diagnostic.end <= end)) return;
    this.report('warning', codes.nothingRead, meta.call,
      `Nothing is read from this query: no field of what ${START_QUERY}() returns is read, and it is handed to nothing the compiler ` +
      `follows, so ${operation.name} would ask the server for nothing on every render. Read the fields the component shows ` +
      `(${START_QUERY}().viewer.name), hand the data to a component or hook that reads them, or remove the call.`, { recipe: 'read-fields' });
  }

  /**
   * Every rewrite of the module, composed inside-out: an edit that contains others
   * carries their rewritten text, so queries, executor calls and field reads nest in
   * any order. An operation's final variables (`variablesOf`) are known once it is
   * linked, since linking adds those that fragment arguments need.
   */
  rewrites(
    variablesOf: (operation: OperationIR) => readonly VariableDef[] = (operation) => operation.variables,
    verify = false,
    keys: KeyRewrites = NO_KEYS,
  ): Edit[] {
    const checked = verify ? this.checked() : [];
    this.namesWritten.clear();
    const replaced = new Set(checked.flatMap((read) => {
      const id = keyOf(read.access);
      return [this.aliasEdits.get(id), this.aliasEdits.get(`${id}:call`), this.aliasEdits.get(`${id}:close`)];
    }));
    // A read through the keys a site passes: the key it reads is looked up (see `keyRewrites`).
    const looked: Edit[] = [];
    for (const read of this.checkedReads.values()) {
      const binding = keys.lookups.get(keyOf(read.access));
      const alias = this.aliasEdits.get(keyOf(read.access));
      if (binding === undefined || !alias || replaced.has(alias)) continue;
      replaced.add(alias);
      looked.push(this.lookupEdit(read, alias, binding));
    }
    const edits: Edit[] = [...this.edits.filter((edit) => !replaced.has(edit)), ...looked, ...keys.edits];
    this.lookups = keys.lookups;
    for (const operation of this.operations) {
      if (operation.operation === 'query') edits.push(...this.queryEdit(operation, variablesOf(operation)));
    }
    // Executor calls and checked reads take the text of what they contain: inner ones
    // first, so that an outer one's text includes theirs, checks included.
    this.holdsReceiver = false;
    const composite = [
      ...this.operations
        .filter((operation) => operation.operation !== 'query')
        .map((operation) => ({ size: operation.end - operation.start, apply: () => this.executorEdits(operation, edits, variablesOf(operation)) })),
      ...checked.map((read) => ({ size: read.call.end - read.call.getStart(this.sourceFile), apply: () => [this.verifyEdit(read, edits)] })),
    ].sort((a, b) => a.size - b.size);
    for (const { apply } of composite) edits.push(...apply());
    const held = verify ? this.heldEdits() : [];
    this.checksHeld = held.length > 0;
    return outermost([...edits, ...held]);
  }

  /**
   * In a development build, a check of each state the compiler follows (see `heldState`) that
   * holds data of a query its component starts: after the state and the query's data are both
   * declared, `$tactiqlHeld(selected, [todos], "selected", "Selected")` hands the runtime the state
   * and the names the component declares from the query, so it can say (once per component and
   * state) when the state holds an object of an earlier result than the one shown now.
   */
  private heldEdits(): Edit[] {
    const k = this.kind;
    const edits: Edit[] = [];
    for (const [key, element] of this.heldElements) {
      const value = this.heldStates.get(key);
      const name = element.name;
      const statement = element.parent.parent.parent?.parent;
      const body = statement?.parent;
      const fn = body?.parent;
      if (!value || name?.kind !== k.Identifier || statement?.kind !== k.VariableStatement || body?.kind !== k.Block || !fn || !this.isFnNode(fn) ||
          !same((fn as FnNode).body, body)) continue;
      const statements = (body as Ast.Block).statements;
      let last = statements.indexOf(statement as Ast.Statement);
      const current: string[] = [];
      for (const target of value.targets) {
        const operation = this.operations.find((each) => each === target.root);
        const call = operation && this.operationMeta.get(operation)?.call;
        if (!call) continue;
        // The statement of the component that declares what the query's data is called (`const todos = startQuery()...`).
        let around: Ast.Node = call;
        while (around.parent && !same(around.parent, body)) around = around.parent;
        if (around.kind !== k.VariableStatement || same(around, statement)) continue;
        for (const declaration of (around as Ast.VariableStatement).declarationList.declarations) {
          if (declaration.name.kind === k.Identifier && !current.includes((declaration.name as Ast.Identifier).text)) current.push((declaration.name as Ast.Identifier).text);
        }
        last = Math.max(last, statements.indexOf(around as Ast.Statement));
      }
      if (!current.length) continue;
      const component = this.functionName(fn as FnNode) ?? 'the component';
      const state = (name as Ast.Identifier).text;
      const at = statements[last]!.end;
      edits.push({ start: at, end: at, text: `${this.binding(HELD_BINDING)}(${state}, [${current.join(', ')}], ${JSON.stringify(state)}, ${JSON.stringify(component)});` });
    }
    return edits;
  }

  /** The bindings reads look their keys up in, for the `rewrites()` under way (see `keyRewrites`). */
  private lookups: ReadonlyMap<string, string> = new Map();

  /** A read of a key the site may rename: `user[$tactiqlKeys?.avatar_8958ccf1 ?? "avatar_8958ccf1"]`. */
  private lookupEdit(read: CheckedRead, alias: Edit, binding: string): Edit {
    const k = this.kind;
    const { access, key } = read;
    const lookup = `[${lookupText(binding, key)}]`;
    if (access.kind === k.PropertyAccessExpression) {
      const receiver = (access as Ast.PropertyAccessExpression).expression;
      const optional = !!(access as Ast.PropertyAccessExpression).questionDotToken;
      return { start: receiver.end, end: alias.end, text: `${optional ? '?.' : ''}${lookup}` };
    }
    // `user["avatar"](...)`: the bracket is the alias edit's (a key with effects keeps them: `[(n++, ` ... `, "key")]`).
    if (alias.text.startsWith('[(')) return alias;
    return { start: alias.start, end: alias.end, text: lookup };
  }

  /**
   * How a function owning a fragment takes the hidden prop a site passes its response keys
   * in (see `KeyPlan` in link.ts): a destructured props parameter gets one more binding
   * (`{ user, size, $tactiql: $tactiqlKeys }`, also before a rest element, which then leaves it
   * out), a props parameter used only for its properties is read as `props.$tactiql`. Anything
   * else would lose the prop or hand it on to what does not expect it: why, then.
   */
  keyParameter(fragment: FragmentIR): { read: string; edits: Edit[] } | { reason: string; cause: KeyRefusalCause } {
    const known = this.keyParameters.get(fragment);
    if (known) return known;
    const result = this.keyParameterUncached(fragment);
    this.keyParameters.set(fragment, result);
    return result;
  }

  private keyParameters = new Map<FragmentIR, { read: string; edits: Edit[] } | { reason: string; cause: KeyRefusalCause }>();

  /**
   * Why the reads of a fragment's fields under `keys` (those whose arguments come from the
   * fragment's own) cannot look their keys up in what a site passes: a read outside the
   * function owning the fragment has no binding to look in, one that also reads another
   * root's data would look that up too, and `insert.into` and a feed's source take the key
   * the compiler writes, not the one a site passes.
   */
  keyReadsProblem(fragment: FragmentIR, keys: ReadonlySet<string>): KeyRefusal | undefined {
    const fn = this.fragmentFns.get(fragment);
    if (!fn || !keys.size) return undefined;
    const name = this.functionName(fn) ?? fragment.name;
    const into = new Set(this.keyedReads.map((read) => keyOf(read.access)));
    for (const read of this.checkedReads.values()) {
      if (!read.roots.has(fragment.name) || !keys.has(read.key)) continue;
      const text = `"${this.text(read.call)}"`;
      const start = read.access.getStart(this.sourceFile);
      if (start < fn.getStart(this.sourceFile) || read.access.end > fn.end) {
        return { cause: 'helper', why: `${text} is read outside ${name}, where the keys a site passes ${name} do not reach` };
      }
      for (let node = read.access.parent; node && node !== fn; node = node.parent) {
        if (node.kind !== this.kind.CallExpression) continue;
        const operation = this.operationsByCall.get(keyOf(node));
        if (operation && this.operationMeta.get(operation)?.pages) {
          return { cause: 'feed', why: `${text} in ${name} is the page of a feed of ${name}'s data, whose first page is read by the key the compiler writes` };
        }
      }
      if (into.has(keyOf(read.access))) return { cause: 'insert', why: `${name} names ${text} in insert.into, which finds its list by the key the compiler writes` };
      if (read.roots.size > 1) return { cause: 'shared', why: `${text} in ${name} reads data that is not only ${name}'s, which keys of its site would rename too` };
    }
    return undefined;
  }

  /** The function owning a fragment of this module (one per parameter slot holding data). */
  fragmentFunction(fragment: FragmentIR): FnNode | undefined {
    return this.fragmentFns.get(fragment);
  }

  private keyParameterUncached(fragment: FragmentIR): { read: string; edits: Edit[] } | { reason: string; cause: KeyRefusalCause } {
    const k = this.kind;
    const fn = this.fragmentFns.get(fragment);
    const name = fn ? this.functionName(fn) ?? 'the component' : fragment.name;
    const slot = fn && this.entryOf(fn)?.slots.find((candidate) => candidate.fragment === fragment.name);
    // The data itself as the parameter (`function Row({ text }: Todo)`) has no props object to hold the keys.
    if (!fn || !slot || slot.index !== 0 || !slot.path.length || !fn.body) return { reason: `${name} does not take the data as a prop of its props object`, cause: 'whole' };
    const parameter = fn.parameters[0]!;
    if (parameter.dotDotDotToken) return { reason: `${name} takes its props as a rest parameter, which has no place for the keys`, cause: 'whole' };
    const pattern = parameter.name;
    if (pattern.kind === k.ObjectBindingPattern) {
      const binding = this.binding(KEYS_BINDING);
      const elements = (pattern as Ast.ObjectBindingPattern).elements;
      const rest = elements.find((element) => !!element.dotDotDotToken);
      const last = elements.at(-1);
      const text = `${KEYS_PROP}: ${binding}`;
      const edit = rest
        ? { start: rest.getStart(this.sourceFile), end: rest.getStart(this.sourceFile), text: `${text}, ` }
        : last
          ? { start: last.end, end: last.end, text: `, ${text}` }
          : { start: pattern.getStart(this.sourceFile) + 1, end: pattern.getStart(this.sourceFile) + 1, text: ` ${text} ` };
      return { read: binding, edits: [edit] };
    }
    if (pattern.kind !== k.Identifier) return { reason: `${name} takes its props apart as a list`, cause: 'whole' };
    const symbol = this.symbolAt(pattern);
    if (!symbol) return { reason: `the compiler cannot follow the props of ${name}`, cause: 'whole' };
    for (const handle of this.referencesTo(symbol)) {
      const reference = handle.resolve();
      if (!reference || same(reference, pattern)) continue;
      const parent = reference.parent;
      const read = parent && (parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression) &&
        same((parent as Ast.PropertyAccessExpression).expression, reference) && !(this.isAssignment(parent.parent!) && same(parent.parent.left, parent));
      if (read) continue;
      // `const { todo, count } = props` reads the props it names; with a rest element the rest would hold the keys.
      const taken = parent?.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, reference) && (parent as Ast.VariableDeclaration).name.kind === k.ObjectBindingPattern
        ? ((parent as Ast.VariableDeclaration).name as Ast.ObjectBindingPattern).elements
        : undefined;
      if (taken && !taken.some((element) => !!element.dotDotDotToken)) continue;
      if (taken) {
        return { reason: `${name} takes the rest of its props in its body ("${this.text(parent!)}"), which would take the keys along: destructure the props in the parameter list instead`, cause: 'whole' };
      }
      return { reason: `${name} hands its props object on as a whole ("${this.text(parent ?? reference)}"), which would take the keys along: destructure the props it uses instead`, cause: 'whole' };
    }
    return { read: `${(pattern as Ast.Identifier).text}.${KEYS_PROP}`, edits: [] };
  }

  /**
   * What compiled code of this module does with the response keys sites pass (see `KeyPlan`
   * in link.ts): each JSX element with keys of its own passes them as a constant, and each
   * function that is passed keys takes them, reads the keys of the fields whose arguments
   * it is passed through them, and passes them on where it passes those arguments on.
   */
  keyRewrites(sites: KeySites): KeyRewrites {
    const edits: Edit[] = [];
    const lookups = new Map<string, string>();
    const reads = new Map<string, string>();
    const passed = new Map<number, string>();
    for (const [name, taker] of sites.takers) {
      const fragment = this.fragments.get(name);
      if (!fragment) continue;
      const parameter = this.keyParameter(fragment);
      if ('reason' in parameter) continue;
      for (const edit of parameter.edits) if (!edits.some((other) => other.start === edit.start && other.text === edit.text)) edits.push(edit);
      reads.set(name, parameter.read);
      for (const element of taker.forwards) passed.set(element, parameter.read);
      for (const read of this.checkedReads.values()) {
        if (!read.roots.has(name) || !taker.keys.has(read.key)) continue;
        lookups.set(keyOf(read.access), parameter.read);
      }
    }
    for (const element of new Set([...sites.constants.keys(), ...passed.keys()])) {
      const constant = sites.constants.get(element);
      const literal = constant && JSON.stringify(Object.fromEntries([...constant].sort(([a], [b]) => (a < b ? -1 : 1))));
      const through = passed.get(element);
      const value = through && literal ? `${through} ?? ${literal}` : through ?? literal!;
      edits.push({ start: element, end: element, text: ` ${KEYS_PROP}={${value}}` });
    }
    return { edits, lookups };
  }

  /**
   * The `$parts` prop of each `<Later>` element with fragment sites inside it (see `LaterSite`): for
   * each, its label, the value it is reached from, evaluated as compiled code evaluates it (`edits`:
   * what `rewrites()` returned), the path from there, and the response keys that tell it arrived.
   */
  laterEdits(edits: readonly Edit[], keysOf: (site: LaterSite) => readonly (readonly string[])[]): Edit[] {
    const byElement = new Map<number, LaterSite[]>();
    for (const site of this.laterSites) {
      if ('reason' in site.of) continue;
      byElement.set(site.later.attributes, [...(byElement.get(site.later.attributes) ?? []), site]);
    }
    const out: Edit[] = [];
    for (const [at, sites] of byElement) {
      const entries = sites.map((site) => {
        // The label is qualified by this module's name (`<Function>_<Component>`).
        this.namesWritten.add(this.file);
        const of = site.of as Exclude<LaterSite['of'], { reason: string }>;
        const path = of.path.length ? `, path: ${JSON.stringify(of.path)}` : '';
        return `{ label: ${JSON.stringify(site.label)}, of: ${this.textWithEdits(of.start, of.end, edits)}${path}, has: ${JSON.stringify(keysOf(site))} }`;
      });
      out.push({ start: at, end: at, text: ` ${LATER_PROP}={[${entries.join(', ')}]}` });
    }
    return out;
  }

  /** The reads `rewrites(..., true)` checks: those with hoisted arguments that compile to a response key. */
  private checked(): CheckedRead[] {
    return [...this.checkedReads.values()].filter((read) => this.aliasEdits.has(keyOf(read.access)));
  }

  /** The imports of the runtime's `again` and `isTemporaryKey` when a `startQuery(todo)` compiles to them. */
  againDeclarations(runtime: string): string {
    if (!this.usesAgain) return '';
    return `import { again as ${this.binding(AGAIN_BINDING)}, isTemporaryKey as ${this.binding(IS_TEMPORARY_BINDING)} } from ${JSON.stringify(runtime)};`;
  }

  /** Whether `rewrites(..., true)` calls the runtime's `verifyArguments` (see `verifyEdit`) or `verifyHeld` (see `heldEdits`). */
  get verifies(): boolean {
    return this.checked().length > 0 || this.checksHeld;
  }

  /** What compiled code that `rewrites(..., true)` returned declares at the top of the module. */
  verifyDeclarations(runtime: string): string {
    if (!this.verifies) return '';
    const names = [
      ...(this.checked().length ? [`verifyArguments as ${this.binding(VERIFY_BINDING)}`] : []),
      ...(this.checksHeld ? [`verifyHeld as ${this.binding(HELD_BINDING)}`] : []),
    ];
    const imported = `import { ${names.join(', ')} } from ${JSON.stringify(runtime)};`;
    return this.holdsReceiver ? `${imported}let ${this.binding(RECEIVER_BINDING)};` : imported;
  }

  /**
   * A name compiled code introduces (`$tactiqlVerify`, an artifact, a page parameter),
   * unique in this module: the name itself, or with a `$1`, `$2` suffix when the source
   * uses it (as a parameter, a declaration, anywhere), so it is never shadowed and never
   * declared twice. Names are compared as they are decoded: `$tactiql\u0056erify` is
   * `$tactiqlVerify`. Escapes are decoded everywhere, strings and comments included, which
   * at worst picks a suffix that was not needed.
   */
  binding(base: string): string {
    let name = this.bindings.get(base);
    if (name) return name;
    const taken = new Set(this.bindings.values());
    const text = (this.decoded ??= this.sourceFile.text.replace(/\\u(?:\{([0-9a-fA-F]+)\}|([0-9a-fA-F]{4}))/g, (escape, braced?: string, short?: string) => {
      const code = Number.parseInt(braced ?? short!, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : escape;
    }));
    const used = (candidate: string) =>
      taken.has(candidate) || new RegExp(`(?<![\\w$])${candidate.replace(/\$/g, '\\$')}(?![\\w$])`).test(text);
    name = base;
    for (let index = 1; used(name); index++) name = `${base}$${index}`;
    this.bindings.set(base, name);
    return name;
  }

  /** The binding compiled code declares for an operation's artifact. */
  artifactBinding(operation: OperationIR): string {
    return this.binding(artifactBinding(operation));
  }

  /** Whether the operation is the pages operation of a `startPages()` call. */
  isPages(operation: OperationIR): boolean {
    return this.operationMeta.get(operation)?.pages?.kind === 'pages';
  }

  /** Whether the operation is a feed's page: `startPages(page, next)` or a `definePages()` definition. */
  isFeed(operation: OperationIR): boolean {
    const pages = this.operationMeta.get(operation)?.pages;
    return pages?.kind === 'pages' || (pages?.kind === 'definition' && pages.next !== undefined);
  }

  /** Whether `operation` is the pages operation of a feed read from its end (`{ previous }`). */
  isPreviousFeed(operation: OperationIR): boolean {
    return this.isFeed(operation) && this.operationMeta.get(operation)?.pages?.previous === true;
  }

  /** The `stableUnder` of a `startPages()` call's options, as written (see `PagesMeta`). */
  stableUnderOf(operation: OperationIR): readonly string[] | 'none' | 'unknown' | undefined {
    const pages = this.operationMeta.get(operation)?.pages;
    return pages?.kind === 'pages' ? pages.stableUnder : undefined;
  }

  /**
   * The development check of a read whose arguments hoist values: `q.todos({ limit: p.n })`
   * compiles to `q[$tactiqlVerify(q, "todos_ab12cd34", roots, paths, { limit: p.n })]`
   * instead of `q.todos_ab12cd34`. The argument object is evaluated where the source
   * evaluates it, after the receiver and only when an optional chain gets that far, and
   * the runtime compares its values with the variables the operation was started with,
   * on the receiver itself: the check belongs to this read and no other. A receiver that
   * is not a plain name is evaluated once, into `$tactiqlReceiver`:
   * `($tactiqlReceiver = q.todo({ id }))[$tactiqlVerify($tactiqlReceiver, ...)]`. Parentheses
   * and type assertions around the callee (`(q.todos as T)(...)`) only go away.
   */
  private verifyEdit(read: CheckedRead, inner: readonly Edit[]): Edit {
    const k = this.kind;
    const { access, call, key } = read;
    const text = (node: Ast.Node) => this.textWithEdits(node.getStart(this.sourceFile), node.end, inner);
    const receiver = (access as Ast.PropertyAccessExpression | Ast.ElementAccessExpression).expression;
    const plain = this.skipOuter(receiver);
    const named = plain.kind === k.Identifier || plain.kind === k.ThisKeyword;
    const held = named ? this.text(plain) : this.binding(RECEIVER_BINDING);
    const first = call.arguments[0];
    // An operation by its name; a fragment with the places of the receiver inside it.
    const sorted = [...read.roots].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const roots = sorted.map(([name, places]) => (places.size ? [name, ...[...places].sort()] : name));
    // Each is named after the module that declares it.
    for (const file of read.rootFiles) this.namesWritten.add(file);
    const binding = this.lookups.get(keyOf(access));
    const keyText = binding === undefined ? JSON.stringify(key) : lookupText(binding, key);
    const check = `${this.binding(VERIFY_BINDING)}(${held}, ${keyText}, ${JSON.stringify(roots)}, ${JSON.stringify(checkedPaths(read, sorted.map(([name]) => name)))}, ${first ? text(first) : 'undefined'})`;
    let index = check;
    if (access.kind === k.ElementAccessExpression) {
      const argument = (access as Ast.ElementAccessExpression).argumentExpression;
      // A key with effects still runs first, as in the source.
      if (!this.isPure(argument)) index = `(${text(argument)}, ${check})`;
    }
    const optional = !!(access as Ast.PropertyAccessExpression).questionDotToken;
    if (named && same(call.expression, access)) {
      return { start: receiver.end, end: call.end, text: `${optional ? '?.' : ''}[${index}]` };
    }
    const start = call.expression.getStart(this.sourceFile);
    if (named) return { start, end: call.end, text: `${text(receiver)}${optional ? '?.' : ''}[${index}]` };
    // In parentheses the receiver ends an optional chain it is part of (`a?.b.todos()`):
    // `?.` carries the short circuit on to the rest of the chain.
    this.holdsReceiver = true;
    const chained = optional || this.inOptionalChain(receiver);
    return { start, end: call.end, text: `(${held} = ${text(receiver)})${chained ? '?.' : ''}[${index}]` };
  }

  /** Whether an expression is part of an optional chain: `a?.b`, `a?.b.c!`, `a?.()`. */
  private inOptionalChain(expression: Ast.Node): boolean {
    const k = this.kind;
    for (let node = expression; ; ) {
      if (node.kind === k.NonNullExpression) node = (node as Ast.NonNullExpression).expression;
      else if (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression || node.kind === k.CallExpression) {
        if ((node as Ast.PropertyAccessExpression).questionDotToken) return true;
        node = (node as Ast.PropertyAccessExpression).expression;
      } else return false;
    }
  }

  /**
   * `startQuery(options?)` becomes `startQuery(artifact, variables, options)`, and
   * `startPages(page, next)` becomes `startPages(artifact, variablesOf, page, next)`,
   * where `variablesOf` computes a page's variables from its page parameter (the
   * default when undefined) and hands back the parameter, defaulted. Arguments the
   * source passes stay where they are, with any rewrites inside them.
   */
  private queryEdit(operation: OperationIR, variables: readonly VariableDef[]): Edit[] {
    const meta = this.operationMeta.get(operation)!;
    const binding = this.artifactBinding(operation);
    // `startQuery(todo, options)`: `$again(startQuery, artifact, variables, path, keys, todo, options)`, the
    // object and the options left where they are written (see the runtime's again.ts).
    if (meta.keyed) {
      const path = this.keyedPath(operation);
      if (!path) return [];
      const object = `{ ${variables.map((variable) => `${variable.name}: ${variable.expr}`).join(', ')} }`;
      const callee = this.sourceFile.text.slice(meta.call.expression.getStart(this.sourceFile), meta.call.expression.end);
      const again = `${this.binding(AGAIN_BINDING)}(${callee}, ${binding}, ${object}, ${JSON.stringify(path.path)}, ${JSON.stringify(path.keys)}, `;
      // `startQuery(holder.todo, options)`: the object and the options are evaluated once, in their order, as written,
      // and handed to a function that reads the keys off the object's binding: `((o, ...rest) => $again(..., { id: o.id }, ..., o, ...rest))(holder.todo, options)`.
      const once = meta.keyed.once;
      const rest = once && this.binding('$tactiql_rest');
      return [{
        start: meta.call.getStart(this.sourceFile),
        end: meta.keyed.source.getStart(this.sourceFile),
        text: once ? `((${once}, ...${rest}) => ${again}${once}, ...${rest}))(` : again,
      }];
    }
    const paramName = this.binding(PAGE_PARAM);
    // A page is requested later (loadMore): ambient values (a context, a signal) are read as
    // the component renders, and each page gets what the first one was requested with.
    const captured = meta.pages?.kind === 'pages' ? variables.filter((variable) => variable.ambient) : [];
    const capturedName = (variable: VariableDef) => this.binding(`$tactiql_ambient_${variable.name}`);
    const object = variables.length
      ? `{ ${variables.map((variable) => `${variable.name}: ${captured.includes(variable) ? capturedName(variable) : variable.expr}`).join(', ')} }`
      : undefined;
    const next = meta.pages ? meta.call.arguments[0] : meta.options;
    if (!next) return [{ start: operation.argsStart, end: operation.end, text: `(${binding}${object ? `, ${object}` : ''})` }];
    let text = object ?? 'undefined';
    if (meta.pages) {
      // The page parameter is `$tactiql_param` here (or a fresh name, see `binding`), and the names it binds are renamed
      // (see `pageParamText`), so the values the component captures keep their names.
      const param = meta.pages.param;
      const entries = object ?? '{}';
      const bindings: string[] = [];
      const bind = (parameter: Ast.ParameterDeclaration) => {
        const pattern = parameter.name;
        const renamed = this.textWithEdits(pattern.getStart(this.sourceFile), pattern.end, this.pageParamEdits(pattern));
        bindings.push(`const ${renamed} = ${paramName};`);
      };
      if (param && param.name.kind !== this.kind.Identifier) bind(param);
      const nextParam = meta.pages.next?.parameters[1];
      if (nextParam && this.nextBound.has(meta.pages)) bind(nextParam);
      // A definition's read takes the argument as resolved here: its defaults, and those
      // inside its destructuring, are evaluated once per run, and what is read is what was sent.
      // (A feed definition's `param` is its page parameter, as for `startPages()`.)
      const feed = meta.pages.kind === 'definition' && !!meta.pages.next;
      const definition = meta.pages.kind === 'definition' && !feed && param && param.name.kind !== this.kind.Identifier;
      const resolved = definition
        ? `{ ${this.namesBound(param.name).map((name) => `${name.text}: ${this.pageParamText(name)}`).join(', ')} }`
        : paramName;
      if (!param) {
        // An ad-hoc query's read gets what its callback captures as of the call (see `adhocCaptures`).
        const captured = meta.pages.kind === 'adhoc' ? this.adhocCaptures(meta.pages.page) : [];
        const values = captured.map(({ name, value }) => (value === name ? name : `${name}: ${value}`));
        // Its variables are sent when the client gets to them: an input object or a list is copied as the call makes it,
        // so a change to one while the request is in flight changes neither what is sent nor what the read is checked against.
        const sent = meta.pages.kind === 'adhoc' && variables.length
          ? `{ ${variables.map((variable) => `${variable.name}: ${this.inputCopy(variable.expr, this.inputTypeOf(variable.type))}`).join(', ')} }`
          : entries;
        text = `() => [${sent}, ${captured.length ? `{ ${values.join(', ')} }` : 'undefined'}]`;
      } else {
        // A feed definition's argument keeps its name and default: its variables take it after the page parameter.
        const arg = feed ? meta.pages.arg : undefined;
        const head = `${paramName}${this.sourceFile.text.slice(param.name.end, param.end)}${arg ? `, ${this.text(arg)}` : ''}`;
        text = bindings.length
          ? `(${head}) => { ${bindings.join(' ')} return [${entries}, ${resolved}]; }`
          : `(${head}) => [${entries}, ${resolved}]`;
      }
    }
    if (meta.pages?.kind === 'definition' && meta.pages.next) {
      // A feed definition: what `startPages(definition, arg)` and the api read page by page
      // (see the runtime's `CompiledFeedDefinition`). The page function takes the page
      // parameter, then the argument, as written.
      const arity = meta.pages.arg ? 1 : 0;
      const page = meta.pages.page;
      const second = meta.pages.next;
      return [
        { start: meta.call.getStart(this.sourceFile), end: page.getStart(this.sourceFile), text: `{ artifact: ${binding}, arity: ${arity}, variables: ${text}, read: ` },
        { start: page.end, end: second.getStart(this.sourceFile), text: meta.pages.previous ? ', previous: ' : ', next: ' },
        { start: second.end, end: meta.call.end, text: ', pages: true }' },
      ];
    }
    if (meta.pages?.kind === 'definition') {
      // Plain data, so that a module of definitions imports no runtime: what every way of
      // running the definition reads (see the runtime's `CompiledDefinition`).
      const arity = meta.pages.page.parameters.length > 1 ? 1 : 0;
      const param = meta.pages.param;
      return [
        { start: meta.call.getStart(this.sourceFile), end: next.getStart(this.sourceFile), text: `{ artifact: ${binding}, arity: ${arity}, variables: ${text}, read: ` },
        ...(param && (this.hasDefaults(param) || param.name.kind !== this.kind.Identifier) ? [this.resolvedParamEdit(param)] : []),
        { start: next.end, end: meta.call.end, text: ' }' },
      ];
    }
    if (captured.length) text = `((${captured.map(capturedName).join(', ')}) => ${text})(${captured.map((variable) => variable.expr).join(', ')})`;
    const adhoc = meta.pages?.kind === 'adhoc' ? this.capturesEdit(meta.pages.page) : [];
    return [{ start: operation.argsStart, end: next.getStart(this.sourceFile), text: `(${binding}, ${text}, ` }, ...adhoc];
  }

  /**
   * An operation's variables as this module computes them: an ambient value (see
   * `AmbientValue`) reads its bindings under the names this module has for them, adding
   * the imports `ambientImports` declares. A page of `startPages()` computes its variables
   * when it is requested: there, ambient values are computed as the component renders.
   */
  ambientVariables(variables: readonly VariableDef[]): VariableDef[] {
    return variables.map((variable) => (variable.ambient ? { ...variable, expr: this.ambientText(variable.ambient) } : variable));
  }

  private ambientText(source: AmbientSource): string {
    const names = source.bindings.map((binding) => this.ambientLocal(binding));
    return source.template.map((part) => (typeof part === 'number' ? names[part]! : part)).join('');
  }

  /** The name a binding of an ambient value has here: its own in its module, a global's, or an import's. */
  private ambientLocal(binding: AmbientBinding): string {
    // An object a module exports as its default has no name there: that module imports itself.
    if ((binding.file === this.file && binding.local !== 'default') || (binding.file === undefined && binding.module === undefined)) return binding.local;
    const key = ambientBindingKey(binding);
    const known = this.ambientImported.get(key);
    // `this.binding` reserves a name per base: two bindings named alike get their own.
    if (known) return known.name;
    let base = `$tactiql_${graphqlName(binding.local)}`;
    for (let suffix = 2; this.bindings.has(base); suffix++) base = `$tactiql_${graphqlName(binding.local)}_${suffix}`;
    const name = this.binding(base);
    const from = binding.module ?? this.relativeSpecifier(binding.file!);
    this.ambientImported.set(key, { name, from, specifier: `${binding.export} as ${name}` });
    return name;
  }

  /** The imports `ambientVariables` needs, for the top of the compiled module. */
  ambientImports(): string {
    const byModule = new Map<string, string[]>();
    for (const { from, specifier } of this.ambientImported.values()) byModule.set(from, [...(byModule.get(from) ?? []), specifier]);
    return [...byModule].map(([from, specifiers]) => `import { ${specifiers.join(', ')} } from ${JSON.stringify(from)};`).join('');
  }

  /**
   * How this module imports another module of the project: relative, with the file's
   * extension when the module writes its own relative imports with one, else without.
   */
  private relativeSpecifier(file: string): string {
    const k = this.kind;
    const withExtension = this.sourceFile.statements.some((statement) => {
      if (statement.kind !== k.ImportDeclaration && statement.kind !== k.ExportDeclaration) return false;
      const specifier = (statement as Ast.ImportDeclaration).moduleSpecifier;
      return !!specifier && specifier.kind === k.StringLiteral && /^\.\.?\/.*\.[cm]?[jt]sx?$/.test((specifier as Ast.StringLiteral).text);
    });
    let path = relative(dirname(this.file), file).split('\\').join('/');
    if (!withExtension) path = path.replace(/\.(?:d\.)?[cm]?[jt]sx?$/, '');
    return path.startsWith('.') ? path : `./${path}`;
  }

  /**
   * TACTIQL1353: the entries this module imports (`startQuery`, `startPages`, ...) are the
   * generated module's only if their import resolves to it, and they are typed only if its
   * own type imports from `@tactiql/runtime` resolve (the checker's TS2307 in the generated
   * module, which `tactiql check` does not show). Otherwise a call of one compiles no
   * query, or what it returns is typed any and the reads of it are not followed: either way
   * fields the code reads would be missing at run time, with nothing said.
   */
  private checkGeneratedImports(): void {
    const k = this.kind;
    for (const statement of this.sourceFile.statements) {
      if (statement.kind !== k.ImportDeclaration) continue;
      const declaration = statement as Ast.ImportDeclaration;
      const clause = declaration.importClause;
      if (!clause || clause.phaseModifier !== undefined || clause.namedBindings?.kind !== k.NamedImports || declaration.moduleSpecifier.kind !== k.StringLiteral) continue;
      const names = (clause.namedBindings as Ast.NamedImports).elements
        .filter((element) => !element.isTypeOnly)
        .map((element) => this.nameOfProperty(element.propertyName ?? element.name));
      const entry = [...OPERATION_ENTRIES].find((name) => names.includes(name));
      if (entry === undefined) continue;
      const specifier = declaration.moduleSpecifier as Ast.StringLiteral;
      const module = this.symbolAt(specifier);
      if (!module) {
        const generated = this.relativeSpecifier(this.host.generatedFile);
        this.report('error', codes.unresolvedRuntime, specifier,
          `"${specifier.text}" does not resolve, so the compiler cannot tell that ${entry}() is the one tactiql generates, and compiles no ` +
          `query from this module. Import it from the generated schema module, "${generated}" from here (run tactiql codegen if it is not ` +
          `written yet), or map "${specifier.text}" to it in tsconfig.json's paths.`, { recipe: 'import-generated' });
        continue;
      }
      if (!module.declarations.some((handle) => handle.path === this.host.generatedPath)) continue;
      const runtime = this.unresolvedRuntime(module.declarations.find((handle) => handle.path === this.host.generatedPath)!);
      if (runtime === undefined) continue;
      this.report('error', codes.unresolvedRuntime, specifier,
        `${entry}() comes from "${specifier.text}", the generated schema module, which imports its types from "${runtime}", and that ` +
        `does not resolve from there: what ${entry}() returns is then typed any, so the compiler cannot follow what this module reads ` +
        'of it, and those fields would be missing from its queries at run time. Install @tactiql/runtime where the generated module can ' +
        `resolve it (the version of tactiql), or map "${runtime}" to it in tsconfig.json's paths.`, { recipe: 'install-runtime' });
    }
  }

  /**
   * The first type import of the generated module that does not resolve. (One that resolves
   * to a module without the runtime's exports, `declare module` with no body too, is an error
   * when the compiler starts: `Compiler.checkRuntime`.)
   */
  private unresolvedRuntime(generated: Sync.Symbol['declarations'][number]): string | undefined {
    const k = this.kind;
    const file = generated.resolve();
    if (file?.kind !== k.SourceFile) return undefined;
    for (const statement of (file as unknown as Ast.SourceFile).statements) {
      if (statement.kind !== k.ImportDeclaration) continue;
      const declaration = statement as Ast.ImportDeclaration;
      if (declaration.importClause?.phaseModifier !== k.TypeKeyword || declaration.moduleSpecifier.kind !== k.StringLiteral) continue;
      if (!this.symbolAt(declaration.moduleSpecifier)) return (declaration.moduleSpecifier as Ast.StringLiteral).text;
    }
    return undefined;
  }

  /**
   * The imports of the generated module that compiled code no longer needs from it:
   * `defineQuery` is compiled away (kept as a type, for `typeof defineQuery`), and
   * `connect` comes from the framework-free core (`core`), the same function. A module of
   * definitions, or a script that only connects, then loads no view library, whatever
   * runtime the generated module binds its hooks to.
   */
  importEdits(core: string | undefined): Edit[] {
    const k = this.kind;
    const out: Edit[] = [];
    for (const statement of this.sourceFile.statements) {
      if (statement.kind !== k.ImportDeclaration) continue;
      const declaration = statement as Ast.ImportDeclaration;
      const clause = declaration.importClause;
      if (clause && clause.phaseModifier === undefined && !clause.name && clause.namedBindings?.kind === k.NamespaceImport) {
        const edits = this.namespaceImportEdits(declaration, clause.namedBindings as Ast.NamespaceImport, core);
        if (edits) out.push(...edits);
        continue;
      }
      // `import type { ... }` and `import defer` (a phase modifier) stay as written.
      if (!clause || clause.phaseModifier !== undefined || clause.name || clause.namedBindings?.kind !== k.NamedImports) continue;
      const kept: string[] = [];
      const types: string[] = [];
      const moved: string[] = [];
      let changed = false;
      for (const specifier of (clause.namedBindings as Ast.NamedImports).elements) {
        const text = this.text(specifier);
        if (specifier.isTypeOnly) {
          types.push(text.replace(/^type\s+/, ''));
          continue;
        }
        // Only a name the generated module exports as defineQuery or connect is resolved.
        const exported = (specifier.propertyName ?? specifier.name) as Ast.Node;
        if (!WATCHED_IMPORTS.has(this.text(exported))) {
          kept.push(text);
          continue;
        }
        let symbol = this.symbolAt(specifier.name);
        if (symbol && symbol.flags & this.host.backend.sync.SymbolFlags.Alias) symbol = this.facts.aliased(symbol);
        const generated = symbol?.declarations.some((handle) => handle.path === this.host.generatedPath) ? symbol!.name : undefined;
        if (generated === DEFINE_QUERY || generated === DEFINE_PAGES) types.push(text);
        else if (generated === CONNECT && core) moved.push(text);
        else {
          kept.push(text);
          continue;
        }
        changed = true;
      }
      if (!changed) continue;
      const from = this.text(declaration.moduleSpecifier);
      const parts: string[] = [];
      if (moved.length) parts.push(`import { ${moved.join(', ')} } from ${JSON.stringify(core)};`);
      if (kept.length) parts.push(`import { ${[...kept, ...types.map((text) => `type ${text}`)].join(', ')} } from ${from};`);
      else if (types.length) parts.push(`import type { ${types.join(', ')} } from ${from};`);
      out.push({ start: declaration.getStart(this.sourceFile), end: declaration.end, text: parts.join(' ') });
    }
    return out;
  }

  /**
   * `import * as graphql from './graphql'` of the generated module, used only as
   * `graphql.defineQuery(...)` (compiled away), `graphql.connect` (taken from the core) and
   * in types: it becomes `import type * as graphql`, and `graphql.connect` the core's, so
   * the module loads no view library, as with named imports. Any other use keeps it.
   */
  private namespaceImportEdits(declaration: Ast.ImportDeclaration, namespace: Ast.NamespaceImport, core: string | undefined): Edit[] | undefined {
    const k = this.kind;
    const name = namespace.name as Ast.Identifier;
    let symbol = this.symbolAt(name);
    if (!symbol || !(symbol.flags & this.host.backend.sync.SymbolFlags.Alias)) return undefined;
    symbol = this.facts.aliased(symbol);
    if (!symbol.declarations.some((handle) => handle.path === this.host.generatedPath)) return undefined;
    const uses: Ast.Identifier[] = [];
    const visit = (node: Ast.Node) => {
      if (node.kind === k.Identifier && (node as Ast.Identifier).text === name.text && !same(node, name)) uses.push(node as Ast.Identifier);
      node.forEachChild(visit);
    };
    for (const statement of this.sourceFile.statements) if (!same(statement, declaration)) visit(statement);
    this.prefetchSymbols(uses);
    const edits: Edit[] = [];
    const connect = core && this.binding('$tactiqlConnect');
    let connected = false;
    for (const use of uses) {
      const own = this.symbolAt(use);
      // Another binding of the same name (a parameter, a local) is not a use.
      if (!own || !same(own.declarations[0]?.resolve(), namespace)) continue;
      const parent = use.parent!;
      // `graphql.Client`, `typeof graphql.defineQuery`: a type, which `import type` keeps.
      if (parent.kind === k.QualifiedName) continue;
      if (parent.kind !== k.PropertyAccessExpression || !same((parent as Ast.PropertyAccessExpression).expression, use)) return undefined;
      const member = this.text((parent as Ast.PropertyAccessExpression).name);
      if ((member === DEFINE_QUERY || member === DEFINE_PAGES) && parent.parent?.kind === k.CallExpression && same((parent.parent as Ast.CallExpression).expression, parent)) continue;
      if (member === CONNECT && connect) {
        edits.push({ start: parent.getStart(this.sourceFile), end: parent.end, text: connect });
        connected = true;
        continue;
      }
      return undefined;
    }
    const from = this.text(declaration.moduleSpecifier);
    const parts = [`import type * as ${name.text} from ${from};`];
    if (connected) parts.push(`import { ${CONNECT} as ${connect} } from ${JSON.stringify(core)};`);
    edits.push({ start: declaration.getStart(this.sourceFile), end: declaration.end, text: parts.join(' ') });
    return edits;
  }

  /** The names a binding pattern binds, in order: `{ a, b: { c = 1 }, ...rest }` binds a, c and rest. */
  protected namesBound(name: Ast.Node): Ast.Identifier[] {
    const k = this.kind;
    if (name.kind === k.Identifier) return [name as Ast.Identifier];
    if (name.kind !== k.ObjectBindingPattern && name.kind !== k.ArrayBindingPattern) return [];
    return (name as Ast.ObjectBindingPattern).elements.flatMap((element) =>
      element.kind === k.BindingElement && (element as Ast.BindingElement).name ? this.namesBound((element as Ast.BindingElement).name!) : []);
  }

  /**
   * A definition's parameter in its read, which is given the argument resolved by the
   * variables function: the names it binds, without defaults to evaluate a second time.
   */
  private resolvedParamEdit(param: Ast.ParameterDeclaration): Edit {
    const start = param.getStart(this.sourceFile);
    if (param.name.kind === this.kind.Identifier) {
      const end = (param.type ?? param.questionToken ?? param.name).end;
      return { start, end: param.end, text: this.sourceFile.text.slice(start, end) };
    }
    return { start, end: param.end, text: `{ ${this.namesBound(param.name).map((name) => name.text).join(', ')} }` };
  }

  /**
   * What an ad-hoc query's callback reads from around the call that a statement could
   * change before the response is in, evaluated when the call is made and handed to the
   * read (see `capturesEdit`), so two calls in flight each read their own:
   * - a variable or parameter the callback reads only through property chains
   *   (`settings.limit`, `p.filter.done`): a copy of exactly those properties, as of the
   *   call (a property changed in place afterwards does not reach this call's read);
   * - one it uses otherwise (whole, through brackets, calling a method on it), declared
   *   with `let` or `var` or a parameter: its value as of the call, the object itself;
   * - a name the callback assigns, or a property it writes, stays live.
   */
  private adhocCaptures(callback: FnNode): Capture[] {
    const known = this.captures.get(keyOf(callback));
    if (known) return known;
    const k = this.kind;
    const roots = new Map<string, { declaration: Ast.Node; whole: boolean; written: boolean; paths: string[][]; use?: Ast.Node }>();
    // The input type of each path that is a field argument read from an arguments object (by name, then path).
    const typed = new Map<string, GraphQLInputType>();
    const written = (node: Ast.Node): boolean => {
      const parent = node.parent;
      if (!parent) return false;
      if (parent.kind === k.BinaryExpression) {
        const binary = parent as Ast.BinaryExpression;
        return same(this.skipOuter(binary.left), node) && binary.operatorToken.kind >= k.FirstAssignment && binary.operatorToken.kind <= k.LastAssignment;
      }
      if (parent.kind === k.PrefixUnaryExpression || parent.kind === k.PostfixUnaryExpression) {
        const operator = (parent as Ast.PrefixUnaryExpression).operator;
        return operator === k.PlusPlusToken || operator === k.MinusMinusToken;
      }
      return parent.kind === k.DeleteExpression;
    };
    const chain = (node: Ast.Node): { top: Ast.Node; path: string[] } => {
      let top: Ast.Node = node;
      const path: string[] = [];
      for (let parent = top.parent; parent; parent = top.parent) {
        if (this.isWrapper(parent)) top = parent;
        else if (parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, top)) {
          path.push((parent as Ast.PropertyAccessExpression).name.text);
          top = parent;
        } else if (parent.kind === k.ElementAccessExpression && same((parent as Ast.ElementAccessExpression).expression, top)) {
          const argument = (parent as Ast.ElementAccessExpression).argumentExpression;
          const key = this.literalKey(argument) ?? this.capturedKey(argument, callback);
          if (key === undefined) break;
          path.push(key);
          top = parent;
        } else break;
      }
      // A method called on the chain gets the object it is called on: the chain stops before it.
      if (path.length && top.parent?.kind === k.CallExpression && same((top.parent as Ast.CallExpression).expression, top)) path.pop();
      // `'wide' in flags`, `key in flags`: whether the key is there, as of the call.
      const test = top.parent;
      if (test?.kind === k.BinaryExpression && (test as Ast.BinaryExpression).operatorToken.kind === k.InKeyword && same((test as Ast.BinaryExpression).right, top)) {
        const left = (test as Ast.BinaryExpression).left;
        // `#offset in this`: a private name is copied under a key of its own (see `capturedCopy`).
        const key = left.kind === k.PrivateIdentifier ? (left as Ast.PrivateIdentifier).text : this.literalKey(left) ?? this.capturedKey(left, callback);
        if (key !== undefined) path.push(PRESENCE + key);
      }
      return { top, path };
    };
    // The paths read from the end of a chain: `[[]]` for the value itself, and through a const
    // the callback declares with it (`const { page } = settings; page.limit`) what is read of
    // the names it binds. Undefined when one of them is written or used in a way not followed.
    const declaredReads = (top: Ast.Node, depth: number): string[][] | undefined => {
      const declaration = top.parent;
      if (declaration?.kind !== k.VariableDeclaration || !same((declaration as Ast.VariableDeclaration).initializer, top)) return [[]];
      const variable = declaration as Ast.VariableDeclaration;
      const bound = this.patternBindings(variable.name);
      if (!bound || !this.isConstName(variable.name) || depth > 4) return this.patternPaths(variable.name);
      const out: string[][] = [];
      for (const { name, path } of bound) {
        const uses = this.usesOf(name).filter((use) => within(use, callback));
        // Not read at all: the copy needs nothing of it.
        for (const use of uses) {
          const inner = chain(use);
          if (written(inner.top) || (inner.top !== use && written(use))) return undefined;
          const deeper = declaredReads(inner.top, depth + 1);
          if (!deeper) return undefined;
          // Read whole: a value that is not an object is copied as is; an object would be the live one.
          if (!inner.path.length && deeper.some((names) => !names.length) && !this.isPrimitiveValue(use)) return undefined;
          out.push(...deeper.map((names) => [...path, ...inner.path, ...names]));
        }
      }
      return out.length ? out : this.patternPaths(variable.name);
    };
    // `this` where it is the instance or the object the call is made in (see `copiedThis`): copied like a name.
    const thisName = this.copiedThis(callback) ? this.binding(THIS_BINDING) : undefined;
    const thisNodes: Ast.Node[] = [];
    const visit = (node: Ast.Node): void => {
      const own = node.kind === k.ThisKeyword && !!thisName && this.thisOwner(node) === this.thisOwner(callback);
      if (own) thisNodes.push(node);
      if (own || (node.kind === k.Identifier && this.isValueReference(node))) {
        const declaration = own ? this.thisOwner(callback) : this.declarationOf(node);
        const kind = declaration?.kind;
        if (declaration && (own || (!within(declaration, callback) && (kind === k.VariableDeclaration || kind === k.BindingElement || kind === k.Parameter)))) {
          const name = own ? thisName! : (node as Ast.Identifier).text;
          let root = roots.get(name);
          if (!root) roots.set(name, (root = { declaration, whole: false, written: false, paths: [] }));
          // The longest chain of property reads from the name, with a name each: `settings.nested.size`,
          // `settings?.size`, `settings['size']`, `settings!.size`, `(settings as S).size`. The copy
          // keeps a null or undefined on the way, so an optional read stops where it stopped.
          const { top, path } = chain(node);
          if (written(top) || (top !== node && written(node))) {
            if (top === node) root.written = true;
            else root.whole = true;
            root.use ??= top;
          } else if (this.argumentObjectRead(top)) {
            // `query.todos(paging)`, `{ ...paging }`, `big ? large : small`: the arguments it holds, an input object or a list copied as deep as it is read.
            for (const { name: argument, type } of this.argumentObjectRead(top)!) {
              root.paths.push([...path, argument]);
              if (type) typed.set([name, ...path, argument].join('\u0000'), type);
            }
          } else {
            // `const { limit, nested: { size } } = settings`, `const page = settings.page`: what the
            // callback reads of the names it declares.
            const read = declaredReads(top, 0)?.map((names) => [...path, ...names]);
            // `const copy = settings`: the object itself.
            if (!read || read.some((names) => !names.length)) {
              root.whole = true;
              root.use ??= top.parent ?? top;
            } else root.paths.push(...read);
          }
        }
      }
      node.forEachChild(visit);
    };
    callback.body && visit(callback.body);
    const out: Capture[] = [];
    const whole = new Map<string, Ast.Node>();
    for (const [name, root] of [...roots].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (root.written) continue;
      if (!root.whole) out.push({ name, value: this.capturedCopy(name === thisName ? 'this' : name, root.paths, (path) => typed.get([name, ...path].join('\u0000'))) });
      else if (this.isMutableBinding(root.declaration)) out.push({ name, value: name });
      // Used whole, its properties are the live object's when the read runs: not hoisted from (see `checkHoist`).
      if (root.whole) whole.set(keyOf(root.declaration), root.use ?? root.declaration);
    }
    this.captures.set(keyOf(callback), out);
    this.capturedWhole.set(keyOf(callback), whole);
    // The read gets the copy under its own name: each `this` it reads becomes that name (see `capturesEdit`).
    if (thisName && roots.has(thisName) && !roots.get(thisName)!.whole) this.thisReads.set(keyOf(callback), { name: thisName, nodes: thisNodes });
    return out;
  }

  /**
   * The properties of an object that is an arguments object of a field read, or a side of
   * one (`query.todos(paging)`, `{ ...paging }`, `big ? large : small`): what the read
   * takes of it. Undefined when it is used otherwise, or its type is not a plain object.
   */
  private argumentObjectRead(node: Ast.Node): { name: string; type: GraphQLInputType | undefined }[] | undefined {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    let field: GraphQLField<unknown, unknown> | undefined;
    let at = node;
    for (let parent = at.parent; parent; at = parent, parent = at.parent) {
      if (this.isWrapper(parent)) continue;
      if (parent.kind === k.ConditionalExpression && !same((parent as Ast.ConditionalExpression).condition, at)) continue;
      if (parent.kind === k.BinaryExpression && (parent as Ast.BinaryExpression).operatorToken.kind === k.QuestionQuestionToken) continue;
      if (parent.kind === k.SpreadAssignment) {
        parent = parent.parent;
        at = parent;
        while (at.parent && this.isWrapper(at.parent)) at = at.parent;
        parent = at.parent;
      }
      if (parent?.kind !== k.CallExpression || !same((parent as Ast.CallExpression).arguments[0], at)) return undefined;
      const callee = this.skipOuter((parent as Ast.CallExpression).expression);
      if (callee.kind !== k.PropertyAccessExpression && callee.kind !== k.ElementAccessExpression) return undefined;
      const targets = this.resolve((callee as Ast.PropertyAccessExpression).expression).targets;
      if (!targets.length) return undefined;
      // The field's arguments: what each is copied as (see `inputCopy`).
      const name = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text
        : this.literalKey((callee as Ast.ElementAccessExpression).argumentExpression);
      field = name === undefined ? undefined : this.schema.field(targets[0]!.set.type, name);
      break;
    }
    const type = this.checker.getNonNullableType(this.typeAt(node));
    if (!(type.flags & TypeFlags.Object) || this.checker.getIndexInfosOfType(type).length) return undefined;
    const names = this.checker.getPropertiesOfType(type).map((property) => property.name);
    return names.length ? names.map((name) => ({ name, type: field?.args.find((arg) => arg.name === name)?.type })) : undefined;
  }

  /**
   * The function or class member whose `this` a node sees: the nearest one around it
   * that is not an arrow function (arrows see the `this` around them), or the module.
   */
  protected thisOwner(node: Ast.Node): Ast.Node {
    const k = this.kind;
    let owner: Ast.Node = node.parent;
    while (owner.parent && owner.kind !== k.FunctionExpression && owner.kind !== k.FunctionDeclaration && owner.kind !== k.MethodDeclaration &&
      owner.kind !== k.Constructor && owner.kind !== k.GetAccessor && owner.kind !== k.SetAccessor && owner.kind !== k.PropertyDeclaration &&
      owner.kind !== k.ClassStaticBlockDeclaration) owner = owner.parent;
    return owner;
  }

  /**
   * Whether the `this` an `api.query()` callback reads is the one where the call is made,
   * and that is the instance of a class or an object literal: the callback is an arrow
   * function, in a method, an accessor, a constructor or a field of a class, or a method
   * or accessor of an object literal. Then what it reads of `this` is copied at the call,
   * as for a name around it. A `function` callback has its own `this`, which is what
   * api.query() calls it with; the `this` of a plain function or of the module is unknown.
   */
  protected copiedThis(callback: FnNode): boolean {
    return callback.kind === this.kind.ArrowFunction && this.copiesThis(this.thisOwner(callback));
  }

  /** Whether `this` in an arrow function given to api.query() in `owner` is copied at the call (see `copiedThis`). */
  protected copiesThis(owner: Ast.Node): boolean {
    const k = this.kind;
    if (owner.kind === k.PropertyDeclaration || owner.kind === k.Constructor || owner.kind === k.ClassStaticBlockDeclaration) return true;
    if (owner.kind !== k.MethodDeclaration && owner.kind !== k.GetAccessor && owner.kind !== k.SetAccessor) return false;
    const holder = owner.parent?.kind;
    return holder === k.ClassDeclaration || holder === k.ClassExpression || holder === k.ObjectLiteralExpression;
  }

  /**
   * A computed key of a captured object an `api.query()` callback reads (`flags[key]`,
   * `key in flags`) that is the same where the call is made: a name declared around the
   * call that the callback does not assign. Encoded as a path segment that `capturedCopy`
   * evaluates as an expression (`{ [key]: flags[key] }`).
   */
  private capturedKey(argument: Ast.Node, callback: FnNode): string | undefined {
    const k = this.kind;
    const node = this.skipOuter(argument);
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (!declaration || within(declaration, callback)) return undefined;
    if (declaration.kind !== k.VariableDeclaration && declaration.kind !== k.BindingElement && declaration.kind !== k.Parameter) return undefined;
    const name = (declaration as Ast.VariableDeclaration).name;
    if (name.kind !== k.Identifier) return undefined;
    // Assigned in the callback, it is another key there than where the call is made.
    if (this.writesOf(name).some((write) => within('node' in write ? write.node : 'at' in write ? write.at : write.source, callback))) return undefined;
    return COMPUTED_KEY + (node as Ast.Identifier).text;
  }

  /**
   * Whether `node` reads a property of (or tests a key in) a name an `api.query()`
   * callback uses whole: the object is not copied at the call, so what the property is
   * when the read runs is not what it was then.
   */
  protected readsWholeCapture(node: Ast.Node, meta: OperationMeta): boolean {
    return !!this.wholeCaptureRead(node, meta);
  }

  /** The name and the whole use of it, when `node` reads a property of a name an `api.query()` callback uses whole. */
  private wholeCaptureRead(node: Ast.Node, meta: OperationMeta): { name: Ast.Node; use: Ast.Node } | undefined {
    if (meta.pages?.kind !== 'adhoc' || !within(node, meta.pages.page)) return undefined;
    this.adhocCaptures(meta.pages.page);
    const whole = this.capturedWhole.get(keyOf(meta.pages.page));
    if (!whole?.size) return undefined;
    const k = this.kind;
    let base = this.skipOuter(node);
    while (base.kind === k.PropertyAccessExpression || base.kind === k.ElementAccessExpression) base = this.skipOuter((base as Ast.PropertyAccessExpression).expression);
    if (base.kind !== k.Identifier && base.kind !== k.ThisKeyword) return undefined;
    const declaration = base.kind === k.ThisKeyword ? this.thisOwner(base) : this.declarationOf(base);
    const use = declaration && whole.get(keyOf(declaration));
    return use ? { name: base, use } : undefined;
  }

  /** A read of a name an `api.query()` callback uses whole, anywhere in `expression`. */
  protected wholeCaptureIn(expression: Ast.Node, meta: OperationMeta): { name: Ast.Node; use: Ast.Node } | undefined {
    const k = this.kind;
    let found: { name: Ast.Node; use: Ast.Node } | undefined;
    const visit = (node: Ast.Node) => {
      if (found || this.isFunctionBoundary(node)) return;
      if (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) found = this.wholeCaptureRead(node, meta);
      else if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.InKeyword) found = this.wholeCaptureRead((node as Ast.BinaryExpression).right, meta);
      if (!found) node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /** The names an object binding pattern (or a name) binds, each with the property path it reads. */
  private patternBindings(pattern: Ast.Node): { name: Ast.Identifier; path: string[] }[] | undefined {
    const k = this.kind;
    if (pattern.kind === k.Identifier) return [{ name: pattern as Ast.Identifier, path: [] }];
    if (pattern.kind !== k.ObjectBindingPattern) return undefined;
    const out: { name: Ast.Identifier; path: string[] }[] = [];
    for (const element of (pattern as Ast.ObjectBindingPattern).elements) {
      if (element.dotDotDotToken || element.initializer || !element.name) return undefined;
      const key = element.propertyName ? this.nameOfProperty(element.propertyName) : element.name.kind === k.Identifier ? (element.name as Ast.Identifier).text : undefined;
      const inner = key === undefined ? undefined : this.patternBindings(element.name);
      if (!inner) return undefined;
      out.push(...inner.map(({ name, path }) => ({ name, path: [key!, ...path] })));
    }
    return out;
  }

  /** Whether a value is a string, a number, a boolean, a bigint, a symbol, null or undefined: copying it copies all of it. */
  private isPrimitiveValue(node: Ast.Node): boolean {
    return this.primitiveType(this.typeAt(node));
  }

  /** Whether values of a type are strings, numbers, booleans, bigints, symbols, enums, null or undefined. */
  protected primitiveType(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const primitive = TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike | TypeFlags.ESSymbolLike |
      TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void | TypeFlags.EnumLike;
    return members.every((member) => !!(member.flags & primitive));
  }

  /**
   * The property paths an object binding pattern reads of what it destructures, or
   * undefined when it may read any (a rest element, a computed key, an array pattern,
   * which iterates).
   */
  private patternPaths(pattern: Ast.Node): string[][] | undefined {
    const k = this.kind;
    if (pattern.kind === k.Identifier) return [[]];
    if (pattern.kind !== k.ObjectBindingPattern) return undefined;
    const out: string[][] = [];
    for (const element of (pattern as Ast.ObjectBindingPattern).elements) {
      if (element.dotDotDotToken) return undefined;
      const name = element.name;
      const key = element.propertyName ? this.nameOfProperty(element.propertyName) : name?.kind === k.Identifier ? (name as Ast.Identifier).text : undefined;
      const inner = key === undefined || !name ? undefined : this.patternPaths(name);
      if (!inner) return undefined;
      out.push(...inner.map((names) => [key!, ...names]));
    }
    return out;
  }

  /** A printed GraphQL input type (`[ID!]!`) of the schema. */
  private inputTypeOf(type: string): GraphQLInputType | undefined {
    try {
      return typeFromAST(this.schema.schema, parseType(type)) as GraphQLInputType | undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * An expression that copies the value of `expression` as far as a GraphQL input type
   * reads it: an input object field by field, a list item by item (a single value is a
   * list of one, which it is left as), a scalar or an enum value as it is. A value that
   * is null or undefined is kept. Undefined below a type already being copied (a type
   * that holds itself): copied as it is from there.
   */
  private inputCopy(expression: string, type: GraphQLInputType | undefined, seen: readonly string[] = []): string {
    if (!type) return expression;
    const nullable = getNullableType(type) as GraphQLInputType;
    const depth = seen.length;
    if (isListType(nullable)) {
      const item = `$tactiql_item${depth}`;
      const inner = this.inputCopy(item, nullable.ofType as GraphQLInputType, seen);
      const atomic = /^[\w$.]+$/.test(expression) ? expression : `(${expression})`;
      return inner === item ? `(Array.isArray(${atomic}) ? [...${atomic}] : ${atomic})`
        : `(Array.isArray(${atomic}) ? ${atomic}.map((${item}) => ${inner}) : ${this.inputCopy(atomic, nullable.ofType as GraphQLInputType, seen)})`;
    }
    if (!isInputObjectType(nullable)) return expression;
    // A type that holds itself (`input Filter { and: [Filter!] }`): copied by a function that calls itself, as deep as
    // the value goes. An object met again inside itself (which JSON cannot send) is kept as it is.
    const copier = (name: string) => `$tactiql_copy_${name}`;
    if (seen.includes(nullable.name)) return `${copier(nullable.name)}(${expression}, $tactiql_in_${nullable.name})`;
    const atomic = /^[\w$.]+$/.test(expression) ? expression : `(${expression})`;
    if (!this.inputRecurs(nullable)) {
      const fields = Object.values(nullable.getFields()).map((field) =>
        `${field.name}: ${this.inputCopy(`${atomic}.${field.name}`, field.type, [...seen, nullable.name])}`);
      return `(${atomic} == null ? ${atomic} : { ${fields.join(', ')} })`;
    }
    const value = `$tactiql_value${depth}`;
    const within = `$tactiql_in_${nullable.name}`;
    const fields = Object.values(nullable.getFields()).map((field) =>
      `${field.name}: ${this.inputCopy(`${value}.${field.name}`, field.type, [...seen, nullable.name])}`);
    // `within`: the objects the copy is inside of, the outermost first; each call of the function names its own.
    return `(function ${copier(nullable.name)}(${value}, $tactiql_outer) { if (${value} == null || $tactiql_outer.includes(${value})) return ${value}; ` +
      `const ${within} = [...$tactiql_outer, ${value}]; return { ${fields.join(', ')} }; })(${expression}, [])`;
  }

  /** Whether an input object type holds itself, through its fields and lists (`input Filter { and: [Filter!] }`). */
  private inputRecurs(type: GraphQLInputObjectType): boolean {
    const visited = new Set<string>();
    const reaches = (current: GraphQLInputType): boolean => {
      let named = getNullableType(current) as GraphQLInputType;
      while (isListType(named)) named = getNullableType(named.ofType) as GraphQLInputType;
      if (!isInputObjectType(named)) return false;
      if (named.name === type.name) return true;
      if (visited.has(named.name)) return false;
      visited.add(named.name);
      return Object.values(named.getFields()).some((field) => reaches(field.type));
    };
    return Object.values(type.getFields()).some((field) => reaches(field.type));
  }

  /**
   * An expression that copies the properties at `paths` of `base` as they are now, in the
   * same nesting: `{ limit: settings.limit, nested: { size: settings.nested.size } }`. A
   * value that is null or undefined on the way is kept as it is (the read finds it so).
   */
  private capturedCopy(
    base: string, paths: readonly (readonly string[])[], typeAt?: (path: readonly string[]) => GraphQLInputType | undefined, prefix: readonly string[] = [],
  ): string {
    // A key tested with `in` (`PRESENCE`) is copied only when it is there, so `in` finds the same.
    const tested = new Set(paths.filter((path) => path.length === 1 && path[0]!.startsWith(PRESENCE)).map((path) => path[0]!.slice(PRESENCE.length)));
    const ends = new Set(paths.filter((path) => path.length === 1 && !path[0]!.startsWith(PRESENCE)).map((path) => path[0]!));
    for (const key of tested) ends.add(key);
    const deeper = new Map<string, string[][]>();
    for (const [head, ...rest] of paths) {
      if (!rest.length || ends.has(head!)) continue;
      if (!deeper.has(head!)) deeper.set(head!, []);
      deeper.get(head!)!.push(rest);
    }
    // A name that is not an identifier (`'max-limit'`), and `__proto__`, which a literal would make the prototype.
    const plain = (name: string) => /^[A-Za-z_$][\w$]*$/.test(name) && name !== '__proto__';
    const heads = [...new Set(paths.map((path) => (path[0]!.startsWith(PRESENCE) ? path[0]!.slice(PRESENCE.length) : path[0]!)))];
    const entries = heads.map((head) => {
      // `flags[key]`: the key is an expression, evaluated where the call is made like the copy.
      const computed = head.startsWith(COMPUTED_KEY) ? head.slice(COMPUTED_KEY.length) : undefined;
      // `this.#offset` is read as it is, and kept under the key "#offset", which the read reads (see `capturesEdit`).
      const member = computed !== undefined ? `${base}[${computed}]` : plain(head) || head.startsWith('#') ? `${base}.${head}` : `${base}[${JSON.stringify(head)}]`;
      const key = computed !== undefined ? `[${computed}]` : plain(head) ? head : `[${JSON.stringify(head)}]`;
      // A field argument that is an input object or a list: copied as deep as the query reads it (see `inputCopy`).
      const leaf = ends.has(head) ? this.inputCopy(member, typeAt?.([...prefix, head])) : undefined;
      const entry = `${key}: ${leaf ?? this.capturedCopy(member, deeper.get(head)!, typeAt, [...prefix, head])}`;
      if (!tested.has(head)) return entry;
      const name = computed ?? (head.startsWith('#') ? head : JSON.stringify(head));
      return `...(${name} in ${base} ? { ${entry} } : {})`;
    });
    const copy = `${base} == null ? ${base} : { ${entries.join(', ')} }`;
    return /[.[]/.test(base) ? `(${copy})` : copy;
  }

  /** An identifier that names a value where it stands: not a property name, a key or a label. */
  protected isValueReference(node: Ast.Node): boolean {
    const k = this.kind;
    const parent = node.parent;
    if (!parent) return false;
    if (parent.kind === k.PropertyAccessExpression) return !same((parent as Ast.PropertyAccessExpression).name, node);
    if (parent.kind === k.PropertyAssignment) return !same((parent as Ast.PropertyAssignment).name, node);
    // A name declared is not one read; what it is initialized with, or defaults to, is.
    if (parent.kind === k.BindingElement) {
      return !same((parent as Ast.BindingElement).name, node) && !same((parent as Ast.BindingElement).propertyName, node);
    }
    if (parent.kind === k.VariableDeclaration || parent.kind === k.Parameter || parent.kind === k.MethodDeclaration ||
        parent.kind === k.PropertyDeclaration || parent.kind === k.PropertySignature || parent.kind === k.GetAccessor || parent.kind === k.SetAccessor) {
      return !same((parent as Ast.VariableDeclaration).name, node);
    }
    if (parent.kind === k.LabeledStatement || parent.kind === k.BreakStatement || parent.kind === k.ContinueStatement) return false;
    if (parent.kind === k.TypeReference || parent.kind === k.QualifiedName || parent.kind === k.TypeQuery) return false;
    if (parent.kind === k.JsxAttribute) return false;
    return true;
  }

  /** A binding that can hold another value later: declared with `let` or `var`, or a parameter. */
  private isMutableBinding(declaration: Ast.Node): boolean {
    const k = this.kind;
    if (declaration.kind === k.Parameter) return true;
    if (declaration.kind !== k.VariableDeclaration && declaration.kind !== k.BindingElement) return false;
    let node: Ast.Node | undefined = declaration;
    while (node && node.kind === k.BindingElement) node = node.parent?.parent;
    if (node?.kind === k.Parameter) return true;
    if (node?.kind !== k.VariableDeclaration) return false;
    return !this.isConstName((declaration as Ast.VariableDeclaration).name);
  }

  /** Hands an ad-hoc query's read the values its call captured: `(query) =>` becomes `(query, { limit }) =>`. */
  private capturesEdit(callback: FnNode): Edit[] {
    const captured = this.adhocCaptures(callback);
    const first = callback.parameters[0];
    if (!captured.length || !first) return [];
    const object = `{ ${captured.map(({ name }) => name).join(', ')} }`;
    // `this.limit` reads the copy: `$tactiqlThis.limit`.
    const copied = this.thisReads.get(keyOf(callback));
    const renamed: Edit[] = (copied?.nodes ?? []).map((node) => ({ start: node.getStart(this.sourceFile), end: node.end, text: copied!.name }));
    // A private name of the copy is a key of it: `this.#offset` reads `$tactiqlThis["#offset"]`, `#offset in this` is `"#offset" in $tactiqlThis`.
    const k = this.kind;
    for (const node of copied?.nodes ?? []) {
      let at = node;
      while (at.parent && this.isWrapper(at.parent)) at = at.parent;
      const parent = at.parent;
      if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, at) &&
          (parent as Ast.PropertyAccessExpression).name.kind === k.PrivateIdentifier) {
        const name = (parent as Ast.PropertyAccessExpression).name;
        const optional = this.sourceFile.text.slice(at.end, name.getStart(this.sourceFile)).includes('?.');
        renamed.push({ start: at.end, end: name.end, text: `${optional ? '?.' : ''}[${JSON.stringify(this.text(name))}]` });
      } else if (parent?.kind === k.BinaryExpression && (parent as Ast.BinaryExpression).operatorToken.kind === k.InKeyword &&
          same((parent as Ast.BinaryExpression).right, at) && (parent as Ast.BinaryExpression).left.kind === k.PrivateIdentifier) {
        const left = (parent as Ast.BinaryExpression).left;
        renamed.push({ start: left.getStart(this.sourceFile), end: left.end, text: JSON.stringify(this.text(left)) });
      }
    }
    const before = this.sourceFile.text.slice(callback.getStart(this.sourceFile), first.getStart(this.sourceFile));
    // `query => ...`, without parentheses.
    if (!before.includes('(')) return [{ start: first.getStart(this.sourceFile), end: first.end, text: `(${this.text(first)}, ${object})` }, ...renamed];
    return [{ start: first.end, end: first.end, text: `, ${object}` }, ...renamed];
  }
}

