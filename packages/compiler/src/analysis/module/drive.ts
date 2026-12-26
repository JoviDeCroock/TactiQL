/**
 * Runs a module's analysis (`run`): collects what the module holds, follows every read, selects the
 * fields, and reports what cannot be followed. ARCHITECTURE.md, beside `src`, says where the rest is.
 */
import type { Ast } from '../../checker/backend.ts';
import { START_QUERY } from '../../schema/codegen.ts';
import { codes, type Diagnostic } from '../../diagnostics/diagnostics.ts';
import { walkSelectionSets, type Condition, type OperationIR, type SelectionSet } from '../../ir.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { CallLike, FnNode } from '../analysis-types.ts';
import { simplifyGuards } from '../analyze-functions.ts';
import { REPORTED } from '../analyze-tables.ts';
import { mergeSelections, placeFree, selectionsClash } from '../operations/shared-subscriptions.ts';
import { printArguments } from '../../shared/print.ts';
import type { ModuleAnalysis } from './module-analysis.ts';
import { addVariable } from '../hoisting/page-parameters.ts';
import { noteGuardVariable } from '../hoisting/root-guards.ts';
import { checkAnyTyped, checkWholeReadersHanded, isFlowPosition, sinkFlows } from '../positions/flow-positions.ts';
import { checkThrown } from '../positions/thrown-data.ts';
import { declarationOf, nameNodeOf, prefetchReceivers, prefetchSignatures, prefetchSymbols, primitiveOnly, rootOf, typeAt } from '../checker-access.ts';
import { callOf, diagnosticAt, isCallLike, isFunctionLiteral, literalKey, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { isAssignment } from '../bindings/assignments.ts';
import { operationFor } from '../operations/operation-starts.ts';
import { promiseTyped } from '../operations/promises.ts';
import { allowsUndefined, spreadDefaults, storeInProperty } from '../packages/selected-types.ts';
import { accessNames, nameOfProperty } from '../module-syntax.ts';
import { callInputs, prefetchLocations, spreadsFor } from '../spreads/call-spreads.ts';
import { checkGeneratedImports } from './compiled-imports.ts';
import { checkApiMethods, checkExecutorUses } from '../provenance.ts';
import { takenForNull } from '../resolution/null-reads.ts';
import { castFromData } from '../resolution/expressions.ts';
import { resolve } from '../resolution/traced-values.ts';
import { untraceable } from '../resolution/untraced-reasons.ts';
import { selectField } from '../selections.ts';
import { resolveBindingElement } from '../bindings/variables.ts';
import { checkPresence } from '../resolution/presence-tests.ts';
import { checkAnyState, checkHandedSetters, reportAnyInside } from '../packages/any-places.ts';
import { spreadsForTag } from '../spreads/tag-spreads.ts';
import { checkPutsUnseen, elementPropErrors, handedPropList, putIntoContainer } from '../packages/filled-containers.ts';
import { ownLooseMembers } from '../packages/unnamed-members.ts';
import { checkAnnotatedValues, checkAnyCalls, checkUndeclaredProps, checkUntypedCalls, checkUntypedTags } from '../positions/untyped-calls.ts';
import { checkErasures } from '../positions/erased-types.ts';
import { checkIndirectCalls } from '../callbacks/call-inputs.ts';
import { checkFieldCalls } from '../resolution/field-calls.ts';
import { checkMemoComparators } from '../callbacks/function-values.ts';
import { checkWholeReads } from '../callbacks/whole-reads.ts';
import { summaryOf } from '../returns/summaries.ts';
import { ensureConsumers, spreadConsumers } from '../returns/consumers.ts';
import { ensureContextReaders, spreadContextReaders } from '../contexts/context-readers.ts';
import { checkAddedMembers, checkSignalSites, ensureSignalReaders } from '../queries-as-signals.ts';
import { checkContextUses } from '../contexts/context-uses.ts';
import { spreadReducer } from '../operations/reducer-calls.ts';
import { checkPages } from '../resolution/pages-data.ts';
import { keyedPath } from '../operations/pages-operations.ts';
import { checkDefinitionUses } from '../operations/definition-operations.ts';
import { checkPackageFills } from '../bindings/list-fills.ts';
import { checkLater } from '../spreads/later-parts.ts';
import { entryOf } from '../owners/entries.ts';
import { fragmentFor } from '../owners/owner-guards.ts';
import { checkSerialized } from '../packages/sinks.ts';
import { finalizeFragment } from '../places/fragment-guards.ts';
import { checkClassMethods, groupKept, groupUntraced } from '../resolution/kept-data.ts';

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

/** Turns conditions into `@include` variables once all reads of a module are known. */
function finalize(mod: ModuleAnalysis, operation: OperationIR): void {
  const variable = (cond: Condition): string | undefined => {
    if (!cond) return undefined;
    // Read on both sides of a condition (`b ? a.x : c.x`): always needed.
    const alternatives = simplifyGuards([...cond].map((part) => mod.conjuncts.get(part) ?? [part]));
    if (!alternatives) return undefined;
    const parts = alternatives.map((guards) => guards.join(' && ')).sort();
    const expr = parts.length === 1 ? parts[0]! : parts.map((part) => `(${part})`).join(' || ');
    // `!!(props.showAuthor)` reads best as `$showAuthor`.
    const simple = /^(!!?)\(([\w$.]+)\)$/.exec(expr);
    const hint = mod.guardNames.get(expr) ?? (simple ? `${simple[1] === '!' ? 'not_' : ''}${simple[2]!.split('.').pop()}` : 'include');
    const name = addVariable(mod, operation, hint, 'Boolean!', expr);
    noteGuardVariable(mod, operation, name, alternatives.flat().flatMap((part) => mod.guardSites.get(part) ?? []));
    return name;
  };
  const keyed = keyedFields(mod, operation.set, undefined);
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
export function keyedFields(mod: ModuleAnalysis, set: SelectionSet, inherited: readonly string[] | undefined): Map<SelectionSet, Set<string>> {
  const result = new Map<SelectionSet, Set<string>>();
  const visit = (set: SelectionSet, inherited: readonly string[] | undefined) => {
    const keys = inherited === undefined ? [] : mod.host.keyFieldsOf(set.type);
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
export function prepare(mod: ModuleAnalysis): NonNullable<ModuleAnalysis['collected']> {
  if (mod.collected) return mod.collected;
  mod.preparing = true;
  const k = mod.kind;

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
  const thrown: Ast.Node[] = [];
  const visit = (node: Ast.Node) => {
    if (isFlowPosition(mod, node)) flows.push(node);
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
      case k.ThrowStatement:
        thrown.push((node as Ast.ThrowStatement).expression);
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
        const name = nameNodeOf(mod, isCallLike(mod, call) ? call.expression : call.tagName);
        if (name) names.push(name);
        break;
      }
      case k.TaggedTemplateExpression: {
        tags.push(node as Ast.TaggedTemplateExpression);
        const name = nameNodeOf(mod, (node as Ast.TaggedTemplateExpression).tag);
        if (name) names.push(name);
        break;
      }
      case k.BinaryExpression: {
        const binary = node as Ast.BinaryExpression;
        const target = skipOuter(mod, binary.left);
        if (binary.operatorToken.kind === k.InKeyword) tests.push(binary);
        if (isAssignment(mod, binary) && (target.kind === k.PropertyAccessExpression || target.kind === k.ElementAccessExpression)) {
          stores.push(binary);
          typed.push(binary.right);
        }
        // `[rows[0], holder.picked] = [first, second]` (see `storeInPattern`).
        if (isAssignment(mod, binary) && (target.kind === k.ArrayLiteralExpression || target.kind === k.ObjectLiteralExpression) && /[.[]/.test(textOf(mod, target).slice(1))) stores.push(binary);
        break;
      }
      case k.FunctionDeclaration:
      case k.FunctionExpression:
      case k.ArrowFunction:
      case k.MethodDeclaration:
        mod.functions.push(node as FnNode);
        typed.push(...(node as FnNode).parameters);
        break;
    }
    node.forEachChild(visit);
  };
  mod.sourceFile.forEachChild(visit);
  prefetchSignatures(mod, calls);
  prefetchReceivers(mod, typed, names);

  mod.collected = { accesses, bindings, stores, calls, tags, flows, casts, tests, thrown };
  // Operations exist even when nothing is read from them yet.
  for (const call of calls) {
    if (call.kind === k.CallExpression) operationFor(mod, call as Ast.CallExpression);
  }
  // Once every mutation's promise was followed: what is left is said by type.
  for (const operation of mod.operations) {
    const meta = mod.operationMeta.get(operation);
    if (operation.operation === 'mutation' && meta?.executor) promiseTyped(mod, meta.call);
  }
  return mod.collected;
}

/** Where the analysis last asked the checker, for the watchdog's line about a slow request: the node's `pos` (before its trivia), or -1. */
export function askedAt(mod: ModuleAnalysis): number {
  return mod.lastAsked?.pos ?? -1;
}

/** Where the analysis was when the checker failed: the node it last asked about, or the start of the module. */
export function failurePlace(mod: ModuleAnalysis): { start: number; end: number } {
  const node = mod.lastAsked;
  return node ? { start: node.getStart(mod.sourceFile), end: node.end } : { start: 0, end: 0 };
}

/**
 * This analysis, not run, as the module whose analysis the checker failed (see `checker-failure.ts`): it compiles to
 * nothing, and its one diagnostic says why.
 */
export function markFailed(mod: ModuleAnalysis, at: { start: number; end: number }, message: string): ModuleAnalysis {
  mod.ran = true;
  mod.diagnostics.push(diagnosticAt(mod, 'error', codes.checkerFailed, at.start, at.end, message, { recipe: 'report-checker-failure' }));
  return mod;
}

/**
 * The names read here of schema data that are the app's own and may be missing (`Todo & { highlight?: boolean }`; those of
 * a structural type data is handed to, `{ text: string; highlight?: boolean }`, are found at the hand-over, see
 * `selectExpected`): no type of the schema has a field of the name, so no query lacks it. The runtime's development guard
 * is told, and lets them read `undefined` as production does (see `verifyDeclarations`). A name some other type has is not
 * told: the guard could not tell that type's missing field from it.
 */
function collectOwnFields(mod: ModuleAnalysis, accesses: readonly Ast.Node[], bindings: readonly Ast.BindingElement[]): void {
  const collect = (name: string | undefined, receiver: Ast.Node, value: Ast.Node | undefined) => {
    if (name === undefined || mod.schema.isFieldName(name) || mod.ownFields.has(name) || !mod.facts.direct(typeAt(mod, receiver)).length) return;
    if (!value || allowsUndefined(mod, typeAt(mod, value))) mod.ownFields.add(name);
  };
  for (const access of accesses) {
    if (!mod.notReads.has(keyOf(access))) for (const name of accessNames(mod, access)) collect(name, (access as Ast.PropertyAccessExpression).expression, access);
  }
  // (One with a default is typed without `undefined`.)
  for (const binding of bindings) collect(nameOfProperty(mod, binding.propertyName ?? binding.name), binding.parent, binding.initializer ? undefined : binding.name);
}

/**
 * TACTIQL1372: each read written in this module of a field the schema deprecates, by the schema type of what it reads
 * from, and each deprecated argument it sends. A field the compiler adds without a read here (a key field, one kept
 * for the cache) is not one; the snapshot shows those. Asks the checker nothing the reads have not asked.
 */
function checkDeprecatedReads(mod: ModuleAnalysis, accesses: readonly Ast.Node[], bindings: readonly Ast.BindingElement[]): void {
  const k = mod.kind;
  const sentence = (reason: string) => (/[.!?]$/.test(reason.trim()) ? reason.trim() : `${reason.trim()}.`);
  // An interface's own deprecation, else those of the types that implement it.
  const typesOf = (typenames: readonly string[], deprecated: (type: string) => boolean) => [...new Set(typenames.flatMap((typename) =>
    mod.schema.isAbstract(typename) && !deprecated(typename) ? mod.schema.possibleTypes(typename) : [typename]))];
  const said = (reasons: Map<string, string[]>) => [...reasons].map(([reason, coordinates]) =>
    `${coordinates.join(' and ')} ${coordinates.length > 1 ? 'are' : 'is'} deprecated: ${sentence(reason)}`).join(' ');
  const check = (node: Ast.Node, typenames: readonly string[], names: readonly string[]) => {
    for (const name of names) {
      const reasons = new Map<string, string[]>();
      for (const type of typesOf(typenames, (type) => mod.schema.field(type, name)?.deprecationReason != null)) {
        const reason = mod.schema.field(type, name)?.deprecationReason;
        if (reason != null) reasons.set(reason, [...(reasons.get(reason) ?? []), `${type}.${name}`]);
      }
      if (reasons.size) {
        const first = [...reasons.values()][0]![0]!;
        reportAt(mod, 'warning', codes.deprecatedRead, node, `${said(reasons)} Every read of it: tactiql why ${first}.`, { recipe: 'read-replacement' });
      }
      const call = callOf(mod, node);
      const literal = call?.arguments[0] && skipOuter(mod, call.arguments[0]);
      if (literal?.kind !== k.ObjectLiteralExpression) continue;
      for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
        const argument = property.kind === k.SpreadAssignment ? undefined : nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
        if (argument === undefined) continue;
        const sent = new Map<string, string[]>();
        for (const type of typesOf(typenames, () => false)) {
          const reason = mod.schema.field(type, name)?.args.find((each) => each.name === argument)?.deprecationReason;
          if (reason != null) sent.set(reason, [...(sent.get(reason) ?? []), `${type}.${name}`]);
        }
        if (!sent.size) continue;
        const fields = [...new Set([...sent.values()].flat())];
        const reason = [...sent.keys()].map(sentence).join(' ');
        reportAt(mod, 'warning', codes.deprecatedRead, property, `The argument "${argument}" of ${fields.join(' and ')} is deprecated: ${reason}`, { recipe: 'send-replacement' });
      }
    }
  };
  for (const access of accesses) {
    if (mod.notReads.has(keyOf(access))) continue;
    check(access, mod.facts.direct(typeAt(mod, (access as Ast.PropertyAccessExpression).expression)), accessNames(mod, access));
  }
  for (const binding of bindings) {
    const name = nameOfProperty(mod, binding.propertyName ?? binding.name);
    if (name !== undefined) check(binding, mod.facts.direct(typeAt(mod, binding.parent)), [name]);
  }
}

export function run(mod: ModuleAnalysis): ModuleAnalysis {
  if (mod.ran) return mod;
  mod.ran = true;
  const collected = prepare(mod);
  const { accesses, bindings, stores, calls, tags, casts, tests } = collected;
  const flows = collected.flows.filter((node) => node.kind !== mod.kind.ObjectLiteralExpression &&
    node.kind !== mod.kind.ArrayLiteralExpression && !isFunctionLiteral(mod, node) && !primitiveOnly(mod, node));
  prefetchLocations(mod, collected, flows);
  checkGeneratedImports(mod);
  checkExecutorUses(mod, accesses, bindings);
  checkApiMethods(mod, accesses, bindings);

  const { TypeFlags } = mod.host.backend.sync;
  const objectLike = TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection | TypeFlags.TypeParameter;
  const followed = accesses.filter((access) => {
    const type = typeAt(mod, (access as Ast.PropertyAccessExpression).expression);
    // Schema data may also be read through a structural type, a copy or an object
    // literal: reads of names that are fields somewhere are followed too.
    return mod.facts.direct(type).length > 0 ||
      (type.flags & objectLike && accessNames(mod, access).some((name) => mod.schema.isFieldName(name))) ||
      takenForNull(mod, (access as Ast.PropertyAccessExpression).expression, type) ||
      // (Data cast to a record and read by a key the compiler cannot tell: TACTIQL1013, see `castFromData`.)
      (access.kind === mod.kind.ElementAccessExpression && type.flags & objectLike &&
        literalKey(mod, (access as Ast.ElementAccessExpression).argumentExpression) === undefined && castFromData(mod, (access as Ast.ElementAccessExpression).expression));
  });
  prefetchSymbols(mod, followed.map((access) => rootOf(mod, access)));
  for (const access of followed) {
    if (mod.notReads.has(keyOf(access))) continue;
    const { targets, why, lost } = resolve(mod, access);
    // A read of schema data that was lost and not said: never to be left so, whatever kept it from being said where it was found.
    if (targets.length || !why || why === REPORTED || mod.provenance.has(keyOf(access))) continue;
    const receiver = (access as Ast.PropertyAccessExpression).expression;
    const [name] = accessNames(mod, access);
    if (name !== undefined && mod.facts.direct(typeAt(mod, receiver)).some((typename) => mod.schema.field(typename, name))) untraceable(mod, receiver, why, access, name, lost);
  }
  // The key fields of data handed to `remove` and `insert` are read by the runtime.
  for (const node of mod.keyReads) {
    const types = mod.facts.carried(typeAt(mod, node));
    const targets = resolve(mod, node).targets;
    if (!targets.length) continue;
    for (const key of new Set(types.flatMap((type) => mod.host.identityOf(type)))) selectField(mod, targets, types, key, node);
  }
  for (const binding of bindings) {
    const type = typeAt(mod, binding.parent);
    if (mod.facts.direct(type).length) resolveBindingElement(mod, binding);
    else if (type.flags & objectLike && mod.schema.isFieldName(nameOfProperty(mod, binding.propertyName ?? binding.name) ?? '')) {
      resolveBindingElement(mod, binding);
    }
  }
  checkPresence(mod, [...tests, ...calls]);
  checkDeprecatedReads(mod, followed, bindings);
  collectOwnFields(mod, accesses, bindings);
  // Callbacks are found by what a callee and the values handed to it are declared as
  // (see `callbackSlot`, `passCallbacks`, `bindCallbacks`): look those names up together.
  prefetchSymbols(mod, calls.flatMap((call) => {
    const callee = isCallLike(mod, call) ? call.expression : call.tagName;
    const expressions = [callee, ...callInputs(mod, call).inputs.filter((input) => !input.spread).map((input) => input.expression)];
    return expressions.flatMap((expression) => {
      const name = nameNodeOf(mod, expression);
      return name ? [name, rootOf(mod, expression)] : [];
    });
  }));
  checkAnyState(mod, calls);
  for (const call of calls) spreadsFor(mod, call);
  for (const tagged of tags) spreadsForTag(mod, tagged);
  for (const store of stores) storeInProperty(mod, store);
  for (const call of calls) if (isCallLike(mod, call)) putIntoContainer(mod, call);
  for (const call of calls) if (call.kind === mod.kind.CallExpression) handedPropList(mod, call as Ast.CallExpression);
  checkPutsUnseen(mod);
  mod.diagnostics.push(...elementPropErrors(mod));
  sinkFlows(mod, flows);
  checkThrown(mod, collected.thrown);
  checkAnnotatedValues(mod, collected.flows);
  checkErasures(mod, casts);
  checkAnyTyped(mod, casts);
  reportAnyInside(mod);
  checkAnyCalls(mod, calls);
  checkHandedSetters(mod);
  checkUntypedCalls(mod, calls, tags);
  checkUntypedTags(mod, calls);
  checkUndeclaredProps(mod, calls);
  checkIndirectCalls(mod, calls);
  checkFieldCalls(mod, calls);
  checkMemoComparators(mod, calls);
  checkWholeReads(mod, calls);
  checkWholeReadersHanded(mod, calls);
  for (const fn of mod.functions) spreadDefaults(mod, fn);
  // Callers may ask for these after this module is done; their reads belong here.
  for (const fn of mod.functions) if (fn.body) summaryOf(mod, fn);
  ensureConsumers(mod, calls);
  ensureContextReaders(mod, calls);
  ensureSignalReaders(mod);
  for (const fn of mod.functions) spreadConsumers(mod, fn);
  spreadContextReaders(mod, calls);
  checkContextUses(mod);
  for (const operation of mod.operations) if (operation.operation === 'subscription') spreadReducer(mod, operation);
  for (const operation of mod.operations) checkPages(mod, operation);
  for (const operation of mod.operations) if (mod.operationMeta.get(operation)?.keyed) keyedPath(mod, operation);
  checkDefinitionUses(mod, calls);
  checkSignalSites(mod);
  checkPackageFills(mod, calls);
  checkAddedMembers(mod);
  mod.diagnostics.push(...ownLooseMembers(mod));
  checkLater(mod, calls);

  // Every fragment a caller may spread has to exist, even when nothing is read.
  for (const fn of mod.functions) {
    const entry = entryOf(mod, fn);
    if (!entry) continue;
    for (const slot of entry.slots) {
      const existing = mod.fragments.get(slot.fragment);
      const fragment = fragmentFor(mod, fn, slot);
      if (existing && existing.start !== fn.getStart(mod.sourceFile)) {
        reportAt(mod, 'error', codes.duplicateName, fn,
          `Two functions in this module produce the fragment "${fragment.name}". Rename one of them.`, { recipe: 'rename' });
      }
    }
  }

  checkSerialized(mod);
  shareSubscriptions(mod);
  for (const operation of mod.operations) finalize(mod, operation);
  for (const fragment of mod.fragments.values()) finalizeFragment(mod, fragment);
  for (const operation of mod.operations) checkReadsSomething(mod, operation);
  // A list `insert.into` names by a read: the response key replaces the read (see `listOptions`).
  for (const { access, emit } of mod.keyedReads) {
    const id = keyOf(access);
    const alias = mod.aliasEdits.get(id);
    for (const part of [id, `${id}:call`, `${id}:close`]) mod.aliasEdits.delete(part);
    const key = alias && /^[A-Za-z_]\w*$/.test(alias.text) ? alias.text : undefined;
    // The variables its arguments are, where only queries read it: the runtime inserts into
    // the list whose query has the values the call passes. A fragment's are its arguments,
    // which each query names its own way: then the paths into the arguments where they are,
    // and the runtime reads the values the field has in the query's document.
    const read = mod.checkedReads.get(id);
    const same = read && read.key === key && read.paths.length > 0;
    const operations = same && [...read.roots.values()].every((places) => places.size === 0);
    emit(key, operations ? read.paths : undefined, same && !operations ? read.paths.filter((_, index) => index % 2 === 0) : undefined);
  }
  mod.edits.push(...mod.aliasEdits.values());
  checkClassMethods(mod);
  dropOptimisticShapes(mod);
  groupUntraced(mod);
  groupKept(mod);
  return mod;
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
function shareSubscriptions(mod: ModuleAnalysis): void {
  const groups = new Map<string, OperationIR[]>();
  for (const operation of mod.operations) {
    const key = sharingKey(mod, operation);
    if (key === undefined) continue;
    const group = groups.get(key);
    if (group) group.push(operation);
    else groups.set(key, [operation]);
  }
  for (const [leader, ...followers] of groups.values()) {
    for (const follower of followers) {
      if (!sameSources(mod, leader!, follower) || selectionsClash(leader!.set, follower.set)) continue;
      if (hasListChecks(leader!) && hasListChecks(follower)) continue;
      joinOperation(mod, leader!, follower);
    }
  }
}

/** What makes two subscription calls one operation (see `shareSubscriptions`); undefined for a call that keeps its own. */
function sharingKey(mod: ModuleAnalysis, operation: OperationIR): string | undefined {
  const meta = mod.operationMeta.get(operation);
  const executor = meta?.executor;
  if (operation.operation !== 'subscription' || !meta?.boundary || !executor || executor.passthrough) return undefined;
  const { call } = meta;
  if (call.arguments.some((arg) => arg.kind === mod.kind.SpreadElement)) return undefined;
  // `field(args, reducer, options)`, leaving out what is not given: anything after the options is not the runtime's.
  const at = (executor.field.args.length ? 1 : 0) + (executor.reducer ? 1 : 0);
  if (call.arguments.length > at + 1 || !optionsShared(mod, call.arguments[at])) return undefined;
  if (operation.variables.some((variable) => !mod.variableNodes.has(variable)) || !placeFree(operation.set)) return undefined;
  const root = [...operation.set.fields.values()][0];
  const variables = operation.variables.map((variable) =>
    [variable.name, variable.type, variable.expr, variable.default ?? null, variable.ambient ? [variable.ambient.template, variable.ambient.bindings] : null]);
  return JSON.stringify([keyOf(meta.boundary), textOf(mod, executor.receiver), executor.field.name, root ? printArguments(root.args) : '', variables]);
}

/** Options a call can share a stream with: none, or an object literal of named options without `context`. */
function optionsShared(mod: ModuleAnalysis, options: Ast.Node | undefined): boolean {
  const k = mod.kind;
  const value = options && skipOuter(mod, options);
  if (!value || (value.kind === k.Identifier && (value as Ast.Identifier).text === 'undefined')) return true;
  if (value.kind !== k.ObjectLiteralExpression) return false;
  return (value as Ast.ObjectLiteralExpression).properties.every((property) => {
    if (property.kind === k.SpreadAssignment) return false;
    const name = nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
    return name !== undefined && name !== 'context';
  });
}

/** Whether each variable of two calls is computed from the same values: the same text (`sharingKey`), from the same declarations. */
function sameSources(mod: ModuleAnalysis, a: OperationIR, b: OperationIR): boolean {
  const k = mod.kind;
  const alike = (x: Ast.Node, y: Ast.Node): boolean => {
    const left = skipOuter(mod, x);
    const right = skipOuter(mod, y);
    if (left.kind !== right.kind) return false;
    switch (left.kind) {
      case k.Identifier:
      case k.ShorthandPropertyAssignment: {
        const name = (node: Ast.Node) => (node.kind === k.ShorthandPropertyAssignment ? (node as Ast.ShorthandPropertyAssignment).name : node);
        const declaration = declarationOf(mod, name(left));
        return !!declaration && same(declaration, declarationOf(mod, name(right)));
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
    a.variables.every((variable, index) => alike(mod.variableNodes.get(variable)!, mod.variableNodes.get(b.variables[index]!)!));
}

/** A later call's operation joins the first's (see `shareSubscriptions`). */
function joinOperation(mod: ModuleAnalysis, leader: OperationIR, follower: OperationIR): void {
  mergeSelections(leader.set, follower.set);
  if (hasListChecks(follower)) {
    for (const key of LIST_CHECKS) (leader as unknown as Record<string, unknown>)[key] = follower[key];
  }
  // What was recorded under its name (checked reads, argument sites) is the shared operation's now.
  const from = follower.name;
  for (const read of mod.checkedReads.values()) {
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
  for (const site of mod.argumentSites) if (site.root.kind === 'operation' && site.root.name === from) site.root = { kind: 'operation', name: leader.name };
  follower.name = leader.name;
  follower.sharedWith = leader;
  mod.operations.splice(mod.operations.indexOf(follower), 1);
  mod.sharedCalls.push(follower);
}

/**
 * An optimistic value that spreads the data (`{ optimistic: { ...todo, name } }`) is TACTIQL1070, whose fix is to write its
 * fields. The value is also checked against the generated optimistic type as data handed to a structural parameter, which
 * says what is not true of it (TACTIQL1016 for a field nothing reads, TACTIQL1017 for its nesting): those go, of the whole
 * value and of the data spread in it.
 */
function dropOptimisticShapes(mod: ModuleAnalysis): void {
  const spread = mod.diagnostics.filter((diagnostic) => diagnostic.code === codes.optimisticLiteral);
  if (!spread.length) return;
  const shape = (diagnostic: Diagnostic) => (diagnostic.code === codes.structuralArguments || diagnostic.code === codes.structuralDepth) &&
    spread.some((each) => each.file === diagnostic.file && ((diagnostic.start <= each.start && each.end <= diagnostic.end) ||
      (each.start <= diagnostic.start && diagnostic.end <= each.end)));
  if (!mod.diagnostics.some(shape)) return;
  mod.diagnostics.splice(0, mod.diagnostics.length, ...mod.diagnostics.filter((diagnostic) => !shape(diagnostic)));
}

/**
 * TACTIQL1175: a component's `startQuery()` that nothing is read from, nor handed to
 * anything the compiler follows (a component, a hook's callers, a context's readers
 * spread into it), would ask for `{ __typename }`. Not when a read in its function is
 * already an error: that is what lost the reads.
 */
function checkReadsSomething(mod: ModuleAnalysis, operation: OperationIR): void {
  const meta = mod.operationMeta.get(operation);
  if (operation.operation !== 'query' || !meta || meta.pages || meta.executor) return;
  const set = operation.set;
  if (set.spreads.size || set.inline.size || [...set.fields.keys()].some((key) => key !== '__typename')) return;
  const boundary = meta.boundary;
  const start = boundary ? boundary.getStart(mod.sourceFile) : 0;
  const end = boundary ? boundary.end : mod.sourceFile.end;
  if (mod.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start >= start && diagnostic.end <= end)) return;
  reportAt(mod, 'warning', codes.nothingRead, meta.call,
    `Nothing is read from this query: no field of what ${START_QUERY}() returns is read, and it is handed to nothing the compiler ` +
    `follows, so ${operation.name} would ask the server for nothing on every render. Read the fields the component shows ` +
    `(${START_QUERY}().viewer.name), hand the data to a component or hook that reads them, or remove the call.`, { recipe: 'read-fields' });
}

/** What a subscription call's `insert` and `remove` give its operation: one call's per operation (see `shareSubscriptions`). */
const LIST_CHECKS = ['changesLists', 'eventRefetch', 'inserts', 'removeLists', 'removeCall', 'removeFromFeed', 'removeFeeds', 'entities'] as const;

const hasListChecks = (operation: OperationIR): boolean => LIST_CHECKS.some((key) => operation[key] !== undefined);
