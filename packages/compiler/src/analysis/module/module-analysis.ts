/**
 * A module's analysis: `ModuleAnalysis` follows what each component and function reads and
 * writes the operations from it. This class drives it (`run`) and is the top of a chain: each
 * file of this folder and the ones beside it holds one subject as a class that extends the one
 * before it, and declares what it calls further up as abstract members. ARCHITECTURE.md, beside
 * `src`, says which folder holds what, and in which order they build on each other.
 */
import { print } from 'graphql';
import type { Ast } from '../../checker/backend.ts';
import { START_QUERY } from '../../schema/codegen.ts';
import { codes, type Diagnostic } from '../../diagnostics/diagnostics.ts';
import type { FieldWriteCycles } from '../field-writes.ts';
import { alternatives } from '../optimistic.ts';
import { walkSelectionSets, type Condition, type OperationIR, type SelectionSet } from '../../ir.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { AnalysisHost, CallLike, FnNode } from '../analysis-types.ts';
import { simplifyGuards } from '../analyze-functions.ts';
import { REPORTED } from '../analyze-tables.ts';
import { CompiledCalls } from './compiled-calls.ts';
import { mergeSelections, placeFree, selectionsClash } from '../operations/shared-subscriptions.ts';
import { printArguments } from '../../shared/print.ts';

export class ModuleAnalysis extends CompiledCalls {
  private ran = false;
  /** Completed summaries live with the module. Recursion can cross into any module of this compiler. */
  protected readonly writeCycles: FieldWriteCycles;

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
    const tests: Ast.Node[] = [];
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
          if (binary.operatorToken.kind === k.InKeyword) tests.push(binary);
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

    this.collected = { accesses, bindings, stores, calls, tags, flows, casts, tests };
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
    const { accesses, bindings, stores, calls, tags, casts, tests } = collected;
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
    this.checkPresence([...tests, ...calls]);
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
    this.checkFieldCalls(calls);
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
    this.shareSubscriptions();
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
   * Calls of one subscription field with the same arguments in one function (a component, a hook) are one operation:
   * urql runs one stream for a document and its variables, and two calls would otherwise send two documents, which
   * select what each call reads. The later call's selection goes into the first's, and the later call takes its
   * name and is compiled with its artifact; each call keeps its reducer, its options and its place among the hooks.
   * Strict, since a wrong match would be a request the code did not ask for: the same printed arguments, variables
   * of the same text from the same declarations, nothing selected that a call computes where it is (a condition, a
   * value handed to a component), no `context` of a call's own (urql would send the first call's), and `insert`,
   * `remove` or `refetch` with list checks in at most one of them. Anything else stays an operation of its own.
   * Names stay as they were given: a call that joins another leaves its number unused, so the others keep theirs.
   */
  private shareSubscriptions(): void {
    const groups = new Map<string, OperationIR[]>();
    for (const operation of this.operations) {
      const key = this.sharingKey(operation);
      if (key === undefined) continue;
      const group = groups.get(key);
      if (group) group.push(operation);
      else groups.set(key, [operation]);
    }
    for (const [leader, ...followers] of groups.values()) {
      for (const follower of followers) {
        if (!this.sameSources(leader!, follower) || selectionsClash(leader!.set, follower.set)) continue;
        if (hasListChecks(leader!) && hasListChecks(follower)) continue;
        this.joinOperation(leader!, follower);
      }
    }
  }

  /** What makes two subscription calls one operation (see `shareSubscriptions`); undefined for a call that keeps its own. */
  private sharingKey(operation: OperationIR): string | undefined {
    const meta = this.operationMeta.get(operation);
    const executor = meta?.executor;
    if (operation.operation !== 'subscription' || !meta?.boundary || !executor || executor.passthrough) return undefined;
    const { call } = meta;
    if (call.arguments.some((arg) => arg.kind === this.kind.SpreadElement)) return undefined;
    // `field(args, reducer, options)`, leaving out what is not given: anything after the options is not the runtime's.
    const at = (executor.field.args.length ? 1 : 0) + (executor.reducer ? 1 : 0);
    if (call.arguments.length > at + 1 || !this.optionsShared(call.arguments[at])) return undefined;
    if (operation.variables.some((variable) => !this.variableNodes.has(variable)) || !placeFree(operation.set)) return undefined;
    const root = [...operation.set.fields.values()][0];
    const variables = operation.variables.map((variable) =>
      [variable.name, variable.type, variable.expr, variable.default ?? null, variable.ambient ? [variable.ambient.template, variable.ambient.bindings] : null]);
    return JSON.stringify([keyOf(meta.boundary), this.text(executor.receiver), executor.field.name, root ? printArguments(root.args) : '', variables]);
  }

  /** Options a call can share a stream with: none, or an object literal of named options without `context`. */
  private optionsShared(options: Ast.Node | undefined): boolean {
    const k = this.kind;
    const value = options && this.skipOuter(options);
    if (!value || (value.kind === k.Identifier && (value as Ast.Identifier).text === 'undefined')) return true;
    if (value.kind !== k.ObjectLiteralExpression) return false;
    return (value as Ast.ObjectLiteralExpression).properties.every((property) => {
      if (property.kind === k.SpreadAssignment) return false;
      const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
      return name !== undefined && name !== 'context';
    });
  }

  /** Whether each variable of two calls is computed from the same values: the same text (`sharingKey`), from the same declarations. */
  private sameSources(a: OperationIR, b: OperationIR): boolean {
    const k = this.kind;
    const alike = (x: Ast.Node, y: Ast.Node): boolean => {
      const left = this.skipOuter(x);
      const right = this.skipOuter(y);
      if (left.kind !== right.kind) return false;
      switch (left.kind) {
        case k.Identifier:
        case k.ShorthandPropertyAssignment: {
          const name = (node: Ast.Node) => (node.kind === k.ShorthandPropertyAssignment ? (node as Ast.ShorthandPropertyAssignment).name : node);
          const declaration = this.declarationOf(name(left));
          return !!declaration && same(declaration, this.declarationOf(name(right)));
        }
        case k.PropertyAccessExpression:
          return alike((left as Ast.PropertyAccessExpression).expression, (right as Ast.PropertyAccessExpression).expression);
        case k.ThisKeyword:
        case k.StringLiteral:
        case k.NumericLiteral:
        case k.NoSubstitutionTemplateLiteral:
        case k.TrueKeyword:
        case k.FalseKeyword:
        case k.NullKeyword:
          return true;
        default:
          return false;
      }
    };
    return a.variables.length === b.variables.length &&
      a.variables.every((variable, index) => alike(this.variableNodes.get(variable)!, this.variableNodes.get(b.variables[index]!)!));
  }

  /** A later call's operation joins the first's (see `shareSubscriptions`). */
  private joinOperation(leader: OperationIR, follower: OperationIR): void {
    mergeSelections(leader.set, follower.set);
    if (hasListChecks(follower)) {
      for (const key of LIST_CHECKS) (leader as unknown as Record<string, unknown>)[key] = follower[key];
    }
    // What was recorded under its name (checked reads, argument sites) is the shared operation's now.
    const from = follower.name;
    for (const read of this.checkedReads.values()) {
      const places = read.roots.get(from);
      if (places) {
        read.roots.delete(from);
        const kept = read.roots.get(leader.name);
        if (kept) for (const place of places) kept.add(place);
        else read.roots.set(leader.name, places);
      }
      const paths = read.rootPaths.get(from);
      if (paths) {
        read.rootPaths.delete(from);
        if (!read.rootPaths.has(leader.name)) read.rootPaths.set(leader.name, paths);
      }
    }
    for (const site of this.argumentSites) if (site.root.kind === 'operation' && site.root.name === from) site.root = { kind: 'operation', name: leader.name };
    follower.name = leader.name;
    follower.sharedWith = leader;
    this.operations.splice(this.operations.indexOf(follower), 1);
    this.sharedCalls.push(follower);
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
}

/** What a subscription call's `insert` and `remove` give its operation: one call's per operation (see `shareSubscriptions`). */
const LIST_CHECKS = ['changesLists', 'eventRefetch', 'inserts', 'removeLists', 'removeCall', 'removeFromFeed', 'removeFeeds', 'entities'] as const;

const hasListChecks = (operation: OperationIR): boolean => LIST_CHECKS.some((key) => operation[key] !== undefined);
