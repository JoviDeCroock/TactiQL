/**
 * The summary of what a function of the project returns, one for each function (`summaryOf`), and the types it is
 * asked by.
 */
import type { Returned } from '../analysis-results.ts';
import { type FnNode, type Target } from '../analysis-types.ts';
import { within } from '../analyze-functions.ts';
import { CALLED, CYCLE, RENDER_HOOKS, REPORTED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isPackagePath } from '../builtins.ts';
import { type FragmentIR } from '../../ir.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { listItemTypes } from '../packages/row-types.ts';
import { recordSlots } from '../owners/record-slots.ts';
import { projectedSlots } from '../owners/comparators.ts';
import { functionName, keptByHook } from '../module-syntax.ts';
import { prepare } from '../module/drive.ts';
import { returnsOf } from '../resolution/lost-reads.ts';
import { declarationOf, prefetchSymbols, prefetchTypes, primitiveOnly, typeAt } from '../checker-access.ts';
import { isFunctionLiteral, skipOuter } from '../syntax-helpers.ts';
import { functionFromDeclaration } from '../spreads/actions.ts';
import { isEmptyLiteral, resolve } from '../resolution/traced-values.ts';
import { unwrittenParameter } from '../packages/sinks.ts';
import { heldTypenames, holdsUnknown, inGeneric, madeList, mentionsTypeParameter } from '../resolution/loose-values.ts';
import { isMockValue } from '../resolution/written-objects.ts';
import { carriedAt, holdsGenericData } from '../owners/parameter-types.ts';
import { isNullish } from '../contexts/context-readers.ts';
import { shortText } from '../provenance.ts';
import { returned } from './returned-values.ts';
import { isConstName } from '../bindings/assignments.ts';
import { hookName } from './settled-bindings.ts';

/**
 * The schema types a type is a copy of (`TypeFacts.copyOf`: `{ ...todo, extra: 1 }`, what a helper or a `map` callback
 * makes so), or a list or union of such. The checker's type of a copy is the data's (`direct`), so it is followed as the
 * data is; this says it is a copy, which may hold other data over a field (`copyAlsoHolds`).
 */
export function copyOf(mod: ModuleAnalysis, type: Sync.Type, depth = 0): readonly string[] {
  const known = mod.copyTypes.get(type.id);
  if (known) return known;
  const { TypeFlags } = mod.host.backend.sync;
  let names: readonly string[] = [];
  const bare = withoutNullish(mod, type);
  if (depth < 3) {
    if (bare.flags & TypeFlags.Union) {
      names = [...new Set((bare as Sync.UnionOrIntersectionType).getTypes().flatMap((member) => copyOf(mod, member, depth + 1)))];
    } else if (mod.facts.isList(bare)) {
      names = [...new Set(listItemTypes(mod, bare).flatMap((item) => copyOf(mod, item, depth + 1)))];
    } else {
      names = mod.facts.copyOf(bare);
    }
  }
  if (depth === 0) mod.copyTypes.set(type.id, names);
  return names;
}

/**
 * Whether values of an object type, an intersection with one (`Pick<Todo, 'text' | 'author'> & { extra?: number }`), or of
 * one member of a union, may hold schema data in their properties.
 */
export function typeHolds(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  if (!(type.flags & (TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection))) return false;
  let holds = mod.holding.get(type.id);
  if (holds === undefined) {
    // (A member typed with some of a schema type's fields that holds a whole schema object, `todo: Pick<Todo, 'author'>`:
    // see `projectedSlots`.)
    holds = mod.facts.holding.get(type.id, () => type.flags & TypeFlags.Union
      ? (type as Sync.UnionOrIntersectionType).getTypes().some((member) => typeHolds(mod, member))
      : recordSlots(mod, type, true).length > 0 || indexHolds(mod, type) || projectedSlots(mod, type).length > 0);
    mod.holding.set(type.id, holds);
  }
  return holds;
}

/**
 * `{ [key: \`item-${number}\`]: Todo }` (an object literal with a computed key): schema data under an index signature.
 * Of a library's types, only a type literal that is nothing but index signatures (`{ [k: string]: T }`, what
 * `Object.fromEntries` returns): its members are the data. (Not `Record<K, T>`, a mapped type.)
 */
export function indexHolds(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  if (!(type.flags & TypeFlags.Object) || mod.facts.isList(type)) return false;
  const symbol = type.getSymbol();
  const library = symbol?.declarations.filter((declaration) => isPackagePath(declaration.path)) ?? [];
  if (library.length && (mod.checker.getPropertiesOfType(type).length || library.some((declaration) => declaration.kind !== mod.kind.TypeLiteral))) return false;
  return mod.checker.getIndexInfosOfType(type).some((info) => mod.facts.carried(info.valueType).length > 0);
}

/**
 * What a function of this module returns, as far as schema data goes. Computed here,
 * where the function's own parameters resolve to its fragments, and replayed by
 * callers on what they pass (see `callResult`).
 */
export function summaryOf(mod: ModuleAnalysis, fn: FnNode): readonly Returned[] {
  const key = keyOf(fn);
  const known = mod.summaries.get(key);
  if (known) return known;
  const name = functionName(mod, fn) ?? 'this function';
  if (mod.summarizing.has(key)) return [{ kind: 'opaque', why: `"${name}" returns the result of calling itself` }];
  // Operations get their names in source order, whichever module asks first.
  prepare(mod);
  mod.summarizing.add(key);
  // What every function of the module returns, asked together the first time: callers ask for one summary after another.
  if (!mod.returnsFetched) {
    mod.returnsFetched = true;
    const values = mod.functions.flatMap((other) => other.body && !mod.summaries.has(keyOf(other)) ? returnsOf(mod, other).filter((node) => !primitiveOnly(mod, node)) : []);
    prefetchTypes(mod, values);
    // madeFunction and isMockValue both follow a returned identifier to its declaration.
    prefetchSymbols(mod, values.map((node) => skipOuter(mod, node)));
    mod.facts.prefetchReturns(values.map((node) => typeAt(mod, node)));
  }
  const returns = returnsOf(mod, fn).filter((node) => !primitiveOnly(mod, node));
  prefetchTypes(mod, returns);
  const summary = withQueryTypes(mod, fn, name, summarize(mod, fn, name, returns, [], 0), []);
  mod.summarizing.delete(key);
  mod.summaries.set(key, summary);
  return summary;
}

function isCallable(mod: ModuleAnalysis, node: Ast.Node): boolean {
  return mod.checker.getSignaturesOfType(withoutNullish(mod, typeAt(mod, node)), mod.host.backend.sync.SignatureKind.Call).length > 0;
}

/** A function literal `fn` returns, or a function declared in it that it returns by name. */
function madeFunction(mod: ModuleAnalysis, fn: FnNode, node: Ast.Node): FnNode | undefined {
  const k = mod.kind;
  const expression = skipOuter(mod, node);
  if (isFunctionLiteral(mod, expression)) return expression;
  if (expression.kind !== k.Identifier) return undefined;
  // Only a value that can be called: a const kept from `todos.filter((todo) => ...)` holds a list, not its callback.
  if (!isCallable(mod, expression)) return undefined;
  const made = functionFromDeclaration(mod, declarationOf(mod, expression));
  return made && !same(made, fn) && made.getSourceFile().fileName === mod.file && within(made, fn) ? made : undefined;
}

/** What a local `const` of this module is initialized with, or the expression itself. */
function constValue(mod: ModuleAnalysis, node: Ast.Node): Ast.Node {
  const named = skipOuter(mod, node);
  const declaration = named.kind === mod.kind.Identifier ? declarationOf(mod, named) : undefined;
  if (declaration?.kind !== mod.kind.VariableDeclaration || declaration.getSourceFile().fileName !== mod.file) return node;
  const { name, initializer } = declaration as Ast.VariableDeclaration;
  return initializer && isConstName(mod, name) ? initializer : node;
}

/** Fills in the type each member path of the function's own query data is on. */
function withQueryTypes(mod: ModuleAnalysis, fn: FnNode, name: string, items: readonly Returned[], path: readonly string[]): Returned[] {
  return items.flatMap((item): Returned[] => {
    if (item.kind === 'function') return [{ kind: 'function', returns: withQueryTypes(mod, fn, name, item.returns, [...path, CALLED]) }];
    if (item.kind === 'object') {
      const members = new Map<string, readonly Returned[]>();
      for (const [member, nested] of item.members) members.set(member, withQueryTypes(mod, fn, name, nested, [...path, member]));
      return [{ ...item, members }];
    }
    if (item.kind !== 'query') return [item];
    const targets = mod.ownReturns.get(keyOf(fn))?.get(path.join('.'))?.targets ?? [];
    const on = ownTypeOf(mod, targets);
    // Several types no GraphQL type covers (the arms of `on ? closeIssue() : reopenIssue()`): a fragment for each.
    if (!on && targets.length) return [...new Set(targets.map((target) => target.set.type))].sort().map((type) => ({ kind: 'query', on: type, split: true }));
    if (!on) return [{ kind: 'opaque', why: `"${name}" returns data of types no GraphQL type covers` }];
    const whole = targets.length > 0 && targets.every((target) => mod.wholeResults.has(target.root as FragmentIR) && target.set === target.root.set);
    return [whole ? { kind: 'query', on, whole } : { kind: 'query', on }];
  });
}

/**
 * The type a function's own query data at one member path is on: its targets' type, or one
 * that covers them all (an interface, a union); undefined when none covers them, and then
 * each type has a consumer fragment of its own (see `consumerNameOn`).
 */
export function ownTypeOf(mod: ModuleAnalysis, targets: readonly Target[]): string | undefined {
  if (targets.length && targets.every((target) => target.set.type === targets[0]!.set.type)) return targets[0]!.set.type;
  return mod.schema.typeConditionFor([...new Set(targets.flatMap((target) => mod.schema.possibleTypes(target.set.type)))].sort());
}

export function summarize(mod: ModuleAnalysis, fn: FnNode, name: string, nodes: readonly Ast.Node[], path: readonly string[], depth: number): Returned[] {
  return nodes.flatMap((node) => {
    const out: Returned[] = [];
    summarizeOne(mod, fn, name, nodes, node, path, depth, out);
    // What a render hook keeps may be of an earlier render, given other data under other conditions.
    return keptByRenderHook(mod, node) ? out.map(lateReturned) : out;
  });
}

/** The same, of what an earlier render may have been given. */
function lateReturned(item: Returned): Returned {
  if (item.kind === 'slot') return { ...item, late: true };
  if (item.kind === 'function') return { ...item, returns: item.returns.map(lateReturned) };
  if (item.kind !== 'object') return item;
  const members = new Map([...item.members].map(([name, items]) => [name, items.map(lateReturned)]));
  return { ...item, members, ...(item.from ? { from: { ...item.from, late: true } } : {}) };
}

/** Whether an expression is a call of a render hook (`useMemo`, `useCallback`, `useDeferredValue`), or a local const that holds one. */
export function keptByRenderHook(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const call = skipOuter(mod, constValue(mod, node));
  return call.kind === mod.kind.CallExpression && RENDER_HOOKS.has(hookName(mod, (call as Ast.CallExpression).expression) ?? '');
}

/** Of the values a function returns (`nodes`), what one of them is: added to `out`. */
function summarizeOne(mod: ModuleAnalysis, fn: FnNode, name: string, nodes: readonly Ast.Node[], node: Ast.Node, path: readonly string[], depth: number, out: Returned[]): void {
  const { TypeFlags } = mod.host.backend.sync;
  // One of two values (`flag ? a : b`, `a ?? b`, `a || b`, `ok && a`) that is not traced as one: callers read what either is.
  const branches = depth < 4 ? valueBranches(mod, node) : undefined;
  if (branches) {
    const whole = resolve(mod, node);
    if (!whole.targets.length && !whole.param && !whole.members && !whole.lazy && !whole.feed) {
      out.push(...summarize(mod, fn, name, branches, path, depth + 1));
      return;
    }
  }
  // What React's hook keeps (`return useCallback(() => q.user, [q])`), where it is no data already traced as itself.
  const kept = depth < 4 ? keptByHook(mod, constValue(mod, node)) : undefined;
  // (Of a generic hook, only a function: a list it works out has to name in its dependencies what it is worked out from.)
  if (kept?.length && (!inGeneric(mod, node) || !mentionsTypeParameter(mod, typeAt(mod, node), 0) || isCallable(mod, node))) {
    const whole = resolve(mod, node);
    if (!whole.targets.length && !whole.param && !whole.feed) {
      out.push(...summarize(mod, fn, name, kept.filter((each) => !primitiveOnly(mod, each)), path, depth + 1));
      return;
    }
  }
  // A function it makes: callers read what calling it returns.
  const made = depth < 4 ? madeFunction(mod, fn, node) : undefined;
  if (made) {
    const returns = returnsOf(mod, made).filter((returned) => !primitiveOnly(mod, returned));
    prefetchTypes(mod, returns);
    const items = summarize(mod, fn, name, returns, [...path, CALLED], depth + 1);
    if (items.length) out.push({ kind: 'function', returns: items });
    return;
  }
  // A function it is given, called (`make()` of `choose<T>(a: T | undefined, make: () => T)`): what the function the
  // caller passes returns (was: nothing, and what was read of that source not fetched).
  const inner = skipOuter(mod, node);
  const given = inner.kind === mod.kind.CallExpression && fn.typeParameters?.length ? unwrittenParameter(mod, fn, (inner as Ast.CallExpression).expression) : undefined;
  if (given !== undefined && inGeneric(mod, node) && mentionsTypeParameter(mod, typeAt(mod, node), 0)) {
    out.push({ kind: 'slot', index: given, path: [CALLED], steps: [] });
    return;
  }
  // A list made empty (`{ open: [] as Todo[] }`) that is filled: what is put in says what it holds (see withFills).
  if (nodes.length > 1 && isEmptyLiteral(mod, node)) return;
  // A fixture of `mock()` (a test's helper, `makeTodo('x')`): no data of a query.
  if (isMockValue(mod, node)) return;
  const carried = carriedAt(mod, node).length > 0;
  // An object literal may hold functions it makes, which no type says carry data, a
  // value of a type parameter is whatever the caller passes (`<T>(t: T) => ({ item: t })`),
  // and a library's box holds what it was given (`Object.groupBy(todos, ...)`, a `Map`).
  // A function can return the caller's data or a query as unknown. An
  // object it made or got from another function can hold the data at a
  // member typed unknown. Keep the origin across local bindings too.
  const type = typeAt(mod, node);
  if (!carried && !(type.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive)) &&
    inner.kind !== mod.kind.ObjectLiteralExpression &&
    !typeHolds(mod, type) && !heldTypenames(mod, type).length && !holdsUnknown(mod, type) &&
    !(inGeneric(mod, node) && mentionsTypeParameter(mod, type, 0)) && !madeList(mod, node)) return;
  const value = resolve(mod, node);
  // (`cache.get(key) as T[]` beside a member of what a generic function is given: nothing follows it to the caller's data.)
  const nothing = value !== CYCLE && value.why !== REPORTED && !value.targets.length && !value.param && !value.members && !value.lazy && !value.computed && !value.feed && !value.result;
  if (!carried && nothing && !isEmptyLiteral(mod, node) && !isNullish(mod, node) && inGeneric(mod, node) && mentionsTypeParameter(mod, type, 0) &&
      fn.parameters.some((parameter) => holdsGenericData(mod, typeAt(mod, parameter)))) {
    out.push({ kind: 'opaque', why: value.why ??
      `"${name}" may return "${shortText(mod, node)}" (${mod.host.position(node)}), a value the compiler cannot follow to what it is given` });
    return;
  }
  returned(mod, fn, name, value, carried, node, path, depth, out);
}

/** The values an expression may be one of: both branches of a conditional, both sides of `??` and `||`, the right side of `&&`. */
export function valueBranches(mod: ModuleAnalysis, node: Ast.Node): Ast.Node[] | undefined {
  const k = mod.kind;
  const inner = skipOuter(mod, node);
  if (inner.kind === k.ConditionalExpression) return [(inner as Ast.ConditionalExpression).whenTrue, (inner as Ast.ConditionalExpression).whenFalse];
  if (inner.kind !== k.BinaryExpression) return undefined;
  const { left, right, operatorToken } = inner as Ast.BinaryExpression;
  if (operatorToken.kind === k.QuestionQuestionToken || operatorToken.kind === k.BarBarToken) return [left, right];
  return operatorToken.kind === k.AmpersandAmpersandToken ? [right] : undefined;
}

