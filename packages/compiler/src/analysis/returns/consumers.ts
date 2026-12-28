/**
 * Callers that read what a hook returns (`consumersOf`): each is a fragment on the hook's query.
 */
import type { Returned } from '../analysis-results.ts';
import { type CallLike, type FnNode } from '../analysis-types.ts';
import { consumerNameOn } from '../analyze-functions.ts';
import { CALLED, NOTHING_PASSED } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { createSelectionSet, type FragmentIR } from '../../ir.ts';
import { graphqlName } from '../../project/module-names.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeTarget } from './settled-bindings.ts';
import { calledFunctions, calleeOf, callsFunction } from './returned-values.ts';
import { isFnNode, isFunctionLiteral, qualifiedName, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { declarationOf, nameNodeOf, prefetchSymbols, prefetchTypes, signatureOf, typeAt } from '../checker-access.ts';
import { definitionUse, isDefinitionCallback } from '../operations/definition-operations.ts';
import { prepare } from '../module/drive.ts';
import { functionName } from '../module-syntax.ts';
import { primitiveType } from '../module/captures.ts';
import { madeByGeneric } from '../callbacks/function-origins.ts';
import { checkLooseGetter, checkMade } from '../packages/getters.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { ownTypeOf, typeHolds } from './summaries.ts';
import { isObjectish } from '../packages/any-places.ts';
import { actionsOf } from '../spreads/actions.ts';
import { looselyTyped } from '../packages/loose-places.ts';
import { checkLooseUse } from '../packages/loose-uses.ts';
import { functionsCalled, valueCallees } from '../callbacks/function-values.ts';
import { implementationOf } from '../fragment-arguments.ts';
import { writesBefore } from '../argument-sites.ts';

/** What a call names directly, including through an import. */
export function directCallee(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.TaggedTemplateExpression): Ast.Node | undefined {
  const k = mod.kind;
  const symbol = calleeTarget(mod, calleeOf(mod, call), 'literal')?.symbol;
  const declaration = (symbol?.valueDeclaration ?? symbol?.declarations[0])?.resolve();
  if (!declaration) return undefined;
  let target: Ast.Node | undefined = declaration;
  if (declaration.kind === k.VariableDeclaration) {
    const initializer = (declaration as Ast.VariableDeclaration).initializer;
    target = initializer && skipOuter(mod, initializer);
  }
  return target;
}

/** On the second lookup, index the possible targets once: else every function would resolve every call again. */
function consumerCallsFor(mod: ModuleAnalysis, fn: FnNode): readonly (Ast.CallExpression | Ast.TaggedTemplateExpression)[] {
  if (mod.callsByTarget) return mod.callsByTarget.get(keyOf(fn)) ?? [];
  const calls = consumerCalls(mod);
  if (!mod.calleesFetched) {
    mod.calleesFetched = true;
    prefetchSymbols(mod, calls.flatMap((call) => {
      const name = nameNodeOf(mod, calleeOf(mod, call));
      return name ? [name] : [];
    }));
    return calls;
  }
  // A recursive lookup must not see a partial index.
  if (mod.callsByTarget === null) return calls;
  mod.callsByTarget = null;
  const index = new Map<string, (Ast.CallExpression | Ast.TaggedTemplateExpression)[]>();
  for (const call of calls) {
    const add = (target: Ast.Node | undefined) => {
      if (!target || !isFnNode(mod, target)) return;
      const key = keyOf(target);
      const list = index.get(key);
      if (!list) index.set(key, [call]);
      else if (list.at(-1) !== call) list.push(call);
    };
    // Include every way consumerBase can reach a function. It still
    // decides which branch names the call or whether the use is a read.
    if (call.kind === mod.kind.CallExpression) add(definitionUse(mod, call)?.fn);
    add(directCallee(mod, call));
    for (const target of calledFunctions(mod, calleeOf(mod, call)) ?? []) add(target);
  }
  mod.callsByTarget = index;
  return index.get(keyOf(fn)) ?? [];
}

/** The calls of this module that run `fn`, with their consumer base names, in source order. */
export function callersOf(mod: ModuleAnalysis, fn: FnNode): { base: string; start: number }[] {
  const out: { base: string; start: number }[] = [];
  for (const call of consumerCallsFor(mod, fn)) {
    const base = consumerBase(mod, call, fn);
    if (base) out.push({ base, start: call.pos });
  }
  return out;
}

/** The name of the consumer fragment of a direct call of `fn`:
 * `<Module>_<function>_<callee>`, with an ordinal when the function calls it more
 * than once. Both modules compute the same name in any order. */
export function consumerBase(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.TaggedTemplateExpression, fn: FnNode): string | undefined {
  // A definition is run by passing it, not by calling it: named after the definition.
  const use = isFunctionLiteral(mod, fn) && call.kind === mod.kind.CallExpression && definitionUse(mod, call);
  if (use) return use.kind !== 'preload' && use.kind !== 'live' && same(use.fn, fn) ? consumerBases(mod).get(`${keyOf(call)}#definition`) : undefined;
  if (!callsFunction(mod, call, fn)) return undefined;
  const callee = skipOuter(mod, calleeOf(mod, call));
  if (callee.kind !== mod.kind.ConditionalExpression) return consumerBases(mod).get(keyOf(call));
  // A conditional callee: named after the branch that runs it.
  for (const branch of branchesOf(mod, callee)) {
    const name = branchName(mod, branch);
    if (name !== undefined && calledFunctions(mod, branch)?.some((other) => same(other, fn))) return consumerBases(mod).get(`${keyOf(call)}#${name}`);
  }
  return undefined;
}

/** The branches of nested conditionals, outermost first. */
function branchesOf(mod: ModuleAnalysis, conditional: Ast.Node): Ast.Node[] {
  const node = skipOuter(mod, conditional);
  if (node.kind !== mod.kind.ConditionalExpression) return [node];
  return [...branchesOf(mod, (node as Ast.ConditionalExpression).whenTrue), ...branchesOf(mod, (node as Ast.ConditionalExpression).whenFalse)];
}

/** The name a callee is known by: `f` for `f`, `o.f`, `o['f']` or `o[key]` (`const key = 'f'`). */
export function branchName(mod: ModuleAnalysis, node: Ast.Node): string | undefined {
  const k = mod.kind;
  const callee = skipOuter(mod, node);
  if (callee.kind === k.Identifier) return (callee as Ast.Identifier).text;
  if (callee.kind === k.PropertyAccessExpression) return (callee as Ast.PropertyAccessExpression).name.text;
  if (callee.kind === k.ElementAccessExpression) return calleeTarget(mod, callee, 'literal')?.text;
  return undefined;
}

/**
 * The calls that may read what a function returns through a consumer fragment, in source order: calls, and tagged
 * templates, whose tag runs its function as a call does (`firstTodo\`1\``, as `firstTodo(strings)`).
 */
function consumerCalls(mod: ModuleAnalysis): (Ast.CallExpression | Ast.TaggedTemplateExpression)[] {
  const { calls, tags } = prepare(mod);
  // (Both are collected in source order: a stable sort by start keeps each one's.)
  return [...calls.filter((call): call is Ast.CallExpression => call.kind === mod.kind.CallExpression), ...tags].sort((a, b) => a.pos - b.pos);
}

/** The consumer base name of every call in the module that names its callee, computed in one pass. */
function consumerBases(mod: ModuleAnalysis): ReadonlyMap<string, string> {
  if (mod.bases) return mod.bases;
  const k = mod.kind;
  const bases = new Map<string, string>();
  const ordinals = new Map<string, number>();
  const owners = new Map<string, string | undefined>();
  // The named function a call is in, by the key of the function it is directly in.
  const ownerName = (node: Ast.Node): string | undefined => {
    let parent = node.parent;
    while (parent && !isFnNode(mod, parent)) parent = parent.parent;
    if (!parent) return undefined;
    const key = keyOf(parent);
    if (owners.has(key)) return owners.get(key);
    const name = functionName(mod, parent) ?? ownerName(parent);
    owners.set(key, name);
    return name;
  };
  const ownerKey = (node: Ast.Node): string => {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (isFnNode(mod, parent) && functionName(mod, parent)) return keyOf(parent);
    }
    return '';
  };
  // Calls are collected in source order, so ordinals count the calls before each one.
  for (const call of consumerCalls(mod)) {
    const callee = skipOuter(mod, calleeOf(mod, call));
    const name = (name: string, key: string) => {
      const counter = `${ownerKey(call)}:${name}`;
      const ordinal = (ordinals.get(counter) ?? 0) + 1;
      ordinals.set(counter, ordinal);
      const base = `${qualifiedName(mod, ownerName(call))}_${graphqlName(name)}`;
      bases.set(key, ordinal > 1 ? `${base}_${ordinal}` : base);
    };
    if (callee.kind === k.ConditionalExpression) {
      // Each branch runs a function of its own: `(a ? useA : useB)()` reads through both.
      const names = branchesOf(mod, callee).map((branch) => branchName(mod, branch));
      for (const branch of new Set(names)) if (branch !== undefined) name(branch, `${keyOf(call)}#${branch}`);
      continue;
    }
    const named = branchName(mod, callee);
    if (named !== undefined) name(named, keyOf(call));
    // `startQuery(issue, n)`: what it reads is named after the definition, `<Module>_<function>_issue`.
    const use = call.kind === k.CallExpression ? definitionUse(mod, call) : undefined;
    const definition = use && use.kind !== 'preload' && use.kind !== 'live' ? branchName(mod, use.arg) : undefined;
    if (definition !== undefined) name(definition, `${keyOf(call)}#definition`);
  }
  return (mod.bases = bases);
}

/** The fragment a direct call reads what `fn` returns at a member path through (`split`: one of several types, see `Returned`). */
export function consumerFragment(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.TaggedTemplateExpression, fn: FnNode, path: readonly string[], on: string, split?: true): FragmentIR | undefined {
  const base = consumerBase(mod, call, fn);
  if (!base) return undefined;
  const name = consumerNameOn(base, path, split && on);
  let fragment = mod.fragments.get(name);
  if (fragment && !mod.consumers.has(fragment)) {
    reportAt(mod, 'error', codes.duplicateName, call,
      `The fragment for what this call returns is named "${name}", like another fragment of this module. Rename one of the functions.`, { recipe: 'rename' });
    return undefined;
  }
  if (!fragment) {
    fragment = {
      kind: 'fragment',
      name,
      on,
      file: mod.file,
      set: createSelectionSet(on),
      arguments: [],
      start: call.getStart(mod.sourceFile),
      end: call.end,
      consumer: functionName(mod, fn) ?? textOf(mod, calleeOf(mod, call)),
    };
    mod.fragments.set(name, fragment);
    mod.consumers.set(fragment, fragment.consumer!);
    mod.callConsumers.add(fragment);
    mod.readerStarts.set(fragment, { node: call, context: false });
    mod.consumerOrigins.set(fragment, fn.getSourceFile().fileName);
    if (isDefinitionCallback(mod, fn)) mod.definitionConsumers.add(fragment);
    mod.feeds.add(fn.getSourceFile().fileName);
  }
  return fragment;
}

/** Every call of a function returning its own query data needs its consumer fragments, read or not. */
export function ensureConsumers(mod: ModuleAnalysis, calls: readonly CallLike[]): void {
  const k = mod.kind;
  const candidates = calls.filter((call): call is Ast.CallExpression => call.kind === k.CallExpression && !mod.operationsByCall.get(keyOf(call)));
  prefetchTypes(mod, candidates);
  for (const call of candidates) {
    const use = definitionUse(mod, call);
    if (use) {
      if (use.kind !== 'preload' && use.kind !== 'live' && use.fn) visitQueryReturns(mod, mod.host.summaryFor(use.fn), [], (path, on, split) => consumerFragment(mod, call, use.fn!, path, on, split));
      continue;
    }
    // The types only spare asking for a callee's summary. Of an object (a function made by a factory, say), asking
    // what a function of the project returns costs less than asking what the object's type may hold. A structural
    // return type (`(): { text: string } => todo`) hides the data, not the consumer fragments. (Nor does the runtime's
    // type of an action's `run`, which its callers' consumer fragments are named by.)
    const callees = calleesOf(mod, call);
    const { TypeFlags } = mod.host.backend.sync;
    const type = typeAt(mod, call);
    // (What a function written in a generic one returns, its summary may not say.)
    if (!primitiveType(mod, type) && (!callees.length || callees.some((fn) => madeByGeneric(mod, fn)))) (callees.length ? checkMade : checkLooseGetter)(mod, call, withoutNullish(mod, type));
    const possible = type.flags & (TypeFlags.Object | TypeFlags.Unknown | TypeFlags.NonPrimitive | TypeFlags.Any);
    if (!(possible && callees.length && callees.every((fn) => fn.body && !isExternalPath(fn.getSourceFile().fileName))) &&
      !carriedAt(mod, call).length && !typeHolds(mod, type) && !isObjectish(mod, type) &&
      !actionsOf(mod, call.expression)?.length) continue;
    let own = false;
    let handed = false;
    for (const fn of callees) {
      const visit = (items: readonly Returned[], path: readonly string[]) => {
        for (const item of items) {
          if (item.kind === 'query') {
            consumerFragment(mod, call, fn, path, item.on, item.split);
            own = true;
          } else if (item.kind === 'slot') handed = true;
          else if (item.kind === 'object') {
            handed ||= !!item.from;
            for (const [name, nested] of item.members) visit(nested, [...path, name]);
          } else if (item.kind === 'function') visit(item.returns, [...path, CALLED]);
        }
      };
      visit(mod.host.summaryFor(fn), []);
    }
    // The result's type can hide the data a function returns, including
    // data it got from the caller. Follow how the caller uses that value.
    if ((own || handed) && looselyTyped(mod, type)) checkLooseUse(mod, call, call, type, own);
  }
  // A tag named where it is used (`firstTodo\`1\``): the functions it runs, as `resolveTagged` follows them.
  for (const tagged of prepare(mod).tags) {
    if (mod.operationsByCall.get(keyOf(tagged)) || (!carriedAt(mod, tagged).length && !typeHolds(mod, typeAt(mod, tagged)) && !isObjectish(mod, typeAt(mod, tagged)))) continue;
    const found = functionsCalled(mod, tagged.tag);
    if (found.unknown || found.params.length) continue;
    for (const declared of found.fns) {
      const fn = implementationOf(mod, declared) ?? declared;
      visitQueryReturns(mod, mod.host.summaryFor(fn), [], (path, on, split) => consumerFragment(mod, tagged, fn, path, on, split));
    }
  }
}

/** Every member path of a summary that holds schema data the function was not given by its caller: of its own query, or of a function around it. */
export function visitDataReturns(items: readonly Returned[], path: readonly string[], found: (path: readonly string[]) => void): void {
  for (const item of items) {
    if (item.kind === 'query' || item.kind === 'opaque' && item.data) found(path);
    else if (item.kind === 'object') for (const [name, nested] of item.members) visitDataReturns(nested, [...path, name], found);
    else if (item.kind === 'function') visitDataReturns(item.returns, [...path, CALLED], found);
  }
}

/** Every member path of a summary that holds the function's own query data. */
export function visitQueryReturns(mod: ModuleAnalysis, items: readonly Returned[], path: readonly string[], found: (path: readonly string[], on: string, split?: true) => void): void {
  for (const item of items) {
    if (item.kind === 'query') found(path, item.on, item.split);
    else if (item.kind === 'object') for (const [name, nested] of item.members) visitQueryReturns(mod, nested, [...path, name], found);
    else if (item.kind === 'function') visitQueryReturns(mod, item.returns, [...path, CALLED], found);
  }
}

/**
 * Whether a callee may be a function another call returned: that call itself, a
 * binding it initializes (`const add = useAddTodo()`, `const { add } = useActions()`),
 * or a property of one.
 */
export function isCallResult(mod: ModuleAnalysis, callee: Ast.Node, depth = 0): boolean {
  const k = mod.kind;
  const node = skipOuter(mod, callee);
  if (node.kind === k.CallExpression || node.kind === k.AwaitExpression) return true;
  if (node.kind === k.PropertyAccessExpression) return depth < 4 && isCallResult(mod, (node as Ast.PropertyAccessExpression).expression, depth + 1);
  if (node.kind !== k.Identifier) return false;
  let declaration = declarationOf(mod, node);
  if (!declaration || declaration.getSourceFile().fileName !== mod.file) return false;
  while (declaration.kind === k.BindingElement) declaration = declaration.parent.parent;
  if (declaration.kind !== k.VariableDeclaration) return false;
  const initializer = (declaration as Ast.VariableDeclaration).initializer;
  return !!initializer && depth < 4 && isCallResult(mod, initializer, depth + 1);
}

/** The project functions a call runs, as `resolveCall` follows them: each branch of a conditional callee, or its signature's. */
export function calleesOf(mod: ModuleAnalysis, call: Ast.CallExpression): FnNode[] {
  const callee = skipOuter(mod, call.expression);
  if (callee.kind === mod.kind.ConditionalExpression) {
    const fns = calledFunctions(mod, callee);
    if (fns?.length) return fns;
  }
  // The `run` of a `useAction(fn)`: it runs `fn` (or one of several).
  const actions = actionsOf(mod, callee);
  if (actions?.length) return [...actions];
  // A value of several functions (`const use = flag ? useA : useB`): each, as `resolveCall` follows them.
  const values = valueCallees(mod, call);
  if (values) return values.unknown ? [] : values.fns.map((fn) => implementationOf(mod, fn) ?? fn);
  const signature = signatureOf(mod, call);
  const declaration = mod.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
  if (!declaration || isExternalPath(declaration.path)) return [];
  const resolved = declaration.resolve();
  const fn = resolved && isFnNode(mod, resolved) ? implementationOf(mod, resolved) : undefined;
  return fn ? [fn] : [];
}

/** Spreads the consumer fragments of every direct call on what a function returns from its own query. */
export function spreadConsumers(mod: ModuleAnalysis, fn: FnNode): void {
  const own = mod.ownReturns.get(keyOf(fn));
  if (!own) return;
  const consumers = mod.host.consumersOf(fn);
  for (const { path, targets, site } of own.values()) {
    const start = site.getStart(mod.sourceFile);
    // Several types no GraphQL type covers: each spreads the fragment of its type (see `withQueryTypes`).
    const split = !ownTypeOf(mod, targets);
    for (const target of targets) {
      // Writes in the function after its query starts, before it returns the data, come before what callers read.
      const writes = consumers.length ? writesBefore(mod, site, target.root) : [];
      for (const consumer of consumers) {
        const name = consumerNameOn(consumer.base, path, split && target.set.type);
        const key = `${consumer.file}#${name}`;
        const known = target.set.spreads.get(key);
        if (known && target.late) known.late = true;
        if (!known) {
          target.set.spreads.set(key, {
            name, file: consumer.file, cond: null, passed: NOTHING_PASSED, start, end: site.end,
            ...(path.includes(CALLED) ? { optional: true as const } : {}), ...(target.late ? { late: true as const } : {}), ...(writes.length ? { writes } : {}),
          });
        }
      }
    }
  }
}

