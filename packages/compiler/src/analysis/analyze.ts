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
 * 23. `fragment-spreads.ts`, `FragmentSpreads`: passing data into another function: the
 *    function a call or JSX element runs (`calleeFunction`), actions, props and children, and
 *    the values a holder keeps.
 * 24. This file, `ModuleAnalysis`: everything else.
 *
 * Modules moved out of this file without a class: `module-names.ts` (the names a module's
 * operations and fragments start with), `node-keys.ts` (identities of nodes across the
 * program), `analysis-types.ts` (the analysis's own types), `analysis-results.ts` (what it
 * hands the compiler, the linker and `tactiql why`), `analyze-tables.ts` (constant tables),
 * `analyze-functions.ts` (pure helpers), `analyze-messages.ts` (what its diagnostics say),
 * `builtins.ts` (the language's built-ins as the analysis knows them).
 */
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
import type { Ast, Sync } from '../checker/backend.ts';
import { CONNECT, DEFINE_PAGES, DEFINE_QUERY, START_QUERY } from '../schema/codegen.ts';
import { codes, type Code, type Diagnostic } from '../diagnostics/diagnostics.ts';
import type { KeyRefusal, KeyRefusalCause } from '../link/link.ts';
import type { FieldWriteCycles } from './field-writes.ts';
import { alternatives, listed, MUTATION_OPTIONS, optimisticShape, patchShape, readOptions, refetchOption, type ListOptionsHost, type OptimisticHost } from './optimistic.ts';
import {
  artifactBinding,
  walkSelectionSets,
  type Condition,
  type FragmentIR,
  type OperationIR,
  type SelectionSet,
  type VariableDef,
  type AmbientBinding,
  type AmbientSource,
  ambientBindingKey,
  KEYS_PROP,
  LATER_PROP,
} from '../ir.ts';
import { graphqlName, moduleNameOf } from '../project/module-names.ts';
import { keyOf, same } from '../shared/node-keys.ts';
import { FragmentSpreads } from './fragment-spreads.ts';
import type {
  AmbientRead, AnalysisHost, CallLike,
  Capture, CheckedRead, FnNode, Narrowing,
  OperationMeta,
} from './analysis-types.ts';
import {
  checkedPaths, lookupText, outermost,
  simplifyGuards,
  within,
} from './analyze-functions.ts';
import {
  AGAIN_BINDING, COMPUTED_KEY, HELD_BINDING, IS_TEMPORARY_BINDING, KEYS_BINDING, OWN_BINDING, REPORTED,
  NO_KEYS, OPERATION_ENTRIES,
  PAGE_PARAM, PRESENCE, RECEIVER_BINDING, THIS_BINDING, VERIFY_BINDING,
  WATCHED_IMPORTS,
} from './analyze-tables.ts';
import type {
  Edit, KeySites, KeyRewrites, Binders, Consumer, LaterSite,
} from './analysis-results.ts';

export { laterRefusal } from './analyze-messages.ts';
export { moduleNameOf, moduleNamesFor, moduleParts } from '../project/module-names.ts';
export { same } from '../shared/node-keys.ts';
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

export class ModuleAnalysis extends FragmentSpreads {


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
  /** The imports compiled code adds for ambient values, by binding (see `ambientName`). */
  private ambientImported = new Map<string, { name: string; from: string; specifier: string }>();

  constructor(host: AnalysisHost, sourceFile: Ast.SourceFile, writeCycles: FieldWriteCycles) {
    super(host, sourceFile);
    this.writeCycles = writeCycles;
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
          // `[rows[0], holder.picked] = [first, second]` (see `storeInPattern`).
          if (this.isAssignment(binary) && (target.kind === k.ArrayLiteralExpression || target.kind === k.ObjectLiteralExpression) && /[.[]/.test(this.text(target).slice(1))) stores.push(binary);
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
   * The names read here of schema data that are the app's own and may be missing (`Todo & { highlight?: boolean }`; those of
   * a structural type data is handed to, `{ text: string; highlight?: boolean }`, are found at the hand-over, see
   * `selectExpected`): no type of the schema has a field of the name, so no query lacks it. The runtime's development guard
   * is told, and lets them read `undefined` as production does (see `verifyDeclarations`). A name some other type has is not
   * told: the guard could not tell that type's missing field from it.
   */
  private collectOwnFields(accesses: readonly Ast.Node[], bindings: readonly Ast.BindingElement[]): void {
    const collect = (name: string | undefined, receiver: Ast.Node, value: Ast.Node | undefined) => {
      if (name === undefined || this.schema.isFieldName(name) || this.ownFields.has(name) || !this.facts.direct(this.typeAt(receiver)).length) return;
      if (!value || this.allowsUndefined(this.typeAt(value))) this.ownFields.add(name);
    };
    for (const access of accesses) {
      if (!this.notReads.has(keyOf(access))) for (const name of this.accessNames(access)) collect(name, (access as Ast.PropertyAccessExpression).expression, access);
    }
    // (One with a default is typed without `undefined`.)
    for (const binding of bindings) collect(this.nameOfProperty(binding.propertyName ?? binding.name), binding.parent, binding.initializer ? undefined : binding.name);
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
        (type.flags & objectLike && this.accessNames(access).some((name) => this.schema.isFieldName(name))) ||
        this.takenForNull((access as Ast.PropertyAccessExpression).expression, type) ||
        // (Data cast to a record and read by a key the compiler cannot tell: TACTIQL1013, see `castFromData`.)
        (access.kind === this.kind.ElementAccessExpression && type.flags & objectLike &&
          this.literalKey((access as Ast.ElementAccessExpression).argumentExpression) === undefined && this.castFromData((access as Ast.ElementAccessExpression).expression));
    });
    this.prefetchSymbols(followed.map((access) => this.rootOf(access)));
    for (const access of followed) {
      if (this.notReads.has(keyOf(access))) continue;
      const { targets, why, lost } = this.resolve(access);
      // A read of schema data that was lost and not said: never to be left so, whatever kept it from being said where it was found.
      if (targets.length || !why || why === REPORTED || this.provenance.has(keyOf(access))) continue;
      const receiver = (access as Ast.PropertyAccessExpression).expression;
      const [name] = this.accessNames(access);
      if (name !== undefined && this.facts.direct(this.typeAt(receiver)).some((typename) => this.schema.field(typename, name))) this.untraceable(receiver, why, access, name, lost);
    }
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
    this.collectOwnFields(accesses, bindings);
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
    this.checkAnyState(calls);
    for (const call of calls) this.spreadsFor(call);
    for (const tagged of tags) this.spreadsForTag(tagged);
    for (const store of stores) this.storeInProperty(store);
    for (const call of calls) if (this.isCallLike(call)) this.putIntoContainer(call);
    for (const call of calls) if (call.kind === this.kind.CallExpression) this.handedPropList(call as Ast.CallExpression);
    this.checkPutsUnseen();
    this.diagnostics.push(...this.elementPropErrors());
    this.sinkFlows(flows);
    this.checkAnnotatedValues(collected.flows);
    this.checkErasures(casts);
    this.checkAnyTyped(casts);
    this.reportAnyInside();
    this.checkAnyCalls(calls);
    this.checkHandedSetters();
    this.checkUntypedCalls(calls, tags);
    this.checkUntypedTags(calls);
    this.checkUndeclaredProps(calls);
    this.checkIndirectCalls(calls);
    this.checkMemoComparators(calls);
    this.checkWholeReads(calls);
    this.checkWholeReadersHanded(calls);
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
            `Two functions in this module produce the fragment "${fragment.name}". Rename one of them.`, { recipe: 'rename' });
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
    this.checkClassMethods();
    this.dropOptimisticShapes();
    this.groupUntraced();
    this.groupKept();
    return this;
  }

  /**
   * An optimistic value that spreads the data (`{ optimistic: { ...todo, name } }`) is TACTIQL1070, whose fix is to write its
   * fields. The value is also checked against the generated optimistic type as data handed to a structural parameter, which
   * says what is not true of it (TACTIQL1016 for a field nothing reads, TACTIQL1017 for its nesting): those go.
   */
  private dropOptimisticShapes(): void {
    const spread = this.diagnostics.filter((diagnostic) => diagnostic.code === codes.optimisticLiteral);
    if (!spread.length) return;
    const shape = (diagnostic: Diagnostic) => (diagnostic.code === codes.structuralArguments || diagnostic.code === codes.structuralDepth) &&
      spread.some((each) => each.file === diagnostic.file && diagnostic.start <= each.start && each.end <= diagnostic.end);
    if (!this.diagnostics.some(shape)) return;
    this.diagnostics.splice(0, this.diagnostics.length, ...this.diagnostics.filter((diagnostic) => !shape(diagnostic)));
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

  /** Whether an expression of this module is an array or a tuple, possibly null. */
  isListAt(node: Ast.Node): boolean {
    return this.isListType(this.typeAt(node));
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

  /** What compiled code that `rewrites(..., true)` returned declares at the top of the module. */
  verifyDeclarations(runtime: string): string {
    const from = JSON.stringify(runtime);
    const names = [
      ...(this.checked().length ? [`verifyArguments as ${this.binding(VERIFY_BINDING)}`] : []),
      ...(this.checksHeld ? [`verifyHeld as ${this.binding(HELD_BINDING)}`] : []),
    ];
    let out = names.length ? `import { ${names.join(', ')} } from ${from};` : '';
    if (this.holdsReceiver) out += `let ${this.binding(RECEIVER_BINDING)};`;
    if (this.ownFields.size) {
      const tell = this.binding(OWN_BINDING);
      out += `import { ownFields as ${tell} } from ${from};${tell}(${[...this.ownFields].sort().map((name) => JSON.stringify(name)).join(', ')});`;
    }
    return out;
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
  protected isPrimitiveValue(node: Ast.Node): boolean {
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

