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
 * 21. `package-forms.ts`, `PackageForms`: the forms a package makes of schema data
 *    (react-hook-form's `useForm`): what a form holds, its paths and keys, and the inputs and
 *    handlers that read it.
 * 22. `callbacks.ts`, `Callbacks`: functions handed to project code that calls them with schema
 *    data: parameter paths, registries, the functions a value may be, member implementations
 *    and writes.
 * 23. This file, `ModuleAnalysis`: everything else.
 *
 * Modules moved out of this file without a class: `module-names.ts` (the names a module's
 * operations and fragments start with), `node-keys.ts` (identities of nodes across the
 * program), `analysis-types.ts` (the analysis's own types), `analysis-results.ts` (what it
 * hands the compiler, the linker and `tactiql why`), `analyze-tables.ts` (constant tables),
 * `analyze-functions.ts` (pure helpers), `analyze-messages.ts` (what its diagnostics say),
 * `builtins.ts` (the language's built-ins as the analysis knows them).
 */
import { isOwnPackagePath, tactiqlPackageOf } from './own-packages.ts';
import { dirname, relative } from 'node:path';
import {
  getNullableType,
  isInputObjectType,
  isListType,
  parseType,
  print,
  typeFromAST,
  type GraphQLField,
  type GraphQLInputObjectType,
  type GraphQLInputType,
} from 'graphql';
import type { Ast, Sync } from './backend.ts';
import { CONNECT, DEFINE_PAGES, DEFINE_QUERY, ERRORS_OF, IS_REFRESHING, IS_STALE, LATER, REFETCH, START_PAGES, START_QUERY, USE_ACTION } from './codegen.ts';
import { codes, type Code, type Diagnostic } from './diagnostics.ts';
import type { KeyRefusal, KeyRefusalCause } from './link.ts';
import type { FieldWriteCycles } from './field-writes.ts';
import { alternatives, listed, MUTATION_OPTIONS, optimisticShape, patchShape, readOptions, refetchOption, type ListOptionsHost, type OptimisticHost } from './optimistic.ts';
import {
  artifactBinding,
  mergeCondition,
  walkSelectionSets,
  type Condition,
  type FragmentIR,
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
  ITEM_RESULTS,
  MAP_READS,
  OBJECT_MUTATORS,
  REFLECT_MUTATORS,
} from './builtins.ts';
import { graphqlName, moduleNameOf } from './module-names.ts';
import { keyOf, same } from './node-keys.ts';
import { Callbacks } from './callbacks.ts';
import type {
  AmbientRead, AnalysisHost, CallLike,
  Capture, CheckedRead, FnNode, Input, Narrowing,
  OperationMeta, ParamPath, PropertyValues,
  Target, Value, SinkContext,
} from './analysis-types.ts';
import {
  checkedPaths, lookupText, outermost,
  passedKey, simplifyGuards,
  within,
} from './analyze-functions.ts';
import {
  AGAIN_BINDING, COMPUTED_KEY, ELEMENT, HELD_BINDING, IS_TEMPORARY_BINDING, KEYS_BINDING,
  NO_KEYS, OPERATION_ENTRIES,
  PAGE_PARAM, PICKED_ELEMENT, PRESENCE, RECEIVER_BINDING, REPORTED, SAME_ELEMENTS,
  THIS_BINDING, UNKNOWN_PASSED, VERIFY_BINDING,
  WATCHED_IMPORTS,
} from './analyze-tables.ts';
import { laterRefusal, typeImport } from './analyze-messages.ts';
import type {
  Slot, Entry, Edit, KeySites, KeyRewrites, Binders, Consumer, LaterSite,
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

export class ModuleAnalysis extends Callbacks {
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
  /** Completed summaries live with the module. Recursion can cross into any module of this compiler. */
  protected readonly writeCycles: FieldWriteCycles;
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
  private variableNames = new Map<Ast.VariableDeclaration, Ast.Node[] | undefined>();
  /** Declarations whose uses are being checked for writes in this module (see `listWrite`). */
  private checkingListWrites = new Set<string>();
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

  protected isActionRun(declaration: Ast.Node | undefined): boolean {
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
  protected isUseAction(call: Ast.CallExpression): boolean {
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
  protected transparentlyWrapped(call: Ast.CallExpression): Ast.Node | undefined {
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
  protected wrapperOf(expression: Ast.Node): { call: string; wrapped: string } | undefined {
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
  protected isIterable(node: Ast.Node): boolean {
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
  protected objectValues(object: Ast.Node, depth: number): PropertyValues {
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
  protected constMapEntries(receiver: Ast.Node): { pairs: { pair: Ast.Node; key: string | undefined; parts: readonly Ast.Node[] }[] } | PropertyValues | undefined {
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
  protected pickedValues(node: Ast.Node, depth: number): PropertyValues | undefined {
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
  protected importedRegistry(declaration: Ast.Node): Ast.Node | undefined {
    const literal = this.importedLiteral(declaration);
    return literal && !this.host.listWriter(declaration as Ast.VariableDeclaration) ? literal : undefined;
  }

  /** The list or object literal a `const` of another module of the project holds, whether or not code changes or hands it on. */
  protected importedLiteral(declaration: Ast.Node): Ast.Node | undefined {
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
  protected changedAt(name: string, writer: Ast.Node, items: boolean): string {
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
  protected assignedWrite(variable: Ast.VariableDeclaration, own = false): Ast.Node | undefined {
    const references = this.namesOf(variable);
    return references ? this.assignedThrough(references, 0, own) : variable;
  }

  /**
   * Whether a call of the project may write into what it is passed at `index`: a function it runs writes through that
   * parameter (`held.read = ...`), or it runs a value the compiler cannot follow to each function. Not a library's.
   */
  protected writesThrough(call: Ast.CallExpression | Ast.NewExpression, index: number): boolean {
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
  protected tagComponent(element: Ast.JsxOpeningLikeElement): { fn: FnNode | undefined; packaged: boolean } {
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
  protected spreadItems(expression: Ast.Node, depth = 0): Ast.Node[] | undefined {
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
  protected laterAround(node: Ast.Node): Ast.JsxElement | undefined {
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
  protected followedByName(node: CallLike, value: Ast.Node, fn: FnNode): boolean {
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
  protected followHanded(node: CallLike, input: Input, fn: FnNode, entry: Entry | undefined, targets: readonly Target[], expression: Ast.Node,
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
  protected rowTargets(value: Value): readonly Target[] {
    return value.targets.length ? value.targets : this.boxedTargets(value, 0);
  }

  /** The item type of a list that is not a tuple (`Todo[]`, `readonly unknown[]`), else undefined. */
  protected listItem(type: Sync.Type): Sync.Type | undefined {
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
  protected looseAt(given: Sync.Type, own: Sync.Type, depth: number): boolean {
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
  protected selectHanded(node: CallLike, rows: readonly Target[], handed: Sync.Type, own: Sync.Type, fn: FnNode, entry: Entry | undefined,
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

